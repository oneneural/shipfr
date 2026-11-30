# ADR 0006: Watching project files

- **Status:** accepted (decision-16, founder 2026-11-30; before that, the coordinator approved the plan in SHIP-11.3's review, 2026-11-30)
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

- An open client sees an outside change within about half a second, and at most a minute after a watcher went quiet.
- Changes made while no service runs are not reported: the next start takes the files as they are. A CLI write made in-process while a service runs (only tests do this) is reported as external.
- A rename spread across two comparisons (more than 250 ms apart) is a delete and a create. An outside edit says that the file changed, not which fields.
- Every file of every project is read once a minute while the service runs. Windows is untested.
