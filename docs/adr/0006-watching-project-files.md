# ADR 0006: Watching project files

- **Status:** accepted (decision-16, founder 2026-11-30; before that, the coordinator approved the plan in SHIP-11.3's review, 2026-11-30). Amended 2026-12-02 by SHIP-13.11 ([dropped events](#2026-12-02-dropped-events-ship-1311)), approved in the coordinator's plan review.
- **Date:** 2026-11-30
- **Task:** SHIP-11.3 (SHIP-66), the See slice (SHIP-11)
- **Deciders:** drafted by the executor, reviewed by the coordinator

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
- Every file of every project is read once a minute while the service runs, and its stats taken every 5 s (every second while events go missing). Windows is untested.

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
