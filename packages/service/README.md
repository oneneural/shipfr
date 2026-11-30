# @shipfr/service

The local ShipFR service: one `ShipfrApi` behind an HTTP API on 127.0.0.1, so the CLI, and next MCP and the web UI, share one writer while it runs ([ADR 0003](../../docs/adr/0003-one-local-service-per-user.md)).

## Interface

- `createServiceApp({ api, token, port, status, onStop, activity?, events?, heartbeatMs? })`: the Hono app. One `POST /v1/<method>` route per `ShipfrApi` method, `GET /v1/service` (status), `POST /v1/service/stop` and `GET /v1/events` (the event stream), behind the token, Host and Origin checks and an 8 MiB body limit (`MAX_REQUEST_BYTES`). Request bodies are checked with Zod schemas (`src/schemas.ts`) typed against the contracts inputs, so a contracts change a schema misses fails `tsc`.
- `runService({ api, events?, watching?, files, port, idleMs, version, pid, heartbeatMs?, now?, onShutdownSignal?, log? })`: takes the service lock, listens on `LOOPBACK` (127.0.0.1), starts `watching`, writes the record, and stops on request, on a signal or after `idleMs` with no request and no open event stream (`DEFAULT_IDLE_MS`: 30 minutes). On a stop, every event stream gets `stopped` and ends. Answers `started` (with `stopped` and `stop`), `held` (another service has the lock) or `failed` (`service.start_failed`).
- `createEventLog({ keep?, now?, run? })`: the changes the stream sends, in memory. It is the `EventSink` the app gives core, so each write core makes through the service is published here; it gives each change a cursor `<run>.<seq>`, keeps the last `keep` (`DEFAULT_KEEP`: 1000) for clients that reconnect, and answers an older cursor, or one from another run, with `resync`. `DEFAULT_HEARTBEAT_MS` (15 s) is how often an idle stream sends a comment line.
- `createProjectWatching({ reconciler, watchFolders, debounceMs?, maxWaitMs?, rearmMs?, armGraceMs?, sweepMs?, log? })`: watching the registered projects' files for changes made outside ShipFR ([ADR 0006](../../docs/adr/0006-watching-project-files.md)). One folder watcher per project (the store's `watchProjectFolders`), hints merged for 50 ms of quiet (250 ms at most), one reconcile at a time through core's reconciler (typed here by shape), a held lock tried again, a failed watcher started again after 500 ms, one more full look 300 ms after a watcher starts, and a full sweep every 60 s (`DEFAULT_SWEEP_MS`). `runService` answers a project add or relocate only once the watching has followed it.

The service takes the `ShipfrApi` the app builds (core over the real store adapters, as the CLI runs it), so every write takes the same project and registry lock files as an in-process CLI. Routes, checks, statuses and the events are in [docs/http-api.md](docs/http-api.md); the stream's design is [ADR 0005](../../docs/adr/0005-live-changes-from-the-local-service.md).

## Owns, and never

- **Owns:** the HTTP API, its checks, the request count, the idle timer, the event log and stream, the timers and retries of watching, and the service's lifecycle in its files.
- **Never:** decides a rule (core does, including what an outside change is), touches project files itself, listens on another interface, sends CORS headers, or logs a request body or the token.

## Test

`pnpm exec vitest run --project service` from the repo root: the app and the event stream through `app.request()` with a fake api, the event log on its own, watching with a fake folder watcher and reconciler, and `runService` with real listeners on test ports from the workspace's `test/ports.ts` (the next port when one is taken) in temporary data folders. End-to-end runs with the built binary are in `apps/shipfr`.
