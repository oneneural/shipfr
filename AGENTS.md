# Working on shipfr

Rules for every agent and person building this repo. How we work, money, keys, Git and writing are in the workspace's AGENTS.md (`~/Projects/shipfr/AGENTS.md`) and are not repeated here. Keep this file short; add a rule only when a real problem needs it.

## What this repo is

The ShipFR product: one engine, three clients (CLI, MCP server, web UI) over Markdown files that stay the user's. The architecture is doc-3 in the tracker; the milestones are doc-1. Read [README.md](README.md) first.

## The tracker

ShipFR's own tracker is the ShipFR project SHIP, in the ShipFR home (`~/ShipFR/shipfr`): issues `SHIP-n`, its docs (`doc-n`) and the founder's decisions (`decision-n`). This repo is bound to it, so `shipfr` commands run in any checkout or worktree of this repo reach SHIP without `--project`. Coding agents get ShipFR's MCP server through the committed [`.mcp.json`](.mcp.json) (`shipfr mcp start`; `shipfr mcp doctor --client claude-code` checks it). Backlog.md under the workspace's `work/` is frozen: never write it.

## Docs

- **Three levels, checked on every task:** the repo root (`README.md`, `AGENTS.md`, `docs/`), each app (`README.md`, `docs/`) and each package (`README.md`, `docs/`).
- **A README is the short entry** at its level: what it is, how to run and test it, links. How it works goes in that level's `docs/`. Minimal, and current with the code.
- **Architecture decisions** are ADRs in `docs/adr/` (decision-6); how to write one and the index are in [docs/adr/README.md](docs/adr/README.md).
- **File format:** project and issue files follow [ADR 0001](docs/adr/0001-file-format-v1.md).

## Stack

- **Node 26 and pnpm 12, pinned** (`.node-version`, `packageManager`). TypeScript strict, ES modules only.
- **Erasable syntax only:** no enums, namespaces or parameter properties, so Node runs `.ts` by type stripping. Use `import type` and write `.ts` on relative imports; `tsc` rewrites them in `dist`.
- **No default exports, no `any` outside tests, explicit return types on public functions.** Each package has one public entry, `src/index.ts`.
- **Add a library with `pnpm add` in the package that uses it.** Versions several packages share go in the catalog (`pnpm-workspace.yaml`, used as `catalog:`). Internal packages are `workspace:*`. The one-day release-age gate stays on.
- **Add a package only when a task needs it.**

## Packages and boundaries

| Package | Owns | Never |
| --- | --- | --- |
| `contracts` | Types and constants every package shares: records, diagnostic and error codes, the API, the `--json` envelope | Has runtime dependencies or logic beyond constant tables |
| `markdown` | Finding and parsing frontmatter, revisions, splicing a change into the original bytes, adding a namespace under `extensions` or a key to a nested mapping in place, finding a body's `##` sections and planning a write to one, writing new files, a document's title, rendering the context pack within its budget ([editing profile](packages/markdown/docs/editing-profile.md)) | Reads or writes files; re-serialises YAML or Markdown; rewrites the body |
| `core` | Every rule: validation, scope resolution (repository bindings included), commands and queries over ports, what counts as a change made outside ShipFR, reading and editing acceptance criteria and Definition of Done ([criteria](packages/core/docs/criteria.md)), writing plans, notes and summaries as body sections ([sections](packages/core/docs/sections.md)), milestones and their progress ([milestones](packages/core/docs/milestones.md)), comments: their numbering, order and reads ([comments](packages/core/docs/comments.md)), the manual order and how a move ranks an issue ([order](packages/core/docs/order.md)), when a keyed write repeats, which paths are documents and where one may be written, record IDs and their numbering, what search indexes and when, how an issue is found by UID through the index's rows, which issues are ready, executions and their states, what goes in an issue's context pack, where the ShipFR home is and what `project create` makes there, how a Backlog.md folder maps into a project, is imported all or nothing, and is checked against the import ([import](packages/core/docs/import.md), [validation](packages/core/docs/validation.md), [documents](packages/core/docs/documents.md), [search](packages/core/docs/search.md), [ready work](packages/core/docs/ready.md), [executions](packages/core/docs/executions.md), [context](packages/core/docs/context.md)) | Imports `node:*`, the filesystem, the clock or an adapter; formats output |
| `store` | The filesystem adapters: the data folder, the registry, the ShipFR home's folders (`~/ShipFR`), the agent profiles (`agents.json`), project files, milestone files, comment files (created, never replaced) and documents (created and replaced in place, never through a link out of their mount), locks, the runtime store (`runtime.sqlite`: receipts, the write journal, claims and executions), execution files (`.shipfr/executions/`), the search index (`index.sqlite`, rebuildable), reading a Backlog.md folder for the import, writing the import's files with given bytes and undoing a failed run, the CLI's claim holder tokens, the service's files, MCP clients' configuration files (`mcp setup`), atomic writes and watching project folders and their mounts' folders ([data folder](packages/store/docs/data-folder.md)) | Decides a rule; writes during a read |
| `service` | The local service: the HTTP API over one `ShipfrApi`, its token, Host and Origin checks, the browser sign-in, serving the web app, request schemas, the event log and stream, the timers of watching projects, and lifecycle, settling interrupted writes as it starts ([HTTP API](packages/service/docs/http-api.md)) | Decides a rule; listens beyond 127.0.0.1; logs a body or the token |
| `client` | `ShipfrApi` over `fetch` to the service, transport failures as outcomes, and the event subscription | Imports `node:*`; retries a request |
| `mcp` | The MCP server: thirty-nine tools over one `ShipfrApi`, their input schemas, the envelope as each result, pagination, pinned protocol versions ([tools](packages/mcp/docs/tools.md)) | Finds or starts the service; reads `process` or files; decides a rule |
| `cli` | Commands, human output, `--json` envelopes and exit codes ([output](packages/cli/docs/output.md)) | Reads `process`; calls core or the store directly (only `ShipfrApi`) |
| `apps/web` | The web app the service serves: screens, routes, the query cache and live updates, on React, TanStack Router and Query, Tailwind CSS and shadcn/ui over Base UI ([README](apps/web/README.md), [ADR 0007](docs/adr/0007-the-web-app-packaging-and-sign-in.md)) | Imports core, the store, the service or `node:*`; sees the token; talks to the service other than through `client` |
| `apps/shipfr` | The `shipfr` binary: wires core, the store, the service, the client, MCP and the CLI; picks the service or in-process per command, and always the service for MCP; `mcp setup` and the `mcp doctor`'s checks, process start and handshake (ADR 0015) | Holds logic; `src/bin.ts` is the only file that reads `process` |

