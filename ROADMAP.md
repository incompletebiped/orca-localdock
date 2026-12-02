# 🗺️ Roadmap

| | Feature | Priority | Target | Progress |
|:-:|:--|:-:|:-:|:-:|
| 📋 | [Next](#next) | — | ? | 0/2 |
| 📋 | [More features](#more-features) | — | ? | 0/8 |
| 📋 | [Use Orca's SSH hosts](#use-orcas-ssh-hosts) | — | ? | 0/6 |
| 📋 | [Other Orca APIs](#other-orca-apis) | — | ? | 0/2 |
| ✅ | [Shipped](#-shipped) | — | v0.1–0.2 | 28/28 |
| 🚫 | [Not planned](#-not-planned) | — | — | — |

<sub>✅ Done · 🔨 In progress · 📋 Planned · 💭 Idea · 🚫 Not planned · Last updated: 2026-12-02</sub>

---

## 📋 Planned

### Next
<sub>— · ?</sub>

- [ ] Do file and database work as the cPanel account (`sudo -u`) instead of root, even in a root session
- [ ] Live DDEV status from `docker events`

### More features
<sub>— · ?</sub>

- [ ] "DDEV logs" and "Shell" buttons that open an Orca terminal (`ddev logs -f`, `ddev ssh`)
- [ ] Open a changed file, or its diff, in Orca's editor before pushing
- [ ] A database viewer (DDEV's Adminer add-on in Orca's browser)
- [ ] Plugin settings: transfer concurrency, include uploads by default, default database table groups
- [ ] Media (uploads) sync as its own optional step
- [ ] Companion WordPress plugin, reporting database-side changes on the live site
- [ ] Jump hosts (`ProxyJump`)
- [ ] A scripted end-to-end check through `orca plugin dev request`

### Use Orca's SSH hosts
<sub>— · ? · waiting on Orca · proposed API and steps in [docs/ORCA-SSH-PLAN.md](docs/ORCA-SSH-PLAN.md), gaps in [docs/ORCA-GAPS.md](docs/ORCA-GAPS.md)</sub>

Today LocalDock only sees servers in `~/.ssh/config`. Orca has its own SSH hosts (**Settings → SSH**), but plugins can't use them yet. If Orca opens them to plugins (listing the hosts, and running commands and transferring files over Orca's connection), LocalDock would switch to them. Only the host layer would change (`PluginOrcaHost.listSshHosts()`, `findSshHost()` and `openSession()` in `packages/orca-plugin/src/worker/orca/pluginHost.ts`); the SSH config stays as a fallback for servers that aren't in Orca.

- [ ] **Servers set up in Orca show up in LocalDock.** Add a server once in Orca's settings and pull from it; no `~/.ssh/config` entry, and nothing to keep in sync between the two.
- [ ] **Orca handles logging in.** Keys, passphrases and new host keys go through Orca's own prompts, so there's no "connect once with `ssh` in a terminal" step, and passphrase-protected keys work without an agent. LocalDock never reads a key file itself.
- [ ] **Jump hosts.** Servers behind a bastion (`ProxyJump`) work wherever Orca's connection does.
- [ ] **One connection, kept alive by Orca.** LocalDock shares Orca's connection to a server (the one its remote projects and terminals use) instead of logging in again, and Orca reconnects after sleep or a network change.
- [ ] **Sites tied to Orca's host id, not an alias name.** Renaming a `Host` alias doesn't strand a pulled site.
- [ ] **The same speed.** Parallel archive downloads and resumable pulls stay, as long as Orca's connection can run several commands at once.

### Other Orca APIs
<sub>— · ? · waiting on Orca · see [docs/ORCA-GAPS.md](docs/ORCA-GAPS.md)</sub>

- [ ] A host API for Orca's browser, to replace the CLI call used for links
- [ ] An "Add Project" source, and Source Control provider integration

## ✅ Shipped

<details>
<summary>Show completed work</summary>

**v0.2.0** · 2026-11-30
- [x] Run `orca plugin validate` in CI, with the latest Orca release's CLI as the directory does
- [x] Release script (`npm run release`): the manifest version matches the `vX.Y.Z` tag, the tag is pushed, `orca.dev/plugins/incompletebiped/orca-localdock` is checked; CI fails a tag that doesn't match
- [x] Social preview set in the repo settings
- [x] A status bar screenshot
- [x] The sidebar tab uses the LocalDock icon (a path icon, Orca 1.4.274+) instead of the built-in `database`
- [x] README: install from Orca's Add plugin menu too

**v0.1.0** · 2026-11-20
- [x] Sync engine: cPanel discovery, three-way change detection, file push/pull with conflict checks
- [x] Database: streamed pull, selective table-group push, server-side backup and rollback, serialization-safe URL rewrite
- [x] DDEV integration: config matched to the server's PHP and database versions, start/stop/describe, import, `wp search-replace`, live start progress
- [x] Sidebar panel UI for every step, plus a browser preview
- [x] Source-Control-style tracking: local changes watched live, server changes kept from the last check, per-file push/pull progress
- [x] Missing media served from the live site, so uploads don't need to be pulled
- [x] Docker housekeeping: start/quit Docker Desktop, `ddev poweroff` after the last site stops, free space from old DDEV images
- [x] Manifest format 2 and Orca's host API 1: panel ↔ worker messaging with pushes, the focused project's folder, links in Orca's browser, a status bar item
- [x] Servers over SSH through the user's SSH config (`ssh -G`, keys and agent, `known_hosts`)
- [x] End-to-end use on a real cPanel server: check for changes, pull the database, pull files
- [x] Selective push/pull re-checks only the chosen files; warning before pulling part of a core, plugin or theme update
- [x] Change lists grouped by WordPress core, plugin and theme, with one-click group push/pull; long lists stay fast
- [x] Cancel a DDEV start
- [x] Security review and fixes (see SECURITY.md)
- [x] Resumable pulls; a dropped connection fails the step instead of hanging
- [x] Parallel archive downloads for distant servers
- [x] The plugin at the repo root: `orca-plugin.json` there, the built worker and panel committed in `plugin/` (installs run no build), and CI that checks the committed build matches the source
- [x] First release tag (`v0.1.0`) and the `orca-plugin` topic
- [x] A hero image: the manifest `cover` (16:10) and the top of the README, plus a GitHub social preview image (`docs/media/social-preview.png`)
- [x] Screenshots of the sidebar in the README and the manifest, from made-up sample data (example.com)
- [x] README install steps and an "Access it asks for" section
- [x] An icon (256×256)

</details>

## 🚫 Not planned

- Merging databases row by row: *no WordPress tool does this reliably, so LocalDock pulls the whole database and pushes selected table groups, with backups*
- Hosts without SSH access
