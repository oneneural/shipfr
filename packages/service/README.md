# @shipfr/service

The local ShipFR service: one `ShipfrApi` behind an HTTP API on 127.0.0.1 (and on the local network, only when the person turns it on: [ADR 0022](../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)), so the CLI, MCP and the web UI share one writer while it runs ([ADR 0003](../../docs/adr/0003-one-local-service-per-user.md)).
It also serves the web app, which needs no sign-in ([ADR 0007](../../docs/adr/0007-the-web-app-packaging-and-sign-in.md), [ADR 0023](../../docs/adr/0023-the-board-opens-without-signing-in.md)).

## Interface

- `createServiceApp({ api, token, readToken?, port, status, onStop, activity?, events?, heartbeatMs?, web?, images?, user?, network?, ownerUid?, ownerAccount?, ownerCheck?, connections?, browserKey?, log? })`: the Hono app.
  With `ownerUid` (on Windows `ownerAccount`, or a test's `ownerCheck`), a connection from this machine whose other end isn't that OS user is refused, `reason: "owner"` ([the owner check](docs/http-api.md#the-owner-check), [ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md)).
  With `browserKey` (the store's `createBrowserKey`), `GET /v1/web/key` gives the web app its sealing key ([the browser key](docs/http-api.md#the-browser-key)).
  With `network` (`{ addresses }`), it also answers this machine's addresses from private peers ([on the local network](docs/http-api.md#on-the-local-network)).
  One `POST /v1/<method>` route per `ShipfrApi` method, `GET /v1/service` (status), `POST /v1/service/stop`, `GET /v1/events` (the event stream), `GET /v1/image` (an image's bytes from `images`, core's `ImageReader`, [images](docs/http-api.md#images)), `GET /v1/openapi.json` (the API's reference, [the reference](docs/http-api.md#the-reference)), behind the token, Host and Origin checks and a body limit, `limits.request_bytes` (8 MiB by default, read when the service starts).
  Every answer under `/v1/` carries `ShipFR-API-Version: 1.0`, and a request that asks for a version the service doesn't serve is refused with `api.version_unsupported` before it runs ([versions](docs/http-api.md#versions)).
  A request with `readToken` is a read-only connection: it calls the reads `API_ACCESS` names, the status, the event stream, the images and the reference, and every other route answers 403 `access.read_only` before it runs ([read token](docs/http-api.md#the-read-token)).
  A request without the token is a browser's: it passes for ADR 0020's methods (the web app's reads and its writes), the images, the event stream, the status and the reference only, from the service's own pages, a POST with the service's `Origin` and a JSON body ([ADR 0020](../../docs/adr/0020-browser-writes.md), [ADR 0023](../../docs/adr/0023-the-board-opens-without-signing-in.md)), and writes as `user`.
  `GET /signin` redirects an old sign-in link to its page; every other `GET` serves the web app from `web` (`createWebApp(root)`).
  Request bodies are checked with Zod schemas (`src/schemas.ts`) typed against the contracts inputs, so a contracts change a schema misses fails `tsc`.
- `docs/openapi.json`: the API's reference (OpenAPI 3.1), built by `src/reference.ts` from the routes, the input schemas, `API_ACCESS`, `API_GUARD`, the browser's list and the error tables; `pnpm api:reference` from the root writes it, and records a new API version's digest in `test/fixtures/api/versions.json` ([the reference](docs/http-api.md#the-reference)).
- `createWebApp(root)`: the built web app in a folder: `file(path)` for `/<name>` and `/assets/<name>` only, and `page()` (`index.html`), or none when the folder has no build.
- `runService({ api, events?, watching?, recover?, web?, images?, files, port, network?, addresses?, settings?, idleMs, version, pid, heartbeatMs?, now?, onShutdownSignal?, log?, ownerUid?, ownerAccount?, ownerCheck?, connections?, browserKey? })`: takes the service lock, listens on `LOOPBACK` (127.0.0.1), or with `network` on `ANY_IPV4` (0.0.0.0) with no idle stop, runs `recover` (settling interrupted writes; a failure is logged and the start goes on),
  starts `watching`, writes the record with a new token and read token, and stops on request, on a signal or after `idleMs` with no request and no open event stream (`DEFAULT_IDLE_MS`: 30 minutes).
  On a stop, every event stream gets `stopped` and ends.
  Answers `started` (with `stopped` and `stop`), `held` (another service has the lock) or `failed` (`service.start_failed`; `portInUse(port, host)` when the port is taken, never another port).
- `createOwnerCheck({ uid?, account? }, platform?)`, `procOwnerCheck(uid, { read?, littleEndian? })`, `lsofOwnerCheck(uid, { run?, timeoutMs? })` and `windowsOwnerCheck(account, { run?, timeoutMs? })`: who holds the other end of a connection, from `/proc/net/tcp` and `tcp6` on Linux, `lsof` on macOS, or `netstat` and `tasklist` on Windows (`netstatPid`, `tasklistHas`; `windowsTools(env?)` runs them from the system folder), answering `owner`, `other` or `failed` with its cause. `createConnectionEnds()` keeps each connection's ends as it opens (`runService` feeds it, or the `connections` it is given, from the server's `connection` event), so a socket the peer resets is still judged by them.
- `machineAddresses()`, `isLocalPeer(address)` and `isLoopbackPeer(address)`: this machine's non-loopback IPv4 addresses, whether a peer is loopback or on a private network, and whether it is loopback (the only peer answered for 127.0.0.1 or localhost while on the network).
  A stop asked over HTTP is answered before the watchers close (closing one blocks on macOS).
- `createEventLog({ keep?, now?, run? })`: the changes the stream sends, in memory.
  It is the `EventSink` the app gives core, so each write core makes through the service is published here; it gives each change a cursor `<run>.<seq>`, keeps the last `keep` (`DEFAULT_KEEP`: 1000) for clients that reconnect, and answers an older cursor, or one from another run, with `resync`.
  `DEFAULT_HEARTBEAT_MS` (15 s) is how often an idle stream sends a comment line.
- `createProjectWatching({ reconciler, watchFolders, debounceMs?, maxWaitMs?, rearmMs?, armGraceMs?, sweepMs?, checkMs?, fastCheckMs?, fastForMs?, armFastForMs?, log?, onArmLook? })`:
  watching the registered projects' files for changes made outside ShipFR ([ADR 0006](../../docs/adr/0006-watching-project-files.md)).
  One folder watcher per project (the store's `watchProjectFolders`), hints merged for 50 ms of quiet (250 ms at most), one reconcile at a time through core's reconciler (typed here by shape), a held lock tried again, a failed watcher started again after 500 ms,
  one more full look 300 ms after a watcher starts (`onArmLook`, for tests, hears when it has run), and a full sweep every 60 s (`DEFAULT_SWEEP_MS`).
  For the events the system drops, each watcher's `check()` (its files' stats) runs every 5 s (`DEFAULT_CHECK_MS`), every 1 s (`DEFAULT_FAST_CHECK_MS`) for 60 s (`DEFAULT_FAST_FOR_MS`) after a check finds a change no event announced, and for every project 300 ms after any watcher starts or stops;
  one project per turn of the event loop; and every 1 s for 10 s (`armFastForMs`) after any watcher starts or stops, as a new watcher can miss its first moments.
  Each project's watcher also watches its mounted documents' folders:
  it starts with the reconciler's `watchMounts(uid)`, follows the `mounts` a reconcile returns (and a mount or unmount, through `onMountsChanged`), its `documents` hints reconcile the documents, and its `checkDocuments()` runs with `check()`;
  a path beyond the folder cap or a changed set of folders is not a miss.
  The log says once per project when its mounts hold more folders than are watched (off macOS, where each folder is watched by itself).
  `runService` answers a project add or relocate, and a mount or unmount, only once the watching has followed it; a start, a project add and a relocate take the project's documents as seen too.
- `createTurns()`: a function that resolves on a later turn of the event loop, one caller a turn, oldest first; the app gives it to core's reconciler as `pause`, so the watching's reads take turns with the requests.

The service takes the `ShipfrApi` the app builds (core over the real store adapters, as the CLI runs it), so every write takes the same project and registry lock files as an in-process CLI.
Routes, checks, statuses and the events are in [docs/http-api.md](docs/http-api.md); the stream's design is [ADR 0005](../../docs/adr/0005-live-changes-from-the-local-service.md).

## Owns, and never

- **Owns:** the HTTP API, its checks (what a browser without the token may call among them), serving the web app with its headers, the request count, the idle timer, the event log and stream, the timers and retries of watching, and the service's lifecycle in its files.
- **Never:** decides a rule (core does, including what an outside change is), touches project files itself, listens beyond 127.0.0.1 unless the network setting is on, sends CORS headers, or logs a request body or the token.

## Test

`pnpm exec vitest run --project service` from the repo root: the app and the event stream through `app.request()` with a fake api,
the browser's calls and the web app's files (`web.test.ts`: no cookie needed, old sign-in links, a foreign Host, Origin or site, the browser's method list, a non-JSON body, a wrong token, a dropped holder and override, the headers, the fallback and refused paths), the network checks and what a page off loopback is told (`network.test.ts`, `paths.test.ts`), the event log on its own,
watching with a fake folder watcher and reconciler, the API version's header and check (`api-version.test.ts`), the 1.0 request fixtures' coverage and schemas (`api-requests.test.ts`, [versions](docs/http-api.md#versions)), the reference kept fresh, versioned and compatible with each released minor (`api-reference.test.ts`, with `api-compat.ts`) and its route (`openapi-route.test.ts`), and `runService` with real listeners on test ports from the repo's `test/ports.ts` (the next port when one is taken) in temporary data folders.
End-to-end runs with the built binary are in `apps/shipfr`.
