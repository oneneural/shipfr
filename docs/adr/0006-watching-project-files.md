# ADR 0006: Watching project files

- **Status:** Accepted, 2026-11-30. Amended 2026-12-02 by SHIP-13.11 ([dropped events](#2026-12-02-dropped-events-ship-1311)) and 2026-12-03 by SHIP-13.12 ([mounted documents](#2026-12-03-mounted-documents-ship-1312)), each approved in review. Amended 2026-12-09 by ADR 0036 ([recursive watching on Windows](#2026-12-09-recursive-watching-on-windows-adr-0036)).
- **Date:** 2026-11-30
- **Task:** SHIP-11.3 (SHIP-66), the See slice (SHIP-11)
- **Deciders:** the maintainers

## Summary

While the local service runs, it watches `.shipfr/` and `.shipfr/issues/` of every registered project with `node:fs.watch`. A watch event is only a hint: the service then compares the files with what it last saw and publishes one change marked `origin: "external"` per difference, on the same event stream as its own writes ([ADR 0005](0005-live-changes-from-the-local-service.md)). Its own writes are recorded as seen before the watcher can report them, so none is reported twice. A sweep every 60 s catches what a watcher missed.

## Context

Since SHIP-11.2 the service streams the changes it makes itself. A person editing an issue in an editor, or git switching branches, changes the files without telling it, so an open client would go stale. Decision-13 moved this (SHIP-66) to the See slice, where live updates need it. Doc-3 left the watcher library open (`@parcel/watcher` or chokidar). The install must stay one bundled file with no native add-on ([ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)) on macOS and Linux. The index (doc-3's `index.sqlite`) isn't built yet, so what the service last saw is kept in memory.

A spike on macOS (Node 26.13.1) showed that `fs.watch` names the file for an atomic write, a plain write, `mv` and `rm`, but reports each as `rename`; that 50 quick writes give about 51 events; and that after the project folder itself is moved, the watcher goes silent with no error.

## Decision

- **`node:fs.watch`, not recursive, on two folders per project.** No new dependency, so the bundle and its notices are unchanged. Chokidar wraps `fs.watch` too (and adds a dependency); `@parcel/watcher` is a native add-on.
- **Hints, then a comparison.** The store's `watchProjectFolders` reports the names that may have changed (never dot-files, the store's temporary files, or names not ending in `.md`), `all` when it can't name them or `issues/` appears, goes or is replaced, and `failed` on an error. The service merges hints for 50 ms of quiet, 250 ms at most, then runs one reconcile per project at a time. So a burst gives one event per changed file, and a spurious or repeated watch event gives none.
- **Core owns the rule.** Core's `createReconciler` remembers, per project, the descriptor's revision and each issue file's revision, uid and id. A reconcile reads the listing and the hinted, new and gone files without the lock. Only when something differs does it take the project lock, read those files again and publish:

  | On disk, compared with what was seen | Change |
  | --- | --- |
  | A new file | `issue.created` |
  | A changed file | `issue.edited`, `fields: null` |
  | A gone name and a new name with the same uid, one file each | `issue.renamed` with `previous_file` |
  | A gone file | `issue.deleted`, `revision: null` |
  | `project.md` changed | `project.edited` |
  | `project.md` gone (folder moved or deleted) | `project.edited`, `revision: null`; issue changes wait until it is back or relocated, and are compared then |

  The first reconcile of a project is its baseline and publishes nothing.
- **No watcher loop.** Core's write commands publish through the reconciler's `sink`, which records each change as seen (by file name) before passing it on, while the write still holds the project lock. A reconcile compares again under the same lock, so it sees a service write either before it landed or after it was recorded, never in between. The reconcile takes the lock only when it found a difference, so a write waits for it at most for those files (about 60 ms for 495 changed files on a laptop), and never fails with `store.locked` because of it.
- **Every change has an `origin`** (`shipfr` or `external`), and an issue change names its `file` and, for a rename, its `previous_file`.
- **The watched set is the registry.** It is read at start, after each project add or relocate the service makes, and on every sweep. A relocated project's old folder is closed and the new one compared with what was seen, so an unchanged move gives no issue events. The service answers an add or relocate only once the watching has followed it.
- **Missed events.** A failed watcher is closed and started again after 500 ms, followed by a full comparison. A new watcher gets one more full comparison 300 ms after it starts, since FSEvents may miss its first moments. Every 60 s a sweep re-reads the registry, starts again any watcher whose folders moved or were replaced (device, inode and birth time), and compares every file of every project: about 60 ms for a project of 500 issue files, with no lock taken when nothing changed.
- **Start and stop.** The service takes every baseline before it writes its record, so a running service is already watching. On a stop, watching closes first. An outside change is not activity for the idle timer.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **`node:fs.watch` on two folders, hints and a comparison** | No dependency; its quirks are absorbed by comparing files and by the sweep | **Chosen** |
| chokidar 4 (MIT, pure JS) | A new runtime dependency and notice, over the same `fs.watch` | Rejected |
| `@parcel/watcher` | A native add-on, which the one-file install can't carry | Rejected |
| One event per watch event | Duplicates in bursts, and wrong kinds (every event is `rename` on macOS) | Rejected |
| Ignore a file for a while after the service writes it | Racy, and swallows a real outside edit made meanwhile | Rejected for the lock and the sink |
| The changed fields of an outside edit | Every file's values kept in memory, for a list clients don't need | Rejected; clients read the issue again |
| No sweep | A watcher that went quiet stays quiet until the service restarts | Rejected |

## Consequences

- An open client sees an outside change within about half a second; within 5 s while the system drops file events, then within about a second ([dropped events](#2026-12-02-dropped-events-ship-1311)); and a watcher that went quiet is restarted within a minute.
- Changes made while no service runs are not reported: the next start takes the files as they are. A CLI write made in-process while a service runs (only tests do this) is reported as external.
- A rename spread across two comparisons (more than 250 ms apart) is a delete and a create. An outside edit says that the file changed, not which fields.
- Every file of every project is read once a minute while the service runs, and its stats taken every 5 s (every second while events go missing). Windows is untested. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.

## 2026-12-02: Dropped events (SHIP-13.11)

### Context

SHIP-13.10's probes (macOS 27, Node 26.13.1) found two ways file events are lost with no sign to the watcher:

1. **A busy `fseventsd` drops events, not only delays them.** With one other process writing, renaming and deleting files as fast as it can, 54 of 60 writes gave no event; with three, 59 of 60. With `fseventsd` busy and no writer found, events came 0.5 to 3 s late. Either way the change showed only at the 60 s sweep, far past SHIP-11's promise of a live change within two seconds.
2. **Starting or stopping any watcher loses the process's other watchers' events for a moment.** One watcher opened, then closed a second later, lost another folder's writes in a 60 to 120 ms window around the open or the close, in 2 of 3 runs (consistent with libuv sharing one FSEventStream per event loop and rebuilding it on each start or stop). The service starts and stops watchers on a project add or relocate, a re-arm after a failure, the sweep's restarts and when `issues/` is replaced; SHIP-13.3's watchers on docs folders make that more frequent.

### Decision

- **A stat check beside the watcher.** Each project's folder watch keeps the `lstat` of `project.md` and of each issue file it would report (inode, size, modification and change time; the change time, which no tool can set, catches an edit that keeps size and modification time) and the identity of `issues/`. `check()` compares them with the last check and gives the names that differ as an ordinary hint, `all` when `issues/` appeared, went or was replaced. It lists one folder and stats each file; it opens no file and writes nothing, so it is read-only like every read (a project paused by a branch switch is checked too). The hint goes through the same debounce and reconcile, so a change found by both the watcher and a check gives one event.
- **When it runs.** One timer for all projects: every 5 s, and every 1 s for 60 s after a check finds a **miss**, a change no watcher hint named since that project's previous check (its event was dropped or is late; both mean `fseventsd` isn't keeping up). One project is checked per turn of the event loop, so a request waits at most one project's check.
- **After any watcher starts or stops,** every project is checked once, 300 ms after the last such change. What these checks find isn't a miss: their cause is known. The full comparison 300 ms after a project's own watcher starts stays.
- **The 60 s sweep stays** as it is: the comparison by content, the registry read again, and watchers restarted whose folders moved.
- Same code on every platform: one path, and Linux's inotify can overflow too.

### Bounds and cost

| Case | Before | Now |
| --- | --- | --- |
| Events arrive | about half a second | the same |
| Events dropped or late, the first change | up to 60 s | within 5 s |
| Then, while they keep going missing | up to 60 s | within about 1.1 s (1 s check, 50 ms wait, the reconcile) |
| A change lost while a watcher starts or stops | up to 60 s | within about 0.4 s |

A check is synchronous (`lstatSync`; `fs.promises` costs three times the CPU for the same wall time). Run back to back it costs about 3 µs of CPU per file (6.7 ms for 5 projects of 500 issue files), but the service runs it every few seconds, when the caches are cold: about 10 µs per file, 20 to 29 ms for those 2,500 files. Measured on the installed binary's service with 5 projects of 500 issue files, idle, over 120 s (3 runs each, load 5 to 14, `fseventsd` at 100 to 165% CPU): 0.69 to 0.72% of one core before (the 60 s content sweep, mostly), 1.13 to 1.23% with the checks, so about half a percent more; and 1.0 to 2.0% over 45 s of the faster checks. A typical project of a few hundred files costs a tenth of that. One more timer wakeup every 5 s (every second while events go missing). Docs folders (SHIP-13.3) add their files to the same check at the same rate.

### Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **A stat check every 5 s, every 1 s after a miss** | Near free while events keep up; the first dropped change of a bad spell waits up to 5 s | **Chosen** |
| A stat check every 1 s always | Two seconds even for the first drop, at 1 to 2% of a core for 2,500 files, all the time | Rejected |
| A stat check every 5 s always | Simplest; misses the two-second promise for as long as `fseventsd` drops events, which can be hours | Rejected |
| A shorter content sweep (every few seconds) | Reads every file's content each time | Rejected |
| A canary file the service writes to test the events | Writes in the data folder all the time and adds to `fseventsd`'s load; says only that events are slow, not which change was lost | Rejected |
| `fs.watchFile` per file | One stat poller per file, each with its own timer | Rejected |

### Consequences

- The two-second live promise holds while `fseventsd` drops or delays events, except for the first change after a quiet spell (up to 5 s).
- The service stats every watched file every 5 s while it runs. The log gets one line when a check first finds a change no event announced.
- Every write sets a file's change time, so a check finds every edit the content sweep would; the sweep is still what restarts a watcher that went quiet and re-reads the registry.

## 2026-12-03: Mounted documents (SHIP-13.12)

### Context

Mounted documents ([ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md)) live in the project's own folders, outside `.shipfr/`, and change with every editor save. The browser's docs view (SHIP-13.5) needs to stay live as issues do. Search was already correct without watching: it compares stamps before every answer ([ADR 0011](0011-search-through-a-rebuildable-index.md)). The watch had to see exactly the documents `doc list` lists, keep `.git`, `node_modules` and the mount's exclusions out, and stay cheap on a large docs tree.

### Decision

- **One walk.** The store's `scanMount` is the one synchronous walk of a mount (sorted, excluded folders never entered, links followed only while their real path stays inside the mount, `lstat` and `realpath` only), shared by `doc list`, the search refresh, the watcher and its check. The filter it applies (core's `watchMountOf`: ADR 0010's exclusions and the Markdown names) comes from core, so there is no second copy of the rules.
- **Closing a watcher blocks, on macOS.** libuv keeps one FSEvents stream per process. Opening a watcher adds a path to it without waiting; closing one waits on a semaphore while libuv's FSEvents thread stops the stream and makes a new one with the remaining paths, a synchronous call to `fseventsd`. With `fseventsd` at 100% CPU (Node 26.13.1), closing 10 watchers blocked the event loop 0.9 to 4.8 s, 31 watchers 5.7 to 11.3 s and 256 watchers 34 to 61 s; opening 256 took about 8 ms. The service closes watchers on a stop, an unmount, a folder removed from a mount and a re-arm.
- **So macOS watches each mount by one recursive watcher.** A folder mount is one recursive `fs.watch` on its own folder (FSEvents subscribes to the path: nothing below is walked or armed), so a mount costs one close. An event's path is checked against the mount's exclusions first (an excluded folder excludes everything under it), and dropped if excluded, before any other work; a Markdown name the mount wants is a hint for that path; a folder made, renamed or removed is a hint for every document (its documents moved with no event each). `fseventsd` still delivers the events under a mounted folder's `node_modules` or `.git` to the process, which drops them, so an `npm install` inside a mounted folder costs filtering, and a mount of the project root (`.`) receives the whole repository's events, filtered.
- **Elsewhere, a watcher per folder.** On Linux a recursive watch arms an inotify watch on every folder below, excluded ones included (`node_modules`), and closing an inotify watch is cheap. So each folder the walk enters is watched by itself, not recursively, never an excluded one, each real folder once across overlapping mounts; an event naming a folder makes the store walk again and open and close the folders that differ (a folder made again at the same path is watched again). At most 256 mount folders per project are watched, the shallowest first; the rest are walked by the check, so a change there shows within 5 s, and the service logs once per project when it caps.
- **A file mount** watches its folder, not recursively, for its own name only, on every platform.
- **The check covers documents, on every platform.** `checkDocuments()` runs with `check()` at the same times (every 5 s, every 1 s after a miss): it walks the mounts again and compares each document's stats, and the folders watched, with the last check. A path beyond the cap, or a changed set of watched folders, is not a miss.
- **The event.** The reconciler compares the listed documents by stamp, reads only those whose stamp moved, and publishes one `document.changed` (`origin: "external"`) per difference: `document` (`path`, `mount`, `previous_path`) and the revision now, null when the path is no longer a document. A gone path and a new path with the same revision, and no other path with it, are one rename. A `touch` gives nothing. `issue` is null; `Change` became a union, and a client tells the shapes apart by `kind`.
- **Mount changes re-arm.** A mount or unmount through ShipFR, or a hand edit of `documentation`, makes the reconciler re-read the mounts; documents that come into or leave view that way give no event (the `project.edited` says the mounts changed), and the watcher follows the new mounts in place without closing the issue watchers. A mount or unmount through the service answers only once the watching has followed it and taken the documents as seen, as a project add or relocate does, so a document edited after the answer is reported (the smoke found the gap).
- **No echo.** ShipFR writes no document in M1, so every document change is outside ShipFR and no lock is taken; a later task that writes documents records them through the reconciler's sink first, as issue writes are.
- **Faster checks after a watcher starts.** A new folder watcher can miss its first moments on macOS (the first edit after a mount took about 2 s in the tests, found only by the 5 s check). So for 10 s after any watcher starts or stops the checks run every second, then go back to 5 s; what they find then is not a miss.
- **The sweep** (60 s) compares documents by stamp, not by content: every write sets the change time.
- **The service answers a stop before closing its watchers** (on the next turn of the event loop), so `service stop` gets its answer however long the closes block; the CLI then waits for the process to exit. This covers the issue watchers too, which had the same block (2 per project).
- **A start doesn't wait for the documents.** The service writes its record once every project's issues are baselined; each project's documents are taken as seen by the full look 300 ms after its watcher starts, which nothing waits for (reading 1,000 documents took about as long as a `doc list`, and once pushed a start under load past its 10 s limit). Reversed 2026-12-06 by [SHIP-148.2](#2026-12-06-the-looks-take-turns-with-requests-and-a-start-takes-the-documents-ship-1482), once the documents were read by revision only.

### Bounds and cost

The bounds are the issues' (above): about half a second when events arrive, within 5 s for the first dropped change, then about a second; a change in a folder beyond the cap, within 5 s.

Measured on macOS with Node 26.13.1, `fseventsd` at 98 to 130% CPU throughout:

- **Idle and lifecycle.** The installed binary's service with 5 projects of 500 issue files, one with a mount of 1,000 documents (about 1.2 KB each) in 20 folders, idle over 120 s, on the final build at load 3 to 4: 1.43% of one core, against 1.16% on main without document watching, so about 0.3% more. It started in 432 ms (431 ms) and `service stop` returned in 1.63 s (1.72 s). Earlier runs at load 7 to 140, before the macOS change, ranged 0.90 to 1.5% on main and 1.18 to 1.73% on the branch.
- **The walk.** `scanMount` over those 1,000 documents, which `doc list` and the search refresh run on the service's loop, blocks it 19 ms cold and a median of 14 ms warm (9 to 96 ms over 10 runs). `checkDocuments()` takes a median of 14 ms for them, every 5 s; 170 ms for 1,000 folders of one document each.
- **Arming, off macOS.** 21 folders took 39 ms; 1,011 folders capped at 256 took 141 ms.
- **By hand.** On the final build, with the file-event canary at 3.6 s: an edit, a create, a rename (one event with `previous_path`) and a delete each arrived as one `document.changed` in 0.8 to 1.1 s. There were none for `drafts/` (excluded), `node_modules` or a rewrite with the same bytes, and the mounts were followed on `doc mount` and `doc unmount`.

### Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **One synchronous walk shared by listing, watching and checking** | One rule for what a document is; `doc list` and the search refresh block the loop for the walk | **Chosen** |
| An async walk for listing, a second sync walk for the check | No block for `doc list`; two walks to keep in step | Rejected |
| **A recursive watcher per mount on macOS, a watcher per folder elsewhere** | One close per mount where closes block; excluded folders never armed where every watch is a folder's; two code paths, and on macOS events under excluded folders reach the process and are dropped | **Chosen** (2026-12-03, after the close measurement) |
| A watcher per folder everywhere, capped at 256 (the first plan) | Excluded folders never reach the process; a stop or unmount blocks the macOS service 10 to 60 s while `fseventsd` is busy | Rejected |
| A watcher per folder everywhere, capped at 16 | Still blocks 1 to 10 s on a stop or unmount; lower folders wait 5 s | Rejected |
| A recursive watcher everywhere | On Linux it arms every folder below, `node_modules` included | Rejected |
| No cap on watched folders (off macOS) | A whole repository mounted could arm thousands of inotify watches | Rejected |
| Two events for a rename | Simpler; the open document page couldn't follow a rename | Rejected |
| A `document` field on every change | Every existing event and test gains `document: null` | Rejected |
| Comparing every document's content at the sweep | About 150 ms of reading per 1,000 documents a minute, for a change no stamp would show | Rejected |

### Consequences

- A document edited in any editor shows live in clients, with the issues' bounds; a client built before `document.changed` reads it as "something in this project changed" and refreshes the project.
- Off macOS, a docs tree of more than 256 folders shows changes in its lower folders within 5 s, not half a second. On macOS nothing is capped, and a mount holding a busy `node_modules` or the whole repository costs the filtering of its events.
- `service stop` answers at once; the process still takes as long as its watchers' closes to exit (one per project's issue folder and one per mount on macOS).
- `doc list` and the search refresh walk synchronously in the service; the block is measured above.
- For 10 s after any watcher starts or stops, every project is checked every second.


## 2026-12-03: Workflow files (SHIP-272)

### Context

A project may use its own workflow file, `.shipfr/workflows/<name>.md` ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md)). Editing it changes the project's states, and so every issue's labels and what may be written, without changing a byte of `project.md`. The service didn't watch that folder, so the browser kept the old states until something else in the project changed (SHIP-271.4).

