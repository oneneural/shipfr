# The service's HTTP API

Version 1, on `http://127.0.0.1:<port>` only. The route table and the statuses are constants in `@shipfr/contracts` (`API_ROUTES`, `HTTP_STATUS`); `@shipfr/client` is the one client.

## Routes

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/addProject`, `relocateProject`, `showProject`, `listIssues`, `showIssue`, `editIssue`, `createIssue` | The method's input as JSON (`AddProjectInput`, `ScopeInput`, `EditIssueInput` and the rest) | The method's `Outcome` |
| `POST /v1/listProjects`, `POST /v1/workspace` | `{}` | The method's `Outcome` |
| `GET /v1/service` | none | `Outcome<ServiceStatus>`; `requests` counts the requests answered before this one |
| `GET /v1/events` | none; optionally `Last-Event-ID: <cursor>` | `text/event-stream` of `ServiceEvent`s ([events](#events)) |
| `POST /v1/service/stop` | `{}` | `Outcome<ServiceStop>`, then the service stops |

The answer is the same `Outcome` the in-process API returns, warnings included, so a client sees the same contract either way. A body that isn't JSON, or doesn't fit the method's input exactly (a missing or unknown key, a wrong type, `null` for a key that is absent when unset), is `invalid_input` with the paths in `details.issues`, and the method isn't called. Core still checks every value.

## Statuses

| HTTP | When |
| --- | --- |
| 200 | Success |
| 400 | `invalid_argument` |
| 401 | No `Authorization: Bearer <token>`, or the wrong token (`service.refused`) |
| 403 | A `Host` other than `127.0.0.1:<port>` or `localhost:<port>`, or an `Origin` other than `http://127.0.0.1:<port>` or `http://localhost:<port>` (`service.refused`) |
| 404 | `not_found`, or an unknown route |
| 409 | `ambiguous_project`, `ambiguous_issue`, `recovery_required`, `conflict` |
| 413 | A body over 8 MiB (`invalid_input`) |
| 422 | `validation_failed`, `schema_unsupported` |
| 503 | `store_unavailable` |
| 500 | `io_failure`, `internal` (a method that throws is `internal`) |

The body of every answer is an `Outcome`; clients read it and not the status.

## Checks

- **Token:** 32 random bytes, base64url, new at each start, in the record (`service/service.json`, mode 0600 in a 0700 folder). Compared through SHA-256 in constant time.
- **Host and Origin:** the Host check stops DNS rebinding (a page that points its own name at 127.0.0.1). A browser Origin that is not the service's own is refused even with the token. No CORS headers are sent.
- **Loopback only:** the server listens on 127.0.0.1, never 0.0.0.0 or `::`.

## Events

`GET /v1/events` streams every change the service makes, and every change made to a registered project's files outside ShipFR while it runs, as Server-Sent Events ([ADR 0005](../../../docs/adr/0005-live-changes-from-the-local-service.md), [ADR 0006](../../../docs/adr/0006-watching-project-files.md)). It passes the same token, Host and Origin checks as every route and is refused the same way (401 or 403 with a `service.refused` outcome). It sends no CORS headers, and the answer is `cache-control: no-store`.

