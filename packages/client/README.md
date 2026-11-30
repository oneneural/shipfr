# @shipfr/client

The typed client for the local ShipFR service: `ShipfrApi` over `fetch`, so a caller can't tell it from the in-process engine. It imports nothing but `@shipfr/contracts` and the global `fetch`, so the web UI can use it too.

## Interface

- `createServiceClient({ address, token, fetch?, timeoutMs? })`: a `ServiceClient`, every `ShipfrApi` method plus `status()` and `stop()`. Each sends its input to its route ([the HTTP API](../service/docs/http-api.md)) and returns the service's `Outcome` unchanged. The timeout defaults to 30 s.
- `neverSent(outcome)`: true when nothing was listening at the address (connection refused), so nothing happened and the caller may run the call another way. `apps/shipfr` falls back to in-process only then.

Transport failures are outcomes, never throws:

| Failure | Outcome |
| --- | --- |
| Connection refused | `service.unavailable`, `details.sent: false` |
| A reset, a timeout, or an answer that is not an `Outcome` | `service.unavailable`, `details.sent: true`; the request may have been applied, so a write is never sent again |
| 401 or 403 | the service's own `service.refused` outcome |

## Owns, and never

- **Owns:** the request for each method and the mapping of transport failures.
- **Never:** reads the service's record (the app does, through the store), retries, or imports `node:*`.

## Test

`pnpm exec vitest run --project client` from the repo root, with a fake `fetch`, and one real port nothing listens on (4399, which no test binds) for "never sent".
