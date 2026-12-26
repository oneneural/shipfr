# ADR 0035: Read-only agents, a versioned HTTP API, its reference and a guard on every write

- **Status:** Accepted, 2026-12-09, with the coordinator's go on SHIP-363's plan (calls 1-A to 11-A, as recommended, and the go note's additions), and review r1's calls (2026-12-09, [below](#review-r1s-calls)). Each part names the subtask that builds it.
- **Date:** 2026-12-09
- **Task:** SHIP-363.1, the first subtask of M5 slice 4, agents and API (SHIP-363); the format for SHIP-363.2 to SHIP-363.7 and catalog items SHIP-190, SHIP-191 and SHIP-194
- **Deciders:** the maintainers
- **Amends:**
  - [ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md): `mcp start`, `mcp setup` and `mcp doctor` take `--read-only`, and `server_info` gains `access`
  - [ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md): setting a body section needs the revision read, on every surface
  - [ADR 0020](0020-browser-writes.md): the browser's list is unchanged, and a page never holds the read token
  - [ADR 0023](0023-the-board-opens-without-signing-in.md): a second token, which reads only; what it can't stop
  - [ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md) also: a milestone's whole body needs the revision read
  - [ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md): removing a saved view, and replacing an epic's, cycle's, release's or view's body, need the revision read
  - [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md): the read token is a live credential, masked, and `read_token` joins the query names refused in a URL
  - [ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md): two new codes with their next step; its routes are part of API 1.0

## Summary

An agent can be connected so that it only reads, enforced by the service. The local HTTP API gets a version, a promise about what may change, a reference generated from the code, and a named guard on every write. As decided:

- **A read token.** At each start the service makes a second token, `read_token`, beside `token` in `service/service.json`. A request that carries it may call the read methods and nothing else; every other method answers `access.read_only` (HTTP 403, exit 5) before it runs (call 1).
- **One table says what reads.** `API_ACCESS` in `@shipfr/contracts` classes each of the 113 methods `read` or `write` (48 and 65). Two reads become writes with one input: `nextIssue` with `claim`, and `listControls` with `runner`.
  Dry runs and `verify` modes count as writes, and so does `checkImportBundle`, which reads a path the caller names (calls 2, 4).
- **Read-only through every client.**
  - MCP: `shipfr mcp start --read-only`, which `shipfr mcp setup <client> --read-only --write` writes into the client's entry. Every tool stays listed, and a write tool's call is refused by the service (call 3).
  - The CLI: the one global `--read-only`, or `SHIPFR_READ_ONLY`. Every method call goes through the service, starting it when none runs, and a service of another version is refused, not bypassed. Only named reads run in-process: `doctor` and the exports to a new file (call 5).
  - HTTP: any program given the read token.
- **Read-only is not a sandbox.** It stops ShipFR's own connections. An agent with a shell that runs as you can still edit the Markdown files, read the full token, or call the service the way the board's page does. The guide says so and shows each client's own sandbox.
- **The API has a version.** `/v1/` stays the major. The full version, `1.0`, comes back on every answer as `ShipFR-API-Version`, and in `GET /v1/service` as `api_version`. A client may ask for a version, and one the service doesn't have is `api.version_unsupported` (call 6).
- **The promise:** within v1, only additions. A breaking change is `/v2/`, served beside `/v1/` for at least one shipfr minor release (call 7). Tests check what the schemas and tables show, and fixed 1.0 requests cover the rules that live in core.
- **A reference generated from the code:** OpenAPI 3.1, from the service's input schemas and the contracts tables. It is committed as `packages/service/docs/openapi.json` and served at `GET /v1/openapi.json` (call 8).
- **Every write names its guard.** `API_GUARD` classes each write method: `revision_required`, `revision_optional`, `create`, `first_wins`, `claim`, `state`, `derived` or `no_write`.
  The replaces that could be sent blind now need the revision, over HTTP and the CLI as over MCP: the whole body of an issue, milestone, epic, cycle, release or view, a section set on an issue, and removing a saved view (call 9, review r1).
- **Honest client guides:** only clients a test ran against, with the version and platform tested. That means Claude Code and Codex, and OpenCode if it can be tested offline. Cursor and Pi are left out (calls 10, 11).
- **Formats hold.** No project file changes, and `service.json` keeps `schema_version: 1` with one more key. The `--json` envelope stays version 1.

| Part | Built by |
| --- | --- |
| `read_token`, `API_ACCESS`, `API_ACCESS_WRITE_WHEN`, `access.read_only`, the refusal in the service | SHIP-363.2 |
| The global `--read-only` and `SHIPFR_READ_ONLY` in the CLI and `mcp start`, `mcp setup` and `mcp doctor`, `server_info.access`, the read-only CLI's routing | SHIP-363.3 |
| `API_GUARD`, the tightened replaces, `issue note --expected-revision`, a stale-revision test per guarded route | SHIP-363.4 |
| `API_VERSION`, `ShipFR-API-Version`, `api_version`, `api.version_unsupported`, the 1.0 request fixtures | SHIP-363.5 |
| The generator, `openapi.json`, `GET /v1/openapi.json`, the staleness and compatibility tests | SHIP-363.6 |
| The real-client test, the guide's tested clients, the read-only guide, the API reference link | SHIP-363.7 |

## Context

M5's slice 4 (doc-1) is about agents and programs that use ShipFR safely, on an API that doesn't shift under them. It holds three catalog items:

- **SHIP-190:** "Connect an agent that can read but not change anything. Real enforcement, not just tool annotations."
- **SHIP-191:** "Setup instructions and tested-version notes for Codex, Claude Code, OpenCode, Pi, Cursor and others. No claim of compatibility without tests." Claude Code and Codex were narrowed out as done on 2026-12-04 (SHIP-112, SHIP-278.2).
- **SHIP-194:** "A documented, versioned local HTTP API with revision guards ... OpenAPI a candidate."

What exists on main (98b93910, and af9e1fd4 with PR 269, SHIP-357.9, merged), with PR 270 (SHIP-357.4) about to merge:

- **One token, full access.** The service accepts one bearer token from its record (`packages/service/src/app.ts:193-200`), or a request with no token from its own pages ([ADR 0023](0023-the-board-opens-without-signing-in.md)), which may call [ADR 0020](0020-browser-writes.md)'s list.
  The CLI and MCP read the record and send the token (`apps/shipfr/src/mcp-api.ts:69-84`, `apps/shipfr/src/routed-api.ts:194`).
- **Read-only exists only as a hint.** Each MCP tool has `readOnly` (31 reads, 46 writes of 77), sent as `readOnlyHint` (`packages/mcp/src/server.ts:99-101`).
  Nothing enforces it, and no table classes the API's methods: `SECRET_WRITE_METHODS` (`packages/contracts/src/secrets.ts:64-104`) covers only the writes that put text in files.
- **The CLI may run in-process.** With no service, a stopping one, or one of another version (with a warning, `routed-api.ts:179-189`), the CLI runs a call itself (`routed-api.ts:33-48`), so a refusal in the service alone wouldn't cover it.
  `doctor` always runs in-process (`checkHealth`, `routed-api.ts:166`), and the exports to a file write in the CLI's own process (`packages/cli/src/io.ts:55-88`).
- **The API is "version 1" in its path and its guide only** (`packages/service/docs/http-api.md:3`). Nothing tells a program which keys a service knows. A body with an unknown key is `invalid_input` (400), so a newer program gets a confusing refusal from an older service.
  ShipFR's own CLI and MCP require the service's exact version (`routed-api.ts:183`, `mcp-api.ts:385`). The web app is served by the service it calls.
- **The routes and inputs are code.** `API_ROUTES` (`packages/contracts/src/service.ts:139`) has one `POST /v1/<method>` for each of 113 methods.
  `INPUT_SCHEMAS` (`packages/service/src/schemas.ts:1399`) checks each body's shape with zod 4.6.7 and uses no `refine`, `transform`, `preprocess` or `z.custom`, so each schema converts to JSON Schema.
  The schemas are loose: most keys are optional, and the rules that join keys (a revision with `apply`, `start` only with `claim`) live in core. The outputs are TypeScript types only.
- **Guards exist, but unevenly.** Read in core for every method:
  - `updateDoc` and `appendDoc` require `expected_revision`, and reviews, requests, imports, upgrades and prunes require theirs.
  - Field edits take one optionally, and a splice touches only the named keys (ADR 0001), so a blind field edit can't lose another field's change.
  - Creates make a new file exclusively under the project lock, with an idempotency key. Claims are fenced by the holder's token and generation (ADR 0009).
  - Whole-text replaces can be sent blind over HTTP and the CLI, where MCP requires the revision:
    - An issue's whole `body`, or a `section` with `mode: set` (`packages/mcp/src/tools.ts:976-985`; `packages/contracts/src/api.ts:540-543` asks HTTP clients for a revision, but nothing checks). The web never sends either: it edits fields, ticks boxes and saves documents.
    - The `body` of `editMilestone`, `editEpic`, `editCycle`, `editRelease` and `editView`, each with an optional revision (`packages/service/src/schemas.ts:777`, `809`, `841`, `890`, `305`).
      The web sends one where it edits a body (`apps/web/src/epics.ts:91`, `cycles.ts:172`, `releases.ts:260`, `saved-views.ts:214`).
    - `removeView`, a delete checked only when a revision is given (`packages/core/src/view-writes.ts:686`). The web sends one (`apps/web/src/saved-views.ts:230`).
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
  - Neither is in a URL: [ADR 0033's URL rule](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#urls) refuses a query naming `token`, `access_token` or `key` (`CREDENTIAL_PARAMS`, `app.ts:676`), and SHIP-363.2 adds `read_token` to those names, so a query naming it is refused the same way (401, `reason: "token"`).
  - Neither is in an answer, an event or a diagnostics bundle (the bundle gives the record's mode only).
- **Who gets it:** ShipFR's own read-only clients read it from the record, as they read `token`. Another program is given it by the person, who reads it from the record; the reference says where it is. No command prints it.

### What a read-only connection may call (SHIP-190; calls 2, 4)

`API_ACCESS: Readonly<Record<keyof ShipfrApi, "read" | "write">>` in `packages/contracts/src/service.ts`, beside `API_ROUTES`. It is exhaustive, so a new method doesn't compile until it is classed.

| Class | Methods |
| --- | --- |
| `read` (48) | `home`, `listProjects`, `showProject`, `workspace`, `listIssues`, `showIssue`, `issueContext`, `readyIssues`, `nextIssue` (a write with `claim`), `listComments`, `listGitLinks`, `listReviews`, `listEvidence`, `showRequest`, `listRequests`, `listControls` (a write with `runner`), `showControl`, `listMilestones`, `showMilestone`, `listEpics`, `showEpic`, `listCycles`, `showCycle`, `listReleases`, `showRelease`, `releaseNotes`, `releaseChangelog`, `listViews`, `showView`, `listLiveClaims`, `listDocs`, `showDoc`, `listDocLinks`, `showImage`, `search`, `indexStatus`, `showWorkflow`, `validateWorkflow`, `listAgents`, `showAgent`, `listExecutions`, `showExecution`, `listActivity`, `exportBundle`, `listBackups`, `showSettings`, `collectDiagnostics`, `checkHealth` |
| `write` (65) | every other method: the project, registry, issue, comment, link, review, evidence, request, control, planning, view, claim, document, mount, index rebuild, workflow, agent, execution, submit, rank, import, backup, restore, upgrade, settings and prune writes, and `checkImportBundle` (below) |

**The two input-dependent reads,** in a second constant table, `API_ACCESS_WRITE_WHEN: { nextIssue: "claim", listControls: "runner" }`. The method is a write when its input carries that key with any value but `false` or `null`:

- `nextIssue` with `claim` takes a claim (and with `start`, opens an execution).
- `listControls` with `runner` records the runner's check-in in the runtime store (`packages/core/src/control-reads.ts:177-188`).

`search`, `showIssue`, `issueContext`, `showDoc` and `listDocLinks` are reads although they may bring the derived index's rows up to date: the index is rebuilt from the files and holds nothing a read can't see.

**`checkImportBundle` is classed `write`,** though it writes nothing (review r1, call 5). It reads a file at a path the caller names, with the service's permissions, and its answer can echo parts of that file (a JSON parser's snippets of it).
Given to the read token, it would read files outside ShipFR's records, the data folder among them, which the guide's sandbox advice tells a person to deny. `write` here means "refused to the read token"; `API_GUARD` gives it the class `no_write`.

Dry runs and `verify` modes go with their method's class, so they are refused (call 4-A): a dry run rehearses a write, and the rule stays "a write method is refused" with the two named exceptions only.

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
| `message` | `This connection is read-only, and <method> isn't open to it, so the service refused it. Nothing was written.` |
| `hint` | `Ask the person you work with to make this change.` |
| `details` | `{ method, access: "read" }`; from the CLI's own refusals, also `where: "cli"` and `command` |

**The next step:** PR 270 gives every `ErrorCode` a fallback hint in `packages/cli/src/next-steps.ts`, and its test fails on a code without one, or on a hint naming a `shipfr` flag the command table lacks.
SHIP-363.2 adds the hint above, which names no flag; SHIP-363.3 may add `connect without --read-only` once that flag exists.

### Read-only through MCP, the CLI and HTTP (SHIP-190; calls 3, 5)

| Client | Chosen by | What it does |
| --- | --- | --- |
| MCP | `shipfr mcp start --read-only` (the global flag), or `SHIPFR_READ_ONLY` in its environment | Sends the read token on every call. Every tool stays listed (call 3-A). A write tool's call reaches the service and is refused; the tool's result is the envelope with `error.code: "access.read_only"` and `isError: true`. The server makes no claim token. |
| CLI | the global `--read-only`, or `SHIPFR_READ_ONLY` | Every method call goes through the service with the read token, starting the service when none runs, as MCP does. A call the service never ran (it stopped, or was stopping) is sent once more to a new service, never run in-process (call 5-A). A running service of another version is refused (below), not bypassed. The only work done in-process is the named reads below. |
| HTTP | the read token in `Authorization: Bearer` | As above. |
| Web | nothing | Unchanged. A page is the person, and never sees either token ([ADR 0020](0020-browser-writes.md)). |

**One flag, `--read-only`, global** (review r1, call 1). Commander 15.1.0 runs without `enablePositionalOptions` (`packages/cli/src/run.ts`), so a `--read-only` on `mcp setup`, `mcp doctor` or `mcp start` would collide with a global one:
`shipfr mcp setup codex --read-only --write` would set the root option. So there is one option, on the root command, accepted anywhere on the line (`shipfr --read-only mcp start` and `shipfr mcp start --read-only` are the same), and each command reads it with `optsWithGlobals()`.

**`SHIPFR_READ_ONLY`:** read in `apps/shipfr/src/bin.ts`, as `SHIPFR_AGENT` is ([ADR 0015, call 9](0015-the-context-pack-and-mcp-setup-and-preflight.md#calls-made-in-this-draft)). Any value but empty or `0` turns read-only on, so a typo turns it on rather than off.
Setting it empty for one command (`SHIPFR_READ_ONLY= shipfr ...`) turns it off for that command: the variable guards an agent's mistakes, not an agent that means to write ([what read-only does not stop](#what-read-only-does-not-stop)).

**Prefer the flag.** An older ShipFR rejects `--read-only` as an unknown option and doesn't start, so it fails closed. It ignores `SHIPFR_READ_ONLY` and writes ([measured](#what-the-current-release-does-with-these)).
So `mcp setup --read-only` writes the flag into the entry, never the variable, and the guide says the variable needs a ShipFR with this record built (SHIP-363.3).

**MCP in detail:**

- **The entry:** `mcp setup <client> --read-only --write` writes `args: ["mcp", "start", "--read-only"]`, with `--agent <name>` after when given. Under the flag, `--write` writes this read-only entry and nothing else; under `SHIPFR_READ_ONLY` alone it is refused (below).
  The same splice and `--replace` rules apply as for any entry ([ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md#with---write-add-the-entry-and-nothing-else)).
- **A shared entry:** in Claude Code's `.mcp.json`, read-only applies to everyone who uses the repository's entry. The guide says so.
- **`server_info`** gains `access`: `"read"` or `"write"`.
- **The instructions:** a read-only server adds one line: "This session is read-only: every tool that changes ShipFR is refused with access.read_only. Read, then tell the person what to change."
- **Elicitation:** an answer given in the client's form is a write (`answerRequest`), so a read-only session refuses it too.
- **The check:** `mcp doctor --read-only` (or with `SHIPFR_READ_ONLY` set) starts `mcp start --read-only` and adds the check `access`, which passes when `server_info` says `"read"`.
  With `--client`, an entry whose `args` lack `--read-only` warns `mcp.client_entry_differs`, with the hint `shipfr mcp setup <client> --read-only --write --replace`.

**The CLI's own work.** A few commands run in the CLI's process, not the service (`packages/cli/src/io.ts:55-88`, `checkHealth` in `routed-api.ts:166`, and the service and MCP controls).
Under read-only, the CLI allows the reads among them and refuses the writes itself, with `access.read_only`, `details.where: "cli"` and the command:

| Command | Under read-only |
| --- | --- |
| `backup restore` (also `--into`), `backup trust` | refused |
| `service set`, `service stop` | refused |
| `mcp setup --write` | under `--read-only`, writes the read-only entry (the flag is how a person asks for one); under `SHIPFR_READ_ONLY` alone, refused, since an agent's environment sets it. Without `--write` it only prints |
| `backup create` without `--output` | refused by the service (`createBackup` writes into the data folder) |
| `backup create --output <file>` | allowed with `--no-review-key` only; with the review key it is refused, `details.reason: "review_key"` |
| `export archive`, `export site`, `diagnostics --output` | allowed, in-process: they read and write a new file the caller names, never over one (call 4-A); `diagnostics` reads `collectDiagnostics` through the service |
| `doctor` | allowed, in-process: `checkHealth` reads only (ADR 0034) |
| `service start`, `service status`, `open`, `completion` | allowed: they change no record |

The review key is a credential: with it, approvals could be sealed. Handing it to a read-only caller through ShipFR's own command would defeat the point, so this record narrows 4-A's "`backup create --output` allowed" to a backup without the key.

**A service of another version** (review r1, call 4). MCP already refuses one (`mcp-api.ts:385`).
The CLI today runs the call in-process with a warning (`routed-api.ts:179-189`); under read-only nothing in-process would refuse a write, so the read-only CLI refuses instead, with `service.version_mismatch` (exit 6) and the restart hint.
A record without `read_token` is refused the same way: it is a service from before this record, and a read-only client never falls back to the full token.

**A claim's holder token.** Before it sends a claim, the CLI makes its actor's holder token file if there is none (`packages/cli/src/runner.ts:167`). Under read-only the service then refuses the claim, so the file is a random token in the data folder that no claim uses.
It is harmless, and left as it is.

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
- Otherwise it is `api.version_unsupported` (`schema_unsupported`, HTTP 422, exit 5), `details: { requested, supported: "1.0" }`, hint "This program needs a newer ShipFR: upgrade it, or use the program's version for API <supported>."
- A value that isn't two whole numbers is `invalid_input`, `details.field: "ShipFR-API-Version"`.
- **Why `schema_unsupported`** (review r1, call 7): ADR 0001 gives that category to `schema.unsupported`, "newer than this ShipFR supports" ([ADR 0001](0001-file-format-v1.md)). A request written for a newer API is the same case, so a client that already branches on it needs nothing new.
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

**Bumping.** The minor goes up by one in the change that alters the reference's inputs, guards or routes; its outputs are named, not modelled (below). Two tests check it (SHIP-363.6):

- **Fresh and versioned:** the committed reference equals what the generator makes now (`pnpm api:reference` writes it). `packages/service/test/fixtures/api/versions.json` records `{ version, sha256 }`, and a digest that changed with the same version fails.
- **Compatible:** the reference is compared with each released minor kept in `packages/service/test/fixtures/api/v<major>.<minor>.json` (`v1.0.json` first). It fails on a removed method, route or property, a property that became required, a narrowed enum or type, or a changed status.
  It also compares each write's `x-shipfr-guard` (its class, its revision field and the modes it applies in), and fails on a guard that became stricter: `revision_optional` to `revision_required`, a new mode that needs a revision, or a renamed field.

[Releasing](../releasing.md) gains a step: a release whose version is new adds its fixture.

**Proving the promise from the other side:** SHIP-363.5 records 1.0 request bodies, one or more per method (each method's documented example), in `packages/service/test/fixtures/api/requests-1.0/`. Every later build must answer them as 1.0 did: an outcome, never `invalid_input` for a key it took.
That is the test of an older client against a newer API.

**What only the fixtures cover.** The schemas are loose and the rules that join keys live in core, so a schema diff can't see every narrowing. The guard diff covers the revisions. The rest is covered only as far as the 1.0 fixtures reach:
- a key that core now requires with another (`start` only with `claim`, `regenerate_notes` not with `body`);
- a value core now refuses that the schema allows (a bound, a state, a reference's form);
- an answer whose meaning changed for the same input.
A rule no fixture exercises is a promise kept by review, not by a test. The ADR that changes such a rule says so.

**A breaking change (call 7-A):** a new major in a new path, `/v2/`, served beside `/v1/` for at least one shipfr minor release (0.13 to 0.14, say). The CHANGELOG names the date `/v1/` ends. Until then a request may use either. ShipFR's own clients move to `/v2/` at once.

### The reference (SHIP-194; call 8)

OpenAPI 3.1, as JSON, generated by `packages/service/scripts/api-reference.ts` (the service owns the input schemas) and run as `pnpm api:reference` from the root.

| Part | From |
| --- | --- |
| `info.version` | `API_VERSION` |
| `paths` | `API_ROUTES` (one `POST` each), plus `GET /v1/service`, `GET /v1/events` (`text/event-stream`), `GET /v1/image`, `GET /v1/openapi.json`, `POST /v1/service/stop` and `GET /v1/web/key` |
| Request bodies | `INPUT_SCHEMAS`, through zod 4's `z.toJSONSchema`: the shape the service checks before core, not core's rules that join keys |
| Answers | The `Outcome` envelope: `{ ok: true, value, warnings, worktree?, binding?, checkout? }` or `{ ok: false, error }` (`packages/contracts/src/api.ts:223`). `error.code` is an enum of every `ErrorCode` with its category from `ERROR_CATEGORY`; statuses come from `HTTP_STATUS`, plus 401, 403 and 413 |
| `x-shipfr-access` | `API_ACCESS` and `API_ACCESS_WRITE_WHEN` |
| `x-shipfr-browser` | Whether a page may call it, and `local_only` (`BROWSER_METHODS` and the `LOCAL_ONLY` map, exported from `app.ts`) |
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
| `revision_required` | The caller names what it read, and a stale value is refused with nothing written | `updateDoc`, `appendDoc`, `removeView` (`expected_revision`); `reviewPlan` (`plan_revision`); `answerRequest`, `withdrawRequest` (`request_revision`); `bulkEditIssues` (each item's `expected_revision`); `upgradeProject` (`plan_revision`, with `apply`); `importBacklog` (`source_revision`, with `apply`); `importBundle`, `importFile` (`source_revision` and `config_revision`, with `apply`); and for the three imports, `plan_revision` when the project is in use (stale: `conflict.target_changed`; missing: `conflict.project_not_empty`); `pruneProject` (`expected` digests) |
| `revision_optional` | Takes the revision read, optionally. With one, a stale one is refused; without one, the write applies to what ShipFR reads under the project lock, checked again at the write (`packages/core/src/edit-issue.ts:1030-1032`). Each is optional for its own reason (below) | `editIssue`, `rankIssue`, `editMilestone`, `editEpic`, `editCycle`, `editRelease`, `editView`, `mountDocs`, `unmountDocs`, `useWorkflow`, `submitIssue` (`expected_revision`); `renameDoc` (`plan`) |
| `create` | A new file or folder, named under the project lock, never written over. Most take `idempotency_key`, which makes a resend safe; three don't (below) | `createIssue`, `addComment`, `addGitLink`, `addEvidence`, `askRequest`, `cancelExecution`, `retryExecution`, `createMilestone`, `createEpic`, `createCycle`, `createRelease`, `saveView`, `createDoc`, `createProject`, `createBackup`, `restoreBackup` |
| `first_wins` | One answer with a fixed name: a second is a conflict | `ackControl` |
| `claim` | Fenced by the holder's token and the claim's generation ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)) | `claimIssue`, `renewClaim`, `releaseClaim`, `startExecution`, `resumeExecution`, `postProgress`, `postHandoff` (and `nextIssue` with `claim`) |
| `state` | Names the state it wants, so a repeat, or a caller that saw an old state, can't undo another change ([ADR 0020's archive rule](0020-browser-writes.md#2026-12-05-the-browser-archives-and-unarchives-a-project-ship-301)) | `addProject`, `relocateProject`, `detachCheckout`, `archiveProject`, `unarchiveProject`, `unregisterProject`, `bindRepository`, `unbindRepository`, `setHome`, `setSettings`, `addAgent`, `removeAgent`, `revokeClaim`, `resetClaims`, `moveUnfinished` (each issue checked against its revision as ShipFR read it, `packages/core/src/cycle-writes.ts:731-735`) |
| `derived` | Writes only what is rebuilt from the files | `rebuildIndex` |
| `no_write` | Writes nothing; classed `write` only to keep it from the read token ([above](#what-a-read-only-connection-may-call-ship-190-calls-2-4)) | `checkImportBundle` |

Why each `revision_optional` stays optional:

- **The field edits** (`editIssue` without `body` or a section set, `editMilestone`, `editEpic`, `editCycle`, `editRelease` and `editView` without `body`, `rankIssue`, `mountDocs`, `unmountDocs`, `useWorkflow`, `submitIssue`) set named keys by a splice (ADR 0001), so a blind edit can't lose another field's change.
- **`renameDoc`'s `plan`** is not a splice: it is the digest of every file the rename changes, its links included. Without it, the rename is planned again under the lock and applied, which changes the links in many files the caller never read.
  It stays optional because `doc rename <from> <to>` in one step is a person's command, as `git mv` is; an agent's tools send the dry run's plan (ADR 0027).

The three `create`s without `idempotency_key`:

- `createProject` makes a new folder; a resend finds it and is refused (`conflict.folder_exists`, `conflict.key_taken`).
- `createBackup` names each zip by its time, so a resend makes a second backup.
- `restoreBackup` with `apply` writes a new folder; a resend after an interruption finishes it, and one after a finished restore is refused (`conflict.project_moved`, or the folder exists).

Some methods change guard with their mode, and the reference says so beside the class:

- `addProject` with `copy: "fork"` requires `expected_revision` (`packages/core/src/copies.ts:270-276`), and with `init` creates a descriptor exclusively.
- `importBundle` and `importFile` with `init` create their config file exclusively.
- `listControls` with `runner` (a read otherwise) records the runner's latest check-in, the last one kept, with no guard: it is bookkeeping, not a record anyone edits.
- `removeView` is `revision_required` from this record on (below); it took a revision only when given.

**The tightened replaces, before 1.0 (call 9-A, widened by review r1's call 2):**

1. **`editIssue` with `body`, or with `section` and `mode: "set"`,** needs `expected_revision` on every surface:
   - The refusal: `invalid_input`, `details: { field: "expected_revision", reason: "revision_required" }` (the reason `bulkEditIssues` already uses). Nothing is written.
   - MCP already refuses both (`issue_edit` requires a revision on every call, `issue_section` on a set). This brings HTTP and the CLI to the same rule.
   - The CLI's `issue edit --body-file` (and `--input` with `body`) and `issue note --set` then need `--expected-revision`. `issue edit` has the flag; `issue note` gains it in SHIP-363.4.
     The hint names the command that gives it: "Setting the whole body replaces text you must have read: run `shipfr issue show ATL-42` and pass its revision with --expected-revision." (with the issue's ID).
   - An append (`issue note` without `--set`, MCP's `issue_section` with `append`) stays open: it is made on the file as read under the lock.
   - The agent docs say the rule: the MCP and CLI docs, and the agent instructions ShipFR's docs give.
2. **`editMilestone`, `editEpic`, `editCycle`, `editRelease` and `editView` with `body`** need `expected_revision`, refused the same way. So does `editRelease` with `regenerate_notes`, which replaces the body as surely: found while writing this, and held to the same rule.
   - MCP's `milestone_edit`, `epic_edit`, `cycle_edit` and `release_edit` already require a revision; MCP has no tool that edits or removes a view. The web sends one where it edits a body.
   - The CLI's `milestone edit`, `epic edit`, `cycle edit`, `release edit` and `view edit` with `--body-file` then need `--expected-revision`, which each already has. `release notes <ref> --regenerate` already sends the revision it read. The hint names `shipfr <noun> show <ref>`.
   - An edit of other fields stays `revision_optional`.
3. **`removeView` needs `expected_revision`.** It deletes a whole file. The web already sends one (`apps/web/src/saved-views.ts:227-232`). `view remove` without `--expected-revision` is refused the same way, the hint naming `shipfr view show <ref>`.

All land in SHIP-363.4, before SHIP-363.5 declares 1.0, so they are part of 1.0 and not a break of it. Before 1.0 the API made no promise.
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
| `api.version_unsupported` | new `ErrorCode` | `schema_unsupported`, HTTP 422, exit 5 | `ShipFR-API-Version` asks for another major, or a higher minor |
| `invalid_input`, `details.reason: "revision_required"` | existing code, a new case | `invalid_argument`, 400, exit 2 | A whole-body replace (`editIssue`, `editMilestone`, `editEpic`, `editCycle`, `editRelease`, `editView`), a section set, `regenerate_notes`, or `removeView`, without `expected_revision` |
| `invalid_input`, `details.field: "ShipFR-API-Version"` | existing code, a new case | `invalid_argument`, 400, exit 2 | The header isn't `<major>.<minor>` |
| `service.version_mismatch` | existing code, a new case | `store_unavailable`, exit 6 | The read-only CLI finds a service of another version, or a record without `read_token` (MCP refused another version already) |
| `mcp.client_entry_differs` | existing warning, a new case | | `mcp doctor --read-only --client` on an entry without `--read-only` |

No code is renamed or removed. Each new code has its next step in `packages/cli/src/next-steps.ts`.

### Files, keys and routes at a glance

| What | Where | New in |
| --- | --- | --- |
| `read_token` | `service/service.json` | SHIP-363.2 |
| `API_ACCESS`, `API_ACCESS_WRITE_WHEN` | `packages/contracts/src/service.ts` | SHIP-363.2 |
| `API_GUARD`, `ApiGuard`, `WriteMethod` | `packages/contracts/src/service.ts` | SHIP-363.4 |
| `read_token` in `CREDENTIAL_PARAMS` | `packages/service/src/app.ts` | SHIP-363.2 |
| `API_VERSION`, `API_VERSION_HEADER`, `api_version` on `ServiceStatus` | `packages/contracts/src/service.ts` | SHIP-363.5 |
| `access` on `server_info` | MCP | SHIP-363.3 |
| `openapi.json`, `versions.json`, `v1.0.json`, `requests-1.0/` | `packages/service/docs/`, `packages/service/test/fixtures/api/` | SHIP-363.5, SHIP-363.6 |
| The `api:reference` script | root `package.json`, `packages/service/scripts/api-reference.ts` | SHIP-363.6 |

| Route, flag or variable | Reach |
| --- | --- |
| `GET /v1/openapi.json` | token, read token, and the page (a new browser route, a read) |
| `ShipFR-API-Version` | a request header for every client; an answer header on every `/v1/` answer |
| `--read-only`, one global option anywhere on the line, and `SHIPFR_READ_ONLY` | every command, `mcp start`, `mcp setup` and `mcp doctor` among them |
| `issue note --expected-revision` | CLI, new in SHIP-363.4 |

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

- An older program that sends a whole-body replace or a section set without a revision, or removes a view without one, is refused by a service with this record. That is part of 1.0, before which the API promised nothing.
- An older web app never meets this service: the service serves its own build.

## Amendment to ADR 0015: read-only MCP

`mcp start`, `mcp setup` and `mcp doctor` take `--read-only`, and `mcp start` reads `SHIPFR_READ_ONLY` as it reads `SHIPFR_AGENT` ([read-only through MCP](#read-only-through-mcp-the-cli-and-http-ship-190-calls-3-5)). `server_info` gains `access`, and the doctor the check `access`.
The entry's rules (one entry, a splice, `--replace`) are unchanged; `--read-only` is one more item in `args`.

## Amendment to ADR 0017: a section set, and a milestone's body, need the revision

Setting a body section replaces its text, so `editIssue` with `section` and `mode: "set"` (`issue note --set`) needs `expected_revision` on every surface, as MCP's `issue_section` already does. So does `editMilestone` with `body` ([the tightened replaces](#a-guard-on-every-write-ship-194-call-9)).
Appending stays open.

## Amendment to ADR 0020: the read token and the browser

The browser's list of methods is unchanged by read-only. A page never holds either token, and a request with a bearer is still judged on it alone. `GET /v1/openapi.json` joins the list as a read. Every answer under `/v1/`, a page's included, carries `ShipFR-API-Version`.

## Amendment to ADR 0023: a second token

The service keeps the token for the CLI and MCP and adds a read token, which calls only the read methods ([the read token](#the-read-token-ship-190-call-1)). This is not the authentication ADR 0023 left for the shared server: both tokens are per start and per user, with no names or scopes.
The trade-off it accepted stays, and is why read-only is [not a sandbox](#what-read-only-does-not-stop): a program on this machine can still call the service as the page does.

## Amendment to ADR 0031: removing a view, and replacing a body, need the revision

`removeView` (`view remove`) needs `expected_revision`, and so do `editEpic`, `editCycle`, `editRelease` and `editView` with `body`, and `editRelease` with `regenerate_notes` ([the tightened replaces](#a-guard-on-every-write-ship-194-call-9)). The web already sends it wherever it makes one of these.

## Amendment to ADR 0033: the read token is a live credential

`read_token` is held like `token`: in the live credentials, so no project file or index row holds it; in the log funnel; never in an answer or a diagnostics bundle. The URL rule gains a name:
SHIP-363.2 adds `read_token` to `CREDENTIAL_PARAMS` (`token`, `access_token` and `key` today), so a query naming it is refused like the others ([the read token](#the-read-token-ship-190-call-1)).

## Amendment to ADR 0034: two codes, and its routes in 1.0

`access.read_only` and `api.version_unsupported` get fallback next steps like every code ([calm errors](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#calm-errors-that-name-the-next-step-ship-99)).
The routes ADR 0034 added, `checkHealth` as a read and `addProject`, `mountDocs` and `unmountDocs` as writes, are part of API 1.0 with their `local_only` rule.

## Calls

| # | Call | Chosen |
| --- | --- | --- |
| 1 | How read-only is chosen and carried | A: a second per-start `read_token` in `service.json`, chosen by `--read-only` or `SHIPFR_READ_ONLY`. B, the full token plus a self-declared header, is only a promise by the caller; C, lasting named tokens per agent, is the shared server's scoped access |
| 2 | The error | A: `access.read_only`, `validation_failed`, HTTP 403, exit 5. B, a new category `permission_denied`, changes decision-11's exit codes for one code; C, `service.refused` with a reason, reads as "the service is down" (exit 6) |
| 3 | Write tools in a read-only session | A: listed, refused by the service. B hid them, so a refusal by the service couldn't be shown through MCP; C rewrote 77 descriptions per mode |
| 4 | What read-only allows beyond reads | A: reads, `issue next` without claim, and exports to a new file; dry runs and `verify` refused. B allowed dry runs; C refused exports too. Narrowed here: `backup create --output` only without the review key, and `checkImportBundle` refused (review r1) |
| 5 | The CLI's read-only path | A: every method call through the service with the read token, a service of another version refused; only `doctor` and the exports to a new file run in-process. B gated in-process too, two places for one rule |
| 6 | The version scheme | A: `/v1/` plus `1.N`, told in a header and `GET /v1/service`, its bump enforced by a test. B, the major only, can't tell a program whether a key exists; C, date versions, keeps old shapes alive for nothing |
| 7 | A breaking change | A: `/v2/` beside `/v1/` for at least one shipfr minor release, the end dated in the CHANGELOG. B replaced `/v1/` at once; C promised no break before shipfr 2.0 |
| 8 | The reference | A: OpenAPI 3.1 from the zod inputs and contracts tables, outputs named; committed and served. B added full output schemas through a new dependency; C was Markdown only |
| 9 | Guards on every write | A: a guard class per write in the reference, and the blind replaces tightened before 1.0 (widened by review r1 to every whole-body replace). B tightened nothing; C required a revision on every edit, breaking blind field edits that can't lose a change |
| 10 | Which clients the guide lists | A: Claude Code and Codex, tested here; OpenCode if it tests offline; Cursor and Pi left out. B dropped OpenCode; C installed Cursor and Pi too |
| 11 | The guide's pages | A: content pages under `apps/site/src/content/docs/docs/` only, ordered by the coordinator. B handed the text to the site's owner; C kept the guide in repo docs |

The go note's additions:

1. The subtasks are SHIP-363.1 to SHIP-363.7.
2. 10-A: OpenCode may be installed from npm in a temporary prefix under `/var/tmp` and removed after, with no account and no paid call. If its listing needs an account or more network, it is left out, and SHIP-191 says so.
3. 11-A: SHIP-363.7 edits only Markdown and MDX content pages under `apps/site/src/content/docs/docs/`. If website work is open on the same page, the coordinator orders the two.
4. 9-A: the CLI's hint for a refused body replace or section set names `shipfr issue show <id>` for the revision, and the agent docs say the rule.

### Review r1's calls

Review r1 of this record (2026-12-09, the coordinator's calls, decision-63):

1. **One global `--read-only`,** read with `optsWithGlobals`, since a per-command flag collides with the global one under commander 15.1.0. Under the flag, `mcp setup --write` writes the read-only entry; under `SHIPFR_READ_ONLY` alone it is refused.
2. **Every whole-body replace needs the revision:** `editMilestone`, `editEpic`, `editCycle`, `editRelease` and `editView` with `body`, as `editIssue`, in SHIP-363.4. This record adds `editRelease`'s `regenerate_notes` to the same rule.
3. **The in-process reads are named:** `doctor` and the exports to a new file, not "never in-process".
4. **The read-only CLI refuses a service of another version** with `service.version_mismatch` (exit 6), where the CLI otherwise runs in-process.
5. **`checkImportBundle` is refused to the read token,** classed `write` with the guard `no_write`.
6. **The promise's tests are stated as they are:** the compatibility test also compares `API_GUARD`, and the rules only the 1.0 fixtures cover are listed.
7. **`api.version_unsupported` is `schema_unsupported`** (422, exit 5), as ADR 0001's `schema.unsupported`.
8. **`API_GUARD`'s facts:** `importBacklog` has no `config_revision`; the imports' `plan_revision` is listed; three creates take no idempotency key; `renameDoc`'s plan is described as what it is.
9. **`read_token` joins `CREDENTIAL_PARAMS`** in SHIP-363.2, amending ADR 0033's URL rule.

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
- **Replacing a whole body (an issue's, a milestone's, an epic's, a cycle's, a release's or a view's), setting a section and removing a view need the revision read,** from the CLI and HTTP as from MCP. `shipfr <noun> show` gives it.
- **The guide lists the clients that were tested, with their versions,** and says plainly what read-only doesn't stop.

For the next tasks:

- Each change to an input schema regenerates the reference and bumps the minor. The staleness test names the command.
- Full output schemas, a published client package and the reference on shipfr.dev can follow without a format change.
- Named, lasting and scoped tokens are the shared server's.
- On Windows the service has no owner check (ADR 0033): read-only limits ShipFR's own clients there as elsewhere, and another user's reach is unchanged. Slice 5 owns Windows.

## Sources

- SHIP-363's plan and the coordinator's go note, 2026-12-09.
- The code on main, d31d1235 and 98b93910 (2026-12-09), and PRs 269 (SHIP-357.9) and 270 (SHIP-357.4), with the paths cited above.
- The measurements above, with v0.12.0-pre.1 on Linux, 2026-12-09.
- [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0) and zod 4's JSON Schema conversion, as the reference's formats.

## 2026-12-09: The read token and the refusal as built (SHIP-363.2)

Built as recorded: `read_token` in the record, `API_ACCESS` and `API_ACCESS_WRITE_WHEN` in `packages/contracts/src/service.ts`, `access.read_only`, and the refusal in `packages/service/src/app.ts`. How it answers is in the [HTTP API guide](../../packages/service/docs/http-api.md#the-read-token). Refinements, within the record:

- **`HEAD` is judged as `GET`.** Hono runs a `HEAD` request through the `GET` handler with its method unchanged, so the read token's `HEAD /v1/web/key` would have read the key (and made its file on a first read). The refused routes are matched with `HEAD` as `GET`, and the stop's and the web key's handlers refuse the read token themselves too (review r1).
- **One rule for what writes:** `isWriteCall(method, input)` in `@shipfr/contracts`, used by the service's refusal and by MCP's drift test (review r1).
- **The stop and the web key name a route, not a method.** Their refusal has `details: { route, access: "read" }`, such as `route: "POST /v1/service/stop"`, and the message names the route.
- **`ServiceRecord.read_token` is optional** in `@shipfr/store`: a record without it, or with one that isn't a string, reads as an older service's, with no read token. A record never reads as a full one with a bad read token.
- **Both digests are compared on every bearer,** so the time an answer takes doesn't say which token a guess was near.
- **A `createServiceApp` given no read token** (a test's, or a caller's that makes none) refuses one as a wrong token: 401, `reason: "token"`.
- **A credential that starts or ends with `_` is masked in the index.** The full check found that the search index's plain text drops a `_` run at a token's edge, or beside a `-`, as emphasis, so a token shaped like that (about one in twenty) was indexed unmasked and found by search. `findSecrets` now looks for each form `plainText` can leave of a live credential too. This was true of the token before this record; two tokens made it twice as likely.
- **The next step** is in `NEXT_STEPS` (`packages/contracts/src/next-steps.ts`, where SHIP-357.4 put it): `Ask the person you work with to make this change.`, the hint the refusal carries.
- **The funnel holds the read token** wherever it holds the token: in the service, and in an MCP process that reads the record, though it sends only the token until SHIP-363.3.

What tests it:

- `packages/service/test/app.test.ts`, driven by `API_ACCESS`: every write is refused with a valid body, an empty one and one with an unknown key, the api never called and `calls.begin` never asked; every read is answered; the two reads in each writing form are refused and in their reading form answered; the stop, the web key and `read_token` in a URL are refused.
- `apps/shipfr/test/read-token.test.ts`, on the built binary and a real project: every write and both writing forms answer `access.read_only` with the project's files byte for byte the same, no live claim, the service still running, and no event on the read token's own stream until the token's write. Every read is answered.
- `packages/mcp/test/read-only.test.ts` runs every tool against a recording api, with no arguments and with every argument given, once with every call failing and once with every call answered by a value any use accepts (so a write after a read is seen), and also reads the `api.<method>` calls in each tool's source. It fails when a tool's `readOnly` disagrees with `API_ACCESS` for a method it calls.
- The masking tests now plant the read token too: `secrets.test.ts` (refused in a write and a URL, never found by search, printed by no command), `private-logs.test.ts` (the service log and MCP's stderr) and `diagnostics.test.ts`.

## 2026-12-09: Read-only through MCP and the CLI as built (SHIP-363.3)

Built as recorded: the one global `--read-only` and `SHIPFR_READ_ONLY` in the CLI, `mcp start`, `mcp setup` and `mcp doctor`, `server_info.access`, and the read-only CLI's routing. How a person uses it is in the [CLI's output](../../packages/cli/docs/output.md#read-only), the [MCP tools](../../packages/mcp/docs/tools.md#read-only) and the guide's [Connect an agent](../../apps/site/src/content/docs/docs/connect-an-agent.mdx). Refinements, within the record:

- **One service-only api for both clients.** `serviceApi` (`apps/shipfr/src/mcp-api.ts`) sends every method through the service, and with `readOnly` every call and every status poll after a lost answer carries `read_token`, never `token`. Review r1: it starts the service with a read-only service control (`createServiceControl`'s `readOnly`), whose every request, the checks that a service it starts answers included, carries `read_token` too. The read-only CLI's `service start`, `service status` and `open`, and `mcp doctor --read-only`, use that control; it refuses `stop` and `set`. MCP's `mcpApi` is it plus MCP's own two rules (a review is refused, `health_check` runs in its process with no service of this version). The CLI's `readOnlyApi` is it with `checkHealth` in-process.
- **When the CLI switches.** `SHIPFR_READ_ONLY` is read as the run starts, so a usage error and bare `shipfr` are read-only too; `--read-only` is read with `optsWithGlobals` in the `preAction` hook (and on bare `shipfr`), and wins over the variable. Every API call is made after that. A `CliIo` given no read-only api (a test's, the site's help reader) refuses a read-only run's every call, never using the full one.
- **`SHIPFR_PROJECTS_HOME`'s in-process calls** (`home`, `listProjects`, `workspace` and the rest) go through the service under read-only, since only the named reads run in-process: a read-only run resolves the home with the service's environment.
- **A record without a read token** is `service.version_mismatch` with `details.reason: "no_read_token"`. Under read-only its hint, and another version's, ask the person to run `shipfr service stop`, which the read-only CLI refuses.
- **`backup restore` is refused in every mode** (dry run and verify too) by the CLI, before anything is read, so the command has one rule. `backup create --output` with the review key has its own message and the hint `--no-review-key`.
- **`mcp setup` under the variable alone** prints the read-only entry; `--write` is refused with `details.command: "mcp setup --write"`.
- **`mcp doctor`'s `access` check** runs only with `--read-only`, after `mcp`, and is skipped when `mcp` failed. A server that doesn't say `read` fails it as `mcp.handshake_failed` with `details.reason: "access"`. With `--client`, ShipFR's entry without `--read-only` warns `mcp.client_entry_differs`, its hint naming `--name` when the entry isn't `shipfr`.
- **A read-only MCP session makes no claim token:** its holder's token is empty, and the log line naming the session says `read-only`.
- **`export bundle --output` and `release changelog --output`,** which the record doesn't name, read through the service, and under read-only write a new file only, as call 4-A says (review r1): a file there, a ShipFR record or any other, is `export.exists` (exit 4, `details.where: "cli"`) and left as it was. In a normal run they replace their file as before. The new file is linked into place from a temporary file beside it, so it is whole; with a file there already, no temporary file is made, so its folder is left as it was too.
- **`SHIPFR_READ_ONLY` guards mistakes,** not an agent that means to write: such an agent can drop it, or rewrite its own entry with `mcp setup --read-only --write --replace`. The guide and the docs say so.
- **The next step** is unchanged (`Ask the person you work with to make this change.`): the refusal's reader is the agent, which should not be told to drop `--read-only`.

What tests it:

- `apps/shipfr/test/read-only.test.ts`, on the built binary: with `SHIPFR_READ_ONLY=1` and with `--read-only`, `issue create`, `edit`, `claim` and `comment` exit 5 with `access.read_only`, the project's files byte for byte the same and no claim; reads answer; with no service it starts one and refuses the next write through it; another version's record and one without `read_token` exit 6; `service stop`, `service set`, `backup restore` (`--into` and `--dry-run`), `backup trust`, `mcp setup --write` under the variable and a keyed `backup create --output` are refused with `where: "cli"`, the service still running and `config.json` byte for byte the same; `doctor`, `export archive`, a keyless backup to a file and `diagnostics --output` run.
- `apps/shipfr/test/mcp-read-only.test.ts`: a `--read-only` server lists the same tools as a full one, and every write tool, called with arguments its schema accepts (and `issue_next` and `control_list` in their writing form), answers `access.read_only` with `isError`, nothing written and no claim. `issue_show`, `doc_show`, `issue_context` and `search` answer; `server_info` says `read` (with the flag or the variable) and `write` without; the instructions say so.
- `apps/shipfr/test/mcp-setup.test.ts` and `mcp-doctor.test.ts`: the entry's `args` with `--read-only` before `--agent`, the flag anywhere on the line, the doctor's `access` check (passing, failing, skipped) and the client warning; the variable alone prints the entry and refuses `--write`.
- `apps/shipfr/test/read-only-token.test.ts`: a read-only CLI (starting the service, a read, a refused claim, `service status`, `service start`, `open`) and a read-only MCP session (starting the service, `issue_show`, a refused `issue_claim`, `health_check`), each in the test's process, send every request with `read_token` and none with `token`, the service's status checks among them. `apps/shipfr/test/read-only.test.ts` also refuses every export over a file there (`export bundle` over an issue file, `release changelog` over ShipFR's own, `export archive`, `export site`, `backup create`, `diagnostics`), the project and the folder byte for byte the same.
- `packages/cli/test/read-only.test.ts`: the variable's values, the flag before or after the command, the switch to the read-only api, the CLI's own refusals made before any call, and `read_only` passed to `mcp start`, `setup` and `doctor`. `packages/mcp/test/server.test.ts`: `server_info.access` and the instructions' line.

## 2026-12-09: The guards as built (SHIP-363.4)

Built as recorded: `API_GUARD`, `ApiGuard`, `ApiGuardClass` and `WriteMethod` in `packages/contracts/src/service.ts`, and the tightened replaces in core, so HTTP, the CLI (in-process or through the service) and MCP meet one refusal. How it answers is in the [HTTP API guide](../../packages/service/docs/http-api.md#write-guards). Refinements, within the record:

- **The guard's shape:** `{ class, fields, when?, modes? }`. `fields` are the input keys the guard reads (the revision, a plan's digests, a create's `idempotency_key`), dotted for a key in each item (`items.expected_revision`). `when` is the mode a class holds in when only one does (`upgradeProject` with `mode: "apply"`). `modes` are the modes with another guard, each `{ when, class, fields }`: `editIssue` with `{ body: true }` or `{ "section.mode": "set" }` is `revision_required`, `addProject` with `{ copy: "fork" }` too, and with `{ init: true }` it is `create`. A `when` value is the value the key must have, or `true` for any value but `false` or `null`, as `isWriteCall` reads a key.
- **`WriteMethod` comes from `API_ACCESS`:** the table is now declared `as const satisfies` its type, so a method classed `write` without a guard, or a guard for a read, doesn't compile.
- **The refusal is core's** (`packages/core/src/revision-required.ts`), checked after the values parse and before the lock, a dry run included, since a dry run makes every check a write makes. Its message says why ("Setting the whole body replaces text you must have read, so it needs the revision you read (expected_revision). Nothing was written.") and its hint is the command: ``Run `shipfr issue show ATL-42` and pass its revision with --expected-revision.``, with `milestone`, `epic`, `cycle`, `release` or `view` in place of `issue` and the ref as the caller gave it.
- **`issue note` already took `--expected-revision`** (with `issue block`'s write options), so it gains none; its help, and that of each `--body-file` and `view remove`, now say when it is needed. MCP's own refusal of a section set without a revision gains `reason: "revision_required"`, so the two answer alike.
- **`RemoveViewInput.expected_revision` stays optional in the type,** so a caller that leaves it out gets the refusal with its hint, not a schema error.

What tests it:

- `packages/service/test/guards.test.ts`: `API_GUARD` classes exactly the writes; every field and mode key it names is a key the method's input schema takes; each revision class names a field; and the tightened modes are exactly the ones recorded.
- `apps/shipfr/test/write-guards.test.ts`, on the built binary and a real project: each tightened replace without its revision is refused, exit 2 or 400, naming its show command, with the files byte for byte the same, over the CLI in-process, over HTTP and over the CLI through the service; with the revision each goes through, and an append and a field edit stay open. It sends a stale revision to every guarded route a project can be set up for in one step (`editIssue`, `rankIssue`, `editMilestone`, `editEpic`, `editCycle`, `editRelease`, `editView`, `removeView`, `mountDocs`, `unmountDocs`, `updateDoc`, `appendDoc`, `reviewPlan`, `answerRequest`, `withdrawRequest`): 409, nothing written. For the rest it names the test that does (`bulkEditIssues`, `submitIssue`, `useWorkflow`, `renameDoc`, `upgradeProject`, the three imports, `pruneProject` and `addProject`'s fork, in core) and fails if a route that reads a revision has neither, or a named test is gone. `importFile`'s was missing and is new.
- Core's tests for each refusal: `edit-issue.test.ts`, `sections.test.ts`, `milestones.test.ts`, `releases.test.ts` and `views.test.ts`.

## 2026-12-10: The API version as built (SHIP-363.5)

Built as recorded: `API_VERSION` (`1.0`) and `API_VERSION_HEADER` in `packages/contracts/src/service.ts`, `api_version` on `ServiceStatus`, `api.version_unsupported`, the header and the check in `packages/service/src/app.ts`, and the 1.0 request fixtures. How it answers is in the [HTTP API guide](../../packages/service/docs/http-api.md#versions). Refinements, within the record:

- **`api.version_unsupported` is HTTP 422,** `schema_unsupported` as review r1's call 7 chose; the task's criterion said 400, from the plan before that call.
- **The header is set on the way out,** by the outermost middleware for every path under `/v1/`, once the answer is made: every refusal, a route not found, a thrown error and the event stream carry it as a success does, and the answer's body is left as the checks made it (a page off loopback is told no places, as before). The web app's pages and files don't carry it.
- **A version is read leniently where it can't mislead:** spaces around it and leading zeros (`01.00` is `1.0`). A minor too large for a number is still newer, so refused. `0.N` is another major, so refused too.
- **The check covers every route under `/v1/`,** the status, the event stream, the stop and the web key included, right after the token check: a read-only connection that asks for a newer version is told about the version, not about read-only.
- **`GET /v1/service` says the API the app serves,** whatever status its caller gives it. `service status` shows `API  1.0` after `Version`, and reads a service from before this record as `api_version: null`.
- **The fixtures** are `packages/service/test/fixtures/api/requests-1.0/<method>.json` for each of the 113 methods, and `seed.json`, the requests that set up the example project they act on (a milestone, an epic, a cycle, a release, a view, a mount, a decision, a comment, a request, an agent profile, an attempt and a control on it).
  Each request records what 1.0 answered, and all 170 succeed: a refusal may be recorded, kept as a category, but none is needed. The files no request can make are the test's setup: the project in Git, docs with an image, a copy to attach, a repository to bind, and sources to import (a Backlog.md folder, a CSV file and a converter's bundle).
  A request names the test's folders as `{home}` and `{project}`, and a value from an earlier answer in its file as `{<n>.<path>}`, so a write takes the revision it read, as a program does.

What tests it:

- `packages/service/test/api-version.test.ts`: the header on a success, every refusal before the route, a body too large, a route not found, a thrown error, the status, the stop, the images, the web key and the event stream, and not on a page; `api_version` in the status; each version asked (the same one, newer minors, another major, malformed values, any letter case), the order of the check against the token, Host, Origin, URL and read-only checks and the body, and nothing called or begun on a refusal.
- `packages/service/test/api-requests.test.ts`: a fixture file for every method in `API_ROUTES` and no other, each calling its own method and recording an answer that is never `invalid_input`, and each body fitting its method's input schema.
- `apps/shipfr/test/api-requests-1.0.test.ts`: every fixture through the service over the real core, each method's on a fresh copy of the seeded project with a fixed clock: each answered as 1.0 answered it (a success stays one, a refusal keeps its category), with `ShipFR-API-Version: 1.0`.
- `apps/shipfr/test/api-version.test.ts`, on the built binary's service: the header and `api_version`, and a write asking for `1.1` refused with the project's files byte for byte the same, then answered asking for `1.0`. `service-lifecycle.test.ts`: `service status --json` with `api_version`, null with no service. `@shipfr/client`'s tests: the header on every request and on the event stream.

## 2026-12-10: The reference as built (SHIP-363.6)

Built as recorded: `packages/service/docs/openapi.json`, written by `pnpm api:reference` (`packages/service/scripts/api-reference.ts`), `GET /v1/openapi.json` (`OPENAPI_ROUTE` in `@shipfr/contracts`), `test/fixtures/api/versions.json` and `v1.0.json`. How it reads is in the [HTTP API guide](../../packages/service/docs/http-api.md#the-reference). Refinements, within the record:

- **One builder for the file and the route:** `packages/service/src/reference.ts` builds the document at run time from the code, so the route answers what this build has, byte for byte the file's. `BROWSER_METHODS`, `LOCAL_ONLY` and `BROWSER_ROUTES` moved from `app.ts` to `src/browser-routes.ts`, which both read.
- **Output names** come from a table in `reference.ts`, which a test checks against `ShipfrApi`'s declarations, since the service can't read TypeScript at run time.
- **zod's `readOnly` mark is left out of the bodies:** zod writes it for a `readonly()` value, and in a request OpenAPI reads it as "don't send this".
- **The six routes beyond the methods** carry `security` and `x-shipfr-browser` but no `x-shipfr-access`, which classes methods. Their failure statuses are the checks' (400, 401, 403, 422, 500), with the web key's 404 and 503; the methods and the images list every status.
- **The digest `versions.json` records covers `paths`, descriptions left out:** the routes, their inputs and guards, the things the minor goes up for. A new error code (allowed in a minor) or a reworded description changes the file, so the freshness test asks for `pnpm api:reference`, but not the digest, so no bump. `pnpm api:reference` adds a new version's entry and refuses to replace one. Each released fixture must have its version's recorded digest, and every recorded version but the current one must have a fixture, so a fixture can't be emptied or made again from a later build. The entry also pins the fixture's whole file (`fixture`, its SHA-256, recorded by the first `pnpm api:reference` after it is added), so its components (the error codes, the envelope) can't be edited either.
- **The compatibility test** (`test/api-compat.ts`) also fails on a removed or newly required parameter, an object closed to other keys, a read that became a write, a code removed or a category's status changed, a change to the envelope (`Outcome`, `Success`, `Failure`, `ShipfrError`), and a route no longer open to the token or the read token. A page's reach is left out: the web app is served by the same service, so it never meets another version. A route's new status is allowed (a new failure case, as a new code is); one it no longer answers fails.
- **Every guard change but a loosening fails,** wider than the record's "stricter" (revisions only). Each mode either reference names, and a call in none of them, is compared on its own: what it meets now against what it met, no guard if none applied (outside a guard's `when`, or on a route with none). Another class fails (`state` to `claim`, `no_write` to `claim`, a guard where there was none, `nextIssue`'s claim met outside `claim: true`), and so do a field renamed and a field a required revision reads that wasn't read before. Only a required revision made optional, a new optional field, and a mode or a whole guard removed pass: a client written for 1.0 can't tell what another class asks of it.
- **`local_only` is true for `GET /v1/web/key`** too: with the network setting on, a page gets the key from this machine's loopback only, as for the `LOCAL_ONLY` routes.
- **`nextIssue` has a guard:** `API_GUARD` now covers `GuardedMethod`, the writes and `nextIssue`, whose entry is `claim` `when: { claim: true }`, so the reference shows it. `listControls` with `runner` keeps no guard, as recorded.
- **The tightened replaces' hint** names the key on every surface and keeps the caller's project: ``Run `shipfr issue show ATL-42 --project ATL` and send its revision as expected_revision (--expected-revision in the CLI).``, `--project` only when the request named one.

What tests it:

- `packages/service/test/api-reference.test.ts`: the committed file equals what the code builds; `versions.json` records this version's digest; a route for every method and the six beyond; each method's access, guard, output name, and `security` as `API_ACCESS` and the browser's list say; every `$ref` resolves; every released minor's promises kept; and the comparator fails on a removed key, a new required key, an optional key made required, a narrowed enum, type or bound, a removed route, a read made a write, a status no longer answered, a changed status or category, and any guard change but a loosening (a new mode outside the guard's `when`, a guard where there was none, a new mode reading a new field included), while it allows a new method, an optional key, a wider enum, a new code, a new status and a loosened or removed guard; each released fixture has its version's recorded digest and its pinned bytes.
- `packages/service/test/openapi-route.test.ts`: the route answers the committed bytes to the token, the read token, a page and a page on the network, with `ShipFR-API-Version`, `application/json` and `no-cache`, runs no method, and keeps every check before it.
- `apps/shipfr/test/write-guards.test.ts` reads which calls need a blind case from `API_GUARD` and the reference (each class or mode that requires `expected_revision` where the schema leaves it optional), so a new one fails until it has a case over HTTP and the CLI, or names the test that covers it.

## 2026-12-10: The tested clients as built (SHIP-363.7)

Built as recorded: `apps/shipfr/test/mcp-real-clients.test.ts`, and the guide's [Connect an agent](../../apps/site/src/content/docs/docs/connect-an-agent.mdx) with its table of tested clients, the client sandboxes and the API reference's links. Refinements, within the record:

- **The clients tested,** on Linux x86-64 on 2026-12-10: Claude Code 2.1.341, Codex 0.169.1 and OpenCode 1.19.6. None of their listings needed an account or the network (each also passed with the network cut off). The 2026-12-03 macOS check, by hand and before read-only, is said in the guide as such, not as a row of the table.
- **OpenCode's entry is written by hand,** in the project's `opencode.json` as the guide shows, because `mcp setup` has no OpenCode client; its doctor runs without `--client`. Adding OpenCode to `mcp setup` and the doctor's client check is a new file writer, left for its own task.
- **Pi is left out** because its README (0.73.1) says it has no MCP ("No MCP. ... build an extension that adds MCP support"), and Cursor because its agent needs an account.
- **The client gets only the environment the test writes:** a temporary `HOME`, `CODEX_HOME`, `SHIPFR_HOME` and XDG folders, the caller's `PATH` behind the shim and `TMPDIR`. So the person's `CLAUDE_CONFIG_DIR`, `SHIPFR_AGENT` or `SHIPFR_ACTOR` never reaches a client, and no real client file is read or written. Claude Code's project server is approved with `enabledMcpjsonServers` in the temporary user settings.
- **The sandboxes the guide shows** are the clients' own: Claude Code's `Edit` and `Read` deny rules with its sandbox on and `failIfUnavailable` (Claude Code merges those rules into the sandbox's `denyWrite` and `denyRead`, and without `failIfUnavailable` it starts unsandboxed when the sandbox can't run), Codex's `read-only` sandbox, which covers the commands the model runs, not the MCP server Codex starts, and OpenCode's `permission` rules (it has no sandbox). Codex and OpenCode accepted the settings shown (`codex -c sandbox_mode=...`, `opencode debug config`) and refused a wrong value; Claude Code's are its own settings' names and descriptions. ShipFR's tests don't run them.

What tests it:

- `apps/shipfr/test/mcp-real-clients.test.ts`, for each client on `PATH` (skipped when absent, as in CI): `mcp setup <client> --write` (OpenCode's entry by hand), the client's listing (Claude Code's says "Pending approval" until approved, then connected; Codex's `--json` has the entry as written; OpenCode's says connected), and `mcp doctor` with every check passing and no warning; then the same with `--read-only` (`--replace`), the doctor's `access` check included. Each run prints the client's version and platform, and warns on stderr when the guide's table names another version for an installed client; with `SHIPFR_TEST_CLIENT_VERSIONS=1`, the run that refreshes the table, that fails instead, since clients update themselves often and a full check mustn't break for it. Tests that always run check that the guide's table names exactly the test's clients, each with a version, a platform and a date, and that every client in the test's list has its tests.

## 2026-12-26: Clients agree by API version, and a migration only adds (SHIP-421)

ShipFR's own MCP server and CLI required the service's exact release, so each upgrade cut off every running agent, though the API kept its promises. They now rely on the promise, as other programs do.

- **One rule, in core** (`serviceFit`): the same API major works together. The release says which is older, and the API's minor does between two builds of one release. The rule for each case is in [ADR 0004](0004-mcp-through-the-local-service.md#2026-12-26-a-service-of-another-version-ship-421).
- **The client says the lower of the two API versions** in `ShipFR-API-Version`, so an older service answers it.
- **`API_SINCE` says what each minor added:** methods, input keys and input values. A client looks there before it sends a call to an older service. A test compares the table with the released references, so an addition can't be left out.
- **It also says when an older answer would mislead** (`answer`, SHIP-582): the method and its input are the same, but a service before that minor gives a wrong result. No older service gets such a call, whatever the input. The references can't show this, so whoever fixes such a method adds it by hand.
- **`service.json` has two more keys** and stays schema 1: `api_version`, and `started` (whether ShipFR started it in the background, and with what settings).
- **Every failure carries its `category`.** A client that doesn't know a code goes by it, then by the HTTP status, so it never takes a failure for a success. Before this, the CLI exited 0 on such a failure.
- **Read-only connections follow the same rule,** where they refused every other version. They never replace a service, and still refuse one whose record has no read token.

**A migration of the runtime store only adds.** Two releases may now use `runtime.sqlite` at once: an older service that is still running, and a newer release's command. So a step may add a table, an index, or a column that is nullable or has a default. It may not drop, rename or retype anything, or change what a value means. A test holds the released tables and columns, and another migrates the file under an open handle.

**When a migration can't only add,** its release must not run beside the older one. Do one of these, and say so in the changelog:

- **Raise the API major** when the API changes with it. The two are then incompatible, and neither calls the other.
- **Refuse to run beside the old one** when the API stays the same: have `serviceFit` judge every release before that one incompatible, and migrate only when no older service runs. A person then stops the old service first.

The search index needs no such rule: it is rebuilt from the files, and a ShipFR that finds a newer one leaves it alone and searches in memory.

**How it is tested.** `apps/shipfr/test/old-session.test.ts` replays what each released `mcp start` really sent, across a restart into this build. `pnpm release:upgrade` runs the last release and this one against each other before a release ([releasing](../releasing.md#1-prepare-the-pull-request)).
