// Releases a new version. The Orca plugin directory lists the plugin from its vX.Y.Z tags, so this sets
// the version in orca-plugin.json, runs the checks CI runs plus `orca plugin validate`, commits, tags,
// pushes both (after asking), and then checks the listing.
//
//   npm run release -- <patch|minor|major|X.Y.Z> [--yes] [--wait]
//
//   --yes    push without asking (needed when not run in a terminal)
//   --wait   keep checking the listing until it shows the new version (it usually takes up to 30 minutes)
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'orca-plugin.json');
const args = process.argv.slice(2);
const bump = args.find((arg) => !arg.startsWith('--'));
const yes = args.includes('--yes');
const wait = args.includes('--wait');

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

function run(command, commandArgs, { capture = false, check = true } = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    // npm is npm.cmd on Windows, which only runs through a shell.
    shell: process.platform === 'win32' && command === 'npm',
  });
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (check && result.status !== 0) {
    if (capture) process.stderr.write(result.stderr);
    fail(`${command} ${commandArgs.join(' ')} failed`);
  }
  return capture ? result.stdout.trim() : result.status;
}

const git = (...gitArgs) => run('git', gitArgs, { capture: true });

function nextVersion(current) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!match) fail(`orca-plugin.json has version "${current}", not X.Y.Z`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  if (bump === 'major') return `${major + 1}.0.0`;
  if (/^\d+\.\d+\.\d+$/.test(bump ?? '')) return bump;
  fail('usage: npm run release -- <patch|minor|major|X.Y.Z> [--yes] [--wait]');
}

/** The version the directory lists now, or null when the page can't be read. */
async function listedVersion(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return /"softwareVersion":"([^"]+)"/.exec(await response.text())?.[1] ?? null;
  } catch {
    return null;
  }
}

// The orca CLI; on Linux outside Orca's terminals `orca` is the GNOME screen reader.
const orcaCli = process.env.ORCA_CLI_COMMAND || (process.platform === 'linux' ? 'orca-ide' : 'orca');

const manifestText = readFileSync(manifestPath, 'utf8');
const manifest = JSON.parse(manifestText);
const version = nextVersion(manifest.version);
const tag = `v${version}`;

if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') fail('switch to main first');
if (git('status', '--porcelain')) fail('commit or stash your changes first');
run('git', ['fetch', '--quiet', '--tags', 'origin']);
if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) fail('main differs from origin/main: pull or push first');
if (git('tag', '--list', tag)) fail(`${tag} already exists`);

console.log(`Releasing ${tag} (was ${manifest.version})\n`);
run('npm', ['run', 'typecheck']);
run('npm', ['run', 'lint']);
run('npm', ['test']);
run('npm', ['run', 'build']);
if (git('status', '--porcelain', '--', 'plugin')) fail('plugin/ was out of date: commit the rebuilt plugin/ first');

writeFileSync(manifestPath, manifestText.replace(/"version": "[^"]+"/, `"version": "${version}"`));
const restore = () => writeFileSync(manifestPath, manifestText);
if (run(orcaCli, ['plugin', 'validate', '.'], { check: false }) !== 0) {
  restore();
  fail(`${orcaCli} plugin validate failed`);
}

const remote = git('remote', 'get-url', 'origin');
if (!yes) {
  if (!process.stdin.isTTY) {
    restore();
    fail('pass --yes to push when not running in a terminal');
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`\nCommit "Release ${tag}", tag ${tag} and push both to ${remote}? [y/N] `);
  prompt.close();
  if (answer.trim().toLowerCase() !== 'y') {
    restore();
    fail('cancelled; nothing was committed');
  }
}

run('git', ['commit', '--quiet', '-m', `Release ${tag}`, '--', 'orca-plugin.json']);
run('git', ['tag', '-a', tag, '-m', tag]);
run('git', ['push', 'origin', 'main']);
run('git', ['push', 'origin', tag]);

const ownerRepo = new URL(manifest.repository).pathname.replace(/^\/|\.git$/g, '');
const listing = `https://orca.dev/plugins/${ownerRepo}`;
console.log(`\nPushed ${tag}. The directory lists it within about 30 minutes: ${listing}`);
const deadline = Date.now() + 45 * 60_000;
for (;;) {
  const listed = await listedVersion(listing);
  if (listed === version) {
    console.log(`The listing shows ${version}.`);
    break;
  }
  if (!wait || Date.now() > deadline) {
    console.log(`The listing shows ${listed ?? 'nothing yet'}.${wait ? ' Still not updated after 45 minutes.' : ' Run with --wait to keep checking.'}`);
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 60_000));
}
