# @shipfr/client

The typed client for the local ShipFR service: `ShipfrApi` over `fetch`, so a caller can't tell it from the in-process engine. It imports nothing but `@shipfr/contracts` and the global `fetch`, so the web UI can use it too.

## Interface

- `createServiceClient({ address, token?, fetch?, timeoutMs? })`: a `ServiceClient`, every `ShipfrApi` method plus `status()`, `webKey()` (the web app's sealing key, [ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-browsers-private-preferences-are-sealed-call-3)) and `stop()`.
  With a token it sends `Authorization: Bearer`; without one (the web app, `address: ""` for its own origin) it sends none, and the service answers it only on the browser's routes, from its own pages ([ADR 0023](../../docs/adr/0023-the-board-opens-without-signing-in.md)).
  It calls `fetch` as a plain function, as a browser requires.
  Every request, and the event stream, says the API version the client was written for: `ShipFR-API-Version: 1.0` (`API_VERSION` in `@shipfr/contracts`). A service that doesn't serve it answers `api.version_unsupported` (422) without running the request ([versions](../service/docs/http-api.md#versions)).
  Each sends its input to its route ([the HTTP API](../service/docs/http-api.md)) and returns the service's `Outcome` unchanged.
  The timeout defaults to 30 s.
- `client.subscribe({ cursor?, onEvent, onDrop?, signal?, retryMs?, maxRetryMs?, silenceMs? })`: follows the service's event stream (`GET /v1/events`, [the events](../service/docs/http-api.md#events)), calling `onEvent` with each `ServiceEvent` in order.
  It reads the stream through `fetch` with the token in the `Authorization` header (or, without a token, as the browser's page), so it works in a browser too, where `EventSource` can't send a header.
  After a drop, a reset or `silenceMs` (45 s) with nothing heard, it opens the stream again with `Last-Event-ID` set to the last cursor, waiting `retryMs` (0.5 s, or the service's `retry:`) and doubling up to `maxRetryMs` (5 s);
  `onDrop` is called before each wait, so a UI can say it is reconnecting.
  The stream only reads, so opening it again is always safe.
  It resolves with a `SubscriptionEnd` and the last cursor: `stopped` (the service stopped), `refused` (401, 403, or another refusal with its outcome, such as `api.version_unsupported`, whose code and hint it keeps), `unavailable` (nothing listens at the address, the service failed with a 5xx, keeping its error when it gave one, or no event stream came back) or `aborted`.
  It rejects only when `onEvent` throws.
  A new service has a new address and token: the caller finds it and passes its old cursor, which gets `resync`.
- `neverSent(outcome)`: true when nothing was listening at the address (connection refused), so nothing happened and the caller may run the call another way. `apps/shipfr` falls back to in-process only then.
- `answerLost(outcome)`: true when the request was sent and its answer lost (`service.unavailable` with `details.sent: true`), so it may have been applied. MCP resends only a write that carries an idempotency key, or a claim, renew or release (a repeat by one holder changes nothing more), once.
- `closedUnanswered(outcome)`: true when the request was sent and the connection closed before any answer (`details.closed: true`; `answerLost` is true too). Only a caller that can tell the service stopped cleanly, which never cuts a call it ran, may run it another way: `apps/shipfr` checks the service's files ([HTTP API](../service/docs/http-api.md#lifecycle)).

Transport failures are outcomes, never throws:

| Failure | Outcome |
| --- | --- |
| Connection refused | `service.unavailable`, `details.sent: false` |
| A reset, a timeout, or an answer that is not an `Outcome` | `service.unavailable`, `details.sent: true`; the request may have been applied, so the client never sends it again; `answerLost(outcome)` says so, and the caller may resend a write that carries an idempotency key (MCP does once). A reset or close before any answer also has `details.closed: true` |
| A stopping service's refusal | its own `service.unavailable` outcome, `details: { sent: false, reason: "stopping" }`: nothing ran, so `neverSent(outcome)` is true |
| 401 or 403 | the service's own `service.refused` outcome |

## Owns, and never

- **Owns:** the request for each method, the mapping of transport failures, and the event subscription with its SSE parser.
- **Never:** reads the service's record (the app does, through the store), retries a request (only the read-only event stream reconnects), or imports `node:*`.

## Test

`pnpm exec vitest run --project client` from the repo root, with a fake `fetch` (a scripted event stream for `subscribe`), and one real port nothing listens on (4399, which no test binds) for "never sent".
