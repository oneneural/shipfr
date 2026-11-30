# @shipfr/service

The local ShipFR service: one `ShipfrApi` behind an HTTP API on 127.0.0.1, so the CLI, and next MCP and the web UI, share one writer while it runs ([ADR 0003](../../docs/adr/0003-one-local-service-per-user.md)).

## Interface

- `createServiceApp({ api, token, port, status, onStop, activity? })`: the Hono app. One `POST /v1/<method>` route per `ShipfrApi` method, `GET /v1/service` (status) and `POST /v1/service/stop`, behind the token, Host and Origin checks and an 8 MiB body limit (`MAX_REQUEST_BYTES`). Request bodies are checked with Zod schemas (`src/schemas.ts`) typed against the contracts inputs, so a contracts change a schema misses fails `tsc`.
- `runService({ api, files, port, idleMs, version, pid, now?, onShutdownSignal?, log? })`: takes the service lock, listens on `LOOPBACK` (127.0.0.1), writes the record, and stops on request, on a signal or after `idleMs` with no request (`DEFAULT_IDLE_MS`: 30 minutes). Answers `started` (with `stopped` and `stop`), `held` (another service has the lock) or `failed` (`service.start_failed`).

The service takes the `ShipfrApi` the app builds (core over the real store adapters, as the CLI runs it), so every write takes the same project and registry lock files as an in-process CLI. Routes, checks and statuses are in [docs/http-api.md](docs/http-api.md).

## Owns, and never

- **Owns:** the HTTP API, its checks, the request count, the idle timer and the service's lifecycle in its files.
- **Never:** decides a rule (core does), touches project files itself, listens on another interface, sends CORS headers, or logs a request body or the token.

## Test

`pnpm exec vitest run --project service` from the repo root: the app through `app.request()` with a fake api, and `runService` with real listeners on test ports from the workspace's `test/ports.ts` (the next port when one is taken) in temporary data folders. End-to-end runs with the built binary are in `apps/shipfr`.