### Decision

- **The folder is watched like `issues/`.** `.shipfr/workflows/` is watched by itself, not recursively, when it exists; it is picked up when `.shipfr/` names it, and watched again when it is replaced. An event for a `.md` name there (not a dot-file) is a hint for the project's own files, as `project.md`'s is. The stat check compares the workflow files' stats with the descriptor's, so a dropped event is found within the same bounds.
- **The event.** The reconciler remembers which workflow the descriptor names and that file's revision. When only that changes (the file edited, created, deleted or made unreadable), it publishes one `project.edited` with `origin: "external"`, the descriptor's revision and `fields: ["workflow"]`. A file in the folder that the descriptor doesn't name gives nothing. When the descriptor itself changed, its `project.edited` covers both. The service's own `workflow use` is not reported again.

### Consequences

- An edited workflow file shows live in the browser with the issues' bounds: a client reads the project again on any `project.*` change.
- One more watcher per project that has a workflows folder.

## 2026-12-03: The stop waits for the watchers' closes (SHIP-275)

### Context

The service answers a stop before it closes its watchers, and `service stop` then waits for its process to exit. That wait was 10 s, the same as a start's. Under load (1 of 6 release smoke runs at a load average of about 37), the closes took longer: `service stop` answered `service.unavailable` "asked to stop but is still running after 10 s", and the service then stopped by itself with a clean log.

