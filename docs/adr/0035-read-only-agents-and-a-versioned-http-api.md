# ADR 0035: Read-only agents, a versioned HTTP API, its reference and a guard on every write

- **Status:** Accepted, 2026-12-09, with the coordinator's go on SHIP-363's plan (calls 1-A to 11-A, as recommended, and the go note's additions). Each part names the subtask that builds it.
- **Date:** 2026-12-09
- **Task:** SHIP-363.1, the first subtask of M5 slice 4, agents and API (SHIP-363); the format for SHIP-363.2 to SHIP-363.7 and catalog items SHIP-190, SHIP-191 and SHIP-194
- **Deciders:** the maintainers
- **Amends:**
  - [ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md): `mcp start`, `mcp setup` and `mcp doctor` take `--read-only`, and `server_info` gains `access`
  - [ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md): setting a body section needs the revision read, on every surface
  - [ADR 0020](0020-browser-writes.md): the browser's list is unchanged, and a page never holds the read token
  - [ADR 0023](0023-the-board-opens-without-signing-in.md): a second token, which reads only; what it can't stop
  - [ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md): removing a saved view needs its revision
  - [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md): the read token is a live credential, masked and never in a URL
  - [ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md): two new codes with their next step; its routes are part of API 1.0

## Summary

An agent can be connected so that it only reads, enforced by the service. The local HTTP API gets a version, a promise about what may change, a reference generated from the code, and a named guard on every write. As decided:

- **A read token.** At each start the service makes a second token, `read_token`, beside `token` in `service/service.json`. A request that carries it may call the read methods and nothing else; every write answers `access.read_only` (HTTP 403, exit 5) before it runs (call 1).
- **One table says what reads.** `API_ACCESS` in `@shipfr/contracts` classes each of the 113 methods `read` or `write`. Two reads become writes with one input: `nextIssue` with `claim`, and `listControls` with `runner`. Dry runs and `verify` modes count as writes (calls 2, 4).
- **Read-only through every client.**
  - MCP: `shipfr mcp start --read-only`, which `shipfr mcp setup <client> --read-only` writes into the client's entry. Every tool stays listed, and a write tool's call is refused by the service (call 3).
  - The CLI: `--read-only` or `SHIPFR_READ_ONLY`. It always goes through the service, starting it when none runs, and never runs a call in-process (call 5).
  - HTTP: any program given the read token.
- **Read-only is not a sandbox.** It stops ShipFR's own connections. An agent with a shell that runs as you can still edit the Markdown files, read the full token, or call the service the way the board's page does. The guide says so and shows each client's own sandbox.
- **The API has a version.** `/v1/` stays the major. The full version, `1.0`, comes back on every answer as `ShipFR-API-Version`, and in `GET /v1/service` as `api_version`. A client may ask for a version, and one the service doesn't have is `api.version_unsupported` (call 6).
- **The promise:** within v1, only additions. A breaking change is `/v2/`, served beside `/v1/` for at least one shipfr minor release (call 7). Tests enforce both.
- **A reference generated from the code:** OpenAPI 3.1, from the service's input schemas and the contracts tables. It is committed as `packages/service/docs/openapi.json` and served at `GET /v1/openapi.json` (call 8).
- **Every write names its guard.** `API_GUARD` classes each write method: `revision_required`, `revision_optional`, `create`, `first_wins`, `claim`, `state` or `derived`.
  Two replaces that could be sent blind now need the revision, over HTTP and the CLI as over MCP: an issue's whole body or a section set on it, and removing a saved view (call 9).
- **Honest client guides:** only clients a test ran against, with the version and platform tested. That means Claude Code and Codex, and OpenCode if it can be tested offline. Cursor and Pi are left out (calls 10, 11).
- **Formats hold.** No project file changes, and `service.json` keeps `schema_version: 1` with one more key. The `--json` envelope stays version 1.

| Part | Built by |
| --- | --- |
| `read_token`, `API_ACCESS`, `API_ACCESS_WRITE_WHEN`, `access.read_only`, the refusal in the service | SHIP-363.2 |
| `mcp start`, `mcp setup` and `mcp doctor --read-only`, `server_info.access`, the CLI's `--read-only` and `SHIPFR_READ_ONLY` | SHIP-363.3 |
| `API_GUARD`, the two tightened replaces, a stale-revision test per guarded route | SHIP-363.4 |
| `API_VERSION`, `ShipFR-API-Version`, `api_version`, `api.version_unsupported`, the 1.0 request fixtures | SHIP-363.5 |
| The generator, `openapi.json`, `GET /v1/openapi.json`, the staleness and compatibility tests | SHIP-363.6 |
| The real-client test, the guide's tested clients, the read-only guide, the API reference link | SHIP-363.7 |

## Context

M5's slice 4 (doc-1) is about agents and programs that use ShipFR safely, on an API that doesn't shift under them. It holds three catalog items:

- **SHIP-190:** "Connect an agent that can read but not change anything. Real enforcement, not just tool annotations."
- **SHIP-191:** "Setup instructions and tested-version notes for Codex, Claude Code, OpenCode, Pi, Cursor and others. No claim of compatibility without tests." Claude Code and Codex were narrowed out as done on 2026-12-04 (SHIP-112, SHIP-278.2).
- **SHIP-194:** "A documented, versioned local HTTP API with revision guards ... OpenAPI a candidate."

What exists on main (d31d1235 and 98b93910, 2026-12-09), with PR 269 (SHIP-357.9) and PR 270 (SHIP-357.4) about to merge:

- **One token, full access.** The service accepts one bearer token from its record (`packages/service/src/app.ts:193-200`), or a request with no token from its own pages ([ADR 0023](0023-the-board-opens-without-signing-in.md)), which may call [ADR 0020](0020-browser-writes.md)'s list.
  The CLI and MCP read the record and send the token (`apps/shipfr/src/mcp-api.ts:69-84`, `apps/shipfr/src/routed-api.ts:194`).
- **Read-only exists only as a hint.** Each MCP tool has `readOnly` (31 reads, 46 writes of 77), sent as `readOnlyHint` (`packages/mcp/src/server.ts:99-101`).
  Nothing enforces it, and no table classes the API's methods: `SECRET_WRITE_METHODS` (`packages/contracts/src/secrets.ts:64-104`) covers only the writes that put text in files.
- **The CLI may run in-process.** With no service, or a stopping one, the CLI runs a call itself (`routed-api.ts:33-48`), so a refusal in the service alone wouldn't cover it.
- **The API is "version 1" in its path and its guide only** (`packages/service/docs/http-api.md:3`). Nothing tells a program which keys a service knows. A body with an unknown key is `invalid_input` (400), so a newer program gets a confusing refusal from an older service.
  ShipFR's own CLI and MCP require the service's exact version (`routed-api.ts:183`, `mcp-api.ts:385`). The web app is served by the service it calls.
- **The routes and inputs are code.** `API_ROUTES` (`packages/contracts/src/service.ts:139`) has one `POST /v1/<method>` for each of 113 methods.
  `INPUT_SCHEMAS` (`packages/service/src/schemas.ts:1399`) checks each body with zod 4.6.7 and uses no `refine`, `transform`, `preprocess` or `z.custom`, so each schema converts to JSON Schema. The outputs are TypeScript types only.
- **Guards exist, but unevenly.** Read in core for every method:
  - `updateDoc` and `appendDoc` require `expected_revision`, and reviews, requests, imports, upgrades and prunes require theirs.
  - Field edits take one optionally, and a splice touches only the named keys (ADR 0001), so a blind field edit can't lose another field's change.
  - Creates make a new file exclusively under the project lock, with an idempotency key. Claims are fenced by the holder's token and generation (ADR 0009).
  - Two replaces can be sent blind over HTTP and the CLI. The web already sends a revision for both.
    - An issue's whole `body`, or a `section` with `mode: set`: MCP already refuses them without a revision (`packages/mcp/src/tools.ts:976-985`), and `packages/contracts/src/api.ts:540-543` asks HTTP clients for one, but nothing checks.
    - `removeView`, a delete checked only when a revision is given (`packages/core/src/view-writes.ts:686`).
- **Clients on this machine** (2026-12-09, Linux): Claude Code 2.1.340 and Codex 0.169.1 are installed; OpenCode, Pi and the Cursor CLI are not. The guide lists Claude Code 2.1.335 and Codex 0.172.0, checked by hand on macOS on 2026-12-03.

## Decision

### Words

- **Read token:** the second bearer token in the service's record. A request that carries it is a **read-only connection**.
- **A read** is a method `API_ACCESS` classes `read`, called in its read form. **A write** is everything else.
- **Guard:** how a write keeps a caller from changing what it didn't see, one class per write method.
- **API version:** `<major>.<minor>`; the major is the path's `v1`.

### The read token (SHIP-190; call 1)

- **Made at each start,** with `token`: 32 random bytes in base64url, a new pair at every start, written with the rest of `service/service.json` (0600 in a 0700 folder, atomically, once the port is bound; [data folder](../../packages/store/docs/data-folder.md#the-services-files)).
- **The record:** `read_token` is a new key. `schema_version` stays 1: a reader builds the record from the keys it names and ignores the rest (`packages/store/src/service-files.ts:377-396`), as measured [below](#what-the-current-release-does-with-these).
- **Compared like the token:** through SHA-256 in constant time (`app.ts:193-200`). A bearer that is neither is `401 service.refused`, `reason: "token"`, as today.
- **Kept out of everything:**
  - The live credentials (`createLiveCredentials`, `service-files.ts:322-346`) hold both tokens, so core refuses a write that would put either in a project file, and the search index masks both.
  - The log funnel holds both (`hold`).
  - Neither is in a URL ([ADR 0033's URL rule](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#urls) already refuses any query naming `token`, `access_token` or `key`).
  - Neither is in an answer, an event or a diagnostics bundle (the bundle gives the record's mode only).
- **Who gets it:** ShipFR's own read-only clients read it from the record, as they read `token`. Another program is given it by the person, who reads it from the record; the reference says where it is. No command prints it.

### What a read-only connection may call (SHIP-190; calls 2, 4)

`API_ACCESS: Readonly<Record<keyof ShipfrApi, "read" | "write">>` in `packages/contracts/src/service.ts`, beside `API_ROUTES`. It is exhaustive, so a new method doesn't compile until it is classed.

| Class | Methods |
| --- | --- |
| `read` (49) | `home`, `listProjects`, `showProject`, `workspace`, `listIssues`, `showIssue`, `issueContext`, `readyIssues`, `nextIssue` (a write with `claim`), `listComments`, `listGitLinks`, `listReviews`, `listEvidence`, `showRequest`, `listRequests`, `listControls` (a write with `runner`), `showControl`, `listMilestones`, `showMilestone`, `listEpics`, `showEpic`, `listCycles`, `showCycle`, `listReleases`, `showRelease`, `releaseNotes`, `releaseChangelog`, `listViews`, `showView`, `listLiveClaims`, `listDocs`, `showDoc`, `listDocLinks`, `showImage`, `search`, `indexStatus`, `showWorkflow`, `validateWorkflow`, `listAgents`, `showAgent`, `listExecutions`, `showExecution`, `listActivity`, `checkImportBundle`, `exportBundle`, `listBackups`, `showSettings`, `collectDiagnostics`, `checkHealth` |
| `write` (64) | every other method: the project, registry, issue, comment, link, review, evidence, request, control, planning, view, claim, document, mount, index rebuild, workflow, agent, execution, submit, rank, import, backup, restore, upgrade, settings and prune writes |

**The two input-dependent reads,** in a second constant table, `API_ACCESS_WRITE_WHEN: { nextIssue: "claim", listControls: "runner" }`. The method is a write when its input carries that key with any value but `false` or `null`:

- `nextIssue` with `claim` takes a claim (and with `start`, opens an execution).
- `listControls` with `runner` records the runner's check-in in the runtime store (`packages/core/src/control-reads.ts:177-188`).

`search` is a read: it may bring the derived index up to date, as every read of it does. Dry runs and `verify` modes go with their method's class, so they are refused (call 4-A): a dry run rehearses a write, and the rule stays "a write method is refused" with the two named exceptions only.

**Routes beyond the methods:**

| Route | Read token |
| --- | --- |
| `GET /v1/service`, `GET /v1/events`, `GET /v1/image`, `GET /v1/openapi.json` | answered |
| `POST /v1/service/stop` | refused: a control, not a read |
| `GET /v1/web/key` | refused: the web app's key, which a program has no need of |

**A test keeps the annotation honest:** each MCP tool marked `readOnly` calls only read methods in their read form, and each tool marked a write calls at least one write method or one of the two input-dependent reads. A disagreement fails the test, so the hint and the enforcement can't drift apart.

### The refusal (SHIP-190; call 2)

**Where:** in the service, in one place.

- `authenticate` (`app.ts:193-226`) tells three kinds of request apart: `Via` becomes `"token" | "read" | "browser"` (`app.ts:114`).
- A read-only request to a refused route (above) is refused in the `/v1/*` middleware (`app.ts:339`), before its body is read.
- A read-only request to a method route is refused in the route handler right after the JSON parse, before every other check (`reviewPlan`'s terminal mark, the request writes' `via`, `INPUT_SCHEMAS`) and before `calls.begin`.
  So nothing runs, nothing is written, nothing is published, and a dry run isn't even checked. The input is read only for `API_ACCESS_WRITE_WHEN`'s two keys.
- The owner, Host, Origin, peer and URL checks run first, as for every request. A refusal by them wins.

**The answer:**

| Field | Value |
| --- | --- |
| `code` | `access.read_only` |
| Category | `validation_failed`, as `review.person_required` (a program may not do this). CLI exit 5. Not retryable |
| HTTP status | 403, set by the service, as it sets 401 and 403 for `service.refused` |
| `message` | `This connection is read-only, and <method> changes ShipFR, so the service refused it. Nothing was written.` |
| `hint` | `Ask the person you work with to make this change.` |
| `details` | `{ method, access: "read" }`; from the CLI's own refusals, also `where: "cli"` and `command` |

**The next step:** PR 270 gives every `ErrorCode` a fallback hint in `packages/cli/src/next-steps.ts`, and its test fails on a code without one, or on a hint naming a `shipfr` flag the command table lacks.
SHIP-363.2 adds the hint above, which names no flag; SHIP-363.3 may add `connect without --read-only` once that flag exists.

### Read-only through MCP, the CLI and HTTP (SHIP-190; calls 3, 5)

| Client | Chosen by | What it does |
| --- | --- | --- |
| MCP | `shipfr mcp start --read-only`, or `SHIPFR_READ_ONLY` in its environment | Sends the read token on every call. Every tool stays listed (call 3-A). A write tool's call reaches the service and is refused; the tool's result is the envelope with `error.code: "access.read_only"` and `isError: true`. The server makes no claim token. |
| CLI | the global `--read-only`, or `SHIPFR_READ_ONLY` | Every API call goes through the service with the read token, starting the service when none runs, as MCP does. A call the service never ran (it stopped, or was stopping) is sent once more to a new service, never run in-process (call 5-A). |
| HTTP | the read token in `Authorization: Bearer` | As above. |
| Web | nothing | Unchanged. A page is the person, and never sees either token ([ADR 0020](0020-browser-writes.md)). |

**`SHIPFR_READ_ONLY`:** read in `apps/shipfr/src/bin.ts`, as `SHIPFR_AGENT` is ([ADR 0015, call 9](0015-the-context-pack-and-mcp-setup-and-preflight.md#calls-made-in-this-draft)). Any value but empty or `0` turns read-only on, so a typo turns it on rather than off.
There is no way to turn it off for one command once the environment sets it.

**Prefer the flag.** An older ShipFR rejects `--read-only` as an unknown option and doesn't start, so it fails closed. It ignores `SHIPFR_READ_ONLY` and writes ([measured](#what-the-current-release-does-with-these)).
So `mcp setup --read-only` writes the flag into the entry, never the variable, and the guide says the variable needs a ShipFR with this record built (SHIP-363.3).

**MCP in detail:**

- **The entry:** `mcp setup <client> --read-only` writes `args: ["mcp", "start", "--read-only"]`, with `--agent <name>` after when given.
  The same splice and `--replace` rules apply as for any entry ([ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md#with---write-add-the-entry-and-nothing-else)).
- **A shared entry:** in Claude Code's `.mcp.json`, read-only applies to everyone who uses the repository's entry. The guide says so.
- **`server_info`** gains `access`: `"read"` or `"write"`.
- **The instructions:** a read-only server adds one line: "This session is read-only: every tool that changes ShipFR is refused with access.read_only. Read, then tell the person what to change."
- **Elicitation:** an answer given in the client's form is a write (`answerRequest`), so a read-only session refuses it too.
- **The check:** `mcp doctor --read-only` (or with `SHIPFR_READ_ONLY` set) starts `mcp start --read-only` and adds the check `access`, which passes when `server_info` says `"read"`.
  With `--client`, an entry whose `args` lack `--read-only` warns `mcp.client_entry_differs`, with the hint `shipfr mcp setup <client> --read-only --write --replace`.

**The CLI's own writes.** A few commands write without the service (`packages/cli/src/io.ts:63-88`, and the service and MCP controls). Under read-only, the CLI refuses these itself, with `access.read_only`, `details.where: "cli"` and the command:

| Command | Under read-only |
| --- | --- |
| `backup restore` (also `--into`), `backup trust` | refused |
| `service set`, `service stop` | refused |
| `mcp setup --write` | refused (without `--write` it only prints) |
| `backup create` without `--output` | refused by the service (`createBackup` writes into the data folder) |
| `backup create --output <file>` | allowed with `--no-review-key` only; with the review key it is refused, `details.reason: "review_key"` |
| `export archive`, `export site` | allowed: they read the project and write a new file the caller names, never over one (call 4-A) |
| `service start`, `service status`, `open`, `completion`, `doctor`, `diagnostics` | allowed: they change no record |

The review key is a credential: with it, approvals could be sealed. Handing it to a read-only caller through ShipFR's own command would defeat the point, so this record narrows 4-A's "`backup create --output` allowed" to a backup without the key.

**An older record.** A read-only client that finds a record without `read_token` refuses with `service.version_mismatch` and the restart hint. It never falls back to the full token.
Today a record of another version is already refused by both clients, so this case is a running service from before an upgrade, which the version check catches first.

### What read-only does not stop

Read-only stops ShipFR's own connections: MCP, the CLI and any program given only the read token. It is not a sandbox. An agent that can run a shell as you can still:

- edit, move or delete the Markdown files themselves, as any editor can;
- read the full `token` from `service/service.json`, which is readable by your user;
- call the service without a token the way the board's page does, by sending its `Origin` and `Sec-Fetch-Site` headers ([ADR 0023's trade-off](0023-the-board-opens-without-signing-in.md#what-a-request-without-the-token-may-do)).

To fence such an agent, use its client's own sandbox and permissions, such as denying writes to the project and reads of the data folder. The guide shows how for each tested client (SHIP-363.7). No test or doc claims more.

### The API version (SHIP-194; calls 6, 7)

**The constants,** in `packages/contracts/src/service.ts`:

- `API_VERSION = "1.0"`: a major and a minor, each a whole number. The major is always the path's.
- `API_VERSION_HEADER = "ShipFR-API-Version"`.

**1.0** is the API as on main once SHIP-363.4's guards land. It includes:

- PR 269's routes: `addProject`, `mountDocs` and `unmountDocs` as browser writes, and `local` on `GET /v1/service`;
- PR 270's next steps;
- this record's additions: the read token, `access.read_only`, `api.version_unsupported`, `api_version` and `GET /v1/openapi.json`.

**Told:**

- Every answer under `/v1/` carries `ShipFR-API-Version: 1.0`: successes, refusals and the event stream. The web app's pages don't.
- `GET /v1/service` adds `api_version: "1.0"` to `ServiceStatus`, and `shipfr service status --json` shows the same once a service runs (null when none does).
- The reference's `info.version`.

**Asked (optional):**

- A client may send `ShipFR-API-Version: <major>.<minor>`: the version it was written for.
- The service answers it when the major is its own and the minor is its own or lower.
- Otherwise it is `api.version_unsupported` (`invalid_argument`, HTTP 400, exit 2), `details: { requested, supported: "1.0" }`, hint "This program needs a newer ShipFR: upgrade it, or use the program's version for API <supported>."
- A value that isn't two whole numbers is `invalid_input`, `details.field: "ShipFR-API-Version"`.
- It is checked after the owner, Host, Origin, peer, URL and token checks, and before the read-only check and the body. Without the header nothing is checked.
- `@shipfr/client` sends `API_VERSION` on every request. ShipFR's own CLI and MCP keep requiring the service's exact shipfr version; the header is for everyone else.
- The browser's list is unchanged. The header is not on the CORS-safe list, so another origin's page can't send it without a preflight, and the service answers no preflight.

**The promise within a major:**

| Allowed in a minor | Never without a new major |
| --- | --- |
| A new method or route | Removing or renaming a method, route, input key or output key |
| A new optional input key | Making an optional input key required, or a new required key |
| A new output key, event kind or output enum value | Narrowing what an input accepts: a removed enum value, a tighter type or bound |
| A new error code, in an existing category | Changing a code's category, a status, or what a key means |
| A wider input: a new enum value, a looser bound | Changing the envelope (`Outcome`) |

A client branches on the category and treats an unknown code as its category, an unknown output key as absent, and an unknown event kind as "something changed" ([events](../../packages/service/docs/http-api.md#events)).

**Bumping.** The minor goes up by one in the change that alters the reference's inputs or routes; its outputs are named, not modelled (below). Two tests enforce it (SHIP-363.6):

- **Fresh and versioned:** the committed reference equals what the generator makes now (`pnpm api:reference` writes it). `packages/service/test/fixtures/api/versions.json` records `{ version, sha256 }`, and a digest that changed with the same version fails.
- **Compatible:** the reference is compared with each released minor kept in `packages/service/test/fixtures/api/v<major>.<minor>.json` (`v1.0.json` first). It fails on a removed method, route or property, a property that became required, a narrowed enum or type, or a changed status.

[Releasing](../releasing.md) gains a step: a release whose version is new adds its fixture.

**Proving the promise from the other side:** SHIP-363.5 records 1.0 request bodies, one or more per method (each method's documented example), in `packages/service/test/fixtures/api/requests-1.0/`. Every later build must answer them as 1.0 did: an outcome, never `invalid_input` for a key it took.
That is the test of an older client against a newer API.

**A breaking change (call 7-A):** a new major in a new path, `/v2/`, served beside `/v1/` for at least one shipfr minor release (0.13 to 0.14, say). The CHANGELOG names the date `/v1/` ends. Until then a request may use either. ShipFR's own clients move to `/v2/` at once.

### The reference (SHIP-194; call 8)

OpenAPI 3.1, as JSON, generated by `packages/service/scripts/api-reference.ts` (the service owns the input schemas) and run as `pnpm api:reference` from the root.

| Part | From |
| --- | --- |
| `info.version` | `API_VERSION` |
| `paths` | `API_ROUTES` (one `POST` each), plus `GET /v1/service`, `GET /v1/events` (`text/event-stream`), `GET /v1/image`, `GET /v1/openapi.json`, `POST /v1/service/stop` and `GET /v1/web/key` |
| Request bodies | `INPUT_SCHEMAS`, through zod 4's `z.toJSONSchema`, exactly the check the service makes |
| Answers | The `Outcome` envelope: `{ ok: true, value, warnings, worktree?, binding?, checkout? }` or `{ ok: false, error }` (`packages/contracts/src/api.ts:223`). `error.code` is an enum of every `ErrorCode` with its category from `ERROR_CATEGORY`; statuses come from `HTTP_STATUS`, plus 401, 403 and 413 |
| `x-shipfr-access` | `API_ACCESS` and `API_ACCESS_WRITE_WHEN` |
| `x-shipfr-browser` | Whether a page may call it, and `local_only` (`BROWSER_METHODS` and `LOCAL_ONLY_ROUTES`, exported from `app.ts`) |
| `x-shipfr-guard` | `API_GUARD` (below), with the revision field's name |
| `x-shipfr-type` | The output's TypeScript name in `@shipfr/contracts`, such as `IssueShow`. `value` is an open object: outputs are named, not modelled (call 8-A) |
| Security | `token`, `read_token` and the browser, as three schemes |

**Where it lives:**

- **Committed:** `packages/service/docs/openapi.json`. Its bytes are stable: keys sorted, two-space indent, a final newline.
- **Served:** `GET /v1/openapi.json` answers the document as built into this service, `content-type: application/json`, `cache-control: no-cache`. It is open to the token, the read token and the page (a new browser route), so a program reads the reference of the version it talks to.
- **In the guide:** `packages/service/docs/http-api.md` stays the hand-written guide. It links the reference, gains a "Versions" section with the promise, and its route table gains the new route.
- **On shipfr.dev:** publishing it there is the site's own work, outside this slice.

**Full output schemas** (call 8-B) would need a TypeScript-to-JSON-Schema generator as a new dependency. They can come later as an addition.

### A guard on every write (SHIP-194; call 9)

`API_GUARD: Readonly<Record<WriteMethod, ApiGuard>>` in `packages/contracts/src/service.ts`, where `WriteMethod` is the methods `API_ACCESS` classes `write`. A new write doesn't compile until it names its guard.

| Guard | What it means | Methods |
| --- | --- | --- |
| `revision_required` | The caller names what it read, and a stale value is refused with nothing written | `updateDoc`, `appendDoc`, `removeView` (`expected_revision`); `reviewPlan` (`plan_revision`); `answerRequest`, `withdrawRequest` (`request_revision`); `bulkEditIssues` (each item's `expected_revision`); `upgradeProject` (`plan_revision`, with `apply`); `importBacklog`, `importBundle`, `importFile` (`source_revision` and `config_revision`, with `apply`); `pruneProject` (`expected` digests) |
| `revision_optional` | Sets named fields by a splice, so a blind edit can't lose another field's change. With a revision, a stale one is refused; without one, ShipFR's own read under the lock is checked at the write (`packages/core/src/edit-issue.ts:1030-1032`) | `editIssue`, `rankIssue`, `editMilestone`, `editEpic`, `editCycle`, `editRelease`, `editView`, `mountDocs`, `unmountDocs`, `useWorkflow`, `submitIssue`, `renameDoc` (`plan`) |
| `create` | A new file or folder, named under the project lock, never written over; `idempotency_key` makes a resend safe | `createIssue`, `addComment`, `addGitLink`, `addEvidence`, `askRequest`, `cancelExecution`, `retryExecution`, `createMilestone`, `createEpic`, `createCycle`, `createRelease`, `saveView`, `createDoc`, `createProject`, `createBackup`, `restoreBackup` |
| `first_wins` | One answer with a fixed name: a second is a conflict | `ackControl` |
| `claim` | Fenced by the holder's token and the claim's generation ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)) | `claimIssue`, `renewClaim`, `releaseClaim`, `startExecution`, `resumeExecution`, `postProgress`, `postHandoff` (and `nextIssue` with `claim`) |
| `state` | Names the state it wants, so a repeat, or a caller that saw an old state, can't undo another change ([ADR 0020's archive rule](0020-browser-writes.md#2026-12-05-the-browser-archives-and-unarchives-a-project-ship-301)) | `addProject`, `relocateProject`, `detachCheckout`, `archiveProject`, `unarchiveProject`, `unregisterProject`, `bindRepository`, `unbindRepository`, `setHome`, `setSettings`, `addAgent`, `removeAgent`, `revokeClaim`, `resetClaims`, `moveUnfinished` (each issue checked against its revision as ShipFR read it, `packages/core/src/cycle-writes.ts:731-735`) |
| `derived` | Writes only what is rebuilt from the files | `rebuildIndex` |

Some methods change guard with their mode, and the reference says so beside the class:

- `addProject` with `copy: "fork"` requires `expected_revision` (`packages/core/src/copies.ts:270-276`), and with `init` creates a descriptor exclusively.
- `importBundle` and `importFile` with `init` create their config file exclusively.
- `listControls` with `runner` (a read otherwise) records the runner's latest check-in, the last one kept, with no guard: it is bookkeeping, not a record anyone edits.
- `removeView` is `revision_required` from this record on (below); it took a revision only when given.

**The two tightened replaces, before 1.0 (call 9-A):**

1. **`editIssue` with `body`, or with `section` and `mode: "set"`,** needs `expected_revision` on every surface:
   - The refusal: `invalid_input`, `details: { field: "expected_revision", reason: "revision_required" }` (the reason `bulkEditIssues` already uses). Nothing is written.
   - MCP already refuses both (`issue_edit` requires a revision on every call, `issue_section` on a set). This brings HTTP and the CLI to the same rule.
   - The CLI's `issue edit --body-file` (and `--input` with `body`) and `issue note --set` then need `--expected-revision`.
     The hint names the command that gives it: "Setting the whole body replaces text you must have read: run `shipfr issue show ATL-42` and pass its revision with --expected-revision." (with the issue's ID).
   - An append (`issue note` without `--set`, MCP's `issue_section` with `append`) stays open: it is made on the file as read under the lock.
   - The agent docs say the rule: the MCP and CLI docs, and the agent instructions ShipFR's docs give.
2. **`removeView` needs `expected_revision`.** It deletes a whole file. The web already sends one (`apps/web/src/saved-views.ts:227-232`). `view remove` without `--expected-revision` is refused the same way, the hint naming `shipfr view show <ref>`.

Both land in SHIP-363.4, before SHIP-363.5 declares 1.0, so they are part of 1.0 and not a break of it. Before 1.0 the API made no promise.
Every write method then has a guard class, and each route that takes a revision refuses a stale one with `conflict.stale_revision` (or `upgrade.stale_plan`, `conflict.source_changed`, `conflict.config_changed`, `conflict.target_changed`), 409, with nothing written.
SHIP-363.4 adds a stale-revision test for each guarded route that lacks one.

### Agent clients that are tested (SHIP-191; calls 10, 11)

- **The test,** `apps/shipfr/test/mcp-real-clients.test.ts`, for each client found on `PATH`, with no model called and nothing paid:
  - It runs in a temporary `HOME` (and `CODEX_HOME`, and the client's own config folder) and a project in a temporary folder.
  - It runs `shipfr mcp setup <client> --write`, then again with `--read-only --replace`.
  - It checks the client's own listing: Claude Code's `claude mcp list`, with the project's server approved in the temporary settings, must report it connected. Codex's `codex mcp list` must show the entry as written. OpenCode's listing is checked the same way if it needs no account.
  - It checks that `shipfr mcp doctor --client <client>`, plain and with `--read-only`, passes.
  - It prints the client's version. A client not on `PATH` is skipped, locally and in CI, which has none.
- **Read-only is proved through MCP** with the SDK's client, as the other MCP tests do. A real client can't be made to call a tool without a model.
- **The guide's table** of tested clients lists a client only when the test covers it, with the version and platform of the last run and its date. A test checks the table's clients against the test's list.
- **The clients:**
  - Claude Code and Codex, on Linux as run here, and on macOS as recorded on 2026-12-03.
  - OpenCode, installed from npm in a temporary prefix under `/var/tmp` and removed after, with no account and no paid call. If its MCP listing needs an account, or network beyond the install, it is left out and SHIP-191 says so.
  - Cursor (its agent needs an account) and Pi (whose docs say it has no MCP, checked by SHIP-363.7 before it is written down) are left out, with a note on SHIP-191.
- **Where the guide is:** the user guide is the site's pages. SHIP-363.7 edits only Markdown and MDX content under `apps/site/src/content/docs/docs/` (as PR 269 did for `web-app.mdx`): no site code, config or theme. The coordinator orders it with any open website work on the same page (call 11-A).

### Error codes at a glance

| Code | Kind | Category, status, exit | When |
| --- | --- | --- | --- |
| `access.read_only` | new `ErrorCode` | `validation_failed`, HTTP 403, exit 5 | A read-only connection calls a write; the CLI's own writes under read-only |
| `api.version_unsupported` | new `ErrorCode` | `invalid_argument`, HTTP 400, exit 2 | `ShipFR-API-Version` asks for another major, or a higher minor |
| `invalid_input`, `details.reason: "revision_required"` | existing code, a new case | `invalid_argument`, 400, exit 2 | A body replace or section set on `editIssue`, or `removeView`, without `expected_revision` |
| `invalid_input`, `details.field: "ShipFR-API-Version"` | existing code, a new case | `invalid_argument`, 400, exit 2 | The header isn't `<major>.<minor>` |
| `service.version_mismatch` | existing code, a new case | `store_unavailable`, exit 6 | A read-only client finds a record without `read_token` |
| `mcp.client_entry_differs` | existing warning, a new case | | `mcp doctor --read-only --client` on an entry without `--read-only` |

No code is renamed or removed. Each new code has its next step in `packages/cli/src/next-steps.ts`.

### Files, keys and routes at a glance

| What | Where | New in |
| --- | --- | --- |
| `read_token` | `service/service.json` | SHIP-363.2 |
| `API_ACCESS`, `API_ACCESS_WRITE_WHEN` | `packages/contracts/src/service.ts` | SHIP-363.2 |
| `API_GUARD`, `ApiGuard`, `WriteMethod` | `packages/contracts/src/service.ts` | SHIP-363.4 |
| `API_VERSION`, `API_VERSION_HEADER`, `api_version` on `ServiceStatus` | `packages/contracts/src/service.ts` | SHIP-363.5 |
| `access` on `server_info` | MCP | SHIP-363.3 |
| `openapi.json`, `versions.json`, `v1.0.json`, `requests-1.0/` | `packages/service/docs/`, `packages/service/test/fixtures/api/` | SHIP-363.5, SHIP-363.6 |
| The `api:reference` script | root `package.json`, `packages/service/scripts/api-reference.ts` | SHIP-363.6 |

| Route, flag or variable | Reach |
| --- | --- |
| `GET /v1/openapi.json` | token, read token, and the page (a new browser route, a read) |
| `ShipFR-API-Version` | a request header for every client; an answer header on every `/v1/` answer |
| `shipfr --read-only`, `SHIPFR_READ_ONLY` | the CLI, and `mcp start` |
| `shipfr mcp start --read-only`, `mcp setup <client> --read-only`, `mcp doctor --read-only` | CLI |

### Versioning: formats hold

- **Project files:** no change; `schema_version` stays 1.
- **`service.json`:** one new key, `read_token`; `schema_version` stays 1, since every reader ignores a key it doesn't name.
- **Stores:** `runtime.sqlite`, the index and `config.json` are unchanged.
- **The `--json` envelope** stays version 1: two new codes and one new data key (`server_info.access`).
- **The client files:** `--read-only` is one more item in the entry's `args`, written by the same splice.

### What the current release does with these

Measured on 2026-12-09 with v0.12.0-pre.1, installed, in a temporary `HOME` and `SHIPFR_HOME`, on Linux, with its service on port 4820 and a project ATL:

- **`read_token` added to a running service's `service.json`** (atomically, mode 0600): `issue list --json` was answered through the service (its request count went up, no in-process warning), and `service status` read the record. The extra key is ignored.
- **`ShipFR-API-Version: 1.9` sent** to `GET /v1/service`: answered 200 as without it. The header is ignored.
- **`GET /v1/openapi.json`:** 404, `invalid_input`, "No route GET /v1/openapi.json."
- **A bearer that isn't the token** (what a read token is to it): 401 `service.refused`, `reason: "token"`. An older service refuses a read-only client outright, never serving it as a full one.
- **A key a method doesn't know** in a `showIssue` body: 400 `invalid_input`, "Unrecognized key". This is what a program written for a newer minor gets from it, and what `api.version_unsupported` replaces once both sides have this record.
- **`shipfr mcp start --read-only`, `shipfr mcp setup codex --read-only`, `shipfr --read-only issue list`:** each `Unknown option '--read-only'`. So a client entry written with the flag doesn't start on an older ShipFR: it fails closed.
- **`SHIPFR_READ_ONLY=1 shipfr issue create --title ...`:** the issue was created. An older ShipFR ignores the variable, so the guide puts the flag first and says which ShipFR the variable needs.
- **`mcp doctor --client codex`** with an entry whose `args` are `["mcp", "start", "--read-only"]`: the `client` check passed (it looks for `mcp start` in `args`).

What follows from the code, not measured:

- An older program that sends a body replace or a section set without a revision, or removes a view without one, is refused by a service with this record. That is part of 1.0, before which the API promised nothing.
- An older web app never meets this service: the service serves its own build.

## Amendment to ADR 0015: read-only MCP

`mcp start`, `mcp setup` and `mcp doctor` take `--read-only`, and `mcp start` reads `SHIPFR_READ_ONLY` as it reads `SHIPFR_AGENT` ([read-only through MCP](#read-only-through-mcp-the-cli-and-http-ship-190-calls-3-5)). `server_info` gains `access`, and the doctor the check `access`.
The entry's rules (one entry, a splice, `--replace`) are unchanged; `--read-only` is one more item in `args`.

## Amendment to ADR 0017: a section set needs the revision

Setting a body section replaces its text, so `editIssue` with `section` and `mode: "set"` (`issue note --set`) needs `expected_revision` on every surface, as MCP's `issue_section` already does ([the two tightened replaces](#a-guard-on-every-write-ship-194-call-9)). Appending stays open.

## Amendment to ADR 0020: the read token and the browser

The browser's list of methods is unchanged by read-only. A page never holds either token, and a request with a bearer is still judged on it alone. `GET /v1/openapi.json` joins the list as a read. Every answer under `/v1/`, a page's included, carries `ShipFR-API-Version`.

## Amendment to ADR 0023: a second token

The service keeps the token for the CLI and MCP and adds a read token, which calls only the read methods ([the read token](#the-read-token-ship-190-call-1)). This is not the authentication ADR 0023 left for M6: both tokens are per start and per user, with no names or scopes.
The trade-off it accepted stays, and is why read-only is [not a sandbox](#what-read-only-does-not-stop): a program on this machine can still call the service as the page does.

## Amendment to ADR 0031: removing a view needs its revision

`removeView` (`view remove`) needs `expected_revision`, as its other writes take one ([the two tightened replaces](#a-guard-on-every-write-ship-194-call-9)). The web already sends it.

## Amendment to ADR 0033: the read token is a live credential

`read_token` is held like `token`: in the live credentials, so no project file or index row holds it; in the log funnel; never in a URL, an answer or a diagnostics bundle ([the read token](#the-read-token-ship-190-call-1)).

## Amendment to ADR 0034: two codes, and its routes in 1.0

`access.read_only` and `api.version_unsupported` get fallback next steps like every code ([calm errors](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#calm-errors-that-name-the-next-step-ship-99)).
The routes ADR 0034 added, `checkHealth` as a read and `addProject`, `mountDocs` and `unmountDocs` as writes, are part of API 1.0 with their `local_only` rule.

## Calls

| # | Call | Chosen |
| --- | --- | --- |
| 1 | How read-only is chosen and carried | A: a second per-start `read_token` in `service.json`, chosen by `--read-only` or `SHIPFR_READ_ONLY`. B, the full token plus a self-declared header, is only a promise by the caller; C, lasting named tokens per agent, is M6's scoped access |
| 2 | The error | A: `access.read_only`, `validation_failed`, HTTP 403, exit 5. B, a new category `permission_denied`, changes decision-11's exit codes for one code; C, `service.refused` with a reason, reads as "the service is down" (exit 6) |
| 3 | Write tools in a read-only session | A: listed, refused by the service. B hid them, so a refusal by the service couldn't be shown through MCP; C rewrote 77 descriptions per mode |
| 4 | What read-only allows beyond reads | A: reads, `issue next` without claim, and exports to a new file; dry runs and `verify` refused. B allowed dry runs; C refused exports too. Narrowed here: `backup create --output` only without the review key |
| 5 | The CLI's read-only path | A: always through the service with the read token, never in-process. B gated in-process too, two places for one rule |
| 6 | The version scheme | A: `/v1/` plus `1.N`, told in a header and `GET /v1/service`, its bump enforced by a test. B, the major only, can't tell a program whether a key exists; C, date versions, keeps old shapes alive for nothing |
| 7 | A breaking change | A: `/v2/` beside `/v1/` for at least one shipfr minor release, the end dated in the CHANGELOG. B replaced `/v1/` at once; C promised no break before shipfr 2.0 |
| 8 | The reference | A: OpenAPI 3.1 from the zod inputs and contracts tables, outputs named; committed and served. B added full output schemas through a new dependency; C was Markdown only |
| 9 | Guards on every write | A: a guard class per write in the reference, and the two blind replaces tightened before 1.0. B tightened nothing; C required a revision on every edit, breaking blind field edits that can't lose a change |
| 10 | Which clients the guide lists | A: Claude Code and Codex, tested here; OpenCode if it tests offline; Cursor and Pi left out. B dropped OpenCode; C installed Cursor and Pi too |
| 11 | The guide's pages | A: content pages under `apps/site/src/content/docs/docs/` only, ordered by the coordinator. B handed the text to the site's owner; C kept the guide in repo docs |

The go note's additions:

1. The subtasks are SHIP-363.1 to SHIP-363.7.
2. 10-A: OpenCode may be installed from npm in a temporary prefix under `/var/tmp` and removed after, with no account and no paid call. If its listing needs an account or more network, it is left out, and SHIP-191 says so.
3. 11-A: SHIP-363.7 edits only Markdown and MDX content pages under `apps/site/src/content/docs/docs/`. If website work is open on the same page, the coordinator orders the two.
4. 9-A: the CLI's hint for a refused body replace or section set names `shipfr issue show <id>` for the revision, and the agent docs say the rule.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **A read token beside the token** | One more key in the record; a real capability that works the same for MCP, the CLI and HTTP | **Chosen** (call 1) |
| A header that says "read only" | No new credential, but the caller decides whether to obey | Rejected |
| Hiding write tools from a read-only MCP session | Fewer tools in the agent's list, but nothing for the service to refuse, so nothing enforced or shown | Rejected (call 3) |
| The read token in its own file | A sandbox could allow that file and deny `service.json`, but the page's tokenless route stays open to any local program, so the gain is small | Rejected |
| **`API_ACCESS` as an exhaustive table in contracts** | A new method must be classed to compile; the MCP hint is tested against it | **Chosen** |
| Deriving read or write from the method's name | No table, but `search`, `nextIssue` and `listControls` would be wrong | Rejected |
| **OpenAPI generated from the zod inputs** | No new dependency; the inputs are what the service checks | **Chosen** (call 8) |
| A hand-written OpenAPI file | Free to say anything, and free to drift | Rejected |
| **A major in the path and a minor in a header** | Programs can ask, and a test keeps the number honest | **Chosen** (call 6) |
| Date versions chosen per request | Lets old shapes live on, at the cost of keeping them | Rejected |

## Consequences

What a user will notice:

- **An agent can be connected to only look:** `shipfr mcp setup claude-code --read-only --write`. Its writes come back as `access.read_only`, with nothing changed, and `server_info` says it is read-only.
- **Scripts and tools can build on the API:** every answer says its version, `GET /v1/openapi.json` describes the running service, and a program can ask for the version it needs.
- **Replacing an issue's body, setting a section and removing a view need the revision read,** from the CLI and HTTP as from MCP. `shipfr issue show` gives it.
- **The guide lists the clients that were tested, with their versions,** and says plainly what read-only doesn't stop.

For the next tasks:

- Each change to an input schema regenerates the reference and bumps the minor. The staleness test names the command.
- Full output schemas, a published client package and the reference on shipfr.dev can follow without a format change.
- Named, lasting and scoped tokens are M6's.
- On Windows the service has no owner check (ADR 0033): read-only limits ShipFR's own clients there as elsewhere, and another user's reach is unchanged. Slice 5 owns Windows.

## Sources

- SHIP-363's plan and the coordinator's go note, 2026-12-09.
- The code on main, d31d1235 and 98b93910 (2026-12-09), and PRs 269 (SHIP-357.9) and 270 (SHIP-357.4), with the paths cited above.
- The measurements above, with v0.12.0-pre.1 on Linux, 2026-12-09.
- [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0) and zod 4's JSON Schema conversion, as the reference's formats.
