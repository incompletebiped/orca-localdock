# Plan: LocalDock on Orca's SSH hosts, without losing streaming

Status: proposal, nothing built yet. Reviewed against Orca `main` at `406b8c3` (2026-11-30).

## Goal

Use the SSH hosts and connections Orca already has (Settings → SSH) instead of LocalDock opening its own connection from `~/.ssh/config`, and keep LocalDock exactly as fast as it is today.

Speed is the reason LocalDock exists. A pull is a `tar -cz` stream unpacked and hashed as it arrives, split into four archives sent side by side; the database is `mysqldump` piped into gunzip; imports stream SQL into `mysql`. Any design that buffers whole outputs, or writes them to a file before LocalDock can read them, is out: it would make pulls slow enough that LocalDock stops being practical.

## What exists today

### LocalDock

- Everything SSH sits behind `listSshHosts()`, `findSshHost()` and `openSession()` in `packages/orca-plugin/src/worker/orca/pluginHost.ts`.
- The engine needs only `RemoteShell` and `RemoteFs` (`packages/core/src/ssh/types.ts`):
  - `exec(command, { stdin, stdout, signal })`: streaming in both directions, cancellable, several at once on one connection.
  - SFTP: `stat`, `readdir`, `realpath`, `readFile`, `writeFile` (with mode), `unlink`, `mkdirp`, `download`, `upload`.

### Orca

- **Hosts:** `src/main/ssh/targets/ssh-connection-store.ts` (id, label, host, port, user, identity file, ProxyJump/ProxyCommand, imported from `~/.ssh/config` or added by hand). `orca host list` shows a safe summary (id, label, connected, platform).
- **Connections:** one per host in Orca's main process (`src/main/ssh/connection/ssh-connection.ts`, ssh2). Orca handles keep-alive and reconnects, jump hosts, password and passphrase prompts in its UI, and host keys (`known_hosts` plus its own store, trust on first use). `conn.exec()` returns a streaming channel with abort; `conn.sftp()` gives SFTP; many channels share one connection.
- **Not exposed anywhere:** there's no IPC, runtime RPC, CLI or plugin method that runs a command or touches files on a host.
- **Plugin host API** (`src/shared/plugins/workers/plugin-host-api.ts`, bindings in `src/main/plugins/workers/host-api/plugin-host-method-bindings.ts`):
  - Every call is one request and one JSON reply. Nothing streams.
  - Capabilities are approved at install. Mutations are audit-logged.
  - Host API 1 is frozen and additive; it's at 1.10, so new methods would ship as 1.11, usually first as `proposed` (dev plugins only).
- **Hosts on system OpenSSH** (FIDO2 keys, Kerberos) run `ssh` per command over a ControlMaster socket. Streaming works, but there's no SFTP and commands may not run side by side (`canRunConcurrentExecCommands()`).

### Related Orca issues