### Decision

- **Once the service has answered the stop, `service stop` waits up to 60 s for it to exit,** about the longest close measured above (256 watchers, 34 to 61 s with `fseventsd` busy). Only a service still running after that is `service.unavailable`. A start, a status and the wait before the stop is asked keep 10 s.

### Consequences

- `service stop` reports a slow but normal stop as `stopped`, never as a failure, and on a busy machine can take up to a minute to return.

## 2026-12-03: Documents are read synchronously (SHIP-279)

### Context

`doc list` over 1,000 documents failed its speed bound on Linux (apps/shipfr `docs.test`: 54.5 and 55.4 times the CPU of a plain read, bound 50) while macOS measured 11 to 13. It was not a regression: v0.6.0-pre.1 measures the same 54 to 61 in Docker (node:26-slim) on the same Mac. Linux reads files plainly about 3.5 times faster, while the listing cost the same, and most of the listing was the store's read of each document: six promise-API calls (two `realpath`s, the open, `fstat`, the read, the close), each a trip to libuv's thread pool, plus a synchronous JavaScript `realpath` of the root and the mount for every file. For 1,000 files that read took about 180 ms of CPU on Linux and 125 ms on macOS, against 11 ms and 44 ms for the same checks made synchronously.

### Decision

- **The store reads a document synchronously,** with every check it had: the mount's real path inside the root's, the file's real path inside the mount's, an open with `O_NOFOLLOW` and `O_NONBLOCK`, the size from the open file, the real path checked again after the read. The mount's and the file's real paths both come from the native `realpath`, so on a case-insensitive volume they agree on the case.
- The port stays a promise, so core is unchanged.

