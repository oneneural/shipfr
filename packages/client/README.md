# @shipfr/client

## What it is

The typed client for the local ShipFR service: `ShipfrApi` over `fetch`, so a caller can't tell it from the in-process engine, and the subscription to the service's events.

## How it fits

- **Uses** `@shipfr/contracts` and a `fetch`, nothing else, so it runs in a browser too. **Used by** `apps/web`, with the browser's `fetch`, and by `apps/shipfr` for the CLI and MCP, which gives its own: the global one of Node can send a call to a proxy ([ADR 0003](../../docs/adr/0003-one-local-service-per-user.md#2026-12-26-calls-to-the-service-never-go-through-a-proxy-ship-513)).
- **Owns** the request for each method, turning transport failures into outcomes, and the event subscription with its SSE parser.
- **Never** reads the service's record (the app does, through the store), retries a request (only the read-only event stream reconnects), or imports `node:*`.

## Use

```ts
import { createServiceClient, neverSent } from "@shipfr/client";

// In Node, give a `fetch` that asks no proxy, as apps/shipfr's createLocalClient does; the web app gives `address: ""` only.
const client = createServiceClient({ address, token, fetch });
const outcome = await client.listProjects();
if (neverSent(outcome)) {
	// nothing listens at the address, so nothing happened: the call may run another way
}
await client.subscribe({ onEvent: (event) => console.log(event), signal });
```

A failed connection is an outcome, `service.unavailable`, never a throw. The options, the subscription, and which failures may have been applied: [docs/interface.md](docs/interface.md).

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project client
pnpm --filter @shipfr/client typecheck
```

The tests use a fake `fetch` (a scripted event stream for `subscribe`), servers on test ports, and port 4399, which no test binds, for a request that is never sent.

## Links

- [docs/interface.md](docs/interface.md): each function, and the table of transport failures.
- [The HTTP API](../service/docs/http-api.md): the routes, the events and the versions it speaks.