- **Frames.** `retry: 1000` once at the start. Then each event as `id: <cursor>`, `event: <type>` and `data: <the event as one line of JSON>`. A `: ping` comment line comes every 15 s while nothing else does.
- **Events** (`ServiceEvent` in `@shipfr/contracts`). Each has `type` and `cursor`:

  | `type` | When | Other fields |
  | --- | --- | --- |
  | `change` | One write through the service, or one file changed outside ShipFR ([below](#changes-made-outside-shipfr)) | `at`, `kind`, `origin` (`shipfr` or `external`), `project` (`uid`, `key`, `path`), `issue` (`uid`, `id`, `file`, `previous_file`, or null for a project change), `revision` (the file's new revision; null for a relocate, a delete, an unreadable file or a gone descriptor), `fields` (the changed fields of an edit the service made, else null) |
  | `ready` | On every connect, after any replay | none |
  | `resync` | The changes after the client's cursor can't be given | `reason`: `other_run`, `too_old`, `ahead` or `malformed` |
  | `stopped` | The service is stopping; the stream ends after it | `reason`: `asked`, `idle` or `signal` |

- **Cursor.** `<run>.<seq>`: run is 16 hex digits, new at each start, and seq counts that run's changes from 1. A `ready`, `resync` or `stopped` event carries the latest change's cursor (`.0` before the first).
- **Reconnecting.** Send the last cursor as `Last-Event-ID`. A cursor within the last 1000 changes of this run gets every change after it, in order, then `ready`. Any other cursor gets one `resync`: read everything again, then follow the live events after it.
- **What counts.** Only writes that changed something: a refused or failed write, an edit that already had its values, and an add or relocate that was already registered send nothing. The service's own writes have `origin: "shipfr"` and kinds `issue.created`, `issue.edited`, `project.added` and `project.relocated`. Writes made in-process while no service ran send nothing; the next start takes the files as they are.
- **Slow readers.** A stream more than 1000 events behind gets `resync` in place of the backlog.
- **Idle and stop.** An open stream keeps the idle timer from running. On a stop, each stream gets `stopped` and ends; one that isn't read is cut off after 2 s.

### Changes made outside ShipFR

While the service runs it watches `.shipfr/` and `.shipfr/issues/` of every registered project. A file changed there by anything but the service (an editor, `mv`, `rm`, git) gives one `change` with `origin: "external"`, usually within half a second:

| On disk, compared with what the service last saw | `kind` | `issue` and `revision` |
| --- | --- | --- |
| A new issue file | `issue.created` | its `uid` and `id` (null where unreadable), `file`; the new revision |
| A changed issue file | `issue.edited` | the same; `fields` is null |
| A file gone and a new name with the same uid | `issue.renamed` | `file` the new name, `previous_file` the old; the revision now |
| A file gone | `issue.deleted` | the uid, id and file it had; `revision` null |
| `project.md` changed | `project.edited` | `issue` null; the descriptor's revision |
| `project.md` gone (the folder moved or was deleted) | `project.edited` | `issue` null, `revision` null; issue changes wait until the project is back or relocated, and are then compared with what was seen |

- **Never twice.** A write through the service gives its own event only: the service records what it wrote before the watcher can see it.
- **Bursts.** Watch events only say where to look. The service waits for 50 ms of quiet (250 ms at most), then compares the files, so a `git checkout` gives one event per changed file and none for the others, and a file written twice quickly gives one or two.
- **Missed events.** When a watcher fails it is started again after 500 ms and every file is compared. Every 60 s the service also compares every file of every project and restarts any watcher whose folder moved or was replaced, so a watcher that went quiet (macOS after a folder move) costs at most a minute.
- **Projects added or relocated** through the service are watched from the moment the command answers; a relocated project's old folder no longer is.
- An outside change doesn't count as activity for the idle timer.

## Lifecycle

- **Start:** take `service/service.lock` (O_EXCL), listen, start watching every registered project (and read each one's files once, as the baseline), then write the record. So a record always has a listener behind it until the stop begins, and a running service is already watching.
- **Stop** (on `POST /v1/service/stop`, SIGTERM, SIGINT or the idle timer): stop watching, remove the record, send `stopped` to every event stream and end it, stop taking connections, finish requests in flight, close, release the lock. The log gets one line, `stopped: <why>`. `shipfr service stop` answers once the process has exited.
- **Idle:** the timer starts when the service starts and again when each request ends or the last event stream closes; it doesn't run while a request is in flight or a stream is open. `SHIPFR_SERVICE_IDLE_MS` sets it (default 30 minutes).
- **The log** (`service/service.log`, 0600, replaced each start) holds the start line, the stop line, errors and a line for each watcher that failed, never a request body, a file's content or the token.