### Consequences

- `doc list` costs 2.9 times less CPU on macOS and about 7 times less on Linux (medians, load 40 to 67): 4 to 6 times a plain read on macOS and 10 to 18 on Linux, under the bound of 50 on both.
- Reading documents no longer yields to other requests between files, as the walk already didn't: a `doc list`, a search refresh or the reconcile's first pass blocks the service for its reads, where before each file's read let other requests in. The whole listing of 1,000 documents took 70 to 220 ms of wall time in the Linux test.
- A document on a slow network volume blocks the service while it is read, as the walk's `lstat` and `realpath` already do.

## 2026-12-05: Comment files (SHIP-300.5)

### Context

Comments are one Markdown file each in `.shipfr/comments/` ([ADR 0021](0021-comments-are-one-markdown-file-each.md)). ShipFR's own writes send `comment.added`, but the folder wasn't watched, so a comment file a person edited, removed or copied in reached no client until something else in the project changed. The browser shows comments live (SHIP-300.5), so it needs those changes.

### Decision

- **The folder is watched like `milestones/`.** `.shipfr/comments/` is watched by itself, not recursively, when it exists; it is picked up when `.shipfr/` names it, and watched again when it is replaced. An event for a `.md` name there (not a dot-file) is the hint `comments/<name>`, which no issue file's name can be; an unnamed event there, or the folder coming or going, is `comments/`, every comment file. The stat check compares the comment files' stats as it compares the issue files', under the same names, so a dropped event is found within the same bounds.
- **The event.** The reconciler keeps each comment file's stamp and, once read, its revision. The baseline only stamps them, so a start opens no comment file. A comment file created, edited or removed outside ShipFR gives one `comment.changed` with `origin: "external"`, naming the comment and its issue. ShipFR's own `comment.added` is recorded as seen and not reported again.
- **Fixed with it:** a comment or execution write's change carries its own file's revision, which the reconciler used to record as its issue file's, so the next full look reported the issue as edited outside ShipFR. Those changes no longer touch what is seen of the issue file.

