# ADR 0036: Windows support, the release channels and the publishing method

- **Status:** Accepted, 2026-12-09, with the coordinator's go on SHIP-364's plan (calls 4 and 7 to 12, as recommended) and the plan's calls 1, 2, 3, 5 and 6, answered in decision-77 (each as recommended). Actions minutes are spent only within the founder's spending limit (decision-76). Each part names the subtask that builds it. Nothing in this record has run on Windows yet: each Windows behaviour it names is to be confirmed by the first runner run, which SHIP-364.2 records. SHIP-364.11 claims Windows support from 0.13.0-beta.2 ([the claim, as made](#2026-12-24-the-support-claim-as-made-ship-36411)). Call 2's approval of each version ended on 2026-12-25 ([a release publishes to npm directly](#2026-12-25-a-release-publishes-to-npm-directly-ship-409)).
- **Date:** 2026-12-09
- **Task:** SHIP-364.1, the first subtask of M5 slice 5, install anywhere (SHIP-364); the format for SHIP-364.2 to SHIP-364.11 and catalog items SHIP-197, SHIP-198 and SHIP-321
- **Deciders:** the maintainers
- **Amends:**
  - [ADR 0002](0002-ship-shipfr-as-one-bundled-file.md): the package goes to npm as `@oneneural/shipfr`, the beta's version form, and the Release no longer marked pre-release
  - [ADR 0003](0003-one-local-service-per-user.md): the service on Windows, its spawn and a port Windows reserves
  - [ADR 0006](0006-watching-project-files.md): recursive watching on Windows too
  - [ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md): project paths keep `/`, and reserved Windows names are refused everywhere
  - [ADR 0016](0016-the-shipfr-home-and-repository-bindings.md): machine paths on Windows are native, compared case-insensitively
  - [ADR 0032](0032-backup-restore-and-format-upgrades.md): beyond what a backup refuses, the full Windows set of names is refused when a file or folder is made
  - [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md): the owner check on Windows, and the data folder's ACL

## Summary

ShipFR installs with one line on macOS, Linux and Windows, from npm or a GitHub Release, and behaves the same on each. Windows is claimed only once it is proven. As decided:

- **Windows, area by area.** Locking, safe file replacement, paths, file watching, the service and its IPC, and the owner check each get a named change for Windows, and a failure-case test that runs on a real Windows machine. So do the private files, line endings, completion, opening the browser, MCP entries, npm's shims, the smoke test and the test tooling ([the table](#what-windows-support-means-ship-197-calls-4-7-to-11)).
- **One platform suite, run on all three systems.** A named Vitest group holds the tests of the seven areas. It runs on Linux at home, on macOS on the founder's Mac when asked, and on Windows on GitHub's `windows-latest` by manual dispatch, within a cap the founder names (call 1). No minutes are spent until the founder raises the spending limit (decision-76).
- **The claim waits for the proof.** Every page keeps "Windows hasn't been tested yet" until the platform suite, the full suite once and the smoke test pass on the runner. Then the claim is macOS, Linux and Windows 10 and 11 on x64, Node 24.16 or later.
- **npm as `@oneneural/shipfr`, under `latest`.** The staged manifest is public and scoped, every publish passes `--tag latest`, and the GitHub Release keeps `shipfr-<version>.tgz` and its `.sha256`, the same bytes npm holds.
- **The beta is `0.13.0-beta.1`,** published under `latest`, its GitHub Release marked latest, not pre-release (call 6).
- **Trusted publishing with a staged publish.** The Release workflow publishes through npm's OIDC trust, with no token stored anywhere. The version stays private on npm until the founder approves it with 2FA (call 2).
- **Two channels for the beta:** npm and GitHub Releases. Homebrew and Scoop wait as a later channel (call 3).
- **The repo goes public on publication day,** after M5 is done (call 5).
- **The release checks run on GitHub again:** typecheck, lint, the site build, the tests and the smoke test, before any release is made (SHIP-321). The tests run on the toolchain Node, and the smoke test on the minimum and the toolchain Node (call 12).
- **Formats.** No project file changes. The registry's machine paths take Windows' native form on Windows. The npm manifest, the version form and the workflow files change, as below.

| Part | Built by |
| --- | --- |
| The `platform` group, `platforms.yml`, `.gitattributes`, the tests' port picker past EACCES, the skips with their reasons, the first runner runs and their minutes | SHIP-364.2 |
| The path port, native machine paths compared case-insensitively, long paths, reserved and invalid names refused | SHIP-364.3 |
| The Windows retry for a held file, locks on Windows, the crash kill points on Windows | SHIP-364.4 |
| Recursive watching on Windows, `windowsHide` on the service's spawn, a reserved port's message | SHIP-364.5 |
| The owner check on Windows (or its fallback), the data folder's ACL, `doctor`'s check of it | SHIP-364.6 |
| `shipfr open` on Windows, the MCP entry on Windows, `shipfr completion powershell` | SHIP-364.7 |
| The smoke test on Windows, and its check of the move from a `shipfr` tarball install | SHIP-364.8 |
| The Release and CI workflows' checks back on, with Windows | SHIP-364.9 |
| The `@oneneural/shipfr` manifest, the beta's version, the publish job, the release steps | SHIP-364.10 |
| The claim on every page, the publication-day steps, the CHANGELOG | SHIP-364.11 |

## Context

M5's slice 5 (doc-1) is about installing: a stranger installs ShipFR on macOS, Linux or Windows from a channel they trust and gets the same behaviour. It holds three catalog items:

- **SHIP-197:** cross-platform support, macOS and Linux first, Windows tested before it is claimed.
- **SHIP-198:** release channels: npm as `@oneneural/shipfr` under the `latest` tag (decision-71; the 0.0.2 placeholder holds the name), GitHub Releases with checksums; Homebrew and Scoop only if the plan justifies them; a publishing method npm still allows.
- **SHIP-321:** the Release workflow's tests and smoke test back on in GitHub Actions (decision-61 turned them off).

The beta is published only when M5 is done, with no scope cut (decision-74).

What exists on main (74806457):

- **No Windows machine has ever run ShipFR.** [ADR 0002](0002-ship-shipfr-as-one-bundled-file.md#2026-12-05-the-package-runs-on-node-24160-or-later-ship-307) lists what the code relies on there and says it wasn't tested. The install page says "Windows hasn't been tested yet".
- **Locks** are files made with `open(path, "wx")`, holding the holder's pid, host and token; one is stale when its host is this one and `process.kill(pid, 0)` says the process is gone (`packages/store/src/lock.ts`).
- **Safe writes** write a temporary file, fsync it, rename it over the target and fsync the folder, which is skipped where the platform can't (`packages/store/src/atomic.ts`); a new file is made with a hard link. `nodeFileOps` (`packages/store/src/file-ops.ts`) does each call once.
- **Machine paths** are worked out as POSIX text in core: `lexicalPath` (`packages/core/src/scope.ts`) builds `/C:\...` from a Windows path. Project files use `/` only ([ADR 0001](0001-file-format-v1.md), [ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md#path-rules)).
- **Watching** is recursive only on macOS; elsewhere one watcher per folder, up to 256 (`packages/store/src/watch.ts`).
- **The service** listens on loopback TCP with a token ([ADR 0003](0003-one-local-service-per-user.md)), and stops through an HTTP call, so it needs no signals. Its spawn is `detached` with no `windowsHide` (`apps/shipfr/src/service-control.ts`). A bind refused with EACCES is an error, not a taken port (`packages/service/src/run.ts`, `test/ports.ts`).
- **The owner check** reads `/proc/net/tcp` on Linux and `lsof` on macOS, and has none on Windows, where `bin.ts` passes no UID; `service status` says `owner_check: unavailable`, and browser writes are refused there ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#only-the-owner-reaches-the-service-ship-61-calls-2-3), [ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)).
- **Private files** are 0600 in 0700 folders; on Windows `chmod` only sets read-only, and `doctor` reports the permission checks `skipped`.
- **The data folder** on Windows is `%LOCALAPPDATA%\shipfr` (`packages/store/src/data-folder.ts`).
- **Opening the browser** runs `open` on macOS and `xdg-open` elsewhere (`apps/shipfr/src/browser.ts`). **Completion** has bash, zsh and fish. **MCP entries** name the command `shipfr` (`apps/shipfr/src/mcp-setup.ts`).
- **The package** is staged by `apps/shipfr/scripts/pack.ts` as `name: "shipfr"` with `private: true`, so npm refuses to publish it. The Release workflow packs, then makes a GitHub pre-release with `shipfr-<version>.tgz` and its `.sha256`; its tests and smoke test are commented out (decision-61). CI is off (decision-25). `release-tag.ts` accepts any semver version that the tag names exactly.
- **The smoke test** denies the network with `sandbox-exec` or `unshare`, otherwise prints one "NOT denied" line; it uses a POSIX `PATH` and SIGKILL.
- **About 20 test files** call `sh`, `chmod`, `unshare` or `sandbox-exec`, and the Info-ZIP test fails rather than skips under `CI` without `zip`.

What npm says, as read for the plan on 2026-12-09:

- **2FA-bypass tokens lose publishing.** GitHub's changelog of 2026-07-31 (the page https://gh.io/npm-gat-bypass2fa-deprecation leads to): granular tokens that bypass 2FA can no longer manage accounts, packages or trusted-publishing settings, and from a January 2027 target they lose direct publishing. npm recommends trusted publishing or staged publishing.
- **Trusted publishing** ([docs](https://docs.npmjs.com/trusted-publishers)): OIDC from GitHub-hosted runners only; npm CLI 11.5.1 or later and Node 22.14 or later; `permissions: id-token: write`; the workflow's file name registered on the package's settings page; `repository.url` must match; provenance only from a public repository; a new trusted publisher must publish within 2 days or it expires. "Require two-factor authentication and disallow tokens" can then be set, and trusted publishing keeps working.
- **Staged publishing** ([docs](https://docs.npmjs.com/staged-publishing)): `npm stage publish` (CLI 11.15.0 or later) uploads a version that stays private until a maintainer approves it with 2FA on npmjs.com or with `npm stage approve`. It works with trusted publishing.

What GitHub Actions costs while the repo is private: a Windows minute counts double against the org's allowance and a macOS minute ten times; a public repo's standard runners are free. The allowance is used up until 2027-01-01 (decision-76).

## Decision

### Words

- **The runner:** GitHub Actions' `windows-latest`, the only Windows machine ShipFR is tested on.
- **The first runner run:** the first dispatched run of the platform suite on the runner (SHIP-364.2). Every Windows behaviour below that hasn't run there is marked **to be confirmed by the first runner run**. It is a design, not a result, until SHIP-364.2 records the run on SHIP-364.
- **The seven areas:** locking, atomic replace, paths, watching, IPC, the service and the owner check (SHIP-364's AC-1).
- **A held file:** a file another program has open without delete sharing (an editor, an indexer, Defender).

### What Windows support means (SHIP-197; calls 4, 7 to 11)

Each row is what differs on Windows, the change and its test. Every row is to be confirmed by the first runner run. **As claimed (2026-12-24):** each row's tests pass on `windows-latest` in the platform suite, which CI runs on every push to `main` (first all green in run 48974697089), SHIP-364.13's four tests included ([the claim, as made](#2026-12-24-the-support-claim-as-made-ship-36411)).

| Area | What differs on Windows | Change | Test | Call | Built by |
| --- | --- | --- | --- | --- | --- |
| Locking | `wx` maps to CREATE_NEW, and libuv answers signal 0, so the lock works as on POSIX. PIDs are reused sooner, so a dead holder's pid may belong to a live process. Unlinking a lock can fail with EPERM while a scanner has it open | The unlink goes through the [held-file retry](#a-held-file-ship-197-call-8). No format change | A holder killed with TerminateProcess: the next write breaks the lock. A live holder: waited for, then `store.locked`. A pid reused by a live process: waited for, then `store.locked` with the delete hint. Another host's lock: never broken | 8 | SHIP-364.4 |
| Atomic replace | A rename over a held file fails with EPERM, EACCES or EBUSY. Node opens files with delete sharing, so ShipFR's own readers don't block. The folder fsync is already skipped. Hard links work on NTFS, not on FAT32 or exFAT | On win32 only, `nodeFileOps` retries rename, unlink and link ([a held file](#a-held-file-ship-197-call-8)) | A PowerShell child holds the issue file with `FileShare.Read` only: the edit fails after the bound with nothing changed; released within the bound, the edit lands. `crash.test.ts`'s kill points. A refused link gives a clear error | 8 | SHIP-364.4 |
| Long paths | Node's fs works past 260 characters. A child process's `cwd` past MAX_PATH fails, and Git needs `core.longpaths` | [Long paths](#long-paths-ship-197) | A project whose issue file path is over 260 characters: create, edit, claim, a watch event, backup, restore, export, a Git link (`windows-paths.test.ts`, `long-path-watch.test.ts`) | none | SHIP-364.3, SHIP-364.13 |
| Paths, separators and case | Drive letters, `\`, UNC paths, case-insensitive names, `subst` drives and junctions; reserved names (`CON`, `NUL`, `COM1`), trailing dots and spaces, `<>:"|?*` | [Machine paths](#machine-paths-on-windows-ship-197-call-7) and [names refused](#names-windows-refuses-ship-197) | Scope from `C:\...` and `c:\...`, a subst drive, a junction and a UNC path; `doc create` titled "con"; a case-only rename (`windows-paths.test.ts`, `doc-rename-case.test.ts`) | 7 | SHIP-364.3, SHIP-364.13 |
| File watching | Windows watches recursively itself. A watcher per folder holds a handle on every folder, which can block renaming or deleting a parent (relocate, restore). An overflow gives an event with no name | [Recursive on Windows](#watching-on-windows-ship-197-call-10) | `watch.test.ts` and the external-edit tests; relocate and restore with the service running; 1,000 quick writes | 10 | SHIP-364.5 |
| The service and its IPC | A detached child opens a console window. Windows reserves port ranges (Hyper-V, WSL, Docker), and a bind there fails with EACCES | `windowsHide: true` on the service's spawn. EACCES on a chosen port has its own message and hint (`netsh interface ipv4 show excludedportrange protocol=tcp`). The tests' port picker moves on from it | `service-lifecycle.test.ts`, `service-locks.test.ts`, the event stream and MCP tests; a killed service's stale record and lock | none | SHIP-364.2, SHIP-364.5 |
| The owner check | Node can't read a socket's owner | [The owner check on Windows](#the-owner-check-on-windows-ship-61-call-4) | A second local user made on the runner is refused, token or not; the owner is let in; a lookup timeout refuses | 4 | SHIP-364.6 |
| Private files | `chmod` only sets read-only. `%LOCALAPPDATA%` is private by its default ACL; a `SHIPFR_HOME` elsewhere may let Users read the service token | [The data folder's ACL](#the-data-folders-acl-ship-197-call-9) | `doctor` in `%LOCALAPPDATA%` and in a folder Users can read | 9 | SHIP-364.6 |
| Line endings | Git for Windows defaults to `core.autocrlf=true`: users' issue files arrive CRLF, and a Windows checkout of this repo gets CRLF source, which `biome ci` refuses | `.gitattributes` gains `* text=auto eol=lf`; `test/fixtures/` stays `-text`. ADR 0001 already keeps a file's LF, CRLF or mixed newlines | The CRLF format tests; a CRLF issue edited by each write path stays CRLF | none | SHIP-364.2 |
| Shell completion | PowerShell is the default shell | `shipfr completion powershell` (`Register-ArgumentCompleter`), from the same command table as the others; in Windows PowerShell 5.1, which calls no completer for a bare `--`, also a `TabExpansion` that answers it. Git Bash uses bash's | `completion.test.ts` for the new script; loading it in `pwsh` on the runner | none | SHIP-364.7 |
| Opening the browser | No `xdg-open` | `rundll32.exe url.dll,FileProtocolHandler <url>`, with no shell parsing the link, as now; `$BROWSER` still wins | `open.test.ts` with a fake opener on win32 | none | SHIP-364.7 |
| MCP client entries | npm installs `shipfr.cmd`, which a client that starts a process without a shell can't run. A project's `.mcp.json` is shared with teammates on other systems | [The MCP entry on Windows](#the-mcp-entry-on-windows-ship-197-call-11) | `mcp-setup.test.ts`; `mcp doctor` on the runner | 11 | SHIP-364.7 |
| npm's shims | npm writes `shipfr.cmd` and `shipfr.ps1`; a strict PowerShell execution policy blocks the `.ps1` | The install page names `shipfr.cmd` as the fallback | The smoke test runs the installed `.cmd` | none | SHIP-364.8, SHIP-364.11 |
| The smoke test | No sandbox; `PATH` uses `;`; the binary is `shipfr.cmd`; a closed pipe ends differently | Runs on win32 with the `.cmd` and `path.delimiter`. On the runner, an outbound Windows Firewall rule blocks that `node.exe` (loopback is exempt), and the last line names it; elsewhere on Windows, "NOT denied", as on Linux without namespaces | `Smoke test passed` on the runner on both Node versions | none | SHIP-364.8 |
| Test tooling | The runner has no `zip` or `sh` on the default `PATH` | Each test that needs them skips on win32 with its reason, or gains a Windows form where it guards one of the seven areas. The Info-ZIP test skips on win32 with its reason and runs on Ubuntu | A run's skips each name their reason, and none is in the seven areas | none | SHIP-364.2 |

#### A held file (SHIP-197; call 8)

- **On win32 only,** `nodeFileOps` retries rename, unlink and link on EPERM, EACCES and EBUSY, with backoff, up to a bound. Other systems keep one try.
- **The bound** starts at about one second for a CLI write. It is to be confirmed by the first runner run, and SHIP-364.4 records the bound it sets, with the measurement, in a dated section of this record.
- **After the bound,** the write fails with `io.failure` and a hint to close the file in the other program. The old file is kept byte for byte, the temporary file is removed and no idempotency receipt is written. No new error code.
- **The cost:** a write can take up to the bound longer on Windows.

**2026-12-10, SHIP-364.4: the bound is 1 second.** `HELD_FILE_BOUND_MS` in `packages/store/src/file-ops.ts`: tries 10 ms apart at first, each wait doubled up to 250 ms, the last cut to end at the bound, so a held call is tried about 9 times. The measurement: the first runner run (SHIP-364.2) wrote thousands of temporary files, renames and links with no retry at all, and none of its 120 failures was a scanner's EPERM, EACCES or EBUSY, so a scanner's hold there is shorter than a write's own steps and 1 second is ample; a held edit's real wait is recorded in each Windows run's report (`held_edit_ms` in the meta of `packages/store/test/held-files.test.ts`'s "a held file on Windows" test). Where the retry applies:

- every write through `FileOps` (issue, document and record files, `config.json`, `agents.json`, the service's record), since `nodeFileOps` is `fileOpsFor(platform())`;
- a backup restore's last rename of its hidden folder, which a scanner holding a file just written there would refuse.

Where it doesn't, on every system (review r1 of the PR):

- **A lock's removal** (`withLock`'s project, registry and restore locks, the service's lock and record) is one unlink, unlike the table's row above says. A retried unlink doesn't read the lock's token again, so once a held stale lock was let go it could remove the lock another writer had just made in its place, and both would write. `withLock` instead reads the holder again before each try until its deadline; a stale lock still there then is `store.locked`, saying its holder no longer runs, never a loop. (2026-12-25, SHIP-407: this holds for a stale lock. A writer letting go of its own tries again for up to the bound, reading its token before each try, since nobody breaks a live process's lock: a release refused once left the lock with a running service, and every write to the project was refused until it stopped.)
- **A best-effort cleanup whose failure is swallowed** (`createFile`'s removal of its two temporary files and its last rename) is tried once (`FileOps.once`), so it never waits out the bound three times while the project lock is held. (2026-12-26, SHIP-496: it is tried again too, for one bound in all. Windows refuses a change only of the name a program opened the file by (measured on the Windows runner, 2026-12-26), so a scanner that had the new file by its temporary name and its own, when the clean-up was tried its one time, left a second hard link, and every later edit of the file was refused. The next write of the file also removes such a name, told from a person's hard link by its folder, its form, the file number and a link count of 2.)

**2026-12-26, SHIP-495: a write looks before every try.** The look at the file's revision was made once, before the first try, so what an editor saved while ShipFR waited for it was overwritten. It is now made right before each try, wherever a file is replaced, moved or removed after a look, and a changed file is a conflict. The gap between the last look and the rename stays, microseconds long ([data folder](../../packages/store/docs/data-folder.md#replacing-an-issue-file)).

Windows gives the same errors for a read-only file or a missing permission as for a held one, so the hint after the bound names both: "Another program may have the file open (an editor, a sync tool or a virus scanner), or the file is read-only or this user may not change it. Close it in that program, or check its permissions, then try again."

A hard link the file system refuses (FAT32 or exFAT, which have none) is not retried, since Windows gives EISDIR or ENOTSUP for it: the create fails at once with `io.failure` and a hint that the file system may not support hard links.

#### Long paths (SHIP-197)

The plan left the choice per call site to this record:

- **File calls** need no change: Node's fs uses `\\?\` paths on Windows.
- **Git calls** (`packages/store/src/git.ts`, `packages/store/src/home.ts`) run from a short `cwd`, the data folder, with `git -C <path> -c core.longpaths=true`. If the first runner run shows Git refuses a `-C` path past 260 characters, the call is refused before it runs, with `io.failure` naming the path, and SHIP-364.3 records that in a dated section.
- **The service's spawn** keeps the data folder as its `cwd`. A data folder whose path is too long for a `cwd` is refused with a message naming it.
- **Never a half-written file:** a refused call fails before anything is written.

#### Machine paths on Windows (SHIP-197; call 7)

- **Native form.** A machine path on Windows (the registry's project paths, checkouts, bindings, the home) is what `fs.realpath.native` gives, such as `D:\work\atlas` or `\\server\share\atlas`.
- **Compared case-insensitively,** with the drive letter upper-cased, as people type `c:\` and Windows prints `C:\`. Two paths that differ only in case name the same project.
- **A path port in core.** Core gets the path rules (win32 or posix) from `apps/shipfr/src/bin.ts`, as the data folder already gets `platform`, so core still imports no `node:*`. `lexicalPath` and the registry's checks use it; the registry accepts drive and UNC paths on Windows.
- **Project files keep `/`.** A path written in a project file (a mount, a document link, a backup entry) stays `/`-separated and refuses `\`, drive letters and UNC prefixes, on every system ([ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md#path-rules)).
- **This is a lasting format:** a registry written on Windows holds native paths. A registry written on macOS or Linux is unchanged.

#### Names Windows refuses (SHIP-197)

ShipFR refuses to make a file or folder whose name Windows can't hold, on every system, so a project made on macOS or Linux can be checked out on Windows:

- reserved device names, with or without an extension, in any case: `CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9`;
- a name ending in a dot or a space;
- the characters `<>:"|?*`, and control characters.

The refusal is `invalid_input` with a reason that names the rule. Files already in a project are read as they are; only making one is refused. [ADR 0032](0032-backup-restore-and-format-upgrades.md) refuses fewer names in a backup: a `.git` segment in any form a volume may read (Windows' trailing dots or spaces, a short name such as `GIT~1`), control characters, names that collide under case folding and over-long names. This record adds the full Windows set (reserved device names, trailing dots and spaces, `<>:"|?*`) when a file or folder is made, so a project restores on Windows.

#### Watching on Windows (SHIP-197; call 10)

On win32, each folder mount is watched by one recursive watcher on its folder, as on macOS, and a path under an excluded folder is dropped before anything else. An overflow, an event with no name, is handled as `all`, as now. One handle per mount means no handle on each folder to block a move. Events from excluded folders are filtered in JavaScript.

**2026-12-10, SHIP-364.5, after the first runner run:** a handle on any folder below still blocks the move. Renaming a watched project failed with EPERM, because `.shipfr/` and `issues/` each had their own watcher. So on win32 every watcher of a project, `.shipfr/`'s folders and the mounts alike, is a route of one recursive watcher on the project root (`options.shared` in `packages/store/src/watch.ts`), the one handle, opened by libuv with delete sharing, which doesn't block the root's own move. Its events are routed in JavaScript to the folder each names, so the hints are the same as from a watcher per folder. Two more differences, both from that run:

- A folder's content changing changes its own write time, which Windows reports as a `change` for the folder in its parent. That `change` is dropped: it said `issues/` was replaced, so `issues/`'s watcher was started again and the file's own event lost.
- A mount reached through a link, outside the root's tree, still gets a watcher of its own, which the root's doesn't see into.

The cost: the root's watcher hears the whole project (`node_modules`, `.git`, build output), each event dropped after a path lookup, and a burst that overflows its buffer is an event with no name, so every file is looked at (`all`), as before. Linux keeps a watcher per folder: Node's recursive watch there arms every folder below and doesn't follow a folder made again.

#### The owner check on Windows (SHIP-61; call 4)

- **Built, if the spike shows it works.** For a new connection from this machine, the service finds the peer socket's PID with `netstat -ano` (no admin needed), then asks `tasklist /fi "PID eq <pid>" /fi "USERNAME eq <domain>\<user>"`, which lists the process only if it is the owner's.
- **Fail closed,** within 2 s, as on macOS: a lookup that fails or times out refuses, with `403 service.refused`, `details.reason: "owner"` (`owner_unchecked` [since 2026-12-27](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#2026-12-27-a-check-that-cant-tell-says-so-ship-564)), token or not ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#only-the-owner-reaches-the-service-ship-61-calls-2-3)).
- **What shows it:** `service status` says `Owner check  enforced` on Windows, and browser writes are allowed there as on Linux and macOS.
- **The spike.** SHIP-364.6 first makes a second local user on the runner (`net user`, `Start-Process -Credential`) and checks the lookup refuses it and lets the owner in. If it can't (no Secondary Logon service on the runner, or `tasklist` too slow), call 4-B holds: Windows keeps `owner_check: unavailable`, is claimed for single-user machines only, browser writes stay refused, and the install and web-app pages say so. SHIP-364.6 records which in a dated section.
- **The cost:** one or two process starts per new connection, measured; browsers keep connections alive.

#### The data folder's ACL (SHIP-197; call 9)

When ShipFR creates the data folder on Windows, it sets its ACL with `icacls` to the user, SYSTEM and Administrators only, without inheritance. `doctor` reads the ACL and reports a folder other users can read, where it reports `skipped` today. One `icacls` run at creation.

#### The MCP entry on Windows (SHIP-197; call 11)

- **Shared files keep `shipfr mcp start`.** A project's `.mcp.json`, shared through the repository with teammates on other systems, is written the same on every system.
- **On Windows, `mcp setup`** writes, or prints the client's own command for, the user's machine-local entry, `cmd /c shipfr mcp start`: Codex's user config, Claude Code's local scope.
- **`mcp doctor`** on Windows names a project entry that can't start there, with the command that adds the local one.

**2026-12-10, SHIP-364.7, as built:** ShipFR never writes `~/.claude.json` (ADR 0015), so for Claude Code `mcp setup` on Windows still writes `.mcp.json` with `--write` and adds `local_command`, `claude mcp add --scope local shipfr -- cmd /c shipfr mcp start`; Claude Code starts a local entry before a project one of the same name. Codex's `config.toml` gets the `cmd /c` entry. On Windows an entry starts only through `cmd /c` (`/d`, `/q`, `/s` and any case allowed); one that runs `shipfr` itself warns `mcp.client_entry_differs` with that fix, so no new code. The doctor's handshake starts `cmd /c shipfr mcp start`, and a server that doesn't exit is ended with its tree (`taskkill /T /F`). The platform suite takes these rows' tests beside the seven areas (`test/platform.ts`): `apps/shipfr/test/browser.test.ts` (in place of `open.test.ts`, whose runs go through a `$BROWSER` shell script), `apps/shipfr/test/mcp-windows.test.ts` and `packages/cli/test/completion-powershell.test.ts`, whose script also targets Windows PowerShell 5.1.

### The platform suite and where it runs (SHIP-197; call 1)

- **The suite.** A named Vitest group, `platform` in `vitest.config.ts`, of the tests for the seven areas: the existing ones plus the Windows failure cases [above](#what-windows-support-means-ship-197-calls-4-7-to-11). It runs on Linux, macOS and Windows, so "the same tests" is literal.
- **Windows** runs only on the runner. While the repo is private, a run is a manual dispatch of `.github/workflows/platforms.yml` (`workflow_dispatch` only), within a cap in billed minutes the founder names for the slice (call 1-A). Each run's wall-clock and billed minutes go on SHIP-364; work stops at the cap and asks.
- **No run before the limit is raised.** The org's Actions allowance is used up until 2027-01-01 (decision-76). The runs wait for the founder to raise the spending limit. This record adds that no self-hosted runner and no other account's minutes are used instead. Code fixes that can be tested on Linux go ahead.
- **macOS** runs on the founder's Mac when the founder asks (decision-74), not on a paid macOS runner.
- **Linux** runs on the maintainers' home server, as now.
- **The full suite runs once on Windows** before support is claimed, so failures outside the seven areas are found. Each becomes an M5 issue, never a silent skip.
- **After the repo is public,** CI on every pull request runs the full suite on Ubuntu and the platform suite on Windows and macOS, and the Release workflow smoke-tests on Ubuntu and Windows on both Node versions and on macOS on the toolchain Node.

### The support claim (SHIP-197)

- **What is claimed:** macOS, Linux and Windows 10 and 11 on x64, Node 24.16 or later, each release tested on GitHub's `ubuntu-latest`, `windows-latest` and `macos-latest`. WSL counts as Linux.
- **What is said to be untested or unsupported:** Windows on ARM is untested, and said so. Projects on network drives, FAT32 or exFAT volumes, or in OneDrive-synced folders are not supported, and said so (hard links, watching, placeholder files).
- **Where:** the site's install page and web-app page, the README, `apps/shipfr/README.md`, `packages/store/docs/data-folder.md` (today "Windows (later target)"), this record's table and the CHANGELOG.
- **When:** only after SHIP-364.2 to SHIP-364.9 have passed on the runner (SHIP-364.11). Until then every page keeps "Windows hasn't been tested yet".

### The npm package (SHIP-198; decision-71)

- **The staged manifest.** `pack.ts`'s staged `package.json` becomes:
  - `name: "@oneneural/shipfr"`;
  - no `private`;
  - `publishConfig: { "access": "public" }`, which the first public publish of a scoped name needs;
  - the same `bin: { "shipfr": "./dist/bin.js" }`, `engines.node` and no dependencies, as [ADR 0002](0002-ship-shipfr-as-one-bundled-file.md) decided;
  - `repository.url` exactly `git+https://github.com/oneneural/shipfr.git`, which trusted publishing checks.
- **The workspace name stays `shipfr`.** Only the staged manifest is scoped.
- **The tag.** Every publish passes `--tag latest` explicitly, so the 0.0.2 placeholder leaves `latest` whatever the version's form.
- **The tarball and its checksum.** `npm pack` names a scoped tarball `oneneural-shipfr-<version>.tgz`. `pack.ts` renames it, so the Release's assets keep their names: `shipfr-<version>.tgz` and `shipfr-<version>.tgz.sha256`.
- **One tarball for both channels.** The publish job publishes that very tarball, not a fresh pack, so the GitHub checksum matches the bytes on npm.
- **Pinned versions:** `npm install -g @oneneural/shipfr@<version>`, or the Release's tarball checked with `shasum -a 256 -c`. The docs show both.
- **Moving from a tarball install.** The old install's package is `shipfr` and the new one `@oneneural/shipfr`, and both own the `shipfr` command, so npm refuses the second until `npm uninstall -g shipfr`. The install page and the CHANGELOG say so, and the smoke test covers it on a prefix holding the old package (SHIP-364.8).
- **The placeholders** 0.0.1 and 0.0.2 are deprecated after the beta publishes (`npm deprecate`, which npm gates behind interactive 2FA: the founder does it).

### The version form and the Release (SHIP-198; call 6)

- **The beta's version** is `0.<next minor>.0-beta.<n>`, the first `0.13.0-beta.1`. It says beta, sorts after `0.12.0-pre.<n>` and pins exactly.
- **It is published under `latest`.**
- **Its GitHub Release is marked latest, not pre-release,** so `/releases/latest` finds it. The Release workflow drops `--prerelease` for a `-beta.<n>` version and keeps it for `-pre.<n>`.
- **What changes:** `release-tag.ts` already accepts any semver version that the tag names exactly; its test gains a `-beta.<n>` case, and the versions section of `docs/releasing.md` gives the form.

### The publishing method (SHIP-198; call 2)

- **Trusted publishing with a staged publish.** The Release workflow gains a `publish` job after the `release` job, on `ubuntu-latest`, with `permissions: id-token: write`.
  It checks `npm --version` is 11.15.0 or later (installing a pinned npm if not) and runs `npm stage publish shipfr-<version>.tgz --tag latest --access public`.
- **The founder approves** each staged version on npmjs.com with 2FA (or `npm stage approve`). A version not approved never reaches `latest`.
- **No token is stored anywhere,** and the method is unaffected by npm's January 2027 change. Provenance comes once the repo is public.
- **The first OIDC publish happens after the repo is public,** since npm's docs don't say a private repository works.
- **What the founder does,** on publication day, on npmjs.com with 2FA: add the trusted publisher for `@oneneural/shipfr` (GitHub Actions, org `oneneural`, repo `shipfr`, workflow `release.yml`) right before the tag, since an unused setting expires in 2 days; then set "Require two-factor authentication and disallow tokens"; approve the staged version; deprecate the placeholders.

### The channels (SHIP-198; call 3)

- **npm and GitHub Releases** are the beta's two channels.
- **Homebrew and Scoop wait.** ShipFR needs Node either way, so both would wrap the same tarball, and each adds a repository, a checksum bump per release and a token, where SHIP-198 asks for few channels until releases are reliable. A later issue records both with this reason, and SHIP-198 keeps them as a later channel.

### When the repo goes public (call 5)

On publication day, after M5 is done, as decision-71 and decision-74 say, in the order SHIP-364.11 writes into `docs/releasing.md`: the license (doc-2), the repo public, `gh workflow enable CI`, the trusted publisher, the tag, the approval, `npm view @oneneural/shipfr dist-tags` showing the beta under `latest`, the placeholders deprecated, the site check. Windows runs before then are paid (call 1).

### The Release and CI workflows (SHIP-321; call 12)

- **`release.yml`:** Typecheck, Lint, Test, the `nodes` output and the `smoke` job come back, and `release` needs `smoke` again. `pnpm build:site` runs before Test, as `pnpm check` builds the site for its browser tests. The smoke matrix gains Windows on both Node versions, and macOS on the toolchain Node once the repo is public. The `publish` job is [above](#the-publishing-method-ship-198-call-2). The header comment no longer says nothing is published to npm.
- **"Both Node versions"** (call 12-A): the tests run on the toolchain Node, since the source runs as TypeScript on Node 26; the smoke test runs on the minimum and the toolchain Node, since the installed package is what runs on 24.16.
- **`ci.yml`:** `pnpm build:site` before Test; the platform suite on `windows-latest` and `macos-latest` as a matrix job; `timeout-minutes` checked against a measured run. It is turned on with `gh workflow enable CI` on publication day (decision-25).
- **The Info-ZIP test** runs, not skips, on Ubuntu, and the first Release run's log is checked for it by name as passed. On Windows it skips with its reason.
- **`docs/releasing.md`** drops the local-only checks of decision-61 and gains publishing, approving and checking from npm.

### Formats at a glance

| Format | Change | Built by |
| --- | --- | --- |
| Project files | None. Paths keep `/`; names Windows can't hold are refused when made | SHIP-364.3 |
| The registry (`config.json`) | On Windows, machine paths are native and compared case-insensitively. `schema_version` stays 1 | SHIP-364.3 |
| The data folder on Windows | Its ACL is the user, SYSTEM and Administrators only | SHIP-364.6 |
| The npm manifest | `@oneneural/shipfr`, public, `publishConfig.access`, `repository.url` exact | SHIP-364.10 |
| The version | `0.13.0-beta.<n>` for the beta | SHIP-364.10 |
| The Release's assets | Unchanged names: `shipfr-<version>.tgz` and `.sha256` | SHIP-364.10 |
| `.gitattributes` | `* text=auto eol=lf`, fixtures `-text` | SHIP-364.2 |
| Workflows | `platforms.yml` new; `release.yml` and `ci.yml` checks back on, with Windows and a publish job | SHIP-364.2, SHIP-364.9, SHIP-364.10 |
| Error codes | None new. A held file is `io.failure`; a reserved port has its own message under the existing code | SHIP-364.4, SHIP-364.5 |

## Amendment to ADR 0002: npm, the beta's version and the Release

The package goes to npm as `@oneneural/shipfr` under `latest`, through trusted publishing with a staged publish ([the npm package](#the-npm-package-ship-198-decision-71), [the publishing method](#the-publishing-method-ship-198-call-2)). The staged manifest drops `private: true`. The beta's version is `0.13.0-beta.<n>`, and its Release is marked latest, not pre-release ([the version form](#the-version-form-and-the-release-ship-198-call-6)). The bundle, the notices and the allowlist are unchanged.

## Amendment to ADR 0003: the service on Windows

The service's spawn sets `windowsHide`, and a port Windows reserves is reported with its own message and hint ([the table](#what-windows-support-means-ship-197-calls-4-7-to-11)). "macOS and Linux only; Windows is untested" holds until the claim is made ([the support claim](#the-support-claim-ship-197)).

## Amendment to ADR 0006: recursive watching on Windows

Folder mounts are watched recursively on Windows too, as on macOS ([watching on Windows](#watching-on-windows-ship-197-call-10)). Amended 2026-12-10 by SHIP-364.5: on Windows every watcher of a project is a route of one recursive watcher on its root, so nothing below the root holds a handle.

## Amendment to ADR 0010: paths keep `/`, and Windows' names are refused

Project paths keep the path rules on every system. Making a file or folder whose name Windows can't hold is refused everywhere ([names Windows refuses](#names-windows-refuses-ship-197)).

## Amendment to ADR 0016: machine paths on Windows

The home, checkouts and registered paths on Windows are native and compared case-insensitively with the drive letter upper-cased ([machine paths](#machine-paths-on-windows-ship-197-call-7)). The default home stays `%USERPROFILE%\ShipFR`.

## Amendment to ADR 0032: Windows' names are refused when a file is made

A backup refuses a `.git` segment in any form a volume may read (Windows' trailing dots or spaces, a short name such as `GIT~1`), control characters, names that collide under case folding and over-long names; it doesn't refuse Windows' device names. This record adds the full Windows set (reserved device names, trailing dots and spaces, `<>:"|?*`) when a file or folder is made, on every system, so a project restores on Windows ([names Windows refuses](#names-windows-refuses-ship-197)).

## Amendment to ADR 0033: the owner check and the data folder on Windows

Call 2-A's "Windows serves as today until slice 5" ends: Windows gets the owner check, failing closed within 2 s, or, if the spike fails, stays `unavailable` and is claimed for single-user machines only ([the owner check on Windows](#the-owner-check-on-windows-ship-61-call-4)). The data folder's ACL is set at creation and checked by `doctor` ([the ACL](#the-data-folders-acl-ship-197-call-9)).

## Calls

The plan's calls 1, 2, 3, 5 and 6 are the founder's, answered in decision-77; the others the coordinator's, as the plan recommends (decision-34).

| # | Call | Who | Chosen |
| --- | --- | --- | --- |
| 1 | How Windows and macOS are tested while the repo is private | Founder | A: Windows on `windows-latest` by manual dispatch only, within a cap the founder names; macOS on the founder's Mac when asked. B added a macOS runner at ten times the minutes; C waited for a public repo, so the beta would wait |
| 2 | How npm releases are published | Founder | A: trusted publishing from `release.yml` with a staged publish the founder approves with 2FA. B published directly with no approval; C published by hand with no provenance; D, a token in secrets, loses publishing from January 2027 |
| 3 | Homebrew and Scoop | Founder | A: not for the beta; npm and GitHub Releases only, both kept as a later channel. B, a tap now, and C, both now, add repositories and release steps before the beta |
| 4 | The owner check on Windows | Coordinator | A: `netstat -ano` and `tasklist` by PID and user, failing closed within 2 s, if the spike refuses a second user; else B. B kept it unavailable and claimed single-user Windows; C, `Get-NetTCPConnection`, is slower and needs admin to name the user |
| 5 | When the repo goes public | Founder | A: on publication day, after M5 is done. B, as soon as the license is decided, makes runs free sooner but moves publication day |
| 6 | The beta's version form and Release | Founder | A: `0.13.0-beta.1` under `latest`, the Release marked latest, not pre-release. B, `0.13.0`, reads as stable; C, `-pre.<n>`, marks nothing as the beta |
| 7 | Machine paths on Windows | Coordinator | A: native, compared case-insensitively with the drive letter upper-cased; project files keep `/`. B, forward slashes, differs from what Windows shows |
| 8 | A held file on Windows | Coordinator | A: retry EPERM, EACCES and EBUSY on win32 up to a bound, then `io.failure` with a hint. B added `store.file_busy`; C, no retry, fails at random while a scanner looks |
| 9 | The data folder's privacy on Windows | Coordinator | A: `icacls` at creation, checked by `doctor`. B relied on `%LOCALAPPDATA%`'s default and warned elsewhere |
| 10 | Watching on Windows | Coordinator | A: recursive, one watcher per mount, excluded paths dropped. B kept a handle on every folder |
| 11 | The MCP entry on Windows | Coordinator | A: shared files keep `shipfr mcp start`; the user's local entry is `cmd /c shipfr mcp start`; `mcp doctor` names a project entry that can't start. B broke `.mcp.json` for teammates; C, absolute paths, broke on a Node upgrade |
| 12 | SHIP-321's "both Node versions" | Coordinator | A: the tests on the toolchain Node, the smoke test on the minimum and the toolchain Node. B ran the tests on 24.16 too, against built output, a large change for little |

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Claim Windows only after the platform suite passes on a real Windows machine** | Paid runner minutes while private; the claim waits | **Chosen** |
| Claim Windows from code review and Linux tests | No minutes, but locking, renames and watching differ on Windows in ways only a run shows | Rejected |
| Windows through WSL only | No Windows code paths, but most Windows users run Node natively | Rejected; WSL counts as Linux |
| A self-hosted Windows runner, or another account's minutes | Free, but sidesteps the spending limit the founder set | Rejected (this record's choice) |
| Keep `shipfr` unscoped on npm | The name isn't ShipFR's to take; `@oneneural/shipfr` is held by the placeholder (decision-71) | Rejected |
| Publish a fresh pack in the publish job | Simpler, but npm's bytes could differ from the Release's checksum | Rejected |

## Consequences

- One install line, `npm install -g @oneneural/shipfr`, on macOS, Linux and Windows once the claim is made; an exact version can be pinned from npm or checked from the Release.
- A Windows behaviour in this record is a design until the first runner run; SHIP-364.2 to SHIP-364.6 record what it showed in dated sections here.
- Nothing runs on the runner until the founder raises the spending limit, so the slice's Windows subtasks build and test what they can on Linux, then wait.
- A write on Windows can take up to the held-file bound longer, and a new connection to the service one or two process starts longer.
- A project made on macOS or Linux can't contain a name Windows can't hold, so making such a file is refused there too.
- Each release waits for the founder's approval on npmjs.com; switching to a direct publish later is one step.
- The tarball install's users run `npm uninstall -g shipfr` once before installing `@oneneural/shipfr`.
- No project file, `--json` envelope or HTTP API version changes.

## 2026-12-10: Paths, as built (SHIP-364.3)

SHIP-364.3 builds [machine paths](#machine-paths-on-windows-ship-197-call-7), [long paths](#long-paths-ship-197) and [the names Windows refuses](#names-windows-refuses-ship-197), against the first runner run (SHIP-364.2, run 48547912820). The decisions stand; these are the details the code settled:

- **The path port rides on the content reader.** `MachinePaths` (`resolve`, `same`, `inside`) is an optional member of core's `ContentReader`, which every project lookup already gets; the store's `createMachinePaths(platform)` implements it with Node's `win32` and `posix` path modules, and `apps/shipfr` passes `bin.ts`'s platform to the content store. Without it (core's tests) paths compare as text, as before. `resolveProject` uses it for the nearest registered folder, a checkout, a worktree's copy and an unavailable project named by its path, so `c:\dev\atlas` names the project registered at `C:\dev\atlas`.
- **The native realpath everywhere a machine path is made.** Folders already reached core through `fs/promises`' `realpath`, the native one: on Windows it upper-cases the drive letter, expands 8.3 names and resolves junctions and `subst` drives, so the registry holds one form. The documents reader and the watcher used the JavaScript `realpathSync` for a mount and the native one for its documents; on the runner (8.3 `RUNNER~1` temporary paths) every document was then outside its mount. The documents reader now uses the native one throughout, and so does the watcher where it keys a file mount's folder beside `scanMount`'s; the watcher's check that a folder is the one at its place in the root's tree (SHIP-364.5) keeps the JavaScript one on both sides. The CLI shows the home as `~` from its native real path too (`~\dev\atlas` on Windows).
- **Git's short working folder is the path's root,** not the data folder: `C:\` or `/`, which always exists and needs no port, with `git -C <folder> -c core.longpaths=true`. `core.longpaths` serves the files inside the folder; it can't serve the folder itself.
- **A folder too long for Git is refused before Git runs (the fallback above, taken without waiting for a run).** Git applies `-C` while it reads its options, before any configuration, `-c` included, and Git for Windows reads `core.longpaths` from configuration, so it can't enter a folder of MAX_PATH less 12 characters or more. On win32 a Git call in a folder whose path passes 247 characters is refused before it starts, naming the path and its length: the folder reads as `unavailable` (the registry records no repository, `home` shows Git as unavailable, `git link` refuses with `git_link.no_checkout`), never a half-done write. Every file call works as before.
- **Git's words are read in English, and a missing folder is found before Git runs.** Git runs with `LC_ALL=C` (gettext then ignores `LANGUAGE`), so `not a git repository` reads the same under any language; the reader checks the folder is there first, so a missing project folder is `none`, not `unavailable`, whatever Git would have said.
- **Only what ShipFR makes is refused.** The check covers the new file's name and each folder the write makes for it (a new port read, `folderExists`); a folder already there, such as a mount named `Notes: inbox` made on Linux before this rule, is used as it is. The device names include `CONIN$`, `CONOUT$` and `COM`/`LPT` with a superscript `¹`, `²` or `³`.
- **The refusal** is `invalid_input` with reason `windows_name`, its message naming the segment and the rule, for `doc create`, `doc rename` (the new path) and `project create`'s folder. Reading and listing files already there is unchanged.
- **Proven on Linux; on Windows by the next combined run:** `apps/shipfr/test/windows-paths.test.ts` (one project from `C:\`, `c:\`, a `subst` drive and a junction, skipped elsewhere with its reason; an issue path past 260 characters in a folder too long for Git, which on Windows records no repository), with the unit tests of the port, the Git refusal by injected platform and the names in the platform suite.
- **Left to a follow-up:** the table's tests of a watch event and a Git link on a long path, a UNC path and a case-only rename ([written by SHIP-364.13](#2026-12-11-the-path-tests-ship-3643-left-as-built-ship-36413)).

## 2026-12-11: The data folder's access list, as built (SHIP-364.6)

SHIP-364.6 builds [the data folder's ACL](#the-data-folders-acl-ship-197-call-9). The decision stands; these are the details the code settled:

- **Every account by SID.** `icacls` prints account names in the system's language (`VORDEFINIERT\Administratoren`), so nothing reads its display. The user's SID comes from `whoami /user /fo csv /nh`, once per process. The ACL is set with `icacls <folder> /inheritance:r /grant:r *<user SID>:(OI)(CI)F *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F`. It is read back as SDDL with `icacls <folder> /save <file>`, the file in a private temporary folder outside the data folder.
- **Aliases relative to the domain.** SDDL writes some accounts by alias, not SID. `LA`, for example, is the built-in Administrator, `<domain>-500`, and a CI runner's user. These aliases (`LA`, `LG`, `DA`, `DU` and the rest) are read relative to the user's own SID's domain, so the built-in Administrator's folder is its own (run 48684701281 read every folder as open to `LA`).
- **What counts as private:** every allow entry, inherited or not, names the user, SYSTEM or Administrators. An inherit-only CREATOR OWNER entry lets no one else in, and deny entries take nothing away. A `%LOCALAPPDATA%` folder is private this way by inheritance, so `doctor` passes it whether or not ShipFR made it.
- **One place makes the folder.** `makeDataFolder` (and its synchronous twin for the SQLite stores) replaces the stores' `mkdir` of the data folder, and sets the ACL only when that call created the folder. If `icacls` fails, the new, empty folder is removed and the write fails with `io.failure`, so the next write tries again rather than writing into a folder others may read. A test fails on a `mkdir` of the data folder anywhere else in the store.
- **The tools run from the user's temporary folder.** Windows looks for a bare program name in the working folder first, where a project could hold an `icacls.exe`, so `icacls` and `whoami` start in `%TEMP%`, which no other user can write to.
- **`doctor`'s `data/folder`** on Windows fails a folder others can reach, with `problem: "acl"`, the other SIDs in `details.others`, and the `icacls` command as the fix. The fix also names those SIDs in `/remove:g`: `/inheritance:r` drops only inherited entries and `/grant:r` replaces only the three's own, so an explicit entry for Users outlived the first form of the fix (run 48689338509). It skips one whose access list it can't read, with the reason. A private folder is ok, with `details.acl: "private"` in place of a mode. It used to say "yours alone" from the missing UID. The link and not-a-folder fixes no longer say `chmod` there.
- **Files inside are private by the folder.** ShipFR doesn't set or repair a file's ACL: a file inherits the folder's. The tests that loosen a mode and expect ShipFR to set it back (browser-key, holder tokens, the runtime store, the service folder) skip on Windows with that reason. The tests that check 0600 and 0700 check the access list there instead (`test/private.ts`).
- **`browser.key` without `O_NOFOLLOW`.** Windows has neither `O_NOFOLLOW` nor `O_NONBLOCK`, so the key's path is looked at with `lstat` first: a link or anything but a regular file is `not_a_file`. The file then opened must be the one looked at (device and inode), or it is `not_a_file` too.
- **Proven on Linux; on Windows by the next run:** `apps/shipfr/test/data-folder-acl.test.ts` (a new data folder is private inside a folder Users can read, and `doctor` says ok; a folder made by hand there fails with the fix, which works) and `packages/store/test/windows-acl.test.ts` (the SDDL, `whoami` and `icacls` handling with fake tools), both in the platform suite's new "private files" row.

## 2026-12-11: The owner check on Windows, as built (SHIP-364.6)

Call 4 is 4-A: SHIP-364.6 builds [the owner check on Windows](#the-owner-check-on-windows-ship-61-call-4). The spike (runs 48664815929 and 48670816267, `packages/service/test/owner-windows.test.ts` in its first form) made a second local user with `New-LocalUser`, started Windows PowerShell as them with `Start-Process -Credential`, and looked up both ends of their connection as the check does: the second user's process was refused in 93 ms and the owner's let in in 149 ms (`netstat` 27 ms with about 60 rows, `tasklist` 66 to 121 ms). The details the code settled:

- **netstat by address, tasklist by PID and account.** `netstat -ano -p TCP`, or `TCPv6` for an IPv6 peer, gives the peer's PID from the row whose local end is the peer's and whose remote end is the service's (a mapped `[::ffff:a.b.c.d]` form too). Only addresses, ports and the PID are read, since the state column is in the system's language, and a PID of 0 (a closed connection) is skipped. `tasklist /fi "PID eq <pid>" /fi "USERNAME eq <domain>\<user>" /fo csv /nh` lists that process only if the owner runs it: a CSV row with the PID is the owner, anything else (an `INFO:` line, in any language) another user.
- **One 2 s limit for both,** and every failure refuses with its cause in the log: no row, a tool missing, failing or too slow, a connection with no address.
- **The tools run from the user's temporary folder,** as `icacls` does, so no `netstat.exe` in the working folder runs.
- **The owner's account** is the service's own, asked for once as it starts (`windowsAccount`): the domain, or the computer's name for a local account, from `whoami`, and the user's name from the OS, since `whoami` prints in the console's code page. That is the `<domain>\<user>` form `tasklist` matched in the spike. It needs no environment variable, so a service started from a client that passes few (an MCP client, a test) checks too. If `whoami` fails the service has no owner check, as before. With it, `service status` says `Owner check  enforced` and a page on loopback is `local`, so the web app's browser writes work on Windows too.
- **A process the owner runs as administrator** may not show its user to a `tasklist` the service runs without elevation. Such a connection is refused, not let in; this is untested.
- **The cost:** two process starts per new connection, 100 to 150 ms on the runner. A browser keeps its connections alive, and the answer is kept with the socket.
- **Starting the second user's process took 20 s** in the spike: the launcher's `Start-Process -Credential` returned after about 20 s, well under its 25 s limit, while the second user's process was already connected. The likeliest cause is a new account's first logon; the test now waits for the second user's answers, not the launcher, and records both times.
- **The second user's command line is short.** `Start-Process -Credential` goes through `CreateProcessWithLogonW`, whose command line may be at most 1,024 characters; the test's script, about 1,000 with the token, failed there ("The parameter is incorrect", run 48684701281). The second user's process is given a short bootstrap that reads the script from the test's report port.
- **Both spike runs hung after their last step,** until the workflow's timeout. The second user's process (PID 1416) was never shown gone. The test now keeps every process it starts in a ledger, has the second user's process exit by itself once it has reported, then names in its report and kills by PID whatever is left of the ledger and everything the second user runs, before removing the user. It writes what still holds its worker when the file ends, and a worker still alive a minute later ends itself, so a hang fails within minutes. The harness's end-of-run listing of services (`test/services.ts`) runs Windows PowerShell without the workflow's PowerShell 7 module path, which 5.1 can't load its CIM cmdlets from, and within 60 s.
- **Proven on Linux; on Windows by the next run:** `packages/service/test/owner.test.ts` (the `netstat` and `tasklist` parsing and every way the check fails closed, with fake tools) and `packages/service/test/owner-windows.test.ts` (a second user's requests are refused, token or not, `403` with reason `owner`, and the owner's answered, with `local: true`), added to the platform suite's owner check row. `apps/shipfr/test/service-network.test.ts`'s loopback write, which failed on Windows for want of an owner check, should now pass unchanged.

## 2026-12-11: `doctor` on Windows, as built (SHIP-364.14)

`apps/shipfr/test/doctor.test.ts` first ran on Windows in runs 48689338509 and 48695046011, with 15 failures. The details the code settled:

- **A project path joins with the system's separator.** `MachinePaths` gains `join(folder, ...parts)`: `win32.join` on Windows, so a project path's `/` comes out as `\`, `posix.join` elsewhere. An upgrade's backup was named `<data>\backups/ATL-<stamp>-pre-upgrade.zip`, refused as outside `backups/` ("This is a bug in ShipFR"), which also failed `backup create`; its name and the "directly in `backups/`" check use the port now. So do: `--output` inside `.shipfr` for `backup create`, `export archive` and `export site` (a `/`-joined `.shipfr` never matched a Windows path, so the refusal never fired), `export site`'s default folder, a binding's `path_base` (`<root>/<path_base>` never held a Windows folder, and `project bind --path-base` refused every one), and `doctor`'s paths (`data/stores`' `details.file`, `project/state`'s folders, the descriptor and link messages, the service's stale files). Messages elsewhere (`placement.ts`, `relocate-project.ts`, `import-apply.ts`) keep a `/`-joined path: Windows reads `/` in a path, and nothing compares them.
- **Fixes are PowerShell on Windows.** `HealthPorts.shell` is `powershell` on win32 and `sh` elsewhere; core's `shellWord` makes a path one word of it. In PowerShell a usual Windows path stays bare (cmd takes it bare too), one with a space or a sign PowerShell reads is double-quoted (cmd reads that too), and one with `$` or a backtick is single-quoted, which only PowerShell reads. The `icacls` fix quotes its folder the same way.
- **Each fix on Windows:** `project unregister`, `project detach`, `git -C … switch` and the fork's folder take `shellWord`; `project/state`'s folder that can't be listed is `icacls <folder> /reset` in place of `chmod u+rwx` (it drops the folder's own entries, a deny among them, for those it inherits); `install/path`'s example is `$env:Path = "$(npm prefix -g);$env:Path"` in the PowerShell profile, since npm puts `shipfr.cmd` in its prefix; `install/mcp` with no entry names Claude Code's local `cmd /c` command (call 11-A) or Codex's setup, as `mcp setup claude-code --write` alone leaves Claude Code without an entry that starts there. The `chmod` and `chown` fixes need a file owner, which Windows doesn't give, so they never show.
- **`install/path` looks as `cmd /c` does.** On Windows `findShipfr` tries each PATHEXT extension (cmd's own default when unset) and never the extensionless sh shim npm writes beside `shipfr.cmd`, which cmd can't run; a `.cmd` shim is this ShipFR when a quoted path in it, from its folder (`%~dp0`, `%dp0%`) or absolute, is this entry.
- **Each fix runs as printed.** `doctor.test.ts` pastes each fix it plants into Windows PowerShell on Windows (`powershell.exe -NoProfile -Command`, with a `shipfr.cmd` running the built binary, Git, `icacls`, and fake `claude.cmd` and `npm.cmd` that keep what they are given) and into sh elsewhere, then expects the finding gone. On Windows a folder is made unlistable with an access entry denying Everyone its listing, as `chmod 000` does elsewhere, and the crash tests read a kill through `crash-point.ts`.
- **Skipped on Windows, each with its reason:** a credential's mode (Windows gives no file owner; credentials are private by the data folder's access list, which `data/folder` checks), a data folder you can't write (the read-only attribute takes no write away), and one check that can't read (every account may traverse a folder it can't list, so no access list makes resolving a binding throw; the guard is the same code everywhere).
- **Left:** a credential file's own access list isn't checked (a file inherits the folder's, and ShipFR sets none).
- **Proven on Linux; on Windows by the next run:** `apps/shipfr/test/doctor.test.ts` and `packages/store/test/find-shipfr.test.ts`, in the platform suite's new "doctor" row, with core's `backup.test.ts`, `health-fixes.test.ts` and `shell-words.test.ts` and the store's `machine-paths.test.ts` on Windows paths everywhere.

## 2026-12-11: The smoke test on Windows, as built (SHIP-364.8)

SHIP-364.8 runs [the smoke test](#what-windows-support-means-ship-197-calls-4-7-to-11) on Windows. The decision stands; these are the details the code settled:

- **More than node.exe is blocked.** Run as an administrator with Windows Firewall on, `smoke.ts` adds outbound block rules (`netsh advfirewall firewall add rule dir=out action=block program=<exe>`, one rule name per run) for every program the run starts that could reach out: the node.exe running it (npm, the shim's node, the service, MCP, `journey.ts` and `first-run.ts` all run that file), Chrome, and Git for Windows' `git.exe`, HTTP helpers and `ssh.exe`. It runs itself again inside them and removes them whatever happened. Loopback is exempt, so the service, MCP and Chrome still reach 127.0.0.1.
- **The proof:** a connection to 192.0.2.1:80 fails at once with `EACCES` (the block's `WSAEACCES`), and a DNS query Node sends itself to 1.1.1.1:53 gets no answer.
- **Names are the gap, and the last line says so.** Windows resolves names in its DNS Client service, not in the program, so a per-program rule doesn't stop `dns.lookup`; blocking that service would cut the runner's own connection to GitHub. A name resolved that way still can't be connected to. The last line reads `outbound network denied (windows-firewall: …; name lookups by Windows' DNS Client service not blocked)`.
- **It never turns the firewall on.** Not elevated, no `netsh` or the firewall off, it says `outbound network NOT denied` with the reason, as Linux does without user namespaces. `platforms.yml` turns the runner's firewall on and fails unless the last line says denied.
- **The `.cmd` shim is checked on its own.** npm installs `<prefix>\shipfr.cmd` and `<prefix>\node_modules`. A `.cmd` needs a shell, cmd.exe parses its arguments again, and killing that cmd.exe leaves its node running, so the smoke test runs the node and JS file the shim names (`scripts/installed.ts`), and checks `shipfr.cmd --version` and a quoted argument through `cmd.exe /d /s /c`.
- **Windows' forms of the POSIX checks.** A file the smoke test checks for 0600 or 0700 is checked for an ACL that lets in only its owner, SYSTEM and Administrators (`icacls /save`, by SID). The closed pipe is a stdout pipe the script closes before shipfr writes. Runs get the variables Windows needs (`SystemRoot`, `PATHEXT`, `TEMP` and the rest) and `USERPROFILE` set to the temporary home. Without `SHIPFR_SMOKE_PORT` the service takes the first port from 4390 that Windows doesn't exclude.
- **The index can't be deleted while the service runs.** Windows deletes no file a process holds open, and the service keeps `index.sqlite` open between searches, so there a person stops the service before deleting it ([ADR 0011](0011-search-through-a-rebuildable-index.md) says deleting it loses nothing). ShipFR's own rebuild needs no delete: it empties the file it holds in place, and replaces a newer or damaged file only after closing its own handle (`packages/store/test/index-store.test.ts`). The journey helper stops the service before its delete on Windows (run 48703213776 failed there with `EPERM`).
- **A lock being released is held, not a failure.** Run 48707863094's no-Git journey failed when agent-e's `issue_next` got `io.failure`: creating the project lock gave `EPERM` because agent-d's write was deleting it, and Windows keeps a file being deleted until its last handle closes. On Windows `EPERM`, `EACCES` or `EBUSY` from creating a lock file now means the lock is in flux: a project, registry or agents lock waits for it within its own deadline, then gives `store.locked` with its path; the service lock tries again for up to the held-file bound (about 1 s), then counts as held (`packages/store/test/locks.test.ts`, `service-files.test.ts`). The rest stays: those errors are `io.failure` off Windows, and claims live in `runtime.sqlite`, with no lock file of their own.
- **A command to paste names a Windows path whole.** Run 48709279317's first run stopped at `import markdown TODO.md --init`. The source's title was its whole path (core cut it at `/`), and the next step's hint was `shipfr import markdown '~\code\atlas\TODO.md' …`, which PowerShell passes on with the `~` unexpanded. The CLI's `commandPath` now gives a Windows path whole, as one word of PowerShell (as core's `shellWord` writes doctor's fixes), and `~/…` elsewhere only when it needs no quotes. It is used by the import hints and `export bundle`'s `import check`. Core's own hints (`backup trust`, the home, an archive) single-quote whole paths, which PowerShell takes as they are, so they stay.
- **Where it runs.** `platforms.yml` with `suite: smoke` packs the tarball on Ubuntu, as the Release workflow does, and smoke-tests it on `windows-latest` on the toolchain Node and the minimum.
- **Left for SHIP-364.10:** the check of the move from a `shipfr` tarball install to `@oneneural/shipfr` ([moving from a tarball install](#the-npm-package-ship-198-decision-71)) needs the new name, which 364.10 gives the package.

## 2026-12-11: The Release and CI workflows, as built (SHIP-364.9)

SHIP-364.9 builds [the Release and CI workflows](#the-release-and-ci-workflows-ship-321-call-12). decision-82 (2-A) changes when CI runs: by hand only until the repo is public. The rest stands; these are the details the files settled:

- **One Linux job checks and packs.** Release's `pack` job runs `pnpm check`'s steps in its order (build, web app, site, typecheck, lint, every test), then packs, so it installs and builds once.
- **One smoke job, called twice.** The smoke test is a reusable workflow, `.github/workflows/smoke.yml`, given the runner and the minimum Node. Release calls it on `ubuntu-latest` and `windows-latest`; Platforms' `suite=smoke` calls it on Windows. On each runner one job runs the toolchain Node, then the minimum, as SHIP-364.8's Windows job did, so it installs once (playwright-core for `first-run.ts`, on the toolchain Node, since the workspace's `engines` refuse 24.16). The last line must name that runner's sandbox, `unshare` or `windows-firewall`. macOS joins the matrix once the repo is public; until then a Mac smokes a release before its tag.
- **The Info-ZIP test is read from the report.** Release installs `zip` if the runner lacks it, runs the tests with `SHIPFR_TEST_REPORT`, and a step reads that test's status from `vitest.json` and fails unless it is `passed`, so the log names it.
- **CI by hand, picking platforms.** `ci.yml` has `workflow_dispatch` alone, with `linux` (on by default), `windows` and `macos` booleans. Each job's `if` is true for any other event, so publication day only uncomments its `pull_request` and `push` triggers; `gh workflow enable CI` comes first, since a disabled workflow can't be dispatched either.
- **Two jobs, not a matrix, for the platform suite.** A dispatch may pick Windows or macOS alone, and a job's `if` can't read its matrix value, so `windows` and `macos` are two jobs sharing their steps by a YAML anchor. Windows runs the tests in PowerShell, its default shell there, macOS in bash.
- **The cost while private** (GitHub's prices of 2026-12-11): a Release run about $0.25 (about 30 Linux minutes and 9 Windows minutes); CI about $0.12 for Linux, $0.30 more for Windows and $1.55 more for macOS.
- **Then the tests in shards, one definition for CI and Release.** CI run 48722279417 stopped at its 30-min test bound with 263 of about 553 files done and none failed: on GitHub's 2-core runner the suite takes over an hour.
  The Linux checks moved to a reusable workflow, `.github/workflows/check.yml`, which both CI and Release call, so a CI dispatch on a branch runs what its tag will.
  Its jobs: `checks` (build, web app, site, typecheck, lint), `test` (a matrix of shards, `pnpm test --shard=<i>/<n>`), `report` (the Info-ZIP test's status read from every shard's `vitest.json`) and `pack`.
  Release checks the tag in a job of its own first.
- **5 shards, not 3.** CI run 48729724917 on 3 shards failed only by time: shard 3 hit its 30-min bound, shard 1 took 29.7 min and shard 2 17.7, so the suite is about 80 Linux minutes and Vitest's split (by a hash of the paths, even by count) is uneven in time.
  With 5, each test step is bounded at 40 min and its job at 50. Each job pays its own install and build, so `check.yml` is about 95 Linux minutes (about $0.55), a CI run on Linux about 105 with the Ubuntu smoke test (about $0.63), and a release about $0.70 with the Windows smoke test.

## 2026-12-11: The npm package and the publish job, as built (SHIP-364.10)

SHIP-364.10 builds [the npm package](#the-npm-package-ship-198-decision-71), [the version form](#the-version-form-and-the-release-ship-198-call-6) and [the publishing method](#the-publishing-method-ship-198-call-2). The decision stands; these are the details the code settled:

- **The manifest in one place.** `apps/shipfr/scripts/npm-package.ts` holds the name, the repository URL and the staged manifest; `pack.ts` writes it and fails if `apps/shipfr/package.json`'s `repository.url` isn't exactly the one trusted publishing checks. The source's `repository.directory` is kept.
- **The release's kind comes from `release-tag.ts`.** The tag job writes `kind=prerelease` or `kind=latest` to its outputs, and the release job passes `--prerelease` or `--latest`. `-beta.<n>` and a version without a pre-release part are latest; `-pre.<n>` and any other form stay pre-releases.
- **The publish job is off until switched on.** It runs only when the repository variable `NPM_PUBLISH` is `true`. Unset, a tag makes its GitHub Release and skips the job, so no tag before publication day tries an OIDC publish the private repo can't make. A variable rather than the `-beta` form: a `-beta` tag before the repo is public would otherwise fail. Setting it is a publication-day step, after the trusted publisher ([releasing](https://github.com/oneneural/shipfr/blob/v0.13.0-beta.1/docs/releasing.md#switch-it-on)).
- **The Release's bytes, checked.** The job downloads `shipfr-<version>.tgz` and its `.sha256` from the GitHub Release itself and checks them before `npm stage publish`, rather than taking the workflow's artifact, so what npm gets is what the Release holds.
- **npm.** The job runs on the toolchain Node, checks `npm --version` against 11.15.0 and installs npm 11.20.0 if it is older.
- **The trusted publisher** is added allowed to stage a publish (npm's `--allow-stage-publish`); npm recommends leaving plain publish off for it.
- **The move, offline.** The smoke test makes the old `shipfr` package from the installed one (the same files, the name `shipfr` and `private: true`, as every pre-release tarball had), packs it with npm and checks the move on a prefix of its own: the old one installs and registers a project, `@oneneural/shipfr` beside it is `EEXIST`, and after `npm uninstall -g shipfr` the new one installs and lists that project. npm's bin-links refuses the same way for Windows' `.cmd` and `.ps1` shims.
- **No EPRIVATE check.** The smoke test's check that npm refuses to publish the package becomes `npm publish --dry-run --tag latest --access public` passing on it, offline.

## 2026-12-11: Publication day, as built (SHIP-364.11)

SHIP-364.11 writes [the publication-day order](#when-the-repo-goes-public-call-5) into [`docs/releasing.md`](https://github.com/oneneural/shipfr/blob/v0.13.0-beta.1/docs/releasing.md#publication-day) and prepares [the support claim](#the-support-claim-ship-197) in a pull request of its own, merged only on that day. The decision stands; these are the details the docs settled:

- **What proves Windows so far.** The whole platform suite passed on the runner in run 48713376489 (1,044 tests in 57 files: 1,021 passed, 23 skipped, each with its reason), the smoke test on both Node versions in run 48712129460 (350 checks, the network denied by Windows Firewall rules), and v0.12.0-pre.2's Release run 48734551773 smoke-tested its tarball on Windows again. The table's four tests SHIP-364.13 holds are still to come.
- **The full suite on Windows runs on publication day, before the claim.** It hasn't run there yet: SHIP-364.2 estimated it at 70 to 160 Windows minutes, more than the slice's Actions budget (decision-80) has left while the repo is private, and free once it is public. The site deploys every merge to `main`, so the claim's pull request merges only after that run passes: until then every page keeps "Windows hasn't been tested yet", as [the support claim](#the-support-claim-ship-197) says. A failure is filed as an M5 issue and fixed first.
- **macOS, as it is checked.** decision-82 (1-A) checks macOS on the founder's Mac: `pnpm release:pack && pnpm release:smoke` passed there on 0.12.0-pre.1 (348 checks, the network denied by `sandbox-exec`). CI's `macos-latest` platform suite hasn't run while the repo is private; it first runs on publication day, in the first CI run on `main`. So the claim will say what is true on both sides of that day, "every release is installed and run end to end on all three before it is published" (Ubuntu and Windows by the Release workflow, macOS on a Mac before the tag until the Release's smoke matrix gains `macos-latest`), not that each is tested on GitHub's three runners.
- **The order** in `docs/releasing.md`: the license (doc-2), the repo public, CI on push and pull request (decision-82: `gh workflow enable`, then a pull request uncommenting `ci.yml`'s triggers and adding `macos-latest` to the Release's smoke matrix), the first CI run on `main` (Linux, Windows and macOS's platform suite), the full suite on Windows, the support claim merged, the trusted publisher, `NPM_PUBLISH` on with the beta merged, the beta tag, the 2FA approval, `npm view` showing the beta under `latest`, npm's bytes compared with the Release's and installed, tokens disallowed, the placeholders deprecated, the site check. Each step has its command and who acts: "the owner" is the founder, who holds the repository's admin rights and the npm package with 2FA; "a maintainer" is the coordinator. The public docs use those words, since role names and tracker IDs stay out of Markdown outside the ADRs (`private-refs.ts`).
- **The claim's pull request** states it on the install page (with what is untested or unsupported and why, and `shipfr.cmd` when PowerShell's execution policy blocks npm's `.ps1` shim), the web-app page, the README, `apps/shipfr/README.md`, `packages/store/docs/data-folder.md`, this record's table and the CHANGELOG, and points the older records that carry this record's amendment (ADRs 0002, 0003, 0006, 0010, 0016 and 0032) to the claim; ADRs 0004, 0005 and 0025 stay as written.
- **No workflow changes now.** `ci.yml`'s triggers and `release.yml`'s smoke matrix change on publication day, in the pull request its third step names.
- **Left for publication day:** SHIP-364.11's AC-4 (the first CI run on `main` passes its Linux, Windows and macOS jobs) and AC-5 (the beta's Release run stages its own tarball on npm, and after the approval `npm install -g @oneneural/shipfr@<version>` installs bytes matching the Release's SHA-256).

## 2026-12-11: The path tests SHIP-364.3 left, as built (SHIP-364.13)

SHIP-364.13 writes the four tests [paths, as built](#2026-12-10-paths-as-built-ship-3643) left, in the platform suite's paths area (`test/platform.ts`). Each passes on Linux; their Windows result is to be confirmed by publication day's full-suite run ([`docs/releasing.md`](https://github.com/oneneural/shipfr/blob/v0.13.0-beta.1/docs/releasing.md#publication-day), step 5), with no paid run before it.

| Test | What it shows | Where it runs |
| --- | --- | --- |
| A watch event on a long path (`apps/shipfr/test/long-path-watch.test.ts`, project `shipfr-watch`) | An outside edit to an issue whose path passes 260 characters reaches the service's event stream as `issue.edited`, origin `external`, and the service reads its new revision | Every system |
| A Git link on a long path (`windows-paths.test.ts`) | `issue link --checkout` in a project whose folder passes 247 characters: on Windows `git_link.no_checkout`, reason `git_unavailable`, naming the folder and its length, nothing written; elsewhere a branch link with its head, base, remote and paths | Every system, each with its own result |
| A UNC path (`windows-paths.test.ts`) | `project show`, `issue list` and `--project` from `\\localhost\C$\...` reach the project registered at `C:\...`, and `project add` there registers nothing new | Windows; skipped elsewhere with its reason |
| A case-only rename (`windows-paths.test.ts`, `doc-rename-case.test.ts`) | `doc rename docs/Guide.md docs/guide.md`: the file's own name, a referrer's link, an issue's `documents` and `doc list` follow; its failure cases | Where a probe of the temporary folder finds the file system ignores case (Windows, macOS by default); skipped elsewhere with its reason |

- **The case-only rename was refused,** shown on Linux on a casefold tmpfs: the volume found `to`, which is `from` itself, so `conflict.document_exists`, nothing written. It is now renamed in place, through a hidden name, with its own recovery ([ADR 0027](0027-connected-documents.md#2026-12-11-a-case-only-rename-in-place-ship-36413)). On a case-sensitive file system a different `docs/guide.md` is still refused.
- **A risk for the UNC test:** a machine path is what `fs.realpath.native` gives ([machine paths](#machine-paths-on-windows-ship-197-call-7)), and `MachinePaths` compares a UNC path with a drive path as different. If Windows' realpath keeps `\\localhost\C$\...` as a UNC path rather than giving `C:\...`, the project there is the same folder under another machine path, and the test fails on publication day's run. Nothing is changed for it before a run shows it: a failure is filed as an M5 issue and fixed first, as that day's steps say.

## 2026-12-12: A UNC path to the project's own drive, as built (SHIP-388)

The risk [the path tests](#2026-12-11-the-path-tests-ship-3643-left-as-built-ship-36413) named happened: on the runner (runs 48918369516 and 48922080370) `fs.realpath.native` keeps `\\localhost\C$\...` as a UNC path, so `project show` there refused the project registered at `C:\...` with `conflict.project_moved`, as a copy.

- **This machine's share of a drive is the drive, when compared.** `MachinePaths`' win32 rules (`packages/store/src/machine-paths.ts`) read `\\localhost\X$\` and `\\127.0.0.1\X$\` (any case, either separator) as `X:\` before comparing, so `same` and `inside` find the registered project from either spelling.
- **`project add` compares through the port too.** Its registry checks (the project's own entry, an attached checkout, a place another project holds, what the old path holds) compared paths as text, so from the UNC path it found a copy of the project registered at `C:\...` (`project.copy_found`, the next failure, in run 48926810808). They use the port's `same` now, and `project add` there registers nothing new.
- **Only the names that are always this machine.** Another host is never folded to a local drive, this machine's own name included (it can't be known from the path alone), and neither is another share of this one (`\\localhost\share`, `\\localhost\C`).
- **The native form is unchanged.** `resolve` still gives what the path names, and the registry keeps the path realpath gave when the project was added; only comparing folds.
- **Proven on Linux** by the port's unit tests and core's scope and `project add` tests under the Windows rules, **and on Windows** by `windows-paths.test.ts`' UNC test in the pull request's CI.

## 2026-12-12: An export never reads through a link on Windows (SHIP-364.15)

The full suite on Windows (run 48976103596) found that `export archive`'s reader of `.shipfr/` (`createShipfrFilesReader`, `packages/store/src/archive.ts`) followed a link to the file itself: it opened with `O_NOFOLLOW`, which Windows lacks, and waited for an `ELOOP` that never came, so one read could take a file from outside the project.

- **`lstat` before the open, the same on every system.** Each folder on the way and the file are looked at first: a link is `symlink` and is never opened, as `browser.key` does.
- **Checked again after the open.** Each folder and the file must still be what `lstat` saw (device and inode), and the open file the one looked at, so a link swapped in meanwhile is refused; another change is `missing`, which the export reports as changed. Node has no `openat`, so a folder can't be bound to the open itself; a swap around the open alone is still caught by the open file's identity.
- **Proven on Linux** by tests whose open follows links as Windows' does, or swaps the file or a folder for a link just before it, each failing before the fix, **and on Windows** by run 48984440993 (the reader's tests all pass; the zip writer's two failures there are other issues').

## 2026-12-12: Exports, review keys, diagnostics and the project lock, as built (SHIP-364.16)

The full suite's first Windows run (48976103596) failed four tests this group took. Two were the product, two the tests:

- **An export copied into place is flushed through a handle that may write it.** Where the volume has no hard links, `placeAt` (`packages/store/src/archive.ts`) copies the archive and flushes the copy; it opened it read-only, and Windows refuses to flush such a handle (`EPERM`, `fsync`). It opens it `r+` now, writing nothing.
- **A lock's wait is for one holder.** The lock polls and isn't first come, first served, and its 2 s deadline counted the whole wait, so a writer taking the lock again as soon as it let go could keep another out: two agents' checkpoints failed with `store.locked` on Windows' slower disk, though no hold was long (reproduced on Linux with 300 ms holds). The wait now starts again whenever the lock changes hands, up to 10 timeouts in all (`packages/store/src/lock.ts`), so one holder still ends in `store.locked` at 2 s. The lock file's format is unchanged.
- **Trusting a key again needed no change.** No write replaces `<key_id>.key` (it is created with `wx` and only read after), and a second trust passed in that run. The test that failed renamed over the 0400 key itself, which Windows refuses for a read-only file; it makes the key writable first.
- **Diagnostics read while the service holds the database.** The header read is outside SQLite's lock range on Windows (at 1 GiB) and turns any error into "unknown", never a failure. The `EBUSY` came from the test reading the `-shm` file SQLite locks, before diagnostics ran; the test compares a file Windows reports busy by its size.

## 2026-12-12: The data folder's tools come from the system folder (SHIP-364.18)

The full suite on Windows (run 48976103596) found that a command run with a `PATH` lacking `%SystemRoot%\System32` (`git-links.test.ts` sets it to one empty folder, to prove Git isn't needed) failed when it made the data folder: `whoami` and `icacls` were run by bare name, so libuv looked for them only in that `PATH`, found neither (`ENOENT`), and `project add` exited 6 with "whoami didn't give this user's SID".

- **By full path, never from the `PATH`.** `whoami.exe` and `icacls.exe` run from `System32` in `%SystemRoot%` (else `%windir%`, else `C:\Windows`), `packages/store/src/windows-acl.ts`, so a `PATH` can neither hide them nor put another program of the name first. They still start in `%TEMP%`.
- **The process's own guard reads the environment.** `folderGuardFor(os, env)` takes it; `nodeFolderGuard`, every store's default, passes this process's, the one read of `process.env` in the store (a commented lint exception), so no store's caller has to pass it.
- **Not changed here:** the service's owner check (`netstat`, `tasklist`, `whoami`) and `doctor`'s `taskkill` still find their tools through the `PATH`.
- **Proven on Linux** by a test whose stand-in tools live only in a system folder of its own, which fails before the fix with the same `ENOENT`, **and on Windows** by run 48995627390 (`git-links.test.ts`, `data-folder-acl.test.ts` and the store's `windows-acl.test.ts`: 32 tests pass).

## 2026-12-24: Every Windows tool comes from the system folder (SHIP-364.28)

SHIP-364.18 left the service's owner check and `shipfr mcp doctor` finding their tools through the `PATH`. A `PATH` without `System32` left the service with no owner check, and one with another `netstat` or `whoami` first ran that program in its place.

- **One rule, one helper.** `windowsTool(name, env)` (`packages/store/src/windows-acl.ts`) gives a tool's full path in `System32`. The data folder's guard, the owner check (`netstat`, `tasklist`, `whoami`), the doctor (`taskkill`, `cmd`) and `shipfr open` (`rundll32`) all start their tools by it.
- **cmd too.** The doctor starts its server in the project's folder, where Windows looks for a bare name before the `PATH`, so a `cmd.exe` in a project would have run. The entry `mcp setup` gives a client stays `cmd /c shipfr mcp start` (call 11): the client finds that one.
- **Still from the `PATH`:** Git, `$BROWSER` and `shipfr` itself, which are the person's own programs.
- **Tested** with other programs of the tools' names on a `PATH` that lacks the system folder: `packages/service/test/owner.test.ts`, `apps/shipfr/test/mcp-windows.test.ts` and `apps/shipfr/test/browser.test.ts`, with stand-in tools on Linux and Windows' own on Windows.

## 2026-12-24: A lock after a rename on Windows (SHIP-399)

A lock now says which computer and boot wrote it ([ADR 0003](0003-one-local-service-per-user.md#2026-12-24-whose-lock-it-is-after-a-rename-ship-399)), so on macOS and Linux one left behind is broken although the computer's name changed since. Windows is the exception.

- **After a rename on Windows, ShipFR doesn't recover a lock left behind by itself.** It refuses, naming the host and pid that wrote the lock and the files to delete.
- **Why:** Windows' `MachineGuid` is copied with a disk image, and nothing here can tell a Windows container from its host, so neither proves whose lock it is. A rename there is also something a person does.
- **Under an unchanged name** nothing changes: a lock whose pid is gone is broken.

## 2026-12-24: Diagnostics claims no privacy from a mode on Windows (SHIP-364.29)

`shipfr diagnostics` called every credential "not private" on Windows, where Node reads each writable file back as 0666.

- **No claim.** On Windows the `data_folder` line judges no mode: it says so and names `shipfr doctor`, which reads the data folder's access list ([call 9](#the-data-folders-acl-ship-197-call-9)). A credential that is a link is still named. The first line leaves out "(readable only by you)", since nobody read the new file's access list.
- **The bundle is unchanged** (ADR 0033): `mode` stays what Node read, and `shipfr.platform` tells a reader what it is worth. Judging by the access list would need a new field in `data_folder`, such as doctor's `acl`; none was added.
- **macOS and Linux** print what they did.
- **Tested** with a Windows bundle on every system (`packages/cli/test/diagnostics.test.ts`) and by the built CLI on each system's own files (`apps/shipfr/test/data-folder-acl.test.ts`).

## 2026-12-24: The support claim, as made (SHIP-364.11)

The claim starts with 0.13.0-beta.2, not on publication day: decision-84 published 0.13.0-beta.1 with CI's Windows and macOS jobs red (SHIP-385 to SHIP-389, each fixed since) and left the claim until Windows is green. Each page names the version, since the site deploys on the merge, before that release. What proves it:

- **The platform suite, on every push to `main`,** on `windows-latest` (3 shards) and `macos-latest` (2 shards), beside every test on Linux. The first run green on all three is 48974697089, at 23593da9: on Windows 59 files, 1,041 tests passed and 23 skipped, each with its reason, SHIP-364.13's four tests among those passed; on macOS 59 files, 1,042 passed and 22 skipped.
- **The smoke test, on every release.** The v0.13.0-beta.1 Release, run 48925993265, installed its tarball and ran it on `ubuntu-latest`, `windows-latest` and `macos-latest`. macOS runs on GitHub now that the repo is public, in place of decision-82's check on a Mac.
- **Every test on Windows, once,** which [the claim waits for](#summary). The first full run, 48976103596 at 1a3433cb, failed 196 tests in 73 files; SHIP-364.15 to SHIP-364.26, SHIP-364.29 and SHIP-364.30 fixed what it showed, in the product and in the tests. The second, 51589914901 at 7b525dfd, had one failure left (9,089 passed, 1 failed, 55 skipped), a test that checks a Unix mode, which SHIP-364.30 fixed. The third, 51605458542 at 4045d76f, the same tree as `main` at 9c456ca1, passed: all 561 files, 9,090 tests passed, 0 failed and 55 skipped.

What a person can meet on Windows, said on [the web app's page](https://shipfr.dev/docs/web-app/):

- **After a rename,** a lock left behind under the old name isn't recovered: the error names the files to delete ([why](#2026-12-24-a-lock-after-a-rename-on-windows-ship-399)).
- **`shipfr diagnostics`** claims nothing about who can read a file; `shipfr doctor` reads the data folder's access list.

**Where.** As [the support claim](#the-support-claim-ship-197) lists, with the CHANGELOG's Unreleased lines. The older records that say Windows is untested (ADRs 0002, 0003, 0004, 0005, 0006, 0010, 0016, 0025 and 0032) point to it, 0004, 0005 and 0025 too, which [publication day, as built](#2026-12-11-publication-day-as-built-ship-36411) left as written.

## 2026-12-25: A release publishes to npm directly (SHIP-409)

The founder no longer approves each version (decision-91, 2026-12-25). Releases go out each week that has something to ship, and when a feature is done end to end, once every check passes. This replaces the staged publish and its 2FA approval in [the publishing method](#the-publishing-method-ship-198-call-2), so call 2 is now its option B. The rest of call 2 stands: trusted publishing, and no token stored anywhere.

- **The publish job** runs `npm publish` on the Release's own tarball, under `latest`, public, in place of `npm stage publish`. `NPM_PUBLISH` stays the switch.
- **A script holds the logic,** `apps/shipfr/scripts/npm-publish.ts`, so it is tested with the real npm against a fake registry (`npm-publish.test.ts`). It checks the SHA-256, publishes, then waits up to 10 minutes until npm serves the version under `latest` with the Release's bytes.
- **A rerun is safe.** A version already on npm with the same bytes is a success that publishes nothing and leaves `latest` alone; one with other bytes fails, saying so. A version older than npm's `latest` is refused, so a late rerun can't take users back.
- **npm.** Trusted publishing needs npm 11.5.1 and Node 22.14.0, below what `.node-version`'s Node comes with, so the job no longer checks npm's version or installs one.
- **Provenance** stays automatic. npm's docs don't say what it does for a tarball given by path; its source signs the tarball's SHA-512 either way, and 0.13.0-beta.2, staged from its path, has a SLSA statement naming `release.yml` at its tag. It proves which run published the bytes, not that the run built them.
- **Who can release moves to GitHub.** The approval was the last stop, so the tag is now the release:
  - two rulesets on `v*` tags: only repository admins create one, and nobody moves or deletes one. They are two because a bypass covers its whole ruleset. A tag that fails is therefore not moved: the next version replaces it;
  - an environment, `npm`, that only `v*` tags may use, named in the trusted publisher. npm trusts the workflow by its file name, so without it anyone who can push a branch could publish from a `release.yml` changed there.
- **The founder's one step on npm:** npm can't change a trusted publisher, so the stage-only one is deleted and added again, allowed to publish and with the environment, right before a release, since an unused one expires after 2 days. A tag pushed before that makes its GitHub Release and publishes nothing; the job runs again after the change.
- **2026-12-28, SHIP-698: the tag's commit must be on `main`.** The Release workflow's first job fails unless the commit is an ancestor of `origin/main`, so what is released went through a pull request. `release-tag.ts` checks it, so the documented commands run the same check before the tag is made, since a pushed tag can't be moved. The job fetches the whole history for it, and a history too short to tell fails too.
- **The cost:** a bad release reaches users at once. [Releasing](../releasing.md#stop-a-bad-release) says how to stop one: move `latest` back, deprecate it, release the next beta.
- **Not proven until the next release:** npm accepting a direct publish from the new trusted publisher, and its provenance. The rulesets, the environment and the npm setting are applied by hand; this change applies none of them.

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Publish directly from the tag** | No wait on a person; a bad release is live at once | **Chosen** (founder) |
| Keep the staged publish and its approval | A last stop on npm, but each release waits for the founder | Replaced |
| The tag rule alone, with no environment | One setting fewer, but a branch could still publish | Rejected |

## 2026-12-26: Git and the browser are started by full path (SHIP-497)

Given a bare program name, Windows looks in the working folder before the `PATH`. ShipFR starts Git in the root of the project's drive ([long paths](#long-paths-ship-197)), so a `git.exe` that another user put at a shared drive's root ran in place of the person's Git.

- **Found on the `PATH`, started by full path.** `findProgram` (`packages/store/src/programs.ts`) looks for Git and `$BROWSER` in the `PATH`'s absolute folders, for an `.exe` or `.com`, each time one is started. An empty entry, `.` or a path without a drive depends on where the process runs, so it is passed over.
- **None on the `PATH`:** Git is `unavailable`, and `$BROWSER` opens nothing. Neither is tried by name.
- **Proven on Windows** by a stand-in `git.exe` at the root of a drive made with `subst` (`windows-programs.test.ts`), in the platform suite.

## 2026-12-26: The MCP entry starts nothing from the project's folder (SHIP-518)

This changes [the MCP entry on Windows](#the-mcp-entry-on-windows-ship-197-call-11). A client starts its servers in the project's folder, where Windows looks for a program given by name before the `PATH`. `cmd /c shipfr mcp start` left three names to that: `cmd` to the client, `shipfr` to cmd, and `node` to npm's `shipfr.cmd` when no `node.exe` is beside it. So a repository with a program of one of those names could run it in place of ShipFR.

- **The machine-local entry** names `cmd` by its full path in the system folder, and sets `NoDefaultCurrentDirectoryInExePath=1`, with which cmd looks only on the `PATH`. npm's `shipfr.cmd` runs in that cmd, so its `node` is found the same way. `shipfr` stays a name: a full path would end with the next change of the Node version or prefix.
- **Codex's `config.toml`** gets the variable as `env = { ... }`. Claude Code's command is `claude mcp add --env NoDefaultCurrentDirectoryInExePath=1 --scope local shipfr -- C:\Windows\System32\cmd.exe /c shipfr mcp start`: its `--env` takes every word up to the next option, so the name can't follow it.
- **An older entry** is `mcp.client_entry_differs` in `mcp doctor` and `doctor`, though it starts. `mcp setup codex --write` renews one that is exactly ShipFR's old one, with no `--replace`, and keeps the rest of its `env`, whose values are never shown. For Claude Code, whose own file ShipFR never writes, the doctor and `mcp setup claude-code` give `claude mcp remove` and `claude mcp add` ready to paste, with the scope the entry has.
- **`mcp doctor`'s own `cmd /c shipfr`** starts as the entry does.
- **The shared `.mcp.json` keeps `shipfr mcp start`.** The repository that holds that file could name any command in it, so the client's question about trusting it is what protects there. A person's local entry of the same name is used before it.
- **Nothing else is generated for Windows** that leaves a name to the project's folder: ShipFR writes no hooks and no scheduled jobs, and the web app's command for a coding tool is typed by the person and takes the folder as an argument.
- **2026-12-27, SHIP-678:** on every system, the doctors take an entry for ShipFR's only when its command leads to the `shipfr` on the `PATH` or to this one ([ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-27-an-entry-is-shipfrs-when-it-leads-to-shipfr-ship-678-ship-681)). Here that also means a `cmd` that is Windows' own, and no argument that cmd reads as a second command.
- **Proven on Windows** by harmless stand-ins (`shipfr.cmd`, `shipfr.bat`, `shipfr.exe`, `cmd.exe`, `node.exe`) in a project's folder: each runs from the old entry, none from the new ones (`mcp-windows.test.ts`).

## 2026-12-28: CI is switched off between releases (SHIP-753)

To save Actions usage, the workflow `CI` is disabled on GitHub (decision-99). This changes when [the workflows](#the-release-and-ci-workflows-ship-321-call-12) run, not what they do.

- **A pull request** merges once `pnpm check`, and `release:pack` with `release:smoke` when the package changes, pass on a maintainer's Linux machine on its last commit.
- **A release** waits for the owner's approval before its tag. After the tag nothing waits, as [before](#2026-12-25-a-release-publishes-to-npm-directly-ship-409).
- **What it costs:** the platform suite runs on Windows and macOS only when the owner turns CI on again. Until then each release proves there what its smoke test covers: that the package installs and runs end to end.

## Sources

- SHIP-364's plan, the coordinator's go and the plan's calls answered in decision-77, 2026-12-09, in the tracker; decision-76 on Actions minutes.
- The code on main at 74806457.
- npm's docs on [trusted publishers](https://docs.npmjs.com/trusted-publishers) and [staged publishing](https://docs.npmjs.com/staged-publishing), and GitHub's changelog of 2026-07-31, as read for the plan on 2026-12-09; for SHIP-409, the trusted publishers, provenance, [`npm trust`](https://docs.npmjs.com/cli/v11/commands/npm-trust) and [unpublish](https://docs.npmjs.com/policies/unpublish) pages and npm 11.20.0's source, as read on 2026-12-25.
- GitHub's docs on [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) and [environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments), as read on 2026-12-25.