Dependencies point one way: `contracts` ← `markdown` ← `core` ← `store` ← `service` (core uses markdown, which reads no files, to parse a document); `contracts` ← `client`; `contracts` ← `mcp`; `contracts` ← `cli`; `contracts` ← `client` ← `apps/web`; everything else ← `apps/shipfr`, which serves the web app's build ([ADR 0003](docs/adr/0003-one-local-service-per-user.md) and [ADR 0004](docs/adr/0004-mcp-through-the-local-service.md): the CLI and MCP get the client through the app, not as a dependency).

- **Shared packages publish built ESM** (`dist/`) through `exports` with types. Never import another package's files by path.

## Tests

- **Test first.** Tests live in each package's `test/` folder and run as one Vitest project per package.
- **Test ports come from `test/ports.ts`** (4300 to 4399). A listener binds its port itself and moves to the next when it is taken; never probe a port and bind it later.
- **No real HOME, no network.** A test that needs files uses a new temporary folder, never the user's home. The run fails, naming the test, if a test reaches the real ShipFR home, `~/ShipFR` (`test/real-home.ts`, SHIP-282.3).
- **No service outlives its test.** apps/shipfr's `machine()` stops every service its data folder names, however it was started, after each test and again after the file; the run fails at its end, naming the test, if a service of this checkout it started still runs (`test/services.ts`, SHIP-280). A test that starts a service elsewhere stops it itself.
- **Timeouts.** A test that starts a process gets 60 s (`test/timeouts.ts`): every test and hook of apps/shipfr through the root `vitest.config.ts`, and a package's test or suite by taking `spawns` as its options. Every other test keeps Vitest's defaults (5 s, 10 s a hook), and a test sets its own only to go above them.
- **Speed budgets** for work that runs in the test's own process compare its CPU time (`process.cpuUsage`) with a plain baseline taken in the same run, not the wall clock, which a busy machine stretches (apps/shipfr `docs.test`).
- **File-event tests** (store `watch.test.ts`, apps/shipfr `events`, `external-edits`, `external-doc-edits`, `web-issues`, `web-issue-page`, `web-issue-comments`, `web-doc-live`, `web-workflow-live` and `web-milestone-live`) run after the rest of the suite, one file at a time, as the projects `store-watch` and `shipfr-watch` (`vitest.config.ts`), since the suite's own writes make a busy macOS `fseventsd` slow or drop events. Each wait for a file event is an arrival check (10 s) or a product speed budget (live changes within 2 s, or the documented 5 s when the system was late: the service logged that a stat check found the change, or a test's own `witness` heard it late and ShipFR had it within 2 s of that: apps/shipfr `liveChange`), and a failed one says what a file-event canary saw (`test/file-events.ts`). A test that waits for file events goes in those projects.
- **Browser tests** (`apps/shipfr/test/*web*`) use playwright-core with the installed Google Chrome, never a downloaded browser, against the built web app (`pnpm build:web`). Without Chrome they skip locally and fail in CI.
- **Fixtures are byte-exact** (`.gitattributes` marks `test/fixtures/` as `-text`; Biome and `.editorconfig` skip them). Never let an editor or formatter touch them.

## Checks

`pnpm check` runs, in order: `tsc -b` (build), `pnpm build:web` (the web app, which the browser tests drive), each package's `tsc --noEmit` over its source and tests, `biome ci` (lint, format, import order), `sherif` (package.json consistency), `knip` (unused files, exports and dependencies), then Vitest. It must pass before a pull request, followed by `pnpm release:pack` and `pnpm release:smoke` ([releasing](docs/releasing.md)), all run locally on macOS with the results recorded on the task. The CI workflow (`.github/workflows/ci.yml`, Ubuntu) is disabled on GitHub while the repo is private, to save Actions minutes, and is turned on again when it goes public (`gh workflow enable CI`); the Release workflow still runs on every tag.