### Consequences

- An edited, removed or copied-in comment shows live in the browser with the issues' bounds: a client reads the project again on any change in it.
- One more watcher per project that has a comments folder; the stat check and a full look list and stat the comment files too (about 10 µs a file), and read only those whose stamp changed.
- A `touch` of a comment file not read since the start is reported once, since only its stamp was seen.

## 2026-12-06: Issue files are read synchronously, and their parses reused (SHIP-148.1)

### Context

Every issue list, create, edit, move and milestone list reads and parses every issue file of the project, so on the 19.7 fixture (1,000 issues a project) create missed 200 ms at the service and every one of them missed it through the CLI (docs/performance.md). For 1,000 issue files the parse took about 60 ms, and the read, five promise-API calls a file (`lstat`, the open, `fstat`, the read, the close), about 18 ms, against 5 ms for the same calls made synchronously.

### Decision

- **The store reads `.shipfr/` files synchronously,** as it reads documents: issue, comment, milestone, execution, workflow and import config files and the descriptor, with every check they had (`lstat` first, an open with `O_NOFOLLOW` where the file must not be a link, the size from the open file). Every open now has `O_NONBLOCK`, so a pipe named like the descriptor is reported as not a regular file instead of blocking the service. The port stays a promise, so core is unchanged.
- **The content store reuses an issue file's parse while its bytes are the same.** Each read still reads the file and hashes the bytes; the parse kept for that path is given again only when the revision matches. A stamp (inode, size and times) was not enough: a write of the same size within one tick of the file system's clock keeps it. Kept parses are frozen and bounded by the bytes of their files (16 MiB, least recently used first).
- **Core reuses an issue file's own checks while its parse is the same.** `viewIssue` keeps the view it made of a frozen parse (for that file name and workflow), keyed by the parse object and its revision, for as long as the parse is kept; only the modification time comes from each read. The checks across files (`checkIssueSet`: identity, links, parents, the project) run on every read, since another file's change can change their result.

