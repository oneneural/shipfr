# The data folder

ShipFR keeps machine-local state in one user data folder. Project files never hold machine paths (ADR 0001).

## Where it is

| Platform | Folder |
| --- | --- |
| Any, when `SHIPFR_HOME` is set and not empty | `$SHIPFR_HOME` |
| macOS | `~/Library/Application Support/shipfr` |
| Linux and other Unix | `$XDG_DATA_HOME/shipfr` when it is absolute, otherwise `~/.local/share/shipfr` |
| Windows | `%LOCALAPPDATA%\shipfr` |

macOS, Linux and, from 0.13.0-beta.2, Windows 10 and 11 on x64 are supported; Windows on ARM is untested ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197)).
A data folder or project on a network drive, a FAT32 or exFAT volume or in a OneDrive folder is not supported: FAT32 and exFAT have no hard links, which a new file is made with ([creating an issue file](#creating-an-issue-file)), a network drive may not report a file's changes, and OneDrive may leave a placeholder where a file was.

The data folder is not the ShipFR home, the folder of project content (`~/ShipFR` by default, [ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)): `SHIPFR_HOME` names the data folder, and the home has its own setting (below).
`shipfr workspace` prints it.
Read commands never create it; the first write (`shipfr project add`, or `issue edit` with a custom `SHIPFR_HOME`) does, with mode 0700.
On Windows, where a mode means nothing, ShipFR then sets the new folder's access list with `icacls`: the user, SYSTEM and Administrators, full control, inherited by everything inside, and nothing inherited from the parent ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#2026-12-11-the-data-folders-access-list-as-built-ship-3646)).
If `icacls` fails, the new, empty folder is removed and the write fails with `io.failure`, so the next write tries again.
A folder that was already there is never changed: `shipfr doctor` fails one that lets other accounts in, with the `icacls` command that makes it private.
Every store makes the folder through `makeDataFolder` (`windows-acl.ts`); a test fails on a `mkdir` of the data folder anywhere else.
Node's compile cache is kept outside it, in the platform's cache folder ([below](#the-compile-cache)).

## The registry, `config.json`

```json
{
  "schema_version": 1,
  "projects": [
    {
      "uid": "019b3fa1-2ce8-7000-8000-000000000001",
      "path": "/Users/dana/dev/atlas",
      "added_at": "2026-11-29T12:00:00Z",
      "git": { "common_dir": "/Users/dana/dev/atlas/.git", "branch": "refs/heads/main" }
    }
  ]
}
```

- Only machine-local facts: the project's UID, its root as a real path, when it was added and, for a checkout in Git, its repository and home branch. Key and name always come from the project's descriptor.
- **`git`** (optional, [ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md)): `common_dir` is the real path of the repository's common Git directory, `branch` the full ref of the home branch.
  `project add` writes it from the branch checked out (none outside Git or on a detached HEAD); `project relocate` rewrites it, or removes it when the folder is no longer in a repository; the first write or claim on an entry without it records it.
  `schema_version` stays 1: an older ShipFR keeps the key but doesn't pause.
  A `git` that isn't an object with a string `common_dir` and `branch` is `store.registry_invalid`.
  One whose `common_dir` isn't absolute or whose `branch` isn't under `refs/` is a Git answer an earlier ShipFR misread: it reads as no Git record, so the other projects keep working, the next write leaves it out, and the project's own next write records Git again. A binding whose `common_dir` isn't absolute is left out the same way, until `project bind` makes it again.
- **`bindings`** (optional, [ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md#the-binding-format)): this machine's halves of the project's repository bindings, a list of `{ "key", "common_dir", "path" }`:
  the descriptor item's key, the real path of the repository's common Git directory, and the real path of the work tree `project bind` ran in.
  `project bind` and `project unbind` set only this key (removed when the last one goes), under the registry lock taken inside the project lock; a binding they keep keeps its unknown keys, and moving the entry keeps it.
  A `bindings` that isn't a list of objects with a string `key` and `common_dir` and an absolute `path` is `store.registry_invalid`. v0.9 keeps it without reading it.
- **`checkouts`** (optional, [ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)): the folders attached as other checkouts of the project, a list of `{ "path", "added_at" }` sorted by path: the folder's real path and when it was attached (UTC, to the second).
  `project add --attach` and `project detach` set only this key (removed when the last one goes), under the registry lock (`kind: "checkouts"`); a checkout they keep keeps its unknown keys.
  `project relocate` run in an attached checkout sets it and moves the entry's `path` in the same write (`move: true`): the old path becomes a checkout.
  Core keeps a path in one place in the registry (never two of an entry's `path`, a binding's `path` and a checkout; `project relocate` drops its new path from the checkouts) and at most 32 checkouts in an entry.
  A `checkouts` that isn't a list of objects with an absolute `path` and a string `added_at` is `store.registry_invalid`.
- **Machine paths** (an entry's `path`, `git.common_dir`, a binding's and a checkout's, `home`) are what the system's own realpath gives. On Windows that is the native form, such as `C:\Users\dana\dev\atlas` or `\\server\share\atlas`: the drive letter upper-cased, short 8.3 names expanded, junctions and `subst` drives resolved to the folder they lead to. Core compares them by the platform's rules (`createMachinePaths`, given from `bin.ts`): on Windows in any case and with either separator, on macOS and Linux exactly ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#machine-paths-on-windows-ship-197-call-7)).
- A missing file is an empty registry. A file that isn't valid JSON, has no valid `schema_version`, a newer one, or a malformed entry is `store.registry_invalid` and is never overwritten.
  Every write reads its own text back first: one ShipFR couldn't read again is refused as `internal`, and the file stays as it was.
- Keys this version doesn't know, at the top level or in an entry, are kept when ShipFR writes the file, so preferences can join later.
- **`home`** (top level, [ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)): the ShipFR home's absolute path, written by `shipfr home set` under the registry lock (every entry and unknown key kept).
  `SHIPFR_PROJECTS_HOME` overrides it, and `~/ShipFR` is the home when neither is set.
  A `home` that isn't an absolute path string is `store.registry_invalid`.
  Nothing in the home is machine-local ([the home](#the-shipfr-home)).
- **`service`** (top level, [ADR 0022](../../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)): the local service's settings, `{ "port": 50445, "network": true }`, written by `shipfr service set` under the registry lock (`createServiceSettings`; every entry and unknown key kept, inside `service` too).
  `port` is a whole number from 1 to 65535 (absent: the OS picks one at each start); `network` is `true` or `false` (absent: `false`, 127.0.0.1 only).
  A setting set back to its default is removed, and `service` with it once it is empty.
  Any other value, or a `service` that isn't an object, is `store.registry_invalid`.
  The service reads them at every start; `--port` and `SHIPFR_SERVICE_PORT` still override the port for one start.
- **`limits`** (top level, [ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8)): the size limits, `{ "document_bytes": 2097152, "bulk_items": 200 }`, written by `shipfr settings set` and `unset` under the registry lock (`createSettingsFile`; every entry and unknown key kept, inside `limits` too).
  Each is a whole number within its bounds (`LIMIT_SPECS`); absent is the default, and a limit set back to its default is removed, `limits` with it once empty.
  Any other value, or a `limits` that isn't an object, is `store.registry_invalid`.
- **`retention`** (top level, [ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#retention-ship-201-call-9)): what ShipFR keeps, `{ "activity_days": 30, "activity_kinds": ["issue.moved"], "evidence_days": 365, "transcripts": "refuse" }`, written by the same commands and the same lock, every other key kept.
  The days and entries are whole numbers within `RETENTION_SPECS`, `activity_kinds` a non-empty list of kind names, `transcripts` `"keep"` or `"refuse"`; a default is removed (a kinds list naming every kind is the default), `retention` with it once empty.
  A kind this ShipFR doesn't know is left out when read (a list of only such kinds reads as every kind) and kept in the file when the kinds are set; any other bad value is `store.registry_invalid`.
  One cached reader per data folder (`createSettingsCache`, parsed again only when the file's inode, size or time changes) is shared by `createFileLimits` and `createFileRetention`.
  `createFileLimits` reads them without the lock, cached until the file's inode, size or modification time changes, so a running service follows a change at its next call (`request_bytes` only at its next start).
- **`archived_at`** in an entry marks an archived project ([ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md)): a UTC timestamp to the second, in the form of `added_at`, set by `project archive` and removed by `project unarchive`.
  A value that isn't a string makes the registry `store.registry_invalid`.
  Archiving changes only that key of that entry; its other keys, unknown ones included, and every other entry stay as read.
  `test/format-v1-ready-work.test.ts` holds the ADR's example.
- **Unregistering** (`project unregister`) deletes the entry and nothing else, keeping every other entry and the file's unknown keys. The project's rows in `runtime.sqlite` stay, keyed by its UID, so `project add` brings it back with the same UID.
- **Moving an entry** (`project relocate`, or recording a home branch): only that entry's `path` and `git` change, to the project's new real path and Git record; its `uid`, `added_at`, unknown keys and position in the list stay.
  Core holds the project's lock (below) and then the registry lock while it decides, so a relocation waits for an edit in flight; edits never take the registry lock and `project add` never takes a project lock, so the two can't deadlock.

## The ShipFR home

Not in the data folder: the folder of project folders `shipfr project create` makes projects in ([ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)), read and made by `createHomeFolders` (`src/home.ts`).

- **Where:** core decides between `SHIPFR_PROJECTS_HOME` (when set and not empty; it must be absolute), the registry's `home`, and `~/ShipFR`.
  The app passes its environment and the user's home folder.
  With `SHIPFR_PROJECTS_HOME` set, the CLI runs the home's calls in its own process, so the variable is the command's even while a service started without it runs.
- **Reads never create it.** Listing gives the folders directly in it (linked folders included, names starting with `.` and files left out);
  its Git state is one `git --no-optional-locks status --porcelain=v2 --branch -z -- .` with every `GIT_*` variable removed, counting each listed path once (a rename too).
  ShipFR never writes Git there.
- **`project create`** makes the home when missing, then `<home>/<folder>` with `mkdir` (no `-p`: an existing folder or file is `conflict.folder_exists`, nothing written), then `docs/`, `decisions/` and `.shipfr/` in it, all with the person's umask (the home is content to share, not private state).
  The descriptor is then created as `project add --init` creates one ([below](#writing-safely)), with the two mounts; if that write fails, the empty folders it made are removed.
  Registering follows, as `project add` does, recording the home's repository as the entry's `git` when the home is in Git.

## Agent profiles, `agents.json`

The user's agent profiles ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#agent-profiles)): descriptive names for the coding agents a person runs, chosen with `shipfr mcp start --agent <name>`. A profile is a label, not proof.

```json
{
  "schema_version": 1,
  "agents": [
    { "name": "claude-1", "client": "claude-code", "notes": "Works issues in this repository.", "added_at": "2026-12-03T09:00:00.000Z" }
  ]
}
```

- **Each profile:** `name` (1 to 32 characters: a lowercase letter, then lowercase letters, digits and `-`; unique), `added_at`, and the optional `client` and `notes`, left out of the file when not given.
  Core checks the values (`client` one line, at most 64 characters; `notes` at most 1,000, no control characters but tabs and line breaks); the store checks only what it needs to read the file.
- **Written like the registry:** its own lock, `agents.lock`, with the same rules as `config.lock` (below); under it the file is read again, core decides (add, remove or refuse), and a change goes to a temporary file, fsynced and renamed over `agents.json`.
  Keys this version doesn't know are kept, at the top level and in a profile; removing a profile drops only its entry.
- A missing file means no profiles, and reads (`agent list`, `agent show`, `mcp start --agent`) never create it or the data folder.
  A file that isn't valid JSON, has no valid `schema_version`, a newer one, or a malformed or repeated profile is `store.agents_invalid` (exit 6) and is never overwritten.

## Writing safely

- **The lock:** `config.lock` beside the registry, created with O_EXCL and holding the owner's pid, host, start time, a random token and the [computer it was written on](#whose-lock-it-is).
  A lock whose process is certainly gone is removed; any other is waited for (about 2 seconds), then `store.locked`, which is retryable.
  The lock polls and isn't first come, first served, so a writer that takes it again as soon as it lets go can keep another waiting for several of its writes: each time the lock changes hands (another token) the wait starts again, up to 10 times the timeout in all (about 20 seconds), so two agents posting checkpoints at once both get through, on a slow disk too.
  Only the token's owner removes a live lock.
  Removing a stale lock is a single unlink on every system, never retried, [one process at a time](#removing-a-lock-left-behind).
  A stale lock that can't be removed (on Windows, another program holding it open) is waited for as a live one, then `store.locked` says its holder no longer runs.
  On Windows a lock another process is deleting stays until its last handle closes, and creating it meanwhile gives `EPERM`, `EACCES` or `EBUSY`: that is waited for as a live holder too, then `store.locked`, never `io.failure` (two agents taking turns meet it). Elsewhere those errors are a real refusal, `io.failure`.
  A lock whose file can't be written whole (a full disk) is removed again, and the write is `io.failure` with nothing written.
- **Letting go of the lock** (`releaseOwn`): the owner reads its token again, then unlinks the file. A read or an unlink refused with any error but "not there" is tried again with growing waits for up to 1 second (`HELD_FILE_BOUND_MS`), on every system.
  On Windows that is mostly another program with the file open; anywhere, a lock left with a process that still runs keeps every other writer out. The owner may retry, since nobody breaks a live process's lock.
  Still refused, the process remembers the token of the lock it left at that path, and its own next write there removes it, one write at a time. Until then another process gets `store.locked`; once the process ends, the lock is stale as any other.
  The write's own result or error is never changed by this, and a release that isn't refused waits for nothing.
- **Under the lock** the registry is read again, core decides (add, move, keep or refuse), and a change is written to a temporary file beside it, fsynced, renamed over `config.json`, and the folder fsynced.
  A crash leaves the old file or the new one, and at most a hidden `.config.json.<pid>.<random>.tmp`, safe to delete.
  The registry and the descriptor are not in the [write journal](#the-write-journal), which covers issue files only: both writes are already all or nothing, and rare.
- **A file another program holds (Windows).** Windows refuses a rename, link or unlink while another program (an editor, a sync tool, a virus scanner) has the file open without delete sharing, with EPERM, EACCES or EBUSY.
  On Windows only, every such call a write makes (`nodeFileOps`, a restore's last rename) is tried again with growing waits (10 ms doubling, at most 250 ms a wait) for up to 1 second (`HELD_FILE_BOUND_MS`, [ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#a-held-file-ship-197-call-8)).
  Still refused, the write is `io.failure` with a hint to close the file in the other program or check its permissions (Windows gives the same errors for a read-only file); the temporary file is removed, so the old file is as it was, and no idempotency receipt is kept.
  A stale lock's removal is tried once (`FileOps.once`).
  A create's clean-up waits at most one bound in all, as the project lock is held meanwhile.
  A write that looks at the file before it replaces, moves or removes it looks again before each try (`changeIf`): the program that held the file is often an editor saving it.
  A file that was saved, is gone or is another kind by then is left as it is, and the write answers as if it had found it so at first: a conflict for an edit.
  A look refused because the file is held counts as a refused try.
  Elsewhere each call is tried once.
- **A new descriptor** (`project add --init`, `project create`) is created the way an issue file is ([below](#creating-an-issue-file)): hard-linked to `project.md` from a temporary file in `.shipfr/`, then replaced by an identical copy.
  The link fails if a file appeared in the meantime, so an existing descriptor is never overwritten.
  The temporary files are always removed.
  `project add --init` doesn't make `.shipfr/issues/` (Git would drop the empty folder anyway); the first `issue create` does ([below](#creating-an-issue-file)).

## Writing only inside the project

A repository can carry `.shipfr`, a folder in it or a documents folder as a symbolic link, and Git checks it out as one.
So every call that changes a project's files goes through `createProjectFiles(root, ops)` (`src/project-files.ts`): opening a file to write, a rename, a hard link, an unlink, making or removing a folder, and setting a file's times.

- **The check:** right before each call, each link on the way is judged by its text ([below](#links-out-of-the-project)). Then the real path of the folder it changes must be inside the project's real path and not in a Git folder (`.git`, or a folder that holds `HEAD`, `objects` and `refs`).
  Both sides are real paths, so a project opened through a link works, and so does a folder link that stays inside the project.
- **The refusal** is `io.failure`. It names the link (`.shipfr`, or `.shipfr/issues`), not the file, and says how to fix it. A link that leads nowhere is refused the same way.
- **When:** a write also checks before it reads the file and before its journal entry, so a refused one leaves nothing to settle. On Windows the check runs again before each try of a held file.
- **Documents** keep their stricter rule: they also stay inside their mount ([below](#reading-project-files)). `project upgrade` writes through no folder link at all.
- **Recovery and undo** skip what they may not change and don't fail, so a linked folder never blocks the project's other writes. The one exception is the temporary file of an interrupted removal: it is refused as a write is.
- **What remains:** Node has no call relative to an open folder, so another program of the same user that swaps a folder for a link in the moment between a check and its call isn't seen.

`content-store.ts` imports no call that changes a file. `test/linked-folders.test.ts` runs every method of the store that writes through such links, and fails for one it doesn't know.

## Links out of the project

Every read, listing, stat, watch and write in a project first asks `linkOut(root, path)` (`src/project-links.ts`) for the first link on the way whose text leads out of the project. There is one such function, for record folders, mounts, documents and images.

- **By its text:** it walks from the root one name at a time with `lstat`, reads a link with `readlink`, and never resolves a link or looks at a target before its text is judged. Looking is already too much: on Windows a look at `\\computer\share` signs in to that computer.
- **Out:** a relative text that climbs above the root (unless it comes back by the root's own names), an absolute path not under the root, another drive or computer, a device, a file's second stream, and a chain of more than 40 links.
- **Under the root:** compared as text with the root as given and its real path, without case on Windows. macOS's `/tmp`, `/var` and `/etc` are also `/private/...`.
  A text under one of the person's own `places` (the home folder, `~/ShipFR`, `SHIPFR_PROJECTS_HOME`) is read as under that folder's real path, since a home can itself be a link and a project's path is recorded as its real one.
- **After it:** the system's own real path is still checked for documents and writes, as before.
- **The answer:** a record folder or the descriptor is `unreadable`, with `link` (its path and its text as written). A mount is `outside_root` and a document `outside_mount`. For the watcher the folder isn't there.
- **The index:** the rows of a folder linked out go at the next search. The rows of one that can't be listed for another reason (a permission, a network disk) stay.
- **Once per run of reads:** the record files a list, a show or a search reads from one folder share one judgement of that folder (`createFolderRuns`), and each file still gets its own look.
  The reads are one synchronous run. The folder is judged again at its end, and a link put there meanwhile makes every read of the run `unreadable`. No answer is kept after the run, so the next read sees what a pull changed.
- **What remains:** the same moment between a check and its call as [above](#writing-only-inside-the-project), for a record folder as long as one run of reads.

Two readers of files that come with a repository, but aren't a project's records, ask it too: the Backlog.md import ([below](#reading-a-backlogmd-folder)), and `client-config.ts` for Claude Code's `.mcp.json`.
That file is judged before it is read, right after, and before each call that writes it, against the checkout it is in (the project's folder or the bound one). Codex's own `config.toml` is the person's, and is followed wherever they link it.

`test/linked-reads.test.ts` runs every method of the store that reads through such links, counts the calls that reach a target, and fails for a method it doesn't know. `test/folder-looks.test.ts` counts the looks at folders, which must not grow with the number of files.

## Project locks

- **`locks/<project-uid>.lock`** in the data folder, one per project, so nothing appears in the project or in `git status` (ADR 0001). `locks/` is created, mode 0700, by the first write; reads never create it.
- Each write to a project's files holds its lock while core reads the files, decides and the store writes.
  The lock file works like `config.lock`: O_EXCL, the owner's pid, host, token and [computer](#whose-lock-it-is), a holder certainly gone broken [by one process at a time](#removing-a-lock-left-behind), any other waited for about 2 seconds (again for each new holder, about 20 seconds in all), then `store.locked` (retryable, exit 6), and let go of the same way.
- **No process runs under it.** A write asks Git for the checkout's branch before it takes the lock, since Git may take seconds to answer and another writer gives a holder 2 ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md#2026-12-25-git-is-asked-before-the-project-lock-ship-401), [asking Git](#asking-git)). What an edit does while it holds the lock, in order, and why it must be there:

  | Under the lock | Why there |
  | --- | --- |
  | Reads the registry's entry | An archive or a relocation takes this lock, so what it did before is seen |
  | Reads the mark of the checkout's HEAD, from files | A branch switch since Git was asked: the write lets go of the lock and asks again |
  | Settles [interrupted writes](#the-write-journal) and takes the idempotency key | An open entry belongs to a dead writer only while no live one can hold the lock |
  | Reads the descriptor, the workflow, the issues and what the edit names again, and checks the claim and the revision | Another writer may have changed them while this one waited, and a new owner can't be granted until it ends |
  | Records the entry, writes and flushes the temporary file, checks the revision again, renames, flushes the folder and ends the entry | No other ShipFR writer comes between the check and the rename |
  | Reads the file back, records the activity and tells the watchers | Changes are told in the order they were written |

  Git is still asked under the lock by `project relocate`, which records where the queue lives now, and by a write whose HEAD has no mark or changed three times while it waited.
- The lock keeps ShipFR processes that share a data folder from interleaving. It can't stop an editor or another program; the revision checks below cover them.
- While the service runs, its reconcile of outside changes (ADR 0006) takes the same lock, only when it found a file that differs, while it reads those files again; a write waits for it.
  Watching itself (`watchProjectFolders`) writes nothing, in the project or the data folder, and its `check()` only lists `issues/`, `workflows/`, `milestones/`, `epics/`, `cycles/`, `releases/`, `views/`, `comments/`, `reviews/`, `evidence/` and `git-links/` and takes each file's `lstat`, opening none,
  as `checkDocuments()` only walks the mounts (as `doc list` does, `lstat` and `realpath`) and opens no document; so a project paused by a branch switch ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md)) is watched and checked like any other.

## Whose lock it is

Every lock file (the registry's, a project's, the agents', the review keys', a restore's and the service's) names its owner's pid and host name.
A host name changes, and macOS changes it by itself, so a lock also has `machine`, where it was written ([ADR 0003](../../../docs/adr/0003-one-local-service-per-user.md#2026-12-24-whose-lock-it-is-after-a-rename-ship-399)):

| Key | macOS | Linux | Windows |
| --- | --- | --- | --- |
| `id`: the computer, as a SHA-256, never the system's id itself | The hardware UUID (`/usr/sbin/ioreg`) | `/etc/machine-id` | None |
| `boot`: this start of it | `kern.bootsessionuuid` (`/usr/sbin/sysctl`) | `/proc/sys/kernel/random/boot_id`, unless another file is mounted over it | None |
| `pids`: the process table its pid belongs to | None: there is one | `/proc/self/ns/pid` | None |
| `net`: the network its 127.0.0.1 is in | None: there is one | `/proc/self/ns/net` | None |

- **A part that can't be read is `null`,** and a lock that would have none has no `machine`, as an older ShipFR's has none. Each version reads the other's locks.
- **What it costs.** Linux reads four small files once per process. macOS runs its two tools once per process, when a service starts or a lock is already held, never for an uncontended write: a one-shot command's lock there usually has no `machine`.
- **It stays in the lock file:** no output, error, log line, export or diagnostics file holds it.

A lock is broken only when its process is certainly gone (`judgeLock`). The first rule that fits decides:

1. Another `id` is another computer's lock: never broken, even under this host name.
2. The same `id` with another `boot` is from before a restart: broken, whatever its pid and `pids`.
   This needs the data folder on this computer's own disk (`statfs` on Linux, `/sbin/mount` on macOS): cloned machines share an id and could meet on a network's.
   A sandbox with a kernel of its own (gVisor, Kata) has a boot of its own too, but reaches a shared folder over 9p, FUSE or virtiofs, which isn't an own disk.
3. Another `pids` in the same `boot`, or where a `boot` isn't known, is another container's or sandbox's lock: never broken by its pid, which can't be looked up here.
   The process tables of two boots aren't compared: WSL2 and a container get another one at each start.
4. The same host name: broken when the pid is gone. This is the whole rule for a lock without `machine`.
5. Another host name: broken when the pid is gone and the `id`, `boot` and `pids` are this process's, with the data folder on this computer's own disk.

Any other lock is left as it is, and the error (`store.locked`, or `service.unavailable` for the service's) names the host and pid that wrote it, says why it can't be judged and names the files to delete. Those cases, each with its way out:

- **A renamed computer's lock from an older ShipFR, or on Windows:** once no ShipFR runs, delete the file the message names.
- **A container restarted under the same host name while its computer stayed up:** its old lock looks like that of a container beside it that still runs. Once the old container has stopped, delete the file the message names.
  After a restart of the computer the lock is broken as any other, unless the container's boot id is masked by a file mounted over it.
  A service's lock with its record is also recovered when the container shares this process's network and nothing listens at the record's address (`wsl --terminate`, a container with the host's network).
- **A computer whose machine id changed,** such as a live system that makes a new one at each start: the same.

Two limits stay. A clone with this computer's id that writes to this computer's own disk through a share looks like this computer before a restart.
And on a network's disk, computers that share both the name and the id are told apart only by the pid, as before.

### Removing a lock left behind

A process killed while it holds a lock leaves it, and the next writers meet there, often several at once. A lock is read, then unlinked by its name, and nothing ties the two: another process could remove the same dead lock in between and make its own, which the unlink would then delete. So both happen in a turn (`inTurn`, `src/stale-locks.ts`), one process at a time:

1. Open `stale-locks.sqlite`, an empty file beside the lock, and begin a SQLite transaction on it (`BEGIN IMMEDIATE`). If another has one, wait as for any lock and look again.
2. Read the lock again. Only if it still holds the token of the dead process, unlink it, once.
3. Close the file, which ends the transaction. Nothing was written.

- **What is guaranteed:** after a process is killed, at any moment, two writers never hold its lock together. Nobody else removes the lock in a turn, since its own process is gone and every other needs the turn. Two writes of one process, such as the service's, keep each other out too.
- **A turn is never left behind.** The system drops the transaction when its process ends, however it ends. The file holds no state, stays at 0 bytes and never gets a `-journal`, so finding it means nothing. It is made by the first turn in a folder, in `locks/`, in `service/` or, for `config.lock`, `agents.lock` and `review-keys.lock`, in the data folder, and it can be deleted while no ShipFR runs.
- **What it costs.** A write that finds its lock free, or held by a running process, never opens the file. Removing a dead lock took 0.16 ms instead of 0.1 ms (Linux, 2026-12-26).
- **Where no turn can be had,** such as a folder this user can't write or a disk without file locks, the dead lock stays and `store.locked` names it, as for one that can't be unlinked. It is never removed without a turn.
- **A pid that is another program's by now** makes a dead lock look live, unless its `boot` says otherwise. It stays, and `store.locked` names the file to delete.

**A lock left unwritten.** A lock is made, then written, so a kill or a full disk between the two leaves one that is empty or cut short, and a power cut can leave one of zeroes. It names nobody:

- Under 5 s old it is a lock being made, and is waited for. Over 5 s old it is removed in a turn, where it is read and dated again.
- A process may be stopped at that very moment for longer, by the computer's sleep. So one that took over 1 s to make its lock looks in a turn whether the lock is still its own, before it writes anything; if not, it waits as any other. It goes by the wall clock, as the file's age does, which runs on through a sleep.
- A lock that is whole JSON but names no holder this ShipFR knows is never removed.

**Beside an older ShipFR** (0.13.0-beta.4 and before) that still runs on the same data folder: each reads and respects the other's locks, and the older one takes no notice of `stale-locks.sqlite`.
The older one still removes a dead lock without a turn. So for as long as one runs, it can delete the lock a newer one has just made in place of a dead one, though only when both meet there just after a process was killed.
It also never removes an unwritten lock, and doesn't look again after a slow create.

## The runtime store, `runtime.sqlite`

ShipFR's own operational records, which are not project content: the receipts of writes made with an idempotency key (`--idempotency-key`, MCP's `idempotency_key`), the write journal, [claims](#claims) and each project's [claim epoch](#the-fence-and-the-claim-epoch).
It is authoritative and never disposable: back it up with the data folder.

- **Opened by every write to an issue and every claim call.** Reads never create, migrate or write it; `issue show` [reads a claim](#claims) from it read-only when it exists.
  The first write creates the data folder (0700) and `runtime.sqlite` with mode 0600, before SQLite opens it; SQLite gives its `-wal` and `-shm` files the same mode.
  A looser mode on an existing file is set back to 0600 once the file is known to be ShipFR's.
- **Format:** SQLite through Node's built-in `node:sqlite`, in WAL mode with `synchronous=FULL`.
  `PRAGMA application_id` is `0x53485052` ("SHPR") and `PRAGMA user_version` is the schema version: 1 added the receipts, 2 the write journal, 3 the claims, 4 the claim epoch and the holders of earlier generations, 5 each claim's agent profile and session and the `executions` table, 6 each execution's worktree path and common Git directory, 7 the runner check-ins
  ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-runtime-store-schema-5), [ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md); [executions](#executions)).
  The tables `decisions`, `controls`, `control_answers` and `execution_starts` came later and have no version of their own, so a file can lack them at version 7: [Decisions given here](#decisions-given-here), [Controls given here](#controls-given-here), [Starts made here](#starts-made-here).
  Each version is one migration step applied in a transaction, so a file from v0.3 is brought up on its first use; a step already shipped never changes.
- **Never recreated.** On first use in each process ShipFR checks that the file is a regular file (not a link), that this user can read and write it, that it is an SQLite database, ShipFR's (or empty), not newer than this ShipFR and sound (`PRAGMA quick_check`).
  Otherwise every write to an issue stops with `store.runtime_invalid` (`details.reason`: `unreadable`, `not_a_file`, `not_a_database`, `foreign`, `newer_schema` or `damaged`), and the file is left exactly as it was: not recreated, moved, migrated or written.
  Reads still work.
  The next write checks again, so fixing or restoring the file is enough.
  Moving it aside starts with no receipts and no record of interrupted writes.
- **Opened by several processes at once.** The identity check reads the file in one snapshot, and an open that SQLite answers busy (several processes setting up a new file, which claims can do without a project lock) is tried again until the busy timeout,
  so racing first writes all get a working store.
- **Local disks only.** WAL needs every process on one host and a filesystem with working shared memory: a data folder on a network share is not supported.

### Receipts

One row per key: the key, the operation (`issue.create`, `issue.edit`, `issue.next`, `doc.mount`, `doc.unmount`, `workflow.use`, `execution.start`, `execution.append`, `issue.submit`, `milestone.create`, `milestone.edit`, `epic.create`, `epic.edit`, `cycle.create`, `cycle.edit`, `release.create` or `release.edit`), the project UID,
a SHA-256 of the request (the operation, the project and every value as given, as canonical JSON), the state (`pending` or `done`), the result as JSON, and when it was taken and completed.

1. Core takes the project lock, settles the project's [interrupted writes](#the-write-journal), then asks for the key in one `BEGIN IMMEDIATE` transaction, before it reads anything: expired receipts are deleted, then a new key is stored as `pending`;
   a `done` key with the same request returns its result (with the warning `idempotency.replayed`); one with another request is `conflict.idempotency_reused`; a `pending` one with the same request is `conflict.idempotency_pending`.
2. The write runs, journaled. Once it has written the file, its result (a success, or a failure after the file was written) completes the key as `done`, in the transaction that ends its journal entry. A write that wrote nothing deletes the pending row, so the key can be used again.
3. **Lock order** is always the project lock, then the database, and a transaction is never held across file I/O or with the registry lock, so the two can't deadlock.
   Two keyed writes to different projects that use the same key are settled by SQLite: one takes it, the other gets `conflict.idempotency_reused`.
   A transaction that waits more than 5 s for another process is `store.locked` (retryable).
4. **Retention:** a receipt is kept for 7 days from when its key was taken (`RECEIPT_RETENTION_MS`), then deleted the next time any key is taken. The same key then counts as new. A receipt is a few kB, up to about twice `limits.document_bytes` for an edit that replaces a body that large.

**A keyed write that stopped mid-way** (its process was killed) leaves its key `pending` and its journal entry.
The next write to the project settles the entry, and with it the key: a write that landed completes the key with the result it would have returned, one that didn't frees it, so the same call runs again.
Only a key whose issue changed meanwhile stays `pending` (below).
A key left pending by v0.3, before the journal, has no entry: it answers `conflict.idempotency_pending` until it expires; check the issue and use a new key.

## The search index, `index.sqlite`

A copy of the projects' searchable text, for `shipfr search` ([ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md)), and of each issue's UID, ID, title, status, `blocked_by` and `parent_uid`, so `issue show` and the context pack find issues by UID without reading every file.
It holds nothing that isn't in the files: delete it at any time and the next search builds it again.
It is never backed up or trusted over the files, and nothing in it touches `runtime.sqlite`.

- **Written by `search` and `index rebuild`** (`createFileSearchIndex`), and by `issue show` and the context pack only to bring a project's issue rows up to date with files they had to read (new, changed or renamed since the last write), dropping rows of files no longer listed.
  That write never makes the data folder, and is skipped when the index is busy, can't be used or would be in memory.
  `index status`, `doc show` (for its linked documents and issues, `documentLinks` and `issueLinks`) and those two reads (for the rows, `issueLinks`) open it read-only, or not at all when it is missing.
  Other issue and document commands never open it.
- **Format:** SQLite through `node:sqlite` with an FTS5 table (`unicode61 remove_diacritics 2`), `PRAGMA application_id` `0x53485049` ("SHPI"),
  `PRAGMA user_version` 12 (2 added `links`; 3 fixed earlier builds, which indexed a dotted ID as none; 4 added `blocked_by` and `parent_uid`; 5 added comment entries with their `actor` and `created_at`; 6 indexes bodies as plain text with their headings, and `deps`; 7 adds the issue values search filters compare; 8 gives each link its kind, an issue's `documents` entry or a body's link to a document, and the body link's line; 9 adds wiki links as raw rows of kind `wiki`, their target in `path`; 10 counts a link's line from the top of the file, frontmatter included, rather than from the body; 11 keeps a document's `archived_at`; 12 masks secrets; an older file is emptied and built again, and reads it as no index until then; it is first vacuumed and the rebuild zeroes the pages it frees, so no text of the older file stays in it),
  a rollback journal (`journal_mode DELETE`, so there is never a `-wal` or `-shm` file) and `synchronous NORMAL`.
  A new version raises `user_version` and empties an older file in place; there are no migrations.
- **Tables:** `projects` (each project's UID and when it was last brought up to date), `entries` (one row per issue file, comment file or document: its project, kind, path, stamp, ID, UID, status, mount, title, an issue's `blocked_by` as a JSON list and its `parent_uid` (a comment's issue UID,
  for a comment), a comment's `actor` and `created_at`, the start of its plain body, and its headings' places in that body as JSON; an issue's type in lower case, assignee (as written and folded), labels folded as JSON, its place in the manual order and the fields its file breaks (`unread`), for search filters; a comment's row is answered with its issue's ID and title, joined at query time; a row whose `blocked_by` isn't a list of texts is left out of `issueLinks`, so that file is read) `texts` (the FTS5 table: ID or path,
  title, labels, headings, plain body), `links` (each issue entry's `documents` in NFC: the reverse links `doc show` lists, removed with their entry) and `deps` (each issue entry's `blocked_by`, for counting the issues an issue blocks when ranking).
- **No secrets** ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-search-index)): before an entry is written, every match of core's secret detector (`maskSecrets`), and the running service's token, is replaced in each text it stores (title, assignee, labels, actor, links, headings and every `texts` column) by `•` repeated to the same length.
  So a search for a secret finds nothing, no snippet or title shows one, and headings keep their places in the body.
- **Answering:** the exact rows, then the text matches in [core's order](../../core/docs/search.md#answering) (title, then headings and labels, then the rest; more links first in each; then bm25), paged in SQL; FTS5's `highlight()` marks the whole body and title of only the rows of the page, for core to cut snippets from.
  [Filters](../../core/docs/search.md#filters) are SQL over `entries` in the same query, exact rows included; with no words, every row a filter keeps, issues by their place. With a filter, the answer also counts each kind, lists the types in use when a type is asked, and counts each filter's values when facets are asked.
- **Stamps:** each file's `lstat` inode, size, modification and change time.
  A search lists the files in scope, compares stamps, reads only new and changed files, and applies the changes and its query in one `BEGIN IMMEDIATE` transaction, each change only where the stored stamp is still the one it saw.
- **Made with mode 0600** before SQLite opens it, after removing a stale `-journal`, `-wal` or `-shm` beside it; a looser mode on ShipFR's own file is set back to 0600.
- **A file that isn't ShipFR's current index** is handled by its state (ADR 0011's table): damaged or older is rebuilt with the warning `index.rebuilt`;
  newer, another program's database, a link, a folder or an unwritable file is left exactly as it was while searches answer from an index in memory (`index.bypassed`); `index rebuild` replaces a newer one and refuses the rest with `store.index_unavailable` (`details.reason`).
  Deleted while open, it is opened again.
- **Busy:** a transaction waits up to 5 s for another process, then the search answers from memory with a warning; `index rebuild` fails with `store.locked`.
- **No FTS5** in Node's SQLite: search and the index commands fail with `store.index_unavailable` (`no_fts5`). Official Node.js builds of every version ShipFR runs on have it on macOS and Linux.

## The activity log, `activity.sqlite`

Who changed what and when, one row per attributed change, for `shipfr activity`, MCP's `activity_list` and the web app's Activity pages ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md)).
It is this machine's only: it is never in a project, never committed, and nothing else depends on it, so deleting it (with ShipFR stopped) clears the history and loses nothing else.

- **Written by** core's event sink (`createActivitySink`) through `createFileActivityStore`: the service for every change it makes or its reconciler sees (outside changes included), and the in-process CLI for its own writes.
  The first entry creates the data folder (0700) and the file (0600, opened exclusively) before SQLite opens it. Reads never create or migrate it.
- **Format:** SQLite through `node:sqlite`, `PRAGMA application_id` `0x53485041` ("SHPA"), `PRAGMA user_version` 7 (2 added the `git_link` column, ADR 0028; 3 added the review columns, 4 the `evidence` column and 5 `move_override`, an override's reason and review, ADR 0026; 6 `allow_secret`, ADR 0033; 7 `via`), WAL (`-wal` and `-shm` beside it) and `synchronous NORMAL`.
  One table, `activity`: `seq` (`INTEGER PRIMARY KEY AUTOINCREMENT`, the order and the paging cursor), the entry's time (as text and milliseconds), project UID and key, kind, origin, actor and agent (each also folded to lower case for the filter), issue UID, ID and file, document path, mount and previous path, comment ID, execution ID and outcome, the changed fields as JSON, a move's from and to, a Git link (JSON), a review's ID and decision, an evidence record (JSON: its ID, outcome, provenance and criteria), a move's override (JSON: its reason and review), and `allow_secret` (0 or 1: the write added a secret because it said `allow_secret`) and `via` (`web` for an edit made in the browser, else null).
  The first write migrates an older log in place in one transaction, keeping its entries; a read never does, and reads its rows without what the later columns hold. An older ShipFR then finds a newer schema and shows activity as unavailable ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md#2026-12-06-overrides-and-schema-5-ship-3295)).
  Indexes on project, folded actor, folded agent (each with `seq`) and time. No titles or bodies: titles are read from the index or the files when the log is read.
- **Retention:** 90 days and 100,000 entries by default, or `config.json`'s `retention.activity_days` and `activity_entries`, asked at each entry (the store's `retention` option). Recording prunes at most once an hour per process, and at once when either value changed, by the new entry's time: rows older than the days, then the oldest beyond the entries. `activity_days` 0 records nothing, so nothing is pruned; a `config.json` that can't be read keeps the defaults. `activity_kinds` is applied by core's sink, before the store.
- **Recording never fails a write.** It runs inside the write's project lock with a 5 s busy timeout. A file ShipFR can't use (`unreadable`, `not_a_file` (a link or folder), `not_a_database`, `foreign` (another program's `application_id`), `newer_schema`, `damaged` (fails `quick_check`)) is left exactly as it was and the entry skipped; it is checked again only when the file's `lstat` changes. A busy file skips that entry. The service logs the first skip of each reason.
- **Reading:** opened read-only. No file, or an empty one, reads as no activity (an empty page); one that can't be used answers an empty page with the warning `activity.unavailable`.
  A page is one query: the projects in scope, the actor (actor or agent, any case), the kinds, `seq` below the cursor, newest first, one row more than the limit to tell whether there are older ones. A row of a kind this build doesn't know is skipped.
- **Two writers** (the service and a CLI, or two CLIs) share it through SQLite's locking; the store's tests write from two processes at once and find every entry once.

## The write journal

Every write to an issue file, keyed or not, is recorded in `runtime.sqlite` before the file is touched and until the write has finished (steps 4 and 6 of [the write path](../../../ARCHITECTURE.md#the-write-path)),
so a process killed at any step (a crash, a power cut, `kill -9`) leaves the issue consistent and the next write knows what to finish.

**An entry** (table `writes`) holds the operation (`issue.create`, `issue.edit`, `doc.mount`, `doc.unmount`, `workflow.use`, `execution.start`, `execution.append`, `milestone.create`, `milestone.edit`, `epic.create`, `epic.edit`, `cycle.create`, `cycle.edit`, `release.create`, `release.edit`, `workflow.create`, `import.backlog` (the Backlog.md import's files and descriptor writes), `import.bundle`, `import.config` and `import.init` (the bundle, CSV, JSON and Markdown imports' files and config file), `issue.next`, `cycle.move-unfinished`,
or `issue.submit` for a submit's status write; `project.upgrade` for one file of a format upgrade, its file named relative to `.shipfr/`, settled forward or back by its revision; `project.fork` for a fork's descriptor write ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)), under the fork's new UID with the copy's folder and the old UID in its plan; `evidence.remove` and `execution.remove` for one file `shipfr prune` removes, below), the idempotency key (or none), the project UID, the issue's UID and ID (none for a descriptor write), the file name in `.shipfr/issues/` (`project.md` for a descriptor write, in `.shipfr/`), the revision an edit expects (none for a create:
the name must be free), the revision of the bytes it writes, the names of its temporary files, for a keyed edit the result as known before the write, and when it started.
A finished write's entry is deleted, so the table holds only interrupted writes.
The store reads an entry naming any operation core journals (a table typed over the whole `KeyedOperation` union) and calls any other damaged (`store.runtime_invalid`), so an operation core adds is never read as damaged.
Until 2026-12-09 the list missed the imports, `issue.next`, `cycle.move-unfinished` and `workflow.create`, so one of those killed mid-way left `runtime.sqlite` read as damaged and every write waiting.

**A write,** under the project lock:

1. Core settles the project's interrupted writes (below), then takes the idempotency key, if any.
2. The writer computes the new bytes and picks its temporary file names, then records the entry (one transaction). If that fails, nothing has been touched.
3. It writes the temporary files, then renames (an edit) or links and renames (a create), as in the two sections below.
4. The entry is deleted and the key completed with the result (or freed, if nothing was written) in one transaction.

**Settling, when the service starts and before the next write to the project.** Under the project lock, so any entry found belongs to a process that died (a live writer holds the lock), in the service and in-process alike. It happens at two moments:

- **When the service starts,** for every registered project with an `open` entry, once it listens and before it watches the projects or writes its record, so no client reaches it before and the watching starts from the settled files.
  Finding which projects have one only reads `runtime.sqlite` (a missing file is not created), so a start with nothing open costs nothing.
  A project that is paused ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md)), whose folder can't be read, that is no longer registered, or whose lock or files fail is left for its next write; the service log has a line for each project settled or left.
  A start with one interrupted write in each of 5 projects took about 50 ms longer.
- **A fork's entry** names a UID that isn't registered until the fork is, so a start leaves it (`not registered`).
  `openForks(folder)` reads the open `project.fork` entries that record a folder, without writing: `project add` in that folder settles them first, backward while the folder still holds the old descriptor, and forward once it registers the new UID.
- **Before the next write to the project,** from any client, in-process or through the service, which also covers a CLI write killed while a service runs. The in-process CLI settles only there: its reads never open `runtime.sqlite` for writing.

Reads never settle anything. For each entry the file is read now:

| The file has | So the write | ShipFR |
| --- | --- | --- |
| The new revision | Landed | Rolls forward: for a create stopped after its link, the never-linked copy takes the name (the same bytes, so the same revision); the temporary files go; the key gets the result the write would have returned (see below) |
| The expected revision (a create: no file at the name) | Never landed | Rolls back: the temporary files go and the key is freed, so the same call runs again |
| Anything else, or an edited file is gone | Can't be told: the file changed meanwhile | Leaves the file as it is, removes the temporary files, keeps the key `pending`, and marks the entry `blocked` with the revision it found |

A write rolled forward returns what it would have: an edit's result from the entry, with `updated_at` read from the file, and a create's read back.

Settling removes only names that are the writer's temporary files for that entry's file (`.<name>.<pid>.<8 hex>.tmp`) and regular files, so a tampered entry can't delete anything else.
It publishes no event: a rolled-forward file holds the bytes it held, and temporary files are never listed or watched ([ADR 0006](../../../docs/adr/0006-watching-project-files.md)), so a watching service reports nothing for it, and a change it already reported before the crash is not reported again.

**A blocked issue.** Writes to that issue (found by its file name or its UID, so a rename doesn't escape it) fail with `conflict.write_interrupted` (exit 4), naming the issue, the file, when the write started, the three revisions and the key; a retry with the write's key gets the same error.
Other issues and new issues stay writable.
An edit that passes the issue's current revision, as `issue show` prints it (`--expected-revision`, MCP's `expected_revision`), clears the block: its caller has seen the file as it is.
It may change nothing (`shipfr issue edit ATL-42 --expected-revision sha256:…` alone only checks the revision).
The write's key stays `pending` until it expires.

**The descriptor**: `doc mount`, `doc unmount` and `workflow use` (`editDescriptorFields`, which changes only the `workflow` value's bytes or inserts it before the closing `---`, and writes nothing when the value is already there) replace `.shipfr/project.md` as an edit replaces an issue file,
and are journaled and settled the same way: rolled forward or back by the descriptor's revision, or blocked when it changed meanwhile.
A blocked descriptor write blocks only the next mount or unmount (`conflict.write_interrupted`, cleared by one with the descriptor's current `--expected-revision`); issue writes are unaffected.
Settling removes only the writer's own temporary files of `project.md` in `.shipfr/`.

**A prune's removal** (`removeRecordFile`, [ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#shipfr-prune)) is one entry per file: its path relative to the project (`.shipfr/evidence/ATL-42-ev3.md`, only `.shipfr/evidence/` or `.shipfr/executions/`, never hidden or nested), the listed digest as the expected revision, an empty new revision, one temporary name and no issue UID, so it never blocks an issue's writes.
The store reads the file and compares its digest, records the entry, renames the file to its temporary name, hashes that, and unlinks it only at the listed digest. A file changed in between is put back under its name if that is free, by a link or, where links are refused (`EPERM`, `ENOTSUP` on exFAT or a network share), a rename; else it is left under the temporary name, which the answer names as `prune.kept_aside`, and the entry ends with nothing deleted. A hash or delete that fails after the move puts the listed file back the same way and answers `kept`: nothing after the move throws.
`listRemovalTemps` lists the hidden temporary files left in the two folders, for `shipfr diagnostics`.
`readRemoval` tells settling what is at each name, and `dropRemovalTemp` removes the temporary file only when it holds the listed bytes, answering the name of one it leaves:

| It finds | So the removal | ShipFR |
| --- | --- | --- |
| No file; the temporary file at the expected revision, or none | Landed | Rolls forward: the temporary file goes, then the entry; no activity entry |
| The file at the expected revision, no temporary file | Never landed | Rolls back: the entry goes, and the next prune lists the file again |
| No file; a temporary file of another revision | Moved aside, then changed | The temporary file stays, warned as `prune.kept_aside`: the entry is replaced by one keeping the warning until a write's answer carries it |
| Anything else (the file changed, or restored beside its moved copy) | Can't be told | Both stay, and the entry is `blocked` until a prune that lists the file as it is now |

**Limits.** A create rolled back because its file is gone can't tell a write that never landed from an issue someone deleted just after it was created; a retry with the same key creates it again.
Without a service, settling waits for the next write to the project, so interrupted writes in a project nobody writes to stay recorded until the service next starts (reads are unaffected).
Temporary files left by v0.3 and earlier crashes are in no entry: listings skip them and they are safe to delete by hand.
Each write costs two more short SQLite transactions and one indexed read.

## Claims

A claim gives one holder a lease on one issue ([ADR 0009](../../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md)).
Table `claims` has one row per issue (project UID, issue UID): the generation, the state (`held`, `released` or `revoked`), the actor and `via` as shown, the holder's agent profile and MCP session ID when it sent them (schema 5; null otherwise, and in rows from before),
the SHA-256 of the holder's token (never the token), the lease length, when it was claimed, renewed and ends (`expires_at`), and when and by whom it ended.
A row is kept after a release or revoke, so the generation only grows.
Table `claim_clock` holds one high-water time.

- **One transaction per call.** Claim, renew, release and revoke each read the row and the high-water time and write the outcome in one `BEGIN IMMEDIATE`; core decides inside it, reading the clock there, so two processes racing for one issue give one owner.
  A claim and a revoke also hold the [project lock](#project-locks), so a claim never lands between a fenced edit's check and its write; renew and release take none.
- **Leases end lazily.** A claim is live while now < `expires_at`; nothing runs when it ends. Live leases need no running service: the service still exits when idle, and a claim made in-process is honoured through the service and the reverse.
- **The clock.** Each claim call raises the high-water time to the clock's time. A clock up to 1 s behind it is jitter: the high-water time stands. A clock more than 1 s behind ends every live lease, and the high-water time resets to the clock, so a step back never lengthens a lease.
- **Reading a claim** (`issue show`, MCP's `issue_show`, the web) uses the open connection when the process has one.
  Otherwise it opens `runtime.sqlite` read-only, and only if it exists: it never creates or migrates it.
  A v2 file has no claims.
  An unreadable, foreign or newer file gives the warning `claims.unavailable` and no claim; the issue is still shown.
  A read-only connection to a WAL database leaves empty `-wal` and `-shm` files beside the store if there were none: those are SQLite's side files; the store's bytes don't change.
- **A dry run** (`peekFence` and `peekInterruptedWrites`) reads the fence and the project's journal entries by the same rules: the open connection when the process has one, else read-only and only if the file exists (none when it doesn't), never creating or migrating it.
  A foreign or newer file fails as the write would.
- **Reading a project's claims at once** (`readClaims`, for lists and ready work) follows the same rules in one read transaction on the same connection:
  the project's `held` rows, the high water and the epoch, so a list opens `runtime.sqlite` at most once (and not at all when it doesn't exist), whatever its length.
  Core keeps only the live ones (`liveClaims`).

### The fence and the claim epoch

As [ADR 0009](../../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md#since-ship-126-the-fence-and-the-claim-epoch) says, a write that sets a protected field (`status` and the blocked keys) reads the issue's claim under the project lock,
after the journal is settled and before the file is touched (`readFence`), and core refuses it unless the caller holds the live claim or nobody does.

- **`claims.epoch`** stamps each claim with its project's epoch when it is granted. A claim is live only while its epoch is the project's current one.
- **`claim_epochs`**: one row per project that has moved on (`project_uid`, `epoch`, `rotated_at`, `reason` `recovery` or `reset`, `rotated_by`); a project without a row is at epoch 1. A reason the store doesn't know reads as damaged (`store.runtime_invalid`).
- **`claim_holders`**: the digest of every holder that was granted each issue, with the generation it got, so a holder that lost the issue to a newer claim is told `superseded`, not `never`. Only digests, as in `claims`.
- **Rotation** (`rotateEpoch`) raises the epoch by one and counts the claims it ended, in one transaction.
  `keep` names claims to take along to the new epoch (issue UID and when the write began): only one held in the epoch before, with its lease running and granted no later than that, moves, and it isn't counted ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)).
  It runs when settling the journal found a write that was open (its process died mid-way), before that write is settled, and on `project reset-claims`; both under the project lock.
  A clean stop, an idle exit or a clock step never rotates it.
- **v3 to v4** adds the column (every existing claim at epoch 1), the two tables, and a `claim_holders` row for each existing claim's holder. A read of a v3 file still works read-only: every claim there is epoch 1.

### Executions

Table `executions` (schema 5): one row per execution started on this machine, kept after it ends:
its `uid`, `project_uid`, `issue_uid`, `id` (`ATL-42-e1`), `file` (relative to the project root), the claim `generation` it holds, `agent` and `session`, `started_at`, `last_seen_at` (the holding session's last call on the issue), and `ended_at` and `outcome` once it ends.
Schema 6 adds `worktree_path` and `common_dir`: the absolute work tree and common Git directory of its latest place read from Git on this machine, null when told or unknown ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)). They are set with the row on open, and by `placeExecution` on a row with no end; they never reach a file.
Whether an execution is live is read from here and the claim, never from its file ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#states-and-liveness)).

- **In the claim's transaction.** Opening one inserts its row, and a release, revoke or claim that ends one sets its end, in the same `BEGIN IMMEDIATE` as the claim change (`updateClaim`'s decision carries them).
  An end is set once: the first stands.
  `touchExecution` moves `last_seen_at` of a row with no end.
  A resume grants the claim to the new session's token at the next generation and, in the same transaction, moves the row with no end to that `generation`, the session's `agent` and `session`, and `last_seen_at` (the decision's `resume`);
  the old token keeps its earlier generation in `claim_holders`, so its next call is answered `superseded`.
  No schema change.
- **Reading** (`readExecutions`, for `execution list` and `show`) follows the rules of [reading claims](#claims): one read transaction, read-only when this process hasn't written, never creating or migrating the file; a file before schema 5 has no executions.
  It gives every row of the project, every claim of the project (ended ones too), the high water and the epoch.
  `readClaim` and the fence's `readFence` also give the issue's rows.
  `readExecutions` and `readClaim` also give the project's open `execution.append` journal entries, as file name and new revision (`appending`): a submit's stays open until its row has the end.
- An outcome the store doesn't know reads as damaged (`store.runtime_invalid`).

The files themselves are project content:
`.shipfr/executions/<id>.md`, created by a hard link like a new issue (never replacing one) and appended to by an atomic replace guarded by the revision read under the lock, both journaled and settled like issue writes ([appending to an execution file](#appending-to-an-execution-file)).
A rolled-forward execution write frees its key, except a keyed progress or handoff append, whose entry carries the answer planned before the write: its key gets that answer, so a resend never appends twice.
A rolled-forward `issue.submit` entry frees its key too: the submit's status was its first step, and the same submit run again finishes the rest.

### Runner check-ins

Table `runner_checkins` (schema 7): one row per project, runner name and instance (`''` when the runner names none), with `seen_at`, the time it last checked in with `control list --runner` (MCP's `control_list` with `runner`) ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)).
`checkInRunner` reads the previous time and writes the new one in one `BEGIN IMMEDIATE` transaction, and returns the previous one, which `to_stop` counts ends from.
`readRunnerCheckins` reads them as claims are read: read-only, never creating or migrating the file; a file before schema 7 has none.
A control's `runner_unseen` is judged against these rows.

### Decisions given here

Table `decisions`: one row per `approved`, `changes_requested` or `reopened` review ShipFR sealed on this machine ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)).
It holds the project's, the review's and the issue's UID, the review's ID, the decision, the plan revision (null for a reopen of an issue without a plan), the actor and `created_at`. It never holds the reason or the plan's text.

- **Not part of a version.** The table can be missing from a file at version 7: only an older ShipFR has written it so far.
  Every opening for a write makes it when it is missing (`CREATE TABLE IF NOT EXISTS`), after the migrations, and `user_version` stays as it is, so an older ShipFR goes on using the file and passes the table over.
  A later schema version that changes the table must first make it, since the file it starts from may not have it.
- **Writing:** `endWrite` inserts the rows in the transaction that removes the write's journal entry, so a decision is on record exactly when its file was put in place. An interrupted write that landed is settled with the same rows, read back from its review files.
- **Reading** (`readDecisions`, by project and issue) follows the rules of [reading claims](#claims): read-only, never creating or migrating the file. A file without the table has none.
- **Kept** for good, about 430 bytes each with their indexes; unregistering a project keeps its rows. A backup leaves them out.

### Controls given here

Two tables, for the controls and the answers ShipFR sealed on this machine ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-control-given-here-outlives-its-file-ship-749)):

- **`controls`:** one row per cancel or retry: the project's, the control's, the issue's and the attempt's UID, the control's ID and kind, the actor, agent profile and surface, and `created_at`. The attempt a retry was started as comes from [the starts](#starts-made-here).
- **`control_answers`:** one row per acknowledgement: the project's, its own, the issue's and the control's UID, the control's ID, the outcome, the runner it named, the actor, agent profile and surface, and `created_at`.

Neither holds the reason; a row takes about 0.4 KB. They are made, written, read (`readControls`, by project or by issue), kept and left out of a backup as the [decisions](#decisions-given-here) are.
`endWrite` writes a row with the end of the control's or acknowledgement's file. An interrupted write that landed is settled with the same rows, read back from the file.

### Starts made here

Table `execution_starts`: what each attempt was started with on this machine ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-started-here-outlives-its-file-ship-751)).
One row per attempt: the project's and the attempt's UID, the actor and surface, the runner's name, instance and controls, the dispatch key, `retry_of`, and `retry_uid`, the UID of the retry whose ID is the key.
The issue, the ID, the file and the times are in the attempt's row in [`executions`](#executions), and every read of that table brings the start along.

- **`retry_uid`** is set as the row is written: the retry given by then with that ID that no attempt has started, of the attempt's own issue first. `readControls` reads a retry's `startedAs` through it.
- **Written** by `endWrite` with the end of the attempt's file, once. An interrupted start that landed is settled with the same row, read back from the file. A row in `executions` without one is a start whose file never landed, or an older ShipFR's.
- It is made, kept and left out of a backup as the [decisions](#decisions-given-here) are, and takes about 0.3 KB.

### Holder tokens, `holders/`

The CLI's claim tokens: one file per actor, named by the SHA-256 of the actor's name, holding 32 random bytes in base64url.
The folder is 0700 and each file 0600, so only the user can read them, as with the service's token.
A file is written to a temporary name, flushed and linked to its name, so it is created complete and never replaced: two commands racing for a new actor's token end with the same one.
A file that isn't a regular file or doesn't hold a token is refused with `io.failure` and never repaired; moving it aside gives the actor a new token, and its earlier claims can then only expire or be revoked.
An MCP server's token is made per process and never written anywhere.
`issue edit --status` sends its actor's token only when the file already exists (`existingToken`); it never creates the folder or a file, so an edit by an actor that never claimed leaves the data folder as it was.

## Replacing an issue file

`editIssueFields(root, name, { fields, body?, lines?, expectedRevision })`, called by core under the project lock with the values that differ and the body, if asked, or line edits of the body (acceptance criteria; one write for everything):

1. **Check the entry** with lstat: it must be a regular file, not a symbolic link, with one hard link (a rename would split others from it), and writable by this user (a person's read-only file is respected). Otherwise `io.failure` naming why, and nothing is touched.
   A second name that [a create left](#creating-an-issue-file) is removed first.
2. **Read** it with `O_NOFOLLOW` and `O_NONBLOCK`, at most `limits.document_bytes`, and call `@shipfr/markdown`'s `editSource` with the expected revision: a revision mismatch is `stale`, a file the splice can't edit `refused`, the same values `unchanged`.
   An edit that would make the file larger than `limits.document_bytes` (the most ShipFR reads) is `limit.exceeded`, with `path` relative to the project, and nothing is written.
   Nothing is written in those cases.
   `written` carries the keys whose bytes changed and the body as written.
3. **Write the new bytes** to `.<name>.<pid>.<random>.tmp` beside the file (O_EXCL, so never over anything), set the old file's mode explicitly (so the umask can't change it), fsync and close.
4. **Look once more,** right before every try of step 5: read the file again; if its revision is no longer the expected one (an editor saved meanwhile), remove the temporary file and report `stale`.
5. **Rename** the temporary file over the issue file, then fsync the folder.

A failure at any step removes the temporary file and reports `io.failure` with the reason (for example `EACCES` for a read-only folder, `ENOSPC` for a full disk, or on Windows a file another program holds, [after its retry](#writing-safely)); the old file is complete, since it is only ever replaced by a rename.
A folder fsync that the platform can't do (Windows) is ignored, as the rename has happened.

**Crashes.** The entry is recorded between steps 2 and 3, with the temporary file's name.
A crash before step 5 leaves the old file complete and the temporary file; a crash after it leaves the new file.
Either way the next service start or write to the project settles it ([the write journal](#the-write-journal)): rolled back or forward, and the temporary file removed.

**Limits:** the rename gives the file a new inode, so its owner (when another user owns it), ACLs and extended attributes are not carried over; only the mode is. The gap between step 4 and step 5 is microseconds but not zero: an editor saving in exactly that gap loses its change.
Linux and macOS try the rename once, so there is one such gap.
Windows has one before each try, but refuses the rename while the editor has the file open, so only a save that opens, writes and closes the file inside a gap is lost.
A document's removal or move, a view's removal and an undone import have the same gap.

## Creating an issue file

`createIssueFile(root, name, { fields, body })`, called by core under the project lock with the name and keys it chose:

1. **Check the name:** a plain `*.md` name not starting with `.`; otherwise `io.failure`.
2. **Build the bytes** with `@shipfr/markdown`'s `formatNewFile` (UTF-8, no BOM, LF, the body's CRLF written as LF). A file over `limits.document_bytes` is `limit.exceeded`.
3. **Make `.shipfr/issues/`** when it is missing (`.shipfr/` must exist: it holds the descriptor). An `issues` that is a file fails with `io.failure`.
4. **Write two temporary files** `.<name>.<pid>.<random>.tmp` in `issues/` with the same bytes, each O_EXCL, mode 0644 less the umask, fsynced and closed: the claim and the copy.
   A file core prepared with a modification time (`PreparedFile.modifiedAt`) gets it on both now, so the file has it from the moment it is there and a kill leaves none with another.
5. **Hard-link the claim to the name.** The link fails if a file has the name, so nothing is ever overwritten: the result is `exists` and core numbers again. The claim's name is then removed.
6. **Rename the copy over the name,** if the name still holds the linked file (same device, inode, size and modification time).
   If it doesn't (someone wrote or replaced it since the link), or the rename fails, the file in place stays and the copy is removed; the result is still `created`.
   Then the folder is fsynced.

A failure up to and including the link is `io.failure` with the reason; no new file and no temporary file are left, and an `issues/` folder this call made is removed again. The same create writes the descriptor (`project add --init`).

**Why the copy.** On macOS a file that was ever hard-linked gives no `fs.watch` event when it is deleted, so with the link alone a person deleting an issue ShipFR had created was seen only at the service's 60 s sweep.
Measured on macOS 27.0.1 (APFS, Node 26.13.1): deleting a linked file gave no event in 10 of 10 tries, and still none after a stat, open, `utimes`, `chmod`, a rename to itself or away and back; a never-linked file renamed over the name gave the event 10 of 10.
Cloning (`copyFile` with `COPYFILE_FICLONE_FORCE`) is not available in Node on macOS (ENOSYS).
Linux was never affected; the same code runs on every platform.
The cost is one more small write and fsync per create: a median of about 17 ms per create against 11 ms on that Mac (five runs of 200 creates each through `createIssueFile`).

**Crashes and gaps.** The entry is recorded between steps 2 and 3, with both temporary files' names.
At every step the name is absent, or holds the complete claim, or the complete identical copy; never a partial file.
A crash before the link leaves the name free and is rolled back; one after it is rolled forward, the copy taking the name if it hadn't yet ([the write journal](#the-write-journal)); either way the temporary files are removed.
The link and the rename are two calls, so two gaps remain, each microseconds: a write landing between the link and the check is kept (the copy is dropped), but one landing between the check and the rename is replaced by the copy, as in an edit's last gap ([above](#replacing-an-issue-file)).
Each gap is there again before each try on Windows, which looks at the file again before it.
After the rename the file's modification time is the copy's, which is what `create` reads back and reports as `updated_at`.

**A second name left behind.** A kill can leave the claim's name: a second hard link to the file, which a replace would refuse.
So can a program on Windows that holds the file by both its names (a scanner that looks at the temporary file, then at the new one) for longer than the clean-up waits; held by one name only, Windows still lets the other change, and the file has one name in the end.
The next write of the file removes it (`clearLeftover`), and only when all of this holds: the file has exactly two names, the other is in the same folder and has the form of step 4's names, and it is the same file by its device and file number (read as 64-bit integers, which Windows' need).
It is looked for again before each try of the removal.
Any other second name is someone's own: the write is refused, with a hint on how to find it.

**Limit:** a file created by an earlier version keeps the silent delete on macOS while the system keeps that file's inode cached (how long was not measured); the service's sweep still reports it within a minute. ShipFR doesn't rewrite such files.

## Appending to an execution file

`appendExecutionFile(root, name, { entry, end?, expectedRevision })` ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#writing-safely-with-concurrent-writers)), called by core under the project lock:
the file is checked as an issue file is before a replace (a regular file, one hard link, writable), read, and refused as `stale` when its bytes are no longer the revision core read;
`@shipfr/markdown`'s `appendExecutionEntry` gives the new bytes (the entry after the last byte; with `end`, `ended_at` and `outcome` inserted before the closing `---` first).
Bytes past `limits.document_bytes` are `too_large` (core answers `execution.full`) and nothing is written.
Then the plan is journaled and the file replaced atomically, looking once more just before the rename, as for an issue.
`createExecutionFile` creates `.shipfr/executions/` when missing and a new file as [creating an issue file](#creating-an-issue-file) does; `settleExecutionWrite` settles an interrupted one there.
`listExecutionFiles` and `readExecutionFile` read as for issues: `.md` names not starting with `.`, no symbolic links followed.
`readExecutionTexts` gives every listed file's bytes as text, unparsed (null for one that isn't a regular file), so a dispatch key is looked for without parsing every file ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)).

## Milestone files

`listMilestoneFiles`, `readMilestoneFile`, `createMilestoneFile`,
`editMilestoneFields` and `settleMilestoneWrite` ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md)) do for `.shipfr/milestones/<id>-<slug>.md` what the issue functions do for `.shipfr/issues/`: list the `.md` names,
read one without following a symbolic link, create one by a hard link (never replacing a file, creating the folder when missing), splice changed values into the bytes read at the expected revision, and remove an interrupted write's temporary files.
Core decides every value and rule ([milestones](../../core/docs/milestones.md)).

## Epic files

`listEpicFiles`, `readEpicFile`, `createEpicFile`, `editEpicFields` and `settleEpicWrite` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#epics-ship-156-calls-1-to-3)) do the same for `.shipfr/epics/<id>-<slug>.md`, journaled as `epic.create` and `epic.edit`.
Core decides every value and rule ([epics](../../core/docs/epics.md)).

## Cycle files

`listCycleFiles`, `readCycleFile`, `createCycleFile`, `editCycleFields` and `settleCycleWrite` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#cycles-ship-157-call-4)) do the same for `.shipfr/cycles/<id>[-<slug>].md`, journaled as `cycle.create` and `cycle.edit`.
Core decides every value and rule, overlaps included ([cycles](../../core/docs/cycles.md)).

## Release files

`listReleaseFiles`, `readReleaseFile`, `createReleaseFile`, `editReleaseFields` and `settleReleaseWrite` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md)) do the same for `.shipfr/releases/<id>-<version slug>.md`, journaled as `release.create` and `release.edit` (a ship and a roll back are edits).
A list or mapping a ship inserts (`shipped`, `source`) is written in block style. Core decides every value and rule ([releases](../../core/docs/releases.md)).

## Saved view files

`listViewFiles`, `readViewFile`, `createViewFile`, `editViewFields` and `settleViewWrite` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-saved-views-as-built-ship-33711)) do the same for `.shipfr/views/view-<n>-<slug>.md`, journaled as `view.save` and `view.edit`; a new view's query is a block mapping with each list on one line.
`removeViewFile` deletes one view file, and only after reading it at the revision core expects and checking that revision once more just before the unlink: a file changed since is `stale` and stays, a file already gone is `missing`. It is journaled as `view.remove`. Core decides every value and rule ([views](../../core/docs/views.md)).

## Comment files

`listCommentFiles`, `readCommentFile`, `stampCommentFiles`, `createCommentFile` and `settleCommentWrite` ([ADR 0021](../../../docs/adr/0021-comments-are-one-markdown-file-each.md)) do for `.shipfr/comments/<issue ID>-c<n>.md` what the issue functions do for `.shipfr/issues/`:
list and stamp the `.md` names not starting with `.`, read one without following a symbolic link, create one by a hard link (never replacing a file: an existing name is `exists`, and core takes the next number; the folder is made when missing), and remove an interrupted write's temporary files.
There is no function to change or remove a comment.
Core decides every value, the number and the order ([comments](../../core/docs/comments.md)).

`listGitLinkFiles`, `readGitLinkFile`, `stampGitLinkFiles`, `createGitLinkFile` and `settleGitLinkWrite` ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md)) do the same for `.shipfr/git-links/<issue ID>-g<n>.md`, creating the folder with the first link; core decides every value ([Git links](../../core/docs/git-links.md)).

## Review files and the review key, `review.key`

`listReviewFiles`, `readReviewFile`, `stampReviewFiles`, `createReviewFile` and `settleReviewWrite` do for `.shipfr/reviews/<issue ID>-r<n>.md` what the comment functions do for `.shipfr/comments/` ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)).
`editIssueFields` with `reviews` (an override's, a reopen's, or both in that order) writes them with the issue edit: their temporary files are journaled with the issue's (as `reviews/<temp>`), each is linked into place in turn (`review_exists` when a name is taken, the ones already linked taken back, nothing written), and the issue file's replace commits them all; a stale or failed replace takes them back, and `reviewRevisions` are the review files' revisions, in order.
`undoReviewWrite` takes back the review of a killed write whose issue never moved, only when a temporary file of the write is the same file or holds the same bytes ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-overrides-as-built-ship-3295)).
There is no function to change or remove a review. Core decides every value and whether a review counts ([reviews](../../core/docs/reviews.md)).

`createReviewSeals(dataFolder)` is core's `ReviewSeals`: `seal(message)` answers `hmac-sha256:` and the hex HMAC-SHA256 of the text with the key, and `check(message, seal)` answers `verified`, `bad_seal` or `no_key`, comparing in constant time.

- **The key** is `review.key` in the data folder: 32 random bytes, mode 0600. The first seal makes it: the bytes go to a temporary file created exclusively at 0600, which is linked to `review.key` and removed, and the folder is synced; if another writer linked one first, that key is used. So two writers at once seal with one key.
- **Read on every call,** never kept in memory, never printed, logged, sent or put in a project or an answer. A check never makes it.
- **Never used or replaced** when `review.key` isn't a regular file of 32 bytes (a link, a folder, the wrong length): a seal is refused (`io.failure`, nothing written) and a check answers `no_key`. A looser mode is set back to 0600.
- **Deleting it** makes every review this machine sealed unverified (`no_key`, then `bad_seal` once a new key is made with the next review). Copying it to another machine makes that machine trust these reviews.
- **Trusted keys:** `check(message, seal, subject)` also tries the keys in [`review-keys/`](#trusted-review-keys-review-keys) whose record lists the subject. Only `review.key` ever seals.
- **A backup carries it** as `shipfr-backup/review.key` (mode 0600 in a 0600 zip) unless `--no-review-key`, read through `createBackupKeyReader` ([backups](#backups-backups)); answers name it by `key_id` only.

## The browser key, `browser.key`

`createBrowserKey(dataFolder, { ownerUid? })` is the service's `BrowserKey`: `read()` answers `{ key }`, the 32 bytes in base64url, for `GET /v1/web/key`. The web app seals the two cookies that hold private text with it, the names a person goes by and where they were in each project ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-browsers-private-preferences-are-sealed-call-3)).

- **The key** is `browser.key` in the data folder: 32 random bytes, mode 0600, made with the first read as `review.key` is (a temporary file created exclusively at 0600, flushed, linked into place and removed, then the folder synced); if another reader linked one first, that key is used.
- **Read through one descriptor:** opened with `O_NOFOLLOW` and `O_NONBLOCK`, then checked (`fstat`), read and set back to 0600 (`fchmod`) on that descriptor, so a link swapped in meanwhile is never followed and a FIFO never waited on.
- **Never used or replaced** when it isn't a regular file of 32 bytes owned by the user (`ownerUid`, the process's own by default): `read()` answers `store.browser_key_invalid` with `details: { path, reason }`, `reason` `not_a_file` (a folder, a link, a FIFO), `wrong_size`, `not_owned` or `unreadable` (it can't be read or made). A looser mode is set back to 0600.
- **Never printed, logged or put in a project.** It goes only to the owner's own page, which keeps it in memory.
- **Deleting it** only resets the two preferences: the page can't open the old cookies, clears them, and a new key is made with the next page load. A backup leaves it out ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#kept-and-left-out)).

## Evidence files

`listEvidenceFiles`, `readEvidenceFile`, `stampEvidenceFiles`, `createEvidenceFile` and `settleEvidenceWrite` do for `.shipfr/evidence/<issue ID>-ev<n>.md` what the comment functions do for `.shipfr/comments/` ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence)).
There is no function to change a record, and no key: evidence isn't sealed. Only `shipfr prune` removes one, through `removeRecordFile` (the write journal, above). Core decides every value, its provenance and whether it is stale ([evidence](../../core/docs/evidence.md)).

## Request files

`listRequestFiles`, `readRequestFile`, `createRequestFile` and `settleRequestWrite` do for `.shipfr/requests/` what the comment functions do for `.shipfr/comments/` ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md)): a request is `<issue ID>-q<n>.md`, and its resolution `<request ID>-resolution.md`, created by the same hard link under that fixed name, so of two answers at once only the first is made and the second is `exists`.

`listControlFiles`, `readControlFile`, `stampControlFiles`, `createControlFile` and `settleControlWrite` do the same for `.shipfr/controls/` ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)): a control is `<execution ID>-c<n>.md`, and its acknowledgement `<control ID>-ack.md`, created by the same hard link under that fixed name, so of two acknowledgements at once only the first is made and the second is `exists`.
There is no function to change or remove either. A resolution is sealed with `review.key`, as a review, a control and an acknowledgement are; core decides every value, the seal and whether a resolution counts ([requests](../../core/docs/requests.md)).

## The Backlog.md import's writes

For [the import](../../core/docs/import.md#the-import), core plans every byte and the store writes them, under the project lock, each write journaled.

- **Files with given bytes.** `createIssueFile`, `createMilestoneFile`, `createCommentFile` (a bundle's comments) and `createDocument` also take a `PreparedFile` (`{ bytes }`), written as they are, as any create is: by a hard link, never over a file.
  `createWorkflowFile` does the same in `.shipfr/workflows/`, and `settleWorkflowWrite` settles an interrupted one.
- **The bundle import's config file.** `createImportConfig(root, name, { bytes })` creates `.shipfr/imports/<name>.md` the same way (`--init`, never over a file), and `replaceImportConfig(root, name, { bytes, expectedRevision })` replaces it whole, as `replaceDescriptor` does the descriptor, for the origin core splices in (`addTopLevelMapping`, `insertNestedKey`).
  `settleImportConfigWrite` settles an interrupted write. The service doesn't watch `.shipfr/imports/`: nothing in it is shown.
- **`replaceDescriptor(root, { bytes, expectedRevision })`** replaces `.shipfr/project.md` with whole new bytes (core made them with `addExtensionNamespace` or `insertNestedKey`, every other byte kept) while it still has the expected revision, looking once more just before the rename:
  `stale` otherwise.
  `readDescriptorBytes` gives the bytes core starts from.
- **`setModifiedTimes(root, [{ path, at }])`** sets each file's access and modification times with `lutimes`, so a link that replaced a file is never followed; a file that is gone is skipped.
- **`discardFiles(root, files, folders)`** undoes a failed run: newest first, each file is removed only while it is a regular file with the revision the run wrote; then each folder the run made is removed when empty, deepest first.
  It returns what it had to leave (a file changed meanwhile, a folder that holds something).

## The service's files

The local service ([ADR 0003](../../../docs/adr/0003-one-local-service-per-user.md)) keeps three files in `service/`, and `replacing.json` and `busy.json` for a while, in the data folder (and the empty [`stale-locks.sqlite`](#removing-a-lock-left-behind) once a lock left there was removed):

| File | Holds | Written |
| --- | --- | --- |
| `service.lock` | The session, pid, host, start time and [computer](#whose-lock-it-is) | O_EXCL when the service starts (on Windows a lock still being removed is tried again for about 1 s), removed last when it stops |
| `service.json` | The record clients use: `schema_version` 1, the session, pid, host, `address` (`http://127.0.0.1:<port>`, also when the service listens on the network), `port`, the bearer `token`, the `read_token` ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#the-read-token-ship-190-call-1): a second bearer that calls only the reads; absent from an older service's record, which still reads), the `version`, its `api_version`, and `started`: `background` (whether ShipFR started it in the background itself), `idle_ms`, `projects_home` and `home`, which a replacement keeps | Atomically (temp, fsync, rename) once the port is bound; removed first when it stops |
| `replacing.json` | Only while a newer ShipFR replaces an older service ([ADR 0004](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-26-a-service-of-another-version-ship-421)): the old service's session, pid, version, port and `started`, who asked, and when. No token | O_EXCL before the old service is asked to stop; removed once the new one runs. One over 2 minutes old is ignored, and the next replacement takes its place |
| `service.log` | One line each, through the funnel ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6)): the start and stop lines, errors, an uncaught error's `crash` line and a library's `console` or Node's `warning` lines, secrets masked, at most 500 characters of message; never a request, a file's content or the token | Emptied at each start, unless another start's service holds the lock; every write is added at its end (`O_APPEND`), so two starts at the same moment keep each other's lines |

- **The busy note** (`busy.json`): the project's folder, the file and since when, with the service's session, while one file has kept the service's thread for over 2 s. The service's own [watching thread](../../service/docs/http-api.md#lifecycle) writes it (temp, rename; nothing when it can't) and removes it when the service goes on.
  `readBusy` gives only the note of the service that holds the lock: a killed service leaves its note, and the next one removes it.
- **Private whatever the data folder's mode:** `service/` is created 0700, and on every start it must be a folder (not a link) owned by this user, or the start fails; a looser mode is set back to 0700. Its files are 0600. The data folder itself is still created 0700 when missing.
- **The live credentials** (`createLiveCredentials`): the token and the read token `service.json` holds while the service runs, read again only when the file's stats change. Core refuses a write that would put either in a project file, and the search index masks both ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#secrets-stay-out-ship-104-calls-4-5)).
- **Reads never write:** every command reads `service.json` to find the service; neither it nor `service status` creates the folder or cleans anything.
- **Stale files:** a lock whose process is [certainly gone](#whose-lock-it-is), one that can't be parsed and is over 5 s old, or a lock and record whose address nothing answers (the pid was reused) are left by a stopped service.
  Nothing answering, a refused connection and never a timeout, counts only for a lock written on this computer, in this process's network (`answersHere`), whatever its process table: another computer's or container's 127.0.0.1 is not this one's, so its files stay.
  `service start` and `service stop` remove them, only after re-reading that they are still the same session's, and the lock [one process at a time](#removing-a-lock-left-behind), so of several starts that meet at a killed service's lock one gets it; a record without its session's lock goes too.
- **One service per data folder:** a second start finds the lock held by a live service and reports that service.
- **A lock that can't be judged from here** (another computer's, another container's, or an older one under another host name) is refused by `service start`, `status`, `stop` and `open` at once, with nothing removed, unless its service answers.
- **A lock being written:** the lock is created with O_EXCL and then written and fsynced in place, not written to a temporary file and linked, so another process can find it empty or half-written for a moment.
  A lock that can't be parsed and is under 5 s old reads as a service starting (`lockStarting`): `service start`, `status` and `stop`, and a start that lost the lock to another, wait for it (up to 10 s) and then use the service that took it.
  Over 5 s old it is a crash's and is stale (above).
- The service writes project files through the same project locks (above) as an in-process CLI, so the two never write at once.

## Diagnostics

`createDiagnosticsFiles(dataFolder)` is what `shipfr diagnostics` reads here ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7)). It writes nothing: the bundle goes where the person runs the command, never into the data folder.

- **Known files:** `config.json`, `agents.json`, the three SQLite files, `review.key`, `browser.key`, `holders/`, `service/` and its files, `locks/`, `stale-locks.sqlite`, `review-keys/` and `backups/` (`DIAGNOSTICS_DATA_FILES`), each looked at with `lstat` (a link is reported as one, with no mode, never followed): its kind, mode, whether this user owns it, and a file's size.
  The credential store (`review.key`, `browser.key`, `holders/`, `service/service.json`) gives its mode and owner only: it is never opened, and its size isn't given.
- **Schema versions:** the `user_version` of `runtime.sqlite`, `index.sqlite` and `activity.sqlite`, read from the file's header (byte 60) without opening it as a database, so no `-wal`, `-shm` or lock is made; a version still in the write-ahead log shows after its checkpoint. A missing file, or one that isn't SQLite, reads as null.
- **Settings:** `config.json`'s `service` with its defaults, and `limits` and `retention` as written; a file that can't be read gives the defaults and `readable: false`.
- **The log:** the last lines of `service/service.log`, reading at most its last MiB.

## Doctor

`createHealthFiles(dataFolder)`, `createSealChecks(dataFolder)` and `findShipfr` are what `shipfr doctor` reads here beyond `createDiagnosticsFiles` ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2), [core's doctor](../../core/docs/doctor.md)). Nothing they do creates, changes or removes a file in the data folder.

- **`inspectFolder()`:** the data folder through `lstat`: its kind (a folder, a link, a file, something else, or none), its mode and whether this user owns it.
- **`readJournal()`:** the write journal's rows (`writes` in `runtime.sqlite`): project, operation, file, `open` or `blocked`, and when it started. A read-only open of a write-ahead-logged store adds `-wal` and `-shm` files beside it, so it opens the file with `immutable=1` when there is no `-wal` file or an empty one, and otherwise copies the database and its `-wal` into a new private temporary folder, reads the copy and removes it. A store it can't read is `unreadable`, with the reason.
- **`readJournal()`'s fork entries** also give the `project.fork` entry's planned copy folder and former UID, from its `planned` column (`NULL` read for a store older than that column).
- **`createSealChecks(dataFolder)`:** `ReviewSeals.check` without its repair: a `review.key` whose mode is looser than 0600 is read as it is, never set back, so `project/reviews` changes no mode.
- **`schemas`:** the runtime, index and activity schema versions this build knows, to compare with the headers `createDiagnosticsFiles` reads.
- **`findShipfr({ path, entry, version, platform?, pathext? })`:** the first executable `shipfr` on a PATH value, as a client starting `shipfr mcp start` finds it, and whether it is this one: the same file after links, or a wrapper script (a version manager's or package manager's shim) that names this entry. On Windows a client starts it through `cmd /c` (ADR 0036, call 11), so it looks for `shipfr` with each PATHEXT extension (cmd's `.COM;.EXE;.BAT;.CMD` when unset), never the extensionless sh shim npm writes beside `shipfr.cmd`, and reads a `.cmd` shim's quoted paths, from its own folder (`%~dp0`, `%dp0%`) or absolute, as the entry it runs. `mcp doctor` uses it too.

## The compile cache

Every `shipfr` process, a command, the service or the MCP server, starts by turning on Node's compile cache (`module.enableCompileCache`) for the code it then loads, so the next start skips compiling it: about 35 ms of each command's start ([performance](../../../docs/performance.md#the-process-start)).
`apps/shipfr/src/compile-cache.ts` does it, from the entry, before it imports the rest; it is not part of the store.

| Platform | Folder |
| --- | --- |
| Linux and other Unix | `$XDG_CACHE_HOME/shipfr/compile/<version>` when it is absolute, otherwise `~/.cache/shipfr/compile/<version>` |
| macOS | `~/Library/Caches/shipfr/compile/<version>` |
| Windows | `%LOCALAPPDATA%\shipfr-cache\compile\<version>` |

- **Never in the data folder, a project or the ShipFR home:** it is the one thing any command writes, read commands included, and it holds only Node's compiled code. `SHIPFR_HOME` doesn't move it: entries are checked against the code they came from, so data folders can share it.
- **Node's variables come first:** with `NODE_DISABLE_COMPILE_CACHE` set (to anything, as Node reads it) there is no cache and nothing is created; with `NODE_COMPILE_CACHE` set, Node uses that folder and ShipFR creates and removes nothing.
- **Layout:** `<version>` is ShipFR's version from its `package.json`. ShipFR creates it with mode 0700; inside it Node keeps a folder per Node version and architecture (`v26.13.1-x64-<hash>-<uid>`) and one file per module path, 0600.
- **Size:** about 1.4 MB for the installed package (one file, `dist/compose.js`) per Node version it runs on; a checkout's tsc build, one file per module, about 3.6 MB in 560 files.
- **A new version:** the first run of a version whose folder doesn't exist yet creates it and then removes the other versions' folders under `compile/` (only folders, and nothing else of the cache root), so an upgrade never reads the old version's cache and the cache stays one version's.
  A second install of another version that runs while this one's folder exists leaves it alone; when the two alternate after an upgrade, each first start of a new folder costs one uncached start.
- **Stale or damaged:** Node checks each entry against the hash and size of the code it loads and the entry's own checksum; an entry that doesn't match (a rebuild under the same version, a cut-short or corrupt file) is ignored and rewritten at exit, through a temporary file and a rename, so a reader never sees half an entry.
- **Missing or unwritable:** a missing folder is created on the first run; one that can't be created or written (a read-only cache folder, no home) leaves the command uncached.
- **Silent:** whatever the cache's state, a command prints the same output and exits with the same code, `--json` included; nothing about the cache reaches stdout or stderr, and nothing in it is ever the user's data, so deleting it is always safe.

## Asking Git

`createGitReader` answers which work tree, repository and branch a folder is in, for [ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md):
one `git rev-parse --git-common-dir --show-toplevel --symbolic-full-name HEAD` in the folder, with a 5-second limit.
**Every Git command ShipFR runs, `home`'s included, is built in one place** (`gitArgs` and `gitEnv`, `src/git.ts`), so the person's own settings change nothing in the answer and nothing reaches a remote ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md#2026-12-29-one-place-builds-every-git-command-ship-507)):

| Set | For | Git |
| --- | --- | --- |
| `--no-optional-locks`, `core.fsmonitor=false` | It only reads, and starts no program for it | 2.15; the setting is passed over before 2.16 |
| `core.disambiguate=commit` | A short ID that fits a file too names the commit | Any supported; one that doesn't know it passes over it |
| `advice.graftFileDeprecated=false` | A hint never stands for why Git failed | Passed over before 2.18 |
| Every `GIT_*` variable removed, in any case; `LC_ALL=C` | A hook's `GIT_DIR` points it nowhere else; messages in English | Any |
| `GIT_NO_LAZY_FETCH=1` | A clone made with a filter fetches nothing it lacks | 2.45; ignored before |
| `GIT_ALLOW_PROTOCOL=none` | No transport, so no `upload-pack`, `ssh`, prompt or credential helper. An older Git tries the fetch and is refused | Any supported |
| `GIT_NO_REPLACE_OBJECTS=1`, `GIT_GRAFT_FILE=/dev/null` | Replace refs and grafts change no commit | Any; Git for Windows reads `/dev/null` as its null device |

On Windows Git is started by its full path, found on the `PATH` for each call (`findProgram`, `src/programs.ts`): given a bare name, Windows looks in the working folder first, here the drive's root, where another user may have put a `git.exe`. Only the `PATH`'s absolute folders count, and only an `.exe` or `.com`; with none, Git is `unavailable`.
Every Git call names its folder with `-C <folder> -c core.longpaths=true` and starts in the folder's root (`/`, `C:\`), so no process starts in a long folder ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#long-paths-ship-197)). Git for Windows enters `-C`'s folder before it reads `core.longpaths`, so on Windows a call in a folder whose path passes 247 characters is refused before Git runs, naming the path, and the folder reads as Git `unavailable`. A folder that isn't there is `none` without running Git, and Git runs with `LC_ALL=C`, so the few messages ShipFR reads are English; `cannot change to` (a folder removed meanwhile) reads as a folder that doesn't exist.
A detached HEAD asks once more for its commit.
Git's answer is taken by its lines only when it is three of them and the last is a ref. For anything else (a path with a line break in it, a ref named HEAD, for which Git prints no ref, or an unborn branch) each value is asked for on its own: `rev-parse --git-common-dir`, `rev-parse --show-toplevel` and `symbolic-ref -q HEAD`.
Git may name its folder relative to the one asked about: `--path-format=absolute` needs Git 2.31, and an older one prints the option back as if it were an answer. An answer that is no path or no ref is `unavailable`, so it is never recorded.
**The oldest supported Git is 2.31** (`rev-parse --end-of-options` needs 2.30, and nothing here needs more). Where a folder is needs only 2.15 (`--no-optional-locks`), so a project registers and works with those too; reading a commit or a given base for a Git link may fail. Before 2.15 Git reads as `unavailable`.
Paths come back as real paths.
A folder outside a work tree (or a bare repository, or a folder that doesn't exist) is `none`; no `git` binary, a timeout or any other failure is `unavailable`.
It only reads: no lock, no index refresh, no hook.
`headMark(folder)` ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md#2026-12-25-git-is-asked-before-the-project-lock-ship-401)) runs no process: it finds the nearest `.git` as Git does and gives the work tree's root and a state made of its HEAD file and, for reftable, its list of tables (their text, inode, size and times). Two equal marks mean HEAD didn't move between them, a switch away and back included.
It never says which branch HEAD is on, which only Git knows (ADR 0008), and is null when the files aren't laid out as expected.
The mark also says whether a Git command is at work in that work tree ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md#2026-12-28-a-write-waits-for-a-git-command-at-work-ship-714)): `lock` is the path and age of an empty `index.lock`, a full one changed within the last 250 ms, or a `HEAD.lock` (reftable: `tables.list.lock`), and `recent` whether `index` was replaced within the last 250 ms.
`settled(folder, patienceMs)` reads the mark every 20 ms until neither is so or the patience is over; a lock older than the patience isn't waited for. ShipFR never removes Git's lock files.
`origin(folder)` (ADR 0016) runs `git config --get remote.origin.url` the same way, for `project bind` and the bind hint of `scope.no_project`; it never contacts the remote, and gives null without one or when Git can't be asked.

`checkout(folder, base)` reads a checkout for `issue link --checkout` ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-the-checkout-capture-ship-3312)), the same way, with these commands in this order:

1. The `rev-parse` above, then `rev-parse --verify -q HEAD` for a branch's commit (it fails on an unborn branch: no head).
2. `config --get remote.origin.url`, and `status --porcelain -z --untracked-files=normal --no-renames` (any output: dirty; looking for renames could need a file a clone lacks).
3. On a branch with a commit, the base: `rev-parse --verify -q --end-of-options <base>^{commit}` for the one given (failing: `no_such_base`), else `symbolic-ref -q --short refs/remotes/origin/HEAD` (`origin/main`, or none).
4. With a base, `merge-base <base> <head>`, then the paths from it to the head: `diff-tree -r --name-only -z --no-renames --ignore-submodules=none <merge base> <head>`. `git diff` would follow the person's `diff.relative`, `diff.orderFile` and `diff.ignoreSubmodules`; `diff-tree` doesn't.
5. In a clone made with a depth, between the two: `rev-list --max-parents=0 <head> <base> ^<merge base>`. A commit listed there that the clone's `shallow` file names is cut off, and may hide a nearer merge base.

A detached HEAD or an unborn branch stops after step 2. No `git` binary, a timeout or a failed `status` is `unavailable`, and so is a comparison that times out. One that fails otherwise (a stale `origin/HEAD`, no merge base) gives the checkout without base and paths, with `diffFailed` set to why Git failed ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)).
With it, `gap` says that the clone is the reason: `shallow` (no merge base, or not a sure one, in a clone made with a depth) or `partial` (one made with a filter lacks a folder's list of files).

`commit(folder, id)` reads a commit: `rev-parse --verify -q --end-of-options <id>^{commit}` for its full ID, `cat-file commit <id>` for its subject and its first parent, and the `diff-tree` above from that parent for its paths (`--no-commit-id --root <id>`, all its files, for a commit that names none).
The parent comes from the commit itself, because Git shows a commit that a clone's history is cut at as one without a parent. When the parent or a list of files isn't there, `paths` is null.
A commit that isn't there, or can't be read, is `none`. In both, `gap` says why when it is known: `shallow`, `partial` or `failed` (a timeout, say), with Git's message.

`places(folder, asks)` says where commits are, for one issue's read of its Git links ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-changes-removal-and-merged-proof-ship-3313)):

1. `cat-file --batch-check=%(objectname) %(objecttype)` once, with every commit on standard input: which the repository has (`not_found` otherwise; a folder in no repository is `none`).
2. Only when a commit found has no base of its own: `symbolic-ref -q --short refs/remotes/origin/HEAD`, else `symbolic-ref -q --short HEAD`, asked once (neither: `no_base`).
3. `merge-base --is-ancestor <commit> <base>` for each commit found: exit 0 is `in_base`, 1 is `not_in_base`, anything else `base_not_found`.
4. In a clone made with a depth (`rev-parse --git-common-dir`, asked beside the first, and its `shallow` file), after a 1: `rev-list --max-parents=0 <base> ^<commit>`. When it lists a cut commit, the history that isn't here could hold the commit: `unknown`. A commit made on top of the cut is still `not_in_base`.

No asks, no calls. No `git` binary, or any call past the limit, makes the whole answer `unavailable`.
None of these ever runs `log` or `fetch`, or reaches a remote.

## Reading project files

- The project root is the nearest folder at or above a path holding a regular file `.shipfr/project.md`. Paths are resolved to real paths, so a symlinked checkout registers once.
- A descriptor over `limits.document_bytes`, or one that is not a regular file, is reported as unreadable rather than read.
- **Issue files:** the `*.md` entries directly in `.shipfr/issues/`, sorted by name.
  Names starting with `.` (editor lock files), subfolders (even one named `*.md`, in every record folder) and other extensions are skipped.
  A listed entry is checked with lstat first: a symbolic link is not followed, and it, or anything that is not a regular file, or a file over `limits.document_bytes`, is reported as unreadable, the message naming the limit and its details in `limit`.
  Files are then opened with `O_NOFOLLOW` and `O_NONBLOCK` where the platform has them, so a link or a pipe swapped in after the check is not followed or waited on.
  Like a document's, the read is synchronous ([ADR 0006](../../../docs/adr/0006-watching-project-files.md#2026-12-06-issue-files-are-read-synchronously-and-their-parses-reused-ship-1481)); so are the other `.shipfr/` files' reads, and the descriptor is opened with `O_NONBLOCK` too.
  A missing `issues/` folder lists as empty.
  Every read reads the file's bytes again. The content store keeps the parse of each issue file it read and gives it again only when the bytes just read have the same revision, so an edit outside ShipFR is always parsed, whatever its size, times or inode.
  Kept parses are frozen, and bounded by the bytes of their files (16 MiB, `parse-cache.ts`), least recently used going first: the 19.7 fixture's 10,000 issues are about 11.6 MB.
  Each is a copy with its own strings, so it doesn't keep its file's whole text in memory.
  An execution file's parse is kept by the same rule, in a cache of its own, so neither pushes the other out. An execution is many small entries, which take 3 to 5 times their file in memory with core's view of them, so this cache counts about that (`executionMemory`) up to 32 MiB: some 1,800 executions of 5 kB.
- **Documents**: a mount's path must hold no [link out of the project](#links-out-of-the-project), and its real path must stay inside the project root's.
  A walk lists folders in name order (names in NFC), enters each real folder once (so a link cycle ends), and follows a symbolic link only while its target stays inside the mount. A link out of the project with a wanted name is reported by that name alone; one to a file elsewhere in the project is reported, never read.
  What lies below a link is matched against the exclusions by its listed path and by its real path in the mount; finding one document (`locateDocument`) matches each step of its path the same way.
  Only regular files count; a pipe is never opened.
  A given path is matched segment by segment against each folder's listing: exactly in NFC, else as the entry with the same device and inode the volume opens for it.
  A document is opened read-only with `O_NOFOLLOW` and `O_NONBLOCK`, its size checked from the open file before it is read, and its real path checked again after, so a link swapped in meanwhile is refused.
  Like the walk, the read is synchronous: `doc list` reads every document, and six promise-API calls a file cost 16 times the CPU on Linux and 3 times on macOS ([ADR 0006](../../../docs/adr/0006-watching-project-files.md#2026-12-03-documents-are-read-synchronously-ship-279)).
- **Writing documents** ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)): `createDocument` resolves the mount (or a file mount's folder) and the target folder to their real paths,
  following the folders that exist and projecting the rest, and refuses a folder that leads out of the root (`outside_root`) or the mount (`outside_mount`) through a link, or a file where a folder must be (`not_folder`).
  It journals the plan, makes the missing folders one at a time (the mount's own included), checks the real path again, and links the new file into place from a temporary file, so it never writes over a file or a link (`exists`); folders it made are removed when the write fails.
  `editDocument` refuses a folder outside the mount (`missing`) and a document that is a symbolic link, a hard link or read-only, splices with `@shipfr/markdown`'s `editDocument`, and replaces the file through a hidden temporary file in its folder,
  checking the revision again just before the rename (`stale`).
  `settleDocumentWrite` removes only the write's own temporary files.
- **Workflow files**: `readWorkflowFile(root, name)` reads `.shipfr/workflows/<name>.md` only for a name of the form `<name>.md` (no `/`, `\\` or leading `.`).
  It is checked with lstat first and opened with `O_NOFOLLOW`: a symbolic link or anything that is not a regular file is unreadable, never followed; over `limits.document_bytes` is unreadable.
  Nothing in it is run.
- **Import config files**: `readImportConfig(root, name)` and `readImportConfigBytes` read `.shipfr/imports/<name>.md` by the same rules.
- Reading opens files read-only and never changes a byte, an mtime or a folder entry; the tests check every path before and after.

### Whether a folder is there

`folderNow` (`src/folder-check.ts`) says whether a folder is on the disk now: `there` with its real path, `gone`, or `unknown`. It never fails, and it never waits for a disk that doesn't answer:

- **Within 500 ms,** else `unknown`. A folder on a network mount that went away can hold a file call for minutes.
- **At most two of its file calls at a time,** since each holds one of Node's four file threads until it ends. The rest wait in line, within the same 500 ms, and a folder still being asked about isn't asked about again. So a silent mount never stops ShipFR's other file work.
- **Where it is used:** `showProject`'s bound checkouts and their Git directories, `doctor`'s bindings check, and the live attempts of `listExecutions` for one issue. A binding is called stale only when its Git directory is `gone`. An `unknown` one says why, and `doctor` marks its check `skipped` with that reason.

## Reading and writing an archive

`shipfr export archive` ([ADR 0025](../../../docs/adr/0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)) reads `.shipfr/` with `createShipfrFilesReader()` and writes the zip with `createZipWriter()` (`archive.ts`); the mounts' documents and images are read with the document reads above.

- **`listShipfrFiles(root)`** answers `unreadable` for a `.shipfr` linked [out of the project](#links-out-of-the-project), else walks `.shipfr/` in name order with `readdirSync` and one `lstat` per entry, entering folders and never a symbolic link, which it lists as `symlink`; a pipe or another special file is `other`, an entry it can't stat `unreadable`.
  Names starting with `.` are left out, folders included. A missing `.shipfr/` lists as empty. Nothing is opened.
- **`readShipfrFile(root, path, limit)`** takes only a `.shipfr/...` path without empty, `.`-led or backslashed segments, and reads a regular file of at most `limit` bytes, checked on the open file and again on the bytes.
  Each folder on the way and the file are looked at with `lstat` first: a link is `symlink` and is never opened, a file that isn't regular `not_regular`. The file is then opened with `O_NOFOLLOW` and `O_NONBLOCK` where the platform has them (Windows has neither).
  After the open, each folder and the file must still be what `lstat` saw (device and inode) and the open file the one looked at: a link swapped in meanwhile is `symlink`, any other change `missing`, which the export reports as changed.
- Reading never writes, creates or touches anything; the tests compare every path before and after.
- **The zip writer** refuses a target that exists, resolves the target's folder to its real path (a folder that isn't there is `io.failure`), and writes each entry, as core adds it, to a hidden temporary file beside the target (`tempPath`, created with `wx`).
  `commit` writes the central directory, fsyncs and closes the file, hard-links it to the target (EEXIST: the target appeared, `exists`), removes the temporary name and fsyncs the folder.
  Where the volume can't hard-link (`EPERM`, `ENOTSUP` and the like) it copies with `COPYFILE_EXCL` and fsyncs the copy through a handle opened to write (Windows flushes no read-only handle), removing a copy that failed part way.
  A failed write (a full disk is `io.failure` with `details.errno` `ENOSPC`), a too large archive (`export.too_large`) and `abort` remove the temporary file.
- **Entries:** deflate (`deflateRawSync`), or stored when that is not smaller; CRC-32 from `node:zlib`; UTF-8 names (flag bit 11); DOS time in UTC and the extended timestamp field (0x5455) in UTC seconds; made by Unix, files 0644 (or the entry's own `mode`, as `review.key`'s 0600) and folders 0755. No ZIP64, data descriptors, comments or encryption.
- **Private:** `open(target, { private: true })`, as a backup opens, creates the temporary file and the target at 0600 instead of 0644.

## Writing a static site

`shipfr export site` ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#the-folder-call-11)) writes its folder with `createSiteFolderWriter()` (`site-folder.ts`):

- **`locate(target)`** answers the target with its parent folder's real path, so core can refuse one inside `.shipfr/` before anything is made; a parent that isn't there is `io.failure`.
- **`open(target)`** answers `exists` for anything at the target (a dangling link too) and makes a hidden folder beside it (`tempPath`: `.<name>.<pid>.<8 hex>.tmp`); nothing is made at the target itself until `commit`. First it removes any such folder for the same target whose process is gone, which a killed export left.
- **`add(path, bytes)`** writes each file under the hidden folder with `wx`, making its folders; a path with an empty, `.` or `..` segment is refused.
- **`commit(at)`** sets every file's and folder's modification time to `at` (the newest selected record's), looks at the target again and renames the hidden folder to it. Anything there by then, or arriving before the rename (a folder holding anything, a file), is `exists`, never replaced, and the hidden folder is removed.
- A failed write or rename, `abort`, and Ctrl-C or SIGTERM while it writes remove the hidden folder, so nothing is left; on a signal the writer removes it, then lets the signal end the process as it would have.

## Backups, `backups/`

`shipfr backup create` ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md)) writes a private zip with the writer above: the project's archive, then `shipfr-backup/` with `backup.json`, `runtime.json` and `review.key`.
Without `--output` (and always from MCP and HTTP) it goes into the data folder's `backups/`, as `<KEY>-<YYYYMMDDTHHMMSSZ>.zip`, then `-2`, `-3` when the name is taken.
`project upgrade --apply` writes its snapshot there too, without the review key, as `<KEY>-<YYYYMMDDTHHMMSSZ>-pre-upgrade.zip`.
Its files are then replaced by `replaceShipfrFile(root, file, replace, journal)` on the content store: only `project.md` or `<record folder>/<name>.md` under `.shipfr/` (never a hidden name, a subfolder, a review or a request's resolution, a symbolic link, or a path through a folder that is a link), by one rename at the revision given, keeping the file's mode, with the journal's `file` and temporary names relative to `.shipfr/`; a file it would make larger than `limits.document_bytes` is `limit.exceeded`, and nothing is written. `settleShipfrWrite` removes only that file's own temporaries after a stop.
`shipfrFileRefusal(root, file)` reads only and says why a replace would be refused (read-only for this user, more than one hard link, a link), so the plan leaves such a file instead of stopping on it.

- **`createBackupFolder(dataFolder)`** is core's `BackupFolder`. `ensure()` makes `backups/` at 0700, sets an existing one with another mode back to 0700, and answers its real path; a `backups/` that isn't a folder (a link included) is `io.failure`. Reads never make it.
- **Only directly in `backups/`:** the name is the project key only when it is a valid key (letters and digits), else the project folder's name with every character but letters, digits, `.`, `_` and `-` replaced, and core checks that the opened file's real folder is `backups/` itself before writing, so a key written by hand in the descriptor (`../x`, `a/b`) never places a backup elsewhere.
- **`list()`** reads each `*.zip` regular file in `backups/` (not a `.`-led name, never through a link): its size and `shipfr-backup/backup.json` alone, found through the zip's central directory and inflated with a cap of 16 MiB. A file it can't read is listed with why (`it is not a zip file`, `it has no shipfr-backup/backup.json`); nothing is written.
- **`createBackupKeyReader(dataFolder)`** reads `review.key` for the backup: none when it isn't there, else its 32 bytes and `key_id`, the first 16 hex digits of their SHA-256. It never makes the key, and an error never holds its bytes.
- **`readBackupRows(projectUid)`** on the runtime store reads the project's claim epoch row, its claims and its executions in one read transaction, as plain rows; the claims without their holder's digest, and the executions' worktree path and common Git directory null, as machine paths. With no `runtime.sqlite` it answers empty rows. It never creates, migrates or writes the store.

## Restoring a backup

### The zip reader

A restore reads a backup with `openZipFile(path, options)` (`zip-reader.ts`, [ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#restoring-calls-3-4-6-7), step 1); `openZip(source, options)` takes any `ZipSource` of positional reads, as tests do.
It reads the zip subset the writer makes, and what `zip` and Python's `zipfile` make of the same, and never writes, creates or touches a file.

- **Opening** reads the end record (its comment must reach the end of the file), the central directory (at most `EXPORT_FILE_MAX_BYTES`, 64 MiB) and each local header, and checks them all before any entry's data is read.
  It gives each entry's `path`, `kind`, declared `size`, `method`, `crc32` and `modifiedAt`: the extended timestamp (0x5455) when there is one, else the DOS time read as UTC, as the writer writes it.
  Names are UTF-8 by flag bit 11 (a leading U+FEFF kept, so it is refused, never dropped), ASCII, or the Info-ZIP Unicode path field (0x7075) when its CRC matches the stored name.
- **Names are capped** before any work on their folders: 1,024 bytes, 64 levels and 255 bytes a level (`name_too_long`).
  These caps and every other rule for one name are core's (`entryNameProblem`, `backup-names.ts`), which `backup create` asks before it writes one, so a backup never holds a name the reader refuses.
  Duplicates, an entry inside a file and colliding names are then found between neighbours of two sorts of the names (each with `/` as NUL, so a name is followed by every name inside it), so opening costs two keys per entry and a sort, whatever the names' depth.
- **Refusals** are `restore.invalid_backup` with `details.reason` (ADR 0032's), `details.path` (the entry, or the archive) and `details.problem`:

  | `reason` | `problem` |
  | --- | --- |
  | `not_zip` | `no_end_record`, `directory` (not where or what the end record says, as after a self-extractor's stub), `multi_disk`, `local_header`, `overlap` (an entry inside another's data, or running into the directory), `truncated`, `not_a_file` (a pipe or a folder, opened with `O_NONBLOCK`) |
  | `unsafe_entry` | `outside_top` (a file at the top, or outside `topFolders`, or past `maxTopFolders`), `absolute` (`/` or a drive letter), `dot_segment`, `backslash`, `empty_segment`, `control_character` (C0 or C1), `byte_order_mark`, `name_encoding`, `name_too_long`, `symlink` and `special_file` (by the Unix mode, whichever system made the entry), `kind_mismatch`, `folder_data`, `duplicate`, `file_as_folder`, `encrypted`, `method` (not stored or deflate), `data_descriptor` (as `bsdtar` writes), `zip64`, `header_mismatch` (a local header that differs from its central record) |
  | `too_large` | `archive_too_large`, `directory_too_large`, `over_cap` (a declared size over the highest `limits.asset_bytes` (1 GiB) at opening, or over the caller's `limit` on `read`, with `details.limit`), `compressed_too_large` (more deflate data than the size can need), `inflates_past_size` |
  | `bad_checksum` | `crc`, `short_data`, `damaged_data` |
  | `name_collision` | `case` or `normalization`, with `details.paths`: two names, entries or the folders they imply, equal after NFC or case folding (upper then lower case, which folds final sigma; it may count `ß` and `ss` as one, never miss a pair a volume folds) |

  A message quotes a name in JSON quotes, cut at 200 characters, and escapes as `\uXXXX` in it and in the archive's own path every C0 and C1 control, DEL, bidi mark and invisible mark (U+00AD, U+200B to U+200F, U+2060 to U+2069, U+FEFF); `details.path` holds the name as stored.
  For a name an earlier ShipFR could put in a backup (`backslash`, `absolute`, `control_character`, `byte_order_mark`), the hint says how to get the rest: a new backup, or unpacking it and `shipfr project add`.
  With `collisions: "list"` the reader lists colliding names on `collisions` instead of refusing them, so a restore can judge them against its target's volume (step 4).
- **`read(entry, limit)`** reads one entry's compressed range and nothing else, inflates it with `inflateRawSync` whose `maxOutputLength` is the entry's declared size, so a bomb stops there, and checks the length and CRC-32.
  `limit` is the caller's cap (a manifest's size, the highest `limits.image_bytes`, 32 for `review.key`), never above the highest `limits.asset_bytes`; an entry declaring more is refused before its data is read, and a `limit` that isn't a safe non-negative integer is a `TypeError`.
  The `inflate` option is for tests that record each inflate.
  The archive keeps no entry's bytes: each `read` reads again, so a restore holds one entry at a time.

### The restore's adapters

`shipfr backup restore` ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#restoring-calls-3-4-6-7)) uses these; core decides every step.

- **`createBackupArchiveReader()`** opens the backup the caller names, relative to its folder, with `openZipFile(path, { maxTopFolders: 2, collisions: "list" })`. A missing file is `invalid_input`.
- **`createRestoreFolders()`** is core's `RestoreFolders`:
  - `inspect(target)` answers `missing`, `other` (not a folder) or `folder` with every entry below it, read with `lstat` (a link is `other`, never followed); `hash(target, path)` hashes one regular file (null when it isn't one), and `read(target, path, limit)` reads one for `--verify`'s identity check, answering `file`, `missing` (missing, a link or not a regular file) or `too_large` with its size when it is over `limit`. Both `lstat` each folder of the path below the target (a link there is missing, never followed) and open the file with `O_NOFOLLOW`.
  - `names(target)` says, writing nothing, how the disk holds names there: by Windows' rules or not, and whether it tells case and Unicode normalisation apart. For case it looks an entry of the nearest folder there, or of its parents on the same disk, up in the other case; null means only writing would tell.
  - `stage(target)` makes `.<name>.restore-<8 hex>` beside the target (and the target's parents). Its `file` creates each file exclusively, writes, fsyncs, sets the modification time and hashes what is on disk; `tellsApart("case" | "normalization")` creates two probe files there to learn whether the volume folds names.
  - `commit()` syncs the folders and renames the temporary folder to the target. Anything at the target just before the rename, even an empty folder, and a rename that would replace a folder holding files (`ENOTEMPTY`, `EEXIST`) or a file, answer `exists` and remove the temporary folder.
  - `clearLeftovers(target)` removes only folders named exactly `.<name>.restore-<8 hex>` beside the target, which an earlier killed run left.
  - `withTargetLock(target, work)` holds `locks/restore-<16 hex>.lock` (the SHA-256 of the target's path) while `work` runs, waiting up to 30 s for another restore of that target; a dead holder's lock is taken over, as every lock is.
- **`importBackupRows(projectUid, rows, rotation)`** on the runtime store runs in one `BEGIN IMMEDIATE` transaction: it inserts the backup's epoch row, claims and executions only when the store has no claim, execution or epoch row of the project, using the columns this store has, then moves the project's claim epoch on by one with `reason: reset` and `rotated_by`. A row it can't insert rolls everything back as `restore.invalid_backup` (problem `runtime_rows`). `schema` is the store's version, which a backup's `runtime_schema` may not exceed.
  A claim's `holder` is written empty (no token matches it) and an execution's `worktree_path` and `common_dir` null, whatever the rows hold, and the epoch moves past the highest imported claim's too, so none is live. `takenExecutions(projectUid, uids)` names the UIDs the store holds for another project, which an import would collide with; core refuses them before writing anything.

### Trusted review keys, `review-keys/`

`createTrustedKeys(dataFolder)` is core's `TrustedKeys`, wired only into the CLI's own process ([ADR 0032's amendment to ADR 0026](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#amendment-to-adr-0026-trusted-review-keys)).

- **`trust(key, keyId, project)`** makes `review-keys/` at 0700 (an existing one set back to 0700; one that isn't a folder is `io.failure`), then under `review-keys.lock`:
  - creates `<key_id>.key` exclusively at 0400 and fsyncs it. One already there must be a regular file of the same 32 bytes, else `io.failure` and nothing more is written;
  - writes `<key_id>.json`, the trust record, at 0600 through a temporary file and a rename, with this project's entry in place of an earlier one, every other project's entry and every key it doesn't know kept. A record it can't read is left as it is (`io.failure`).
  - A key whose SHA-256 doesn't start with `keyId` is refused before anything is written.
- **`read(keyId)`** answers the record, or null when there is none or it can't be used. **`verifies(key, message, seal)`** checks a backup's key before it is trusted.
- **The seal check** (`createReviewSeals`) tries `review.key`, then each key in `review-keys/` whose record lists the review's project UID, path and SHA-256 and whose `.key` is a regular file of 32 bytes with that fingerprint. It parses the records again only when `review-keys/` changed (its inode, modification and change times), since every write there creates or renames a file in it, so a trust counts at once and a check doesn't parse every record.
- **The key's bytes** are never in a message, an error's details or an answer: only `key_id`.

## Reading a Backlog.md folder

`createBacklogReader().readBacklogFolder(base, path)` ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import)) reads the source of `shipfr import backlog`.
It never writes, creates, locks or changes a time in the source; the tests compare every path's bytes, mode and mtime before and after.

- The folder is resolved to its real path; a missing one is `missing`.
  With `within`, its path comes from a file in `base` (a root's `backlog_directory`), not from the person: a place outside `base` is `missing`, and a link that leads there is `unreadable`, naming it, without a look at the target.
- **A folder of records that is a link** (`docs`, `tasks`, `archive`) is read only while it stays in the Backlog.md folder, judged by [`linkOut`](#links-out-of-the-project) with that folder as the root.
  One that leads out is in `skipped`, once for each link, with where it leads and what to do, so core refuses the import. `docs` linked to `../docs` leads out too, whichever folder the person gives: the plan is the same from both.
  It is judged before the folder is listed and again once its files are read, and a link found then gives nothing of them.
- Its config, as Backlog.md finds it: `backlog.config.yml` in the folder's parent (Backlog.md 1.57), given in `files` as `../backlog.config.yml`, else `config.yml` inside; `config` names which.
  A folder with neither is `not_backlog`, unless it holds `backlog.config.yml` itself: then it is a project's root, `root` with that file, and core reads the backlog folder it names.
- It reads the config and the `.md` files directly in `tasks/`, `completed/` (where Backlog.md moves a finished task), `archive/tasks/`, `drafts/`, `archive/drafts/`, `milestones/`, `archive/milestones/` and `decisions/`, and in `docs/` with its subfolders.
- **Everything else is named, never dropped in silence:** `unread` lists each other file or folder with its `path` (a folder's ends in `/` and stands for all it holds), `reason`, `files` and `markdown`, how many files and Markdown files (`.md`, `.markdown`, any case) it holds.
  That is another folder (`archive/docs/`, `archive/decisions/`), a subfolder of a flat folder, a file that isn't `.md`, a name starting with `.`, a link outside the folders read, and a `config.yml` that `backlog.config.yml` overrides.
  The counts are null where they can't be told: a link to a folder, a link out of the Backlog.md folder without a Markdown name (nobody looks where it leads), or a folder that can't be read. An empty folder and an empty hidden file (`.gitkeep`) are left out, and `.git` is named without looking inside.
- Each file is opened read-only with `O_NOFOLLOW`, at most `limits.document_bytes`. A symbolic link, a file too large, one that can't be read or one that can't be found by the name its folder lists (on Linux, a name that isn't UTF-8) is listed in `skipped` with its reason, and core refuses its record.
- The revision is `sha256:` and the SHA-256 over, for each file read sorted by path, its path, a line feed, the hexadecimal SHA-256 of its bytes and a line feed. A byte changed anywhere in the files read changes it.
  `revisionWithoutCompleted` is the same over the files outside `completed/`, which an import recorded before `completed/` was read; null when `completed/` holds no `.md` file.

## Reading an import bundle

`createBundleReader().readBundle(base, path)` ([ADR 0019](../../../docs/adr/0019-importing-from-any-source.md#2-the-interchange-form-the-import-bundle)) reads the bundle `shipfr import check` checks.
It never writes, creates, locks or changes a time; the tests compare every path before and after.

- The path is resolved to its real path: a file is the bundle, a folder's `bundle.jsonl` is (`no_bundle` when it has none, and unreadable when that is a symbolic link). Nothing there is `missing`.
- The bundle is opened read-only with `O_NOFOLLOW`, and refused unread above `limits.import_bytes` (64 MiB by default, `too_large` with `max`; core answers `limit.exceeded`).
- Every regular file under `files/` beside it is hashed as a stream for the revision (never read whole); a symbolic link or anything that is not a regular file or folder there is listed in `skipped` and left out.
- The revision is `sha256:` and the SHA-256 over, for the bundle file (by its own name) and each file under `files/` sorted by path, its path, a line feed, the hexadecimal SHA-256 of its bytes and a line feed: the same form as a Backlog.md folder's.
