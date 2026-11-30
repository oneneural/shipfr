# ADR 0005: Live changes from the local service

- **Status:** accepted (decision-16, founder 2026-11-30; before that, the coordinator approved the plan in SHIP-11.2's review, 2026-11-30)
- **Date:** 2026-11-30
- **Task:** SHIP-11.2, the See slice (SHIP-11)
- **Deciders:** drafted by the executor, reviewed by the coordinator

## Summary

Every write the local service makes publishes one change event. Clients holding the session token follow these events as Server-Sent Events on `GET /v1/events`, and a client that reconnects with its last cursor gets what it missed or one `resync`. The events live in the service's memory only.

## Context

Doc-3's write path ends with "publish the event that refreshes every connected client", over Server-Sent Events, on 127.0.0.1 with the session token. The web UI (SHIP-11) needs it to update live, and the file watcher (SHIP-66, [ADR 0006](0006-watching-project-files.md)) publishes to the same stream. The service ([ADR 0003](0003-one-local-service-per-user.md)) is the single writer while it runs, and MCP writes go through it ([ADR 0004](0004-mcp-through-the-local-service.md)). This is not the audit log (SHIP-55).

## Decision

- **Core publishes changes through an `EventSink` port** (doc-3's port list). Each write command calls it once, after its write has landed and before it releases the project lock, so one project's changes come out in write order. It publishes for an issue create or edit and a project add or relocate. A failed or refused write, or one that changes nothing (an unchanged edit, `already_registered`), publishes nothing. Which writes count is a rule, so it stays in core. A sink that throws is ignored, so publishing never fails a write. In-process, the CLI passes no sink, since there is no client to tell.
- **A change names what changed and carries no values:** `kind` (`issue.created`, `issue.edited`, `project.added`, `project.relocated`; ADR 0006 adds `issue.renamed`, `issue.deleted` and `project.edited`), its `origin` (`shipfr`, or `external` for ADR 0006's), the project's `uid`, `key` and `path`, the issue's `uid`, `id` and `file` (and `previous_file` for a rename), the file's new `revision` (none for a relocate, which writes only the registry), and the changed `fields` for an edit. Clients read the record again through the API, which applies the rules.
- **The log** (`createEventLog` in `@shipfr/service`) gives each change a cursor `<run>.<seq>`, where run is a new random id at each start and seq counts from 1, plus a time. It keeps the last 1000 changes.
- **The stream** is `GET /v1/events`, behind the same token, Host and Origin checks as the API, with no CORS headers. Its frames carry the cursor as `id`, the type as `event`, and the event as one line of JSON in `data`.
  - With no `Last-Event-ID`, the stream sends `ready`.
  - With a cursor the log still covers, it replays every change after it, then sends `ready`.
  - With a cursor from another run, one older than the log keeps, one ahead of the latest change, or a malformed one, it sends one `resync` (with its `reason`).
  - Replay and live delivery are joined in one synchronous step, so nothing is lost or repeated.
- **A slow reader** has its own queue, capped at 1000. Past that, it gets `resync` instead of the backlog.
- **The heartbeat** is a `: ping` comment every 15 s, so dead peers are found.
- **The token travels only in the `Authorization` header**, never in a URL. The browser's `EventSource` can't send it, so `@shipfr/client` reads the stream through `fetch`. How the web page gets the token is the web task's decision.
- **An open stream is a connected client.** The idle timer doesn't run while one is open. This is doc-3's rule for the clients that hold a stream; ADR 0004's refinement stands for MCP connections, which hold none.
- **Stop.** The service removes its record, sends `stopped` (with reason `asked`, `idle` or `signal`) to every stream and ends each one. It waits up to 2 s for them, then closes its connections and releases its lock. `shipfr service stop` answers only once the service's process has exited.
- **The client.** `ServiceClient.subscribe` reconnects to the same address with `Last-Event-ID` after a drop, a reset or 45 s of silence, waiting 0.5 s and doubling up to 5 s. It ends on `stopped`, on 401 or 403, when nothing listens at the address, or on abort. A new service has a new address and token, so finding it is the caller's job. The caller then passes its old cursor and gets `resync`.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Core publishes through `EventSink`, under the lock** | The rule stays in core and order per project is guaranteed. Four commands change. | **Chosen** |
| The service builds events from successful outcomes | Core is untouched, but a rule lives in the service, and order between racing writes isn't guaranteed | Rejected |
| A `?token=` query parameter for `EventSource` | Works with the browser's built-in client, but the token ends up in URLs, logs and history | Rejected |
| Retention by age | Bounded in time, but memory grows with bursts | Rejected for a count |
| The whole record in each event | No refetch, but large events and a second shape to keep equal to the API's | Rejected |
| `eventsource-parser` for the client | Less code, but a new runtime dependency for about 60 lines | Rejected |

## Consequences

- A client sees each change made through the service within one round trip and refetches only what it shows.
- Events are lost when the service stops, and a reconnecting client resyncs. Writes made in-process while no service runs produce no event; changes made outside ShipFR while it runs do since SHIP-11.3 ([ADR 0006](0006-watching-project-files.md)), with `origin: "external"`. Clients start from a full read, so that is safe.
- A forgotten browser tab keeps the service running, as doc-3 intends for connected clients. An idle MCP session still does not.
- The bundle grew by about 16 kB unminified, with no new dependency. macOS and Linux only; Windows is untested.