### Consequences

- At the service, on the 19.7 fixture, list, create, edit, move and the milestone list take about a fifth of the time they did ([performance](../performance.md#issue-reads)).
- An edit outside ShipFR is always read, parsed and checked, whatever its size, times or inode; the store's, core's and apps/shipfr's tests cover a same-size write with the times set back, a replace by rename, a delete and re-create, a rename, a file made invalid or malformed and then fixed, and a change in another file that a kept view's checks across files must see.
- Reading a project's issue files no longer yields to other requests between files: 1,000 of them block the service for about 5 ms.
- The service keeps up to 16 MiB of issue files' parses: a parse of the fixture's 1.2 KB issue files holds about 6 KB of heap, so its 10,000 issues take about 60 MB once every project was read, and their kept views about 1 KB each more. In the benchmark the service's memory was 290 to 300 MB idle (402 MB before), and its peak during the operations 350 to 470 MB from run to run (402 MB before).

## 2026-12-06: The looks take turns with requests, and a start takes the documents (SHIP-148.2)

### Context

On the 19.7 fixture (10 projects, 10,000 issue files, 1,000 documents) a request sent in the first half second after the service wrote its record waited up to 0.8 s.
The stores' reads resolve at once since SHIP-279 and SHIP-148.1, so nothing gave the loop a turn inside a reconcile, and the ten projects' full looks 300 ms after their watchers started ran back to back: every issue file read again (parses reused, about 140 ms), then every document read with the full `parseDocument` to keep its revision (about 400 ms, 80% of it finding a title the reconciler never uses).
Writing the test for an edit just after a start also showed a gap: the start's baseline left the documents to that full look, so a document edited between the record and the look was taken as seen, with no event (the SHIP-13.12 section above chose that for the start's cost).

### Decision

- **A reconcile pauses.** Core's reconciler takes an optional `pause` port and awaits it before every 100 issue files or documents it reads (`READS_PER_TURN`). Core has no timer: the service gives it `createTurns()`, which resumes one waiting caller per turn of the event loop, oldest first, so every project's look takes turns with the requests and with the other projects'. Every read was already awaited as if it took time (the `touched` set, the second read under the project lock), so what lands in a pause is handled as before: an outside edit is reported by this look or by the next one its file event asks for, and ShipFR's own write is never reported back.
- **Documents are compared by revision only.** The reconciler reads a document's bytes with the same size, refusal and UTF-8 rules as `doc show` and hashes them (`readDocumentRevision`, markdown's `documentRevision`), never parsing them: the same revision, so the same changes are found.
- **A start, a project add and a relocate take the documents as seen before they answer,** as a mount already did. That reverses the SHIP-13.12 choice: reading them by revision costs about 6 ms per 100 documents on the fixture, and an edit made the moment a start answers is reported.

