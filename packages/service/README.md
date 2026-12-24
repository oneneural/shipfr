# @shipfr/service

## What it is

The local ShipFR service: one `ShipfrApi` behind an HTTP API on 127.0.0.1, so the CLI, MCP and the web app share one writer while it runs ([ADR 0003](../../docs/adr/0003-one-local-service-per-user.md)). It also streams changes and serves the web app, which needs no sign-in ([ADR 0023](../../docs/adr/0023-the-board-opens-without-signing-in.md)).

## How it fits

- **Uses** `@shipfr/contracts`, `@shipfr/store`, Hono and Zod. **Used by** `apps/shipfr`, which gives it the same `ShipfrApi` the CLI runs in-process, so both take the same lock files. Everyone else reaches it over HTTP, through `@shipfr/client`.
- **Owns** the HTTP API, its checks (what a browser without the token may call among them), serving the web app with its headers, the idle timer, the event log and stream, the timers and retries of watching, and the service's lifecycle.
- **Never** decides a rule (core does), touches project files itself, listens beyond 127.0.0.1 unless the person turns on the network setting ([ADR 0022](../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)), sends CORS headers, or logs a request body or the token.

## Use

A person runs it with the CLI; the port is one the OS picks unless you set one, and it stops after 30 minutes with no request and no open event stream:

```bash
shipfr service start     # prints its address; commands then go through it
shipfr service status
shipfr service stop
```

In code, `runService(options)` starts it and `createServiceApp(options)` makes the HTTP app alone: [docs/interface.md](docs/interface.md).

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project service
pnpm --filter @shipfr/service typecheck
```

After changing a route, an input or a guard, run `pnpm api:reference` to write [docs/openapi.json](docs/openapi.json) again. What each test file covers: [docs/testing.md](docs/testing.md).

## Links

- [docs/http-api.md](docs/http-api.md): routes, checks, statuses, events and versions. The reference is [docs/openapi.json](docs/openapi.json).
- [docs/interface.md](docs/interface.md): the functions `apps/shipfr` builds the service from.
- [docs/testing.md](docs/testing.md): the tests.
- [ADR 0005](../../docs/adr/0005-live-changes-from-the-local-service.md) and [ADR 0006](../../docs/adr/0006-watching-project-files.md): the event stream, and watching project files.
