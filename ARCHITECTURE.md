# Architecture

How ShipFR is built, for a contributor who wants to find where a behaviour lives. Why each part is the way it is: the [architecture decision records](docs/adr/README.md). The rules for changing the code: [AGENTS.md](AGENTS.md).

- [The promise](#the-promise)
- [Shape](#shape)
- [Packages](#packages)
- [Data and state](#data-and-state)
- [The write path](#the-write-path)
- [Source-preserving edits](#source-preserving-edits)
- [Interfaces](#interfaces)
- [Web app](#web-app)
- [Website](#website)
- [Shipping](#shipping)

## The promise

The CLI, the MCP server and the web app are three windows onto the same records, revisions and rules. They work offline, over Markdown files a person can read and edit in any editor. Three things follow from that:

- **One engine holds every rule.** The clients are thin adapters; no rule is written twice.
- **The files are the source of truth.** The databases ShipFR keeps are a rebuildable index and the coordination state, never a hidden copy of the content.
- **No write is lost silently.** A stale write fails visibly, a claim has one holder, and an interrupted write is finished or undone.

## Shape

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
  <img src="docs/assets/architecture-light.svg" alt="The CLI, the MCP server and the web app reach one local service, which runs core over your Markdown files and SQLite. The CLI runs core in-process when no service runs.">
</picture>

<details>
<summary>The same diagram as text, with the ports</summary>

```text
     CLI                     MCP server                 Web app (browser)
      │                          │                             │
      │ in-process, or the       │ client                      │ client + live events
      │ client when the          ▼                             ▼
      │ service runs       ┌──────────── service (one per user, 127.0.0.1) ───────────┐
      └──────────────────► │ HTTP API, event stream, checks, serves the web app        │
                           └──────────────────────────┬────────────────────────────────┘
                                                      ▼
                           ┌──────────────────────── core ─────────────────────────────┐
                           │ commands and queries: projects, issues, docs, workflows,  │
                           │ claims, executions, search, ready work (no I/O)           │
                           │ ports: content, index, runtime, clock, ids, events        │
                           └──────────┬──────────────────────────────┬─────────────────┘
                                      ▼                              ▼
                           markdown + store adapters           node:sqlite
                           <project>/.shipfr/ and docs         index.sqlite, runtime.sqlite
```

</details>

- **core** is pure TypeScript: no filesystem, network, process or clock. Every operation is a command or a query there, over small ports that the store implements and tests replace.
- **The service** runs core with the real adapters, which `apps/shipfr` wires together, and is the single writer while it runs ([ADR 0003](docs/adr/0003-one-local-service-per-user.md)).
- **The CLI** uses the service when it runs. Otherwise it runs the same core in-process under the same lock files, so a one-shot command never needs a daemon and the two never write at once.
- **MCP** goes through the service and starts it when needed, so every agent shares one claim authority (only `health_check` answers in its own process when no service runs, and starts none) ([ADR 0004](docs/adr/0004-mcp-through-the-local-service.md)).
- **The web app** talks only to the service, through the client, and gets live changes from its event stream ([ADR 0005](docs/adr/0005-live-changes-from-the-local-service.md), [ADR 0007](docs/adr/0007-the-web-app-packaging-and-sign-in.md), [ADR 0023](docs/adr/0023-the-board-opens-without-signing-in.md)).

## Packages

```text
shipfr/
├── apps/
│   ├── shipfr/     the `shipfr` binary: wires the packages, routes each command, bundles the web build
│   ├── web/        the web app: React, TanStack Router and Query, Tailwind CSS, shadcn/ui over Base UI
│   └── site/       shipfr.dev, the website and docs: static Astro and Starlight, on the web app's tokens
├── packages/
│   ├── contracts/  shared types and constants: records, error codes, the API, the --json envelope
│   ├── markdown/   source-preserving frontmatter and body parsing, splicing edits, rendering the context pack
│   ├── core/       every rule, over ports
│   ├── store/      files, locks, atomic writes, the write journal, node:sqlite index and runtime store
│   ├── service/    the local service on Hono: HTTP API, token, browser checks, event stream, web assets
│   ├── client/     ShipfrApi over a fetch it is given, and the event subscription
│   ├── mcp/        the MCP server's tools over ShipfrApi
│   └── cli/        commands on Commander, human output, --json and exit codes
├── docs/adr/       architecture decision records
└── test/           shared test helpers: ports, timeouts, child environments and the real-home guard, stand-in programs, service and file-event checks
```

Dependencies point one way: `contracts` ← `markdown` ← `core` ← `store` ← `service`; `contracts` ← `client` ← `apps/web`; `contracts` ← `mcp` and `cli`; `cli` ← `apps/site`, at build time only, for the CLI reference. The web app also imports `@shipfr/markdown/wiki-links`, the wiki link syntax and resolver, which has no runtime import but the contracts, so the browser reads wiki links as the CLI and the index do ([ADR 0027](docs/adr/0027-connected-documents.md)).

`apps/shipfr` depends on every package but `markdown`, which it reaches through `core` and `store`, and serves the web app's build. It hands the CLI and MCP a client, so neither depends on `client` itself. What each package owns and must never do is the table in [AGENTS.md](AGENTS.md#packages-and-boundaries).

## Data and state

| State | Where | Authority | Recovery |
| --- | --- | --- | --- |
| Project content: descriptor, issues, milestones, epics, cycles, releases, saved views, comments, Git links, executions | `<project>/.shipfr/`, Markdown with YAML frontmatter ([the file format](docs/format/README.md)) | The source of truth | The files themselves, and Git |
| Documents | Folders and files the project mounts where they are ([ADR 0010](docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)) | The source of truth | The files themselves |
| Search index | `index.sqlite` in the data folder ([ADR 0011](docs/adr/0011-search-through-a-rebuildable-index.md)) | A projection | Delete it; it rebuilds from the files |
| Coordination: claims, executions, the write journal, idempotency receipts | `runtime.sqlite` in the data folder ([ADR 0009](docs/adr/0009-claims-are-leases-in-the-runtime-store.md)) | Authoritative for coordination | Kept; never treated as disposable |
| Registry, settings and agent profiles | `config.json` and `agents.json` in the data folder | Local to this machine | Register the projects and set the settings again |
| Activity: who changed what, 90 days | `activity.sqlite` in the data folder ([ADR 0024](docs/adr/0024-activity-is-a-machine-local-log.md)) | A history, local to this machine | Delete it; nothing else depends on it |

The data folder is `SHIPFR_HOME` when set (an absolute path, else every command is refused), otherwise the platform's convention: `~/Library/Application Support/shipfr` on macOS, `%LOCALAPPDATA%\shipfr` on Windows, and `$XDG_DATA_HOME/shipfr` (when it is an absolute path) or `~/.local/share/shipfr` on Linux. Project files never hold machine paths.

The ShipFR home (`~/ShipFR` by default) is a separate folder of project folders ([ADR 0016](docs/adr/0016-the-shipfr-home-and-repository-bindings.md)). Every file ShipFR writes is listed in [the data folder](packages/store/docs/data-folder.md).

## The write path

Every change, from any client, goes through one core command:

1. Resolve the project and the actor, ask Git which branch the project's checkout is on, and take the project lock. A branch switch since Git answered lets go of the lock and asks again ([ADR 0008](docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md)).
2. Settle any write a killed process left behind, then take the idempotency key, if the call has one.
3. Read the current bytes and their revision (a content hash). Check the expected revision, the claim and the workflow; a mismatch returns a typed conflict with the current revision.
4. Compute the new bytes as a splice of the original source, and record the planned write, with its key, in the journal.
5. Write a temporary file and rename it over the target.
6. Complete the journal entry and the key, and return the new revision. The search index catches up from the files' stamps on its next read.
7. Publish the change event that refreshes every connected client.

When the service starts, and before the next write to a project, an unfinished journal entry is finished or undone, so a crash at any step leaves every file whole. If the file changed since, the entry is held as blocked, and writes to that record fail with `conflict.write_interrupted` until one names the current revision ([the data folder](packages/store/docs/data-folder.md)).

## Source-preserving edits

- Frontmatter is parsed with the `yaml` package's document model, which keeps comments, key order and scalar style. Only the changed value is rewritten; every other byte stays.
- Bodies are read line by line for the positions of headings, sections and links; mdast reads a heading's text. An edit splices a byte range of the original; a syntax tree is never serialised back.
- Syntax ShipFR doesn't understand stays in the file untouched. A malformed file gets a diagnostic, and only unsafe writes to it are refused.

What an edit may change is the [editing profile](packages/markdown/docs/editing-profile.md).

## Interfaces

- **Errors** are one typed set in `contracts` (`conflict.stale_revision`, `not_found.issue`, `invalid_input` and the rest). Each client maps them once: CLI exit codes, MCP tool errors, HTTP statuses.
- **CLI:** noun-first commands (`shipfr issue create`); every command takes `--json` and returns the shared envelope ([output](packages/cli/docs/output.md)).
- **MCP:** the official TypeScript SDK on stdio; each tool returns the same envelope ([tools](packages/mcp/docs/tools.md)).
- **HTTP:** Hono with Zod-validated requests and Server-Sent Events, on 127.0.0.1 (on the local network too only when the person turns it on, [ADR 0022](docs/adr/0022-the-service-can-listen-on-the-local-network.md)), with a per-session token and a read token that calls only the reads ([ADR 0035](docs/adr/0035-read-only-agents-and-a-versioned-http-api.md)), Host, Origin and peer checks, and an owner check that refuses another OS user on this machine ([HTTP API](packages/service/docs/http-api.md)).

## Web app

A single-page app built with Vite and served by the service. It needs no sign-in (`shipfr open` opens its address, [ADR 0023](docs/adr/0023-the-board-opens-without-signing-in.md)), never sees the token, keeps server state in TanStack Query and updates it from the event stream. Its files and how they fit: [apps/web/docs/structure.md](apps/web/docs/structure.md). A second build of its `Markdown` component, `static/render.js`, is what `shipfr export site` renders read-only pages with, in the CLI's process ([ADR 0034](docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#rendering-and-links-call-10)).

## Website

`shipfr.dev` is `apps/site`: static pages from Astro, with Starlight for `/docs/`, Tailwind CSS and the product's tokens, in System, Light and Dark. Cloudflare Workers serves the built files; Workers Builds deploys each merge to `main` that changes the site's watch paths. It ships nothing to the `shipfr` package and makes no request to another origin ([README](apps/site/README.md)).

## Shipping

`shipfr` ships as one bundled npm tarball with no runtime dependencies, the web build inside it; its small entry turns on Node's compile cache before it loads the rest ([ADR 0002](docs/adr/0002-ship-shipfr-as-one-bundled-file.md)).

`pnpm release:pack` builds it and checks every bundled license; `pnpm release:smoke` installs it in a temporary prefix and runs it end to end with the network denied. Cutting a release: [docs/releasing.md](docs/releasing.md).