### Consequences

- On the 19.7 fixture, the worst wait of a request sent every 5 ms for 3 s from the record went from 467 ms to 35 ms in `pnpm bench`, which now measures it on every run, and `shipfr open` just after a start from about 500 ms to 120 ms ([performance](../performance.md#just-after-a-start)).
- A large project's look holds a request back for about one batch of 100 reads (a few ms), not for the whole project; the minute's sweep takes turns the same way.
- The start reads the documents before it writes its record: 50 to 100 ms more on the fixture's 1,000. A mount of 10,000 documents adds about 0.6 s to a start.
- A reconcile of a large project takes a little longer from end to end, as its batches wait for their turns.

## 2026-12-06: Review files (SHIP-329.2)

Plan reviews are one Markdown file each in `.shipfr/reviews/` ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)), and the browser shows them live, so the folder is watched as `comments/` is ([comment files](#2026-12-05-comment-files-ship-3005)).

- **The hints:** an event for a `.md` name there is `reviews/<name>`; an unnamed event, or the folder coming or going, is `reviews/`, every review file. The stat check compares the review files' stats too.
- **The event:** a review file created, edited or removed outside ShipFR gives one `review.changed` with `origin: "external"`, naming the review (`decision` null: it is told apart here, never judged) and its issue. ShipFR's own `review.added` is recorded as seen and not reported again. Whether a review counts is decided where it is shown, from its seal.
- **Cost:** one more watcher per project that has a reviews folder, as for comments.

## 2026-12-06: Evidence files (SHIP-329.3)

Evidence records are one Markdown file each in `.shipfr/evidence/` ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence)), and the browser shows them live, so the folder is watched as `reviews/` is ([review files](#2026-12-06-review-files-ship-3292)).

- **The hints:** an event for a `.md` name there is `evidence/<name>`; an unnamed event, or the folder coming or going, is `evidence/`, every evidence file. The stat check compares the evidence files' stats too.
- **The event:** an evidence file created, edited or removed outside ShipFR gives one `evidence.changed` with `origin: "external"`, naming the record (`outcome` and `provenance` null, `criteria` empty: it is told apart here, never judged) and its issue. ShipFR's own `evidence.added` is recorded as seen and not reported again. Whether a record counts, and for which criteria, is decided where it is shown.
- **Cost:** one more watcher per project that has an evidence folder.

## 2026-12-06: Git link files (SHIP-331.4)

Git links are one Markdown file each in `.shipfr/git-links/` ([ADR 0028](0028-git-links-are-one-markdown-file-each.md#the-file)), and the issue page shows them live, so the folder is watched as `comments/` and `reviews/` are ([review files](#2026-12-06-review-files-ship-3292)).

- **The hints:** an event for a `.md` name there is `git-links/<name>`; an unnamed event, or the folder coming or going, is `git-links/`, every link file. The stat check compares the link files' stats too.
- **The event:** a link file created, edited or removed outside ShipFR gives one `git_link.changed` with `origin: "external"`, naming the link and its issue, with the kind, target and state the file holds now (null once it is gone or when it has errors) and `change` null. ShipFR's own `git_link.added` is recorded as seen and not reported again.
- **Cost:** one more watcher per project that has a Git links folder, as for comments and reviews.

## 2026-12-07: Request files (SHIP-333.2)

Requests to people and their resolutions are one Markdown file each in `.shipfr/requests/` ([ADR 0029](0029-requests-to-people-and-the-agent-delegate.md)), and a waiting agent and the inbox read them, so the folder is watched as `comments/` is ([review files](#2026-12-06-review-files-ship-3292)).

- **The hints:** an event for a `.md` name there is `requests/<name>`; an unnamed event, or the folder coming or going, is `requests/`, every request and resolution file. The stat check compares their stats too.
- **The event:** a request or resolution file created, edited or removed outside ShipFR gives one `request.changed` with `origin: "external"`, naming the request (a resolution by its request's ID and `request_uid`, with its own file) and its issue, `state` null: whether a resolution counts is decided where the request is shown, from its seal. ShipFR's own `request.created` and `request.resolved` are recorded as seen and not reported again.
- **Cost:** one more watcher per project that has a requests folder, as for comments.

## 2026-12-07: Control files (SHIP-335.4)

Controls on attempts and their acknowledgements are one Markdown file each in `.shipfr/controls/` ([ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md)), and runners and the agents views read them, so the folder is watched as `requests/` is.

- **The hints:** an event for a `.md` name there is `controls/<name>`; an unnamed event, or the folder coming or going, is `controls/`, every control and acknowledgement file. The stat check compares their stats too.
- **The event:** a control or acknowledgement file created, edited or removed outside ShipFR gives one `control.changed` with `origin: "external"`, naming the control (an acknowledgement by its control's ID and `control_uid`, with its own file) and its issue, `state` null: the state is worked out where the control is shown. ShipFR's own `control.created` and `control.acknowledged` are recorded as seen and not reported again.
- **Cost:** one more watcher per project that has a controls folder, as for requests.

## 2026-12-09: Recursive watching on Windows (ADR 0036)

On Windows, each folder mount is watched by one recursive watcher on its folder, as on macOS, and a path under an excluded folder is dropped first. No handle is held on each folder, so a relocate or restore isn't blocked by one. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#watching-on-windows-ship-197-call-10) records it, to be confirmed by the first run on a Windows runner.

That run showed a handle below the root still blocks the project's move, so on Windows (2026-12-10, SHIP-364.5) every watcher of a project, `.shipfr/`'s folders included, is a route of one recursive watcher on the project root, whose events are routed to each folder's listener; ADR 0036's section says how.

## 2026-12-25: A kept parse has its own strings, and one view (SHIP-148.6)

### Context

The store keeps each issue file's parse and core the view it checked of it ([above](#2026-12-06-issue-files-are-read-synchronously-and-their-parses-reused-ship-1481)). A heap snapshot of the idle service on the 19.7 fixture showed two costs nobody had chosen:

- **Every issue file's whole text, 12.1 MB,** was alive. V8 makes a string cut from another a slice that keeps the whole of it, and each parse's body was a slice of its file's text.
- **Two views of every issue:** a view was kept per list of workflow states it was checked with, and the watcher, the search index and backlinks ask without the workflow, so they made and kept a second one.

### Decision

- **The parse cache copies a parse before it keeps it** (`ownCopy` in `parse-cache.ts`), whole, with `structuredClone`, so every string is its own and a field added later is too. It costs about 5 µs a file, only when the file is parsed.
- **One kept view serves reads with and without the workflow** (`servesStates` in `issue-view.ts`). The states only decide whether `status` is accepted, so a view that has its status is the same view for any states that accept it. A view whose status was refused serves only the states it was checked with.

### Consequences

- The idle service's heap is 16 MB lower on the fixture (78.4 to 62.5 MB), 4 MB from the copy and 12 MB from the view, with no read slower ([performance](../performance.md#memory)).
- An edit is unaffected: it works from the bytes its own read gave, never from a kept parse's text.
- A new check that depends on the workflow's states, beyond the status, has to change `servesStates` too. A test compares each reused view with a fresh check.

## 2026-12-26: An execution file's parse and view are kept too (SHIP-410.2)

### Context

Home, the agents page and the inbox list executions, and each list parsed and checked every execution file of the project again. On a project of 750 of them that was most of the call, and Home asks it of every project at once.

### Decision

- **The store keeps an execution file's parse** as it does an issue file's, with the same rule: every read reads the bytes, and a parse is reused only when they have the revision it was made from.
- **A cache of its own,** so a list of executions never pushes out the issues' parses, nor the other way round.
- **It counts memory, not file bytes.** An execution is many small entries: its parse and its view take 3 to 5 times its file (measured on 1,020 files), where an issue's take 1.5 times. `executionMemory` puts each at 8 kB and twice its bytes, a little over what was measured, and the cache holds 32 MiB of that.
- **Core keeps the view it checked** of a kept parse (`viewExecution`), frozen, in a `WeakMap`: it goes when the parse goes.

### Consequences

- An edit outside ShipFR is seen by the next read, whatever its size and times, as for issues.
- The service holds up to 32 MiB more on a workspace with some 1,800 executions or more, and nothing more on one without any.
- A check of an execution that depends on more than its file can't go in `viewExecution`, whose answer is reused.
