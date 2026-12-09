# Activity

How core records and reads the activity log ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md)): one entry per attributed change, kept in this machine's `activity.sqlite` ([data folder](../../store/docs/data-folder.md#the-activity-log-activitysqlite)).

## Files

- `activity.ts`: `activityOf` (a `Change` to an `ActivityRecord`), `createActivitySink` and `fanOut` (the event sinks), `checkActivityInput` and `listActivity` (the read).
- `ports.ts`: the `ActivityStore` port (`record`, `read`) and its records, `ActivityRecord`, `ActivityQuery`, `ActivityRead` and `ActivityRecorded`.

## Recording

Every write already publishes one `Change` to the `EventSink`, after the write and under the project lock where it holds one.
`createActivitySink(store, clock, skipped?, retention?)` is a sink that records each change as it is published, so every client's writes are recorded through one path. It asks `retention` at each change: with `activity_days` 0 it records nothing, and with `activity_kinds` set only those kinds ([retention](retention.md)); settings it can't read record as the defaults do.

- **The service** publishes to `fanOut(createActivitySink(...), eventLog)`, for its own writes and for the changes its reconciler finds on disk (origin `external`).
- **The in-process CLI** publishes to the activity sink alone; with no service running there is no event log.

`activityOf(change, at)` maps a change to an entry:

| Change | Entry |
| --- | --- |
| `issue.edited` whose `fields` hold `status` | `issue.moved`, with `move` (`from`, `to`) from the change; other changed fields stay in `fields` |
| `issue.claim_released`, `issue.claim_revoked` | `issue.released`, `issue.revoked` |
| `document.changed` | `document.saved`, with the document's path, mount and previous path |
| `issue.claim_renewed`, `execution.updated`, `project.relocated`, `project.unregistered` | not recorded |
| every other kind | the same kind |

`evidence.removed` and `execution.removed` (a file `shipfr prune` removed) keep the record's ID, and the removed file's path relative to the project as `fields`.

An entry keeps the change's `origin`, project UID and key, `actor` and `agent` (null when the change named none), the issue's UID, ID and file, the comment's ID, the execution's ID and outcome, the changed `fields`, and `allow_secret` (true when the write added a secret because it said `allow_secret`, [secrets](secrets.md)).
It keeps no title or body. `at` is the clock's time when the change is published, to the second.

Recording never fails a write: the store answers `recorded` or `skipped` (with a reason), the sink passes a skip to `skipped` (the service logs the first of each reason), and an exception is caught.

To have someone to name, `edit-issue.ts`, `submit.ts` and `use-workflow.ts` put `move` on the `issue.edited` they publish when the status changed, and `write-docs.ts` takes an optional `actor` on `createDoc` and `updateDoc` (checked as a claim's actor is, and not part of an idempotency key's comparison) and names it on `document.changed`.

## Reading

`listActivity(ports, scope, input)` answers `ActivityList`:

1. **The input:** `checkActivityInput` refuses a `limit` outside 1 to 200, a `cursor` that isn't a positive whole number, an `actor` over 200 characters or a `kind` that isn't an `ActivityKind`, each `invalid_input` with `details.field`.
2. **The scope:** the project the scope names; with `all`, or a folder in no project, every registered project (`scope: "workspace"`, with `projects`).
3. **The page:** one `read` of the projects' entries, filtered by actor (actor or agent, any case) and kinds, below the cursor, newest first. `missing` is an empty page; `unavailable` is an empty page with the warning `activity.unavailable`.
4. **The titles:** each issue's current title, looked up by UID in the search index's issue rows, else from the project's files (`lookupIssues`); an issue that is gone keeps its ID and a null title.

`next_cursor` is the last entry's place in the log when older entries match, else null. Every answer carries `retention`: `days` and `entries` (the settings, or `ACTIVITY_RETENTION_DAYS` and `ACTIVITY_MAX_ENTRIES`), `recording` (false while `activity_days` is 0) and `kinds` (null for every kind).
