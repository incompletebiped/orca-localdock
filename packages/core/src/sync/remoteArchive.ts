import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { entries, type ReadEntry } from 'tar';
import { LocalDockError } from '../errors.js';
import type { RemoteShell } from '../ssh/types.js';
import { renameRetry } from '../util/fsRetry.js';
import { assertSafeRemoteDir, localJoin } from '../util/remotePath.js';
import { shq } from '../util/shell.js';
import type { RemoteFile } from './remoteScan.js';
import { PART_SUFFIX } from './pullProgress.js';
import type { BaselineEntry } from './state.js';

export interface ArchiveDownload {
  /** Baseline entries for every file written. */
  files: Record<string, BaselineEntry>;
  failed: Array<{ path: string; error: string }>;
}

const REGULAR = new Set(['File', 'OldFile', 'ContiguousFile']);
const PROGRESS_EVERY_MS = 250;
/** Below this, one stream: splitting only pays off once there's enough to send. */
const SPLIT_FROM_BYTES = 1024 * 1024;
const DEFAULT_STREAMS = 4;

/**
 * Download files as gzipped tar streams over SSH and unpack them as they
 * arrive, instead of one SFTP request (or three) per file. The server archives
 * exactly the listed paths, fed on stdin NUL-separated. Locally, only listed
 * regular files are written, each through localJoin (so nothing lands outside
 * the site folder), and each is hashed while it's written: the content is the
 * server's, so that hash is the baseline for both sides.
 *
 * Larger downloads are split into `streams` archives of about equal size,
 * sent side by side on the one connection: over a distant link each SSH
 * channel is held back by the round trip, so several at once go faster.
 */
export async function downloadArchive(
  shell: RemoteShell,
  docroot: string,
  siteDir: string,
  wanted: ReadonlyMap<string, RemoteFile>,
  options: {
    signal?: AbortSignal;
    onProgress?: (bytes: number, totalBytes: number) => void;
    /** Called as each file lands in the site folder. */
    onFile?: (rel: string, entry: BaselineEntry) => void;
    /** Archives to send side by side (default 4). */
    streams?: number;
  } = {},
): Promise<ArchiveDownload> {
  const root = assertSafeRemoteDir(docroot);
  const result: ArchiveDownload = { files: {}, failed: [] };
  if (wanted.size === 0) return result;

  const totalBytes = [...wanted.values()].reduce((sum, f) => sum + f.size, 0);
  let bytes = 0;
  let reportedAt = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - reportedAt < PROGRESS_EVERY_MS) return;
    reportedAt = now;
    options.onProgress?.(bytes, totalBytes);
  };
  const onBytes = (n: number) => {
    bytes += n;
    report();
  };

  const streams = totalBytes < SPLIT_FROM_BYTES ? 1 : Math.max(1, Math.min(options.streams ?? DEFAULT_STREAMS, wanted.size));
  const groups = splitBySize(wanted, streams);
  // One archive failing stops the others, and its error (not their cancellation) is the one reported.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) stop.abort();
  let firstError: unknown;
  try {
    await Promise.all(
      groups.map((group) =>
        downloadOne(shell, root, siteDir, group, result, { signal: stop.signal, onBytes, onFile: options.onFile }).catch((err: unknown) => {
          firstError ??= err;
          stop.abort();
        }),
      ),
    );
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
  if (firstError !== undefined) throw firstError;
  report(true);
  return result;
}

/** Split files into `n` groups of about equal total size (largest first, each to the lightest group). */
function splitBySize(files: ReadonlyMap<string, RemoteFile>, n: number): Array<Map<string, RemoteFile>> {
  if (n <= 1) return [new Map(files)];
  const groups = Array.from({ length: n }, () => ({ bytes: 0, files: new Map<string, RemoteFile>() }));
  for (const [rel, meta] of [...files].sort((a, b) => b[1].size - a[1].size)) {
    const lightest = groups.reduce((min, g) => (g.bytes < min.bytes ? g : min));
    lightest.files.set(rel, meta);
    lightest.bytes += meta.size;
  }
  return groups.filter((g) => g.files.size > 0).map((g) => g.files);
}