- [#46948](https://github.com/stablyai/orca/issues/46948): plugin methods to list, add and connect SSH hosts (`host.list`, `host.connect`). It overlaps the host-listing half of this plan.
- [#37788](https://github.com/stablyai/orca/issues/37788): plugins reaching files and commands on remote hosts.

## Design: Orca hands LocalDock a live stream per command

```
today:     LocalDock ──ssh2──────────────────────────► cPanel   (stream)
proposed:  LocalDock ──local socket──► Orca ──ssh2───► cPanel   (same stream)
```

Orca opens the command on its own connection and passes the channel to the worker as a local socket. The socket is stdin/stdout, so `RemoteShell.exec` keeps its exact contract and the engine doesn't change:

- `tar` still unpacks and hashes as it arrives.
- The four parallel archives become four channels on Orca's connection, as they are four channels on LocalDock's connection today.
- The extra hop is a socket on this computer, far faster than the link to the server. Encryption moves from the worker to Orca's main process.

### Proposed host methods

| Method | Capability | Does |
|---|---|---|
| `ssh.listHosts` | `ssh:read` | Orca's saved hosts: id, label, connected, status, platform. No addresses or credentials. Reuse #46948's `host.list` if it lands first. |
| `ssh.connect({ hostId })` | `ssh:exec` | Connect through Orca, with its password/passphrase prompts. Needs a click or a host the user already approved. |
| `ssh.exec.open({ hostId, command })` | `ssh:exec` | Open the command on Orca's connection. Returns an `execId` and a one-time local socket plus token; the socket carries stdin/stdout. Runs the command as given (`wrapCommand: false`, no login-shell wrapper). |
| `ssh.exec.wait({ execId })` | `ssh:exec` | `{ code, stderr }` when the command ends (stderr capped). Cancelling the call sends TERM and closes the channel. |
| `ssh.fs.stat` / `readdir` / `realpath` / `readFile` (capped) / `writeFile` (with mode) / `unlink` / `mkdir` | `ssh:exec` | Small calls, so the normal request/reply style fits. Thin wrappers over `conn.sftp()`, like `src/main/agent-hooks/installation/remote/hook-sftp-operations.ts`. |

**Uploads:** today LocalDock uploads changed files one at a time over SFTP. They'd move to the same stream (a local tar stream into `tar -x` on the server, still writing to temp names and renaming into place), which should be faster than today when many files change. If Orca's maintainers prefer to expose a raw SFTP channel instead, check first that ssh2's SFTP client can run over a passed-in stream.

### Security

- New capabilities `ssh:read` and `ssh:exec`, trusted-worker only (`WORKER_ONLY_CAPABILITIES`), with consent copy that says exactly what they allow. The capability schema already leaves room for a scoped `hosts` field.
- Orca asks once per host, in its own wording (the `services.confirm` pattern used by `automation.update` and `shell.openExternal`).
- Each `ssh.exec.open` is audit-logged with a short summary, not the full command, since commands can carry secrets.
- The socket listens on loopback only, accepts one connection, and needs the token. Better still, Orca's worker IPC can pass a socket handle straight to the child, with no listening port at all; prototype that first.

### Open questions for Orca's maintainers

1. **Throughput through Orca's main process.** Orca tracks main-process load closely. Orca already runs SFTP downloads there, but the prototype should benchmark a real pull to show it's fine.
2. **Hosts on system OpenSSH.** Streaming works there, but without SFTP or parallel commands. LocalDock would run one archive at a time on those hosts, or fall back to the SSH config.
3. **Host calls that run for a long time.** `ssh.exec.wait` can run for minutes. Command invokes time out at 30 s; check whether host calls have a limit.

### Considered and dropped

- **Write command output to a local file, then read it.** It fits the request/reply API, but loses unpack-while-downloading and adds disk use. Too slow for LocalDock.
- **Stream chunks over the plugin API.** A new kind of API with back-pressure problems, and slower than a socket.
- **An Orca tunnel to the server's sshd for LocalDock's own ssh2.** It fixes jump hosts, but LocalDock still needs its own keys and login, the dependency we want gone.

## Roadmap

### 1. Proposal

- [ ] Comment on #46948 (or open a linked issue) with LocalDock as the use case: the streaming commands, the four parallel channels, why buffered output doesn't work, and the socket design above.
- [ ] Agree on the capability names and the per-host confirmation with a maintainer before writing code.

### 2. Prototype and benchmark

- [ ] `ssh.exec.open` / `ssh.exec.wait` as `proposed` methods in a local Orca build.
- [ ] A LocalDock branch whose `openSession()` uses them when `orca.host.has('ssh.exec.open')`.
- [ ] Time a full pull of a real site (files and database) through Orca against today's direct connection. Watch Orca's main-process responsiveness during the pull.

### 3. Orca PRs

- [ ] PR 1: `ssh:read` and `ssh.listHosts` (or build on #46948's `host.list`).
- [ ] PR 2: `ssh:exec`, `ssh.connect`, `ssh.exec.open` / `wait`, `ssh.fs.*`, first as `proposed`, then frozen at host API 1.11. Follow the shape of a recent method PR such as `project.setHidden` (#41582): spec, binding, audit summary, capability copy, version floor, testing fake, regenerated docs and typings. One test for the security boundary (capability and host checks).

### 4. LocalDock

- [ ] Orca-backed `listSshHosts()`, `findSshHost()` and `openSession()` when the methods exist. The SSH config stays as the fallback for older Orca and servers not added in Orca.
- [ ] `RemoteShell` over the stream socket. `RemoteFs` small calls over `ssh.fs.*`; uploads over a tar stream.
- [ ] Save Orca's host id with each site, and keep finding older sites saved by alias.
- [ ] Update `docs/ORCA-GAPS.md`, `ARCHITECTURE.md`, `SECURITY.md`, the README's "Roadmap: using Orca's SSH hosts" and the manifest's capabilities.
