# ADR 0003: One local service per user

- **Status:** Accepted, 2026-11-30. Amended 2026-12-08 by ADR 0033 ([the owner, checked on each connection](#2026-12-08-the-owner-checked-on-each-connection-adr-0033)). Amended 2026-12-09 by ADR 0036 ([the service on Windows](#2026-12-09-the-service-on-windows-adr-0036)). Amended 2026-12-26 by SHIP-513 ([no proxy](#2026-12-26-calls-to-the-service-never-go-through-a-proxy-ship-513)).
- **Date:** 2026-11-30
- **Task:** SHIP-10.2, the Agents slice (SHIP-10)
- **Deciders:** the maintainers

## Summary

One ShipFR service per user and data folder runs `ShipfrApi` behind HTTP on 127.0.0.1, with a per-session token in a file only the user can read. While it runs, the CLI sends every command through it; when it doesn't, the CLI runs the same engine in-process under the same lock files. MCP ([ADR 0004](0004-mcp-through-the-local-service.md)) and the web UI (SHIP-11) reach ShipFR only through it.

## Context

Doc-3 makes the service the single writer while it runs, with one service per user found through files in the user data folder, `shipfr service start | status | stop`, an exit after 30 minutes idle, HTTP on 127.0.0.1 only with a per-session token and origin checks, and the CLI in-process when no service runs. The features are SHIP-33 (single local coordinator), SHIP-34 (lifecycle controls), SHIP-56 (loopback only) and SHIP-61 (only the owning user can reach the service). The CLI already talks only to `ShipfrApi`, whose results are plain JSON `Outcome`s.

## Decision

- **The API is `ShipfrApi` over HTTP.** One `POST /v1/<method>` per method, the input as the body and the `Outcome` as the answer, plus `GET /v1/service` and `POST /v1/service/stop` ([the HTTP API](../../packages/service/docs/http-api.md)). Results are the in-process contract by construction. Hono runs it on `node:http`; Zod schemas in `@shipfr/service`, typed against the contracts inputs, check request bodies (contracts keeps no runtime dependencies).
- **Discovery files** in `<data folder>/service/` (0700, checked to be a folder owned by the user, not a link): `service.lock` (O_EXCL, held for the service's life), `service.json` (address, port, token, pid, version, session) and `service.log`, each 0600. The record is written after the port is bound and removed before the socket closes.
- **The boundary is the user.** The service listens on 127.0.0.1 only. Every request needs the token; a foreign `Host` (DNS rebinding) or browser `Origin` is refused; no CORS headers. SHIP-61 is met by the 0600 token file in a 0700 folder: only processes running as the user can read the token, so only they can use the service. There is no Unix socket, so CLI, MCP and the browser share one transport.
- **The port** is picked by the OS at each start unless `--port` or `SHIPFR_SERVICE_PORT` sets it.
- **Routing.** Each command reads the record (a read; it never creates or cleans anything). No record, a dead holder, nothing listening (connection refused) or another version (with a `service.version_mismatch` warning): the command runs in-process. Once a request has been sent, a lost answer is `service.unavailable` (exit 6) and a write is never retried, since there are no idempotency keys yet (SHIP-12).
- **One write authority.** The service runs the same core over the same store adapters as the CLI, so both take the same project and registry lock files. No separate in-memory lock is needed.
- **Lifecycle.** `service start` spawns `shipfr service start --foreground` detached, with standard input ignored, output to the log and its own session, so closing the terminal doesn't stop it. It exits on `service stop`, SIGTERM, SIGINT, or after 30 minutes with no request (`SHIPFR_SERVICE_IDLE_MS`). Files a killed service leaves are found stale (a dead pid on this host, or a record whose address answers nothing, which catches a reused pid) and removed by the next `start` or `stop`; reads only report them.
- **Builder's refinement of doc-3's arrows.** Doc-3 draws `contracts <- client <- cli`. Here `apps/shipfr` chooses between the client and in-process per command and passes the result to the CLI as `ShipfrApi`, and the lifecycle as `ServiceControl` (typed in contracts). So the arrow is `client <- apps/shipfr`, and `cli` still depends only on `contracts`, keeping it off `process` and the store (the repo's AGENTS.md).

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Loopback HTTP with a token file** | One transport for every client, the browser included | **Chosen** |
| Also a Unix socket for CLI and MCP | Socket permissions as the boundary, but two transports to keep equal | Rejected |
| Resource routes (`GET /v1/projects/:ref/issues`) | REST-shaped, but a second mapping of scopes and inputs to keep equal to `ShipfrApi` | Rejected for now; an OpenAPI description can come from the route table |
| A fixed default port | A known address, but start fails when another program holds it | Rejected |
| Fall back to in-process after a lost answer | Fewer failures, but a create could run twice | Rejected until idempotency keys (SHIP-12) |
| Any command removes stale files | Tidier, but read commands would write | Rejected (reads never write, SHIP-45) |

## Consequences

- A one-shot CLI command never needs the service; output, exit codes and file bytes are the same either way (tested command by command).
- Any process running as the user can read the token and use the service, as it can the files themselves.
- A service dying mid-request costs that command an exit 6; the next one runs in-process.
- An upgrade while the old service runs is safe: commands run in-process with a warning until the service is restarted.
- **Since SHIP-12.2 (2026-12-02):** a write sent with an idempotency key may be sent again after its answer was lost: the key applies it at most once and the repeat returns the first result. The CLI still doesn't resend on its own; its hint says to run the same command with the same `--idempotency-key`. Unkeyed writes keep the rule above: never resent ([MCP resends a keyed one once](0004-mcp-through-the-local-service.md)).
- **Since SHIP-12.5 (2026-12-02):** four claim routes (`/v1/claimIssue`, `/v1/renewClaim`, `/v1/releaseClaim`, `/v1/revokeClaim`). Claims live in `runtime.sqlite`, so one made in-process is honoured through the service and the reverse, and the service still exits when idle while claims are live ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)).
- **Since SHIP-12.6 (2026-12-02):** one more route, `/v1/resetClaims`, and `editIssue` takes an optional `holder` for the claim fence; the event `project.claims_reset` is streamed when a reset or a recovery ended live claims ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md#since-ship-126-the-fence-and-the-claim-epoch)).
- MCP, the web UI and claims build on this service; MCP starts it on demand ([ADR 0004](0004-mcp-through-the-local-service.md)), and its writes are streamed to connected clients ([ADR 0005](0005-live-changes-from-the-local-service.md)). macOS and Linux only; Windows is untested. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.

## 2026-12-05: The local network, opt-in (SHIP-318)

The boundary stays the user, and 127.0.0.1 stays the default. Two settings in the data folder's `config.json`, set with `shipfr service set`, change it only when a person asks (decision-60): a port kept across starts, and listening on the local network too. With the second on, the service answers for this machine's own IPv4 addresses from private peers, every other host and origin is still refused, and it doesn't stop when idle. [ADR 0022](0022-the-service-can-listen-on-the-local-network.md) records the rules.

## 2026-12-08: The owner, checked on each connection (ADR 0033)

[ADR 0023](0023-the-board-opens-without-signing-in.md) let requests without the token reach the browser routes, so the 0600 token file no longer met SHIP-61 alone. [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#only-the-owner-reaches-the-service-ship-61-calls-2-3) checks each connection from this machine for the OS user at its other end, on Linux (`/proc/net/tcp`) and macOS (`lsof`), and refuses another user's with `403 service.refused`, `details.reason: "owner"`, token or not. A lookup that fails refuses. Windows isn't checked until slice 5, and `ServiceStatus.owner_check` says which. The token file stays as this record decided.

## 2026-12-09: The service on Windows (ADR 0036)

On Windows the service's spawn sets `windowsHide`, so no console window opens, and a port Windows reserves (EACCES on bind) gets its own message and hint. The boundary, the token file and the routing are unchanged. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#what-windows-support-means-ship-197-calls-4-7-to-11) records the change, to be confirmed by the first run on a Windows runner; "Windows is untested" holds until its support claim is made, which it was for 0.13.0-beta.2 ([the support claim](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197)).

## 2026-12-24: Whose lock it is after a rename (SHIP-399)

A lock was stale only when its host name was this computer's and its pid was gone. After a restart under another host name, which macOS can give a Mac by itself, a lock left behind blocked `service start`, `status` and `open` until someone deleted it ([issue 362](https://github.com/oneneural/shipfr/issues/362)). The same rule could break a live lock: from another process table under the same host name, a live service's pid isn't visible.

- **A lock names where it was written.** Every lock file gains an optional `machine`: a hash of the computer's id, its boot and, on Linux, its process table and network. The [data folder](../../packages/store/docs/data-folder.md#whose-lock-it-is) has its sources and the rules. A lock is broken only when its process is certainly gone; whatever can't be told is left, and the error names who wrote it and what to delete.
- **An id alone isn't proof.** Containers can carry their host's machine id, and cloned machines share one. So a lock from another boot is broken only on this computer's own disk, and a boot id mounted over the kernel's isn't read as one. Two boots that differ are then two kernels' or one computer restarted, and a sandboxed kernel (gVisor, Kata) shares a folder only over 9p, FUSE or virtiofs, never an own disk.
- **Process tables are compared within one boot only.** WSL2 and containers get another one at each start, so after a restart they say nothing, and a lock left there is recovered as before.
- **A container restarted under its own host name while the computer stays up is refused now,** where its lock used to be broken: it can't be told from a container beside it that still runs. A service's lock with its record is still recovered in the same network, where a refused connection shows that nothing runs.
- **Nothing answering proves nothing elsewhere.** A record whose address answered nothing had its lock removed, whoever wrote it, so `service stop` or `start` on one computer removed the files of a service running on another that shares the data folder, or in another network of the same one. That counts now only for a lock written on this computer and in this network (`machine.net` on Linux).
- **Older locks** carry only the name. Under another one they can't be judged, so a lock left by 0.13.0-beta.1 needs one last removal by hand.
- **Windows is refused, with the message** ([ADR 0036](0036-windows-support-release-channels-and-publishing.md#2026-12-24-a-lock-after-a-rename-on-windows-ship-399)).

Not seen on a Mac: a restart with a rename. The likely cause of the lock left without a record is a shutdown that ends the service between removing its record and its lock, while it closes its file watchers.

## 2026-12-26: Calls to the service never go through a proxy (SHIP-513)

Node can be told to use the environment's proxy (`NODE_USE_ENV_PROXY`, `--use-env-proxy`), as a company may set for a whole machine. Its global `fetch` and `node:http`'s own agent then send every call there, one to 127.0.0.1 too unless `NO_PROXY` covers it. The proxy can't reach this machine's loopback, so commands failed, and what they carried had left the machine.

**Decided:** every call `shipfr` makes to its service goes through one `fetch` of its own (`apps/shipfr/src/local-client.ts`), over `node:http` with an agent made without a proxy.

- **Why it is certain:** Node gives a proxy to its global agent and its global dispatcher only, or to an agent made with `proxyEnv`. No variable or option reaches another agent. Measured on Node 24.16.0 and 26.13.1, with both ways to turn it on and both cases of the names.
- **What is kept:** connections are reused, so a command's second request needs no second [owner check](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md), and a free one is let go a second before the service would. The event stream, time limits, aborts and the errors for a refused or lost connection are as before, and a short command takes the same time.
- **`@shipfr/client`** still imports no `node:*`: it takes the `fetch` it uses. The web app gives none and gets the browser's.
- **Guards:** a test runs the CLI and an MCP session against a stand-in proxy that must see no connection, the smoke test does so with the installed package on both Nodes, and another test fails on a source file of the app that calls the service another way.

**Not chosen:** `fetch` with a dispatcher of its own, which needs `undici` as a dependency beside the one inside each Node; and adding 127.0.0.1 to `NO_PROXY`, which changes the environment of the programs `shipfr` starts.