/** One tar stream for `wanted`, adding what it writes (and what failed) to `result`. */
async function downloadOne(
  shell: RemoteShell,
  root: string,
  siteDir: string,
  wanted: ReadonlyMap<string, RemoteFile>,
  result: ArchiveDownload,
  options: { signal: AbortSignal; onBytes: (n: number) => void; onFile?: (rel: string, entry: BaselineEntry) => void },
): Promise<void> {
  const pending = new Map(wanted);

  // --ignore-failed-read: a file deleted or unreadable since listing is skipped, not fatal (reported below).
  const command = `cd ${shq(root)} && tar -czf - --null --no-recursion --ignore-failed-read -T -`;
  // Every name starts with ./ so none can be read as a tar option (GNU tar before 1.29 does that with
  // names like --directory=/root even after --null). The ./ comes back in the archive and is stripped.
  const list = [...wanted.keys()].map((rel) => `./${rel}\0`).join('');

  // The archive is read as it arrives: the command writes into `input`, the tar reader pulls from it.
  const input = new PassThrough();
  let execError: unknown;
  const run = shell.exec(command, { stdin: list, stdout: input, signal: options.signal }).then(
    (res) => {
      // GNU tar: 0 = fine, 1 = some file changed while it was read (still archived), 2+ = failure.
      if (res.code > 1) {
        throw new LocalDockError(`Archiving server files failed (exit ${res.code}): ${res.stderr.trim() || 'no output'}`, 'REMOTE_COMMAND_FAILED');
      }
      input.end();
    },
  ).catch((err: unknown) => {
    // Cancelled, cut off or failed: end the reader too, so the entry being written stops and its file is closed.
    execError = err;
    input.destroy(err instanceof Error ? err : new Error(String(err)));
  });

  try {
    // gzip is detected and decompressed by the reader. The ratio check is off: the input is the user's own server.
    for await (const entry of entries(input as AsyncIterable<Uint8Array>, { strict: true, maxDecompressionRatio: Infinity })) {
      const rel = entry.path.replace(/^\.\//, '');
      const meta = pending.get(rel);
      // An entry that isn't read is skipped when the next one is.
      if (!meta || !REGULAR.has(entry.type)) continue;
      pending.delete(rel);
      const written = await writeEntry(entry, siteDir, rel, options.onBytes);
      if ('error' in written) {
        result.failed.push({ path: rel, error: written.error });
        continue;
      }
      const st = await fs.stat(written.file);
      const baseline = { hash: written.hash, size: st.size, remoteMtime: meta.mtime, localMtimeMs: st.mtimeMs };
      result.files[rel] = baseline;
      options.onFile?.(rel, baseline);
    }
  } catch (err) {
    if (execError === undefined) {
      // The archive itself is bad. `run` can't reject; the caller's abort stops the command.
      throw new LocalDockError(`The server's file archive was unreadable: ${err instanceof Error ? err.message : String(err)}`, 'REMOTE_COMMAND_FAILED');
    }
  }
  await run;
  if (execError !== undefined) throw execError;
  for (const rel of pending.keys()) result.failed.push({ path: rel, error: 'Not in the server archive (deleted or unreadable since listing)' });
}

/**
 * Stream one archive entry to its file via a temp name, hashing on the way. A local problem
 * (folder, disk) is returned as `error` and the rest of the body is read past; a broken or
 * cancelled archive throws.
 */
async function writeEntry(
  entry: ReadEntry,
  siteDir: string,
  rel: string,
  onBytes: (n: number) => void,
): Promise<{ hash: string; file: string } | { error: string }> {
  let file: string;
  try {
    file = localJoin(siteDir, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  const tmp = `${file}${PART_SUFFIX}`;
  const out = createWriteStream(tmp);
  let writeError: Error | undefined;
  out.on('error', (err) => (writeError ??= err));
  const hash = createHash('sha1');
  let complete = false;
  const reader = entry.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // Chunks are views into the reader's input: copy before handing one to the file stream.
      const chunk = Buffer.from(value);
      hash.update(chunk);
      onBytes(chunk.length);
      // After a write error keep reading, so the archive stream moves on to the next file.
      // once() rejects on 'error' itself; racing a second once(out, 'error') left one listener behind per wait.
      if (!writeError && !out.write(chunk)) await once(out, 'drain').catch(() => {});
    }
    complete = true;
  } finally {
    reader.releaseLock();
    out.end();
    await once(out, 'close').catch(() => {});
    if (writeError || !complete) await fs.rm(tmp, { force: true });
  }
  if (writeError) return { error: writeError.message };
  try {
    await renameRetry(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    return { error: err instanceof Error ? err.message : String(err) };
  }
  return { hash: hash.digest('hex'), file };
}
