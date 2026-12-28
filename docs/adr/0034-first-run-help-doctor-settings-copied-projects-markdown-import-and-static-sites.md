# ADR 0034: First run: help, completion, doctor, guided screens, settings, copied projects, Markdown import and static sites

- **Status:** Accepted, 2026-12-09, with the coordinator's go on SHIP-357's plan (calls 1-A to 12-A, as recommended, and the go note's three additions). Each part names the subtask that builds it. The grammar and help built 2026-12-09 by SHIP-357.2 ([as built](#2026-12-09-the-grammar-and-help-as-built-ship-3572)). The Markdown import built 2026-12-09 by SHIP-357.7 ([as built](#2026-12-09-the-markdown-import-as-built-ship-3577)). Completion built 2026-12-09 by SHIP-357.3 ([as built](#2026-12-09-shell-completion-as-built-ship-3573)). The empty screens and their three browser writes built 2026-12-09 by SHIP-357.9 ([as built](#2026-12-09-empty-screens-as-built-ship-3579)). Amended 2026-12-28 by SHIP-585 and SHIP-586 ([every secret named, and excluded pictures left out of a site](#2026-12-28-every-secret-named-and-excluded-pictures-left-out-of-a-site-ship-585-ship-586)). Amended 2026-12-29 by SHIP-711 ([a body nested too deep is shown as its text](#2026-12-29-a-body-nested-too-deep-is-shown-as-its-text-ship-711)).
- **Date:** 2026-12-09
- **Task:** SHIP-357.1, the first subtask of M5 slice 3, first run (SHIP-357); the format for SHIP-357.2 to SHIP-357.11 and catalog items SHIP-99, SHIP-147, SHIP-192, SHIP-193, SHIP-73, SHIP-232 and SHIP-202
- **Deciders:** the maintainers
- **Amends:**
  - [ADR 0001](0001-file-format-v1.md): the descriptor's `forked_from`
  - [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md): attached checkouts share the queue, which closes its out-of-scope SHIP-73 line
  - [ADR 0016](0016-the-shipfr-home-and-repository-bindings.md): a copy has a command
  - [ADR 0019](0019-importing-from-any-source.md): the `markdown` reader
  - [ADR 0020](0020-browser-writes.md): seven browser routes, all but one from this machine only, and `addProject` from a page without `init` (superseding part of its 2026-12-05 "Not `addProject`")
  - [ADR 0024](0024-activity-is-a-machine-local-log.md): three browser writes name the user
  - [ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md): `export site` beside `export archive`
  - [ADR 0032](0032-backup-restore-and-format-upgrades.md): call 7 holds through attach and fork
  - [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md): the web gets its settings screen, read-only

## Summary

A stranger who installs ShipFR gets going on their own. As decided:

- **One command grammar,** `shipfr <noun> <verb>`, with a few single-action words named in help. Nothing is renamed. A command table in the CLI drives help, completion and usage errors (call 1).
- **Help with a happy path and an automation example** for every noun. Bare `shipfr` says where to start.
- **Shell completion** for bash, zsh and fish, generated from the command table, and static: no ShipFR process runs at Tab (call 2).
- **Every error names the next step:** core's hint, or a fallback hint the CLI keeps for each code.
- **`shipfr doctor`** checks the install, the data folder, the service, every project, its links and the index, and says how to fix each problem. It never writes. The same check is an HTTP method, a browser route and an MCP tool, and `mcp doctor` keeps only what needs a live MCP connection (call 3, go note 2).
- **Every empty web screen offers the next step.** The browser can add a folder that already holds a project and mount docs, from this machine only, never initialising a folder; importing shows the exact command (call 4).
- **One settings screen** for the workspace and each project, read-only except the browser's preferences, archive and doc mounts, with the command for every other setting (call 5).
- **A copied project asks: attach or fork.**
  - An attached checkout shares the registered checkout's queue, as a Git worktree does (call 6).
  - A fork gets a new UID by an edit to one file, its descriptor, which also records `forked_from`. Every record keeps its `project_uid`, so links and verified reviews keep working (call 7).
  - A fork keeps its key (call 8).
- **Generic Markdown imports as issues:** a folder of files, or one file split by heading or by task item, on [ADR 0019](0019-importing-from-any-source.md)'s pipeline. SHIP-232 is narrowed to it (call 9).
- **`shipfr export site`** writes selected issues, docs and decisions as a read-only static site. Its links work, it has local search, and it makes no network request.
  - Rendering uses the web app's own Markdown component (call 10).
  - It is a folder, chosen by flags; a link outside the selection is plain text (call 11).
  - A secret in the selection refuses the export (call 12).
- **Format v1 holds.** The descriptor gains one optional key and a registry entry one optional key, and both are kept by the current release, as measured [below](#what-the-current-release-does-with-these-files).

| Part | Built by |
| --- | --- |
| The command table, the grammar in help, per-noun examples, the start text, usage errors naming their noun | SHIP-357.2 |
| `shipfr completion` | SHIP-357.3 |
| Fallback hints, the `internal` error's pointer | SHIP-357.4 |
| `shipfr doctor`, `checkHealth`, `health_check`, `doctor.problems_found`, the `doctor.*` findings | SHIP-357.5 |
| `checkouts`, `forked_from`, `project add --attach` and `--fork`, `project detach`, `detachCheckout`, `project.copy_found`, `meta.checkout`, `project.checkouts_changed` | SHIP-357.6 |
| `import markdown`, the `markdown` config keys | SHIP-357.7 |
| `shipfr export site`, `shipfr-site.json` | SHIP-357.8 |
| The empty states, `addProject`, `mountDocs` and `unmountDocs` as browser routes, `local_only` | SHIP-357.9 |
| `/settings`, the read routes it adds, `settings.changed` | SHIP-357.10 |
| The first-run journey end to end, the release smoke, the guide and the CHANGELOG | SHIP-357.11 |

## Context

The brief asks for this in these sections:

- 16.1: "Shell completion and discoverable help".
- 16.4: the `doctor` family, "Validate stores, links, indexes, and runtime health"; and "Publish supported capabilities rather than exposing empty commands".
- 16.9: "Help should include a minimal happy path and one realistic automation example".
- 7.3: "Guide the user toward adding a project, importing an existing backlog, or mounting documentation".
- 7.1: settings for the workspace and each project.
- 8.4: "A clone with the same project UID requires an attach-versus-fork decision. A fork receives new identity; an additional checkout attaches to the existing project".
- 21.3: generic Markdown, CSV and JSON importers.

The market research adds a selective static snapshot (SHIP-202).

What main (5616896d) does today:

- **The CLI** is Commander 15.1.0, built in `packages/cli/src/run.ts` by one `registerX` per command file. There is no command table.
  - `argv.ts`'s `commandOf` is a hand-written second copy of the grammar. It misses `doc`, `view`, `request`, `execution`, `control`, `activity`, `inbox`, several `issue` verbs and `project bind`, `unbind` and `upgrade`, whose usage errors therefore report `"command": "shipfr"`.
  - Only `shipfr --help` has a happy path and a `--json` example (`help.ts`). Noun help is Commander's default.
  - There is no completion.
  - Bare `shipfr` writes help to stderr and exits 2 with no envelope.
  - Every usage error hints "Run `shipfr --help` for usage."
- **The grammar** is mostly `<noun> <verb>`, with these exceptions:
  - Top-level words: `open`, `next`, `context`, `search`, `inbox`, `activity`, `workspace`, `diagnostics`, `home`.
  - Two duplicates: `next` and `issue next`; `context` and `issue context`.
  - `claim list` sits apart from `issue claim`.
  - Two aliases: `doc edit`, `import backlog`.
  - `mcp start`, which only MCP clients run, is listed for people.
  - `packages/core/src/backup.ts` hints "Run shipfr doctor", which doesn't exist.
- **Health checks exist in pieces, and none of them both judges and fixes:**
  - `mcp doctor`: PATH, project, agent, service, an MCP handshake and the client's configuration. It starts the service as a side effect.
  - `index status`.
  - `doc links --problems`.
  - The record link audit, for backups only.
  - Each project's diagnostics on load.
  - `service status`.
  - `shipfr diagnostics`, which collects facts.
- **The web** has no settings screen ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-commands) left it out).
  - First run creates a project in the home.
  - Adding an existing folder, mounting docs and importing are shown only as commands: `addProject`, `mountDocs` and every import are token-only (`BROWSER_METHODS` in `packages/service/src/app.ts`).
  - Empty states are written inline per screen. Several point only to a command when the page has its own button, and some point nowhere.
- **A copy** (a folder whose descriptor holds the UID of a project registered here at another path that still holds it) is `conflict.project_moved` for `project add` and for every command run in it.
  - The hint says to use the registered folder or remove the copy; `home.ts` says "give it a new uid first", and no command does that.
  - [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md) lets Git worktrees of the registered checkout share its queue, and left "attaching or forking a copied project" to SHIP-73.
  - Every record carries `project_uid`, checked against the descriptor (`validation.project_mismatch`).
  - Review and request seals cover `project_uid` ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).
  - `runtime.sqlite` keys executions by UID across all projects.
  - `--project` already takes a key, a UID or a path, and two projects with one key are `scope.ambiguous`.
- **Import:**
  - `csv` and `json` are built (SHIP-293.4); there is no generic Markdown reader.
  - Readers are a closed union: `ImportReader` in `packages/core/src/import-config.ts`, `importFile`'s reader, the service's schema and the CLI's loop.
- **HTML:** nothing renders it outside the web app.
  - The web renders Markdown with react-markdown and remark-gfm, never raw HTML (`apps/web/src/components/markdown.tsx`). It links issue and record references at render time.
  - Search runs only on the service. Neither export takes a selection.

## Decision

### Words

- **A copy:** a folder whose `.shipfr/project.md` has the UID of a project registered on this machine at another path, while that path still holds the project ([`placement.ts`](../../packages/core/src/placement.ts)'s `copied`).
- **The registered checkout:** the folder the registry entry's `path` names ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)).
- **An attached checkout:** a copy the person said is another checkout of the same project, listed in the entry's `checkouts`.
- **A fork:** a copy given a new UID, recording the UIDs it came from in `forked_from`.
- **A carried record:** a record file of a fork whose `project_uid` is one of the descriptor's `forked_from`.
- **A finding:** one check of `doctor`, with its status, code and fix.

### One grammar and help (SHIP-99; call 1)

#### The rule

`shipfr <noun> <verb> [ref] [flags]`.

- **Nouns** are the records (`project`, `issue`, `doc`, `milestone`, `epic`, `cycle`, `release`, `view`, `request`, `execution`, `control`, `agent`, `workflow`, `claim`) and the machine's parts (`service`, `mcp`, `index`, `import`, `export`, `backup`, `settings`, `completion`).
- **Single-action words** are a noun with one action, written alone: `open`, `search`, `inbox`, `activity`, `workspace`, `home`, `diagnostics`, `doctor`.
- **Shortcuts:** `next` and `context` stay as shortcuts of `issue next` and `issue context`, listed in help under "Shortcuts" and run alike.
- **Hidden but still run:** the aliases `doc edit` and `import backlog`, and `mcp start`, which MCP clients run.
- **Nothing is renamed or removed.** Every command, flag, `CommandName` and exit code stays.

#### The command table

`packages/cli/src/commands/table.ts` reads Commander's tree once, after registration. Each command gets these fields:

| Field | Holds |
| --- | --- |
| `path` | The words, for example `["issue", "show"]` |
| `name` | Its `CommandName`, for example `issue.show` |
| `group` | `projects`, `issues`, `planning`, `docs`, `agents`, `import-export`, `machine` or `shortcuts` |
| `arguments` | Name, required or not, variadic or not |
| `options` | Flags, whether each takes a value, and its fixed choices when it has them |
| `hidden` | True for aliases and `mcp start` |

Help, completion and usage errors read it, and `argv.ts`'s hand-written `commandOf` is replaced by a lookup in it. A test walks the table and the `CommandName` union both ways: each visible command has a name, and each name but MCP's `server.info` has a command.

#### Help

- **`shipfr --help`** lists commands under the groups, with the shortcuts last. Its "Start here", automation and exit-code blocks stay.
- **`shipfr <noun> --help`** ends with "Examples": two to six lines of happy path and one automation line (`--json` with `jq`), from one file per noun under `packages/cli/src/help/`. A test fails for a visible noun without one.
- **Bare `shipfr`** prints a start text to stdout and exits 0:
  - "Start here" (three lines);
  - what is registered ("No projects yet", or "3 projects; you are in ATL");
  - "`shipfr doctor` checks everything; `shipfr --help` lists every command."
  - With `--json`, it is the envelope `shipfr.start`, `data: { projects, current }`, where `current` is the project this folder resolves to, or null. It reads only, as `project list` does.
- **A noun without its verb** keeps exit 2 (usage), since scripts rely on it. Without `--json` it writes the noun's help to stdout. With `--json` it prints only the failure envelope (`"command": "shipfr"`, `invalid_input`, hint "Run `shipfr <noun> --help`."), where today it prints none.

#### Usage errors

`cli.usage` takes the command path from the table, so the message and hint name the noun:

```text
error: Unknown command 'lst' for issue. Did you mean list? (invalid_input)
hint: Run `shipfr issue --help`.
```

The code stays `invalid_input`, exit 2.

### Completion (SHIP-99; call 2)

- **`shipfr completion bash|zsh|fish`** prints a script for that shell on stdout. `shipfr completion --help` shows how to load it in each shell.
- **The script is generated from the command table:** commands, subcommands, flags and each flag's fixed choices (for example `--client`'s `claude-code` and `codex`). Hidden commands are left out. A flag whose values come from a project, such as `--status` (the workflow's states), `--project` or an issue ref, completes nothing.
- **Nothing runs at Tab.** The script is the whole answer; it never starts ShipFR, reads the registry or touches the network. Completing keys and IDs (call 2-B) is left out.
- **The script names its ShipFR version** in a comment. It is not versioned otherwise: load it again after an upgrade.
- **Command:** `completion` (`CommandName` `completion`). No API method, route or tool.

### Calm errors that name the next step (SHIP-99)

- **A hint for every code.** Core's hint wins when it gives one. Otherwise `packages/cli/src/next-steps.ts` gives a fallback hint for every `ErrorCode` in `packages/contracts/src/errors.ts`, for example:
  - `scope.no_project`: "Run `shipfr project add` in the project's folder, or pass `--project <key>`."
  - `service.unavailable`: "Run the same command again; with `--idempotency-key` a write runs once."

  The `--json` envelope's `hint` is that text, so it is no longer null for a known code. A test fails for a code that has neither a fallback nor a hint at every place core raises it.
- **`internal`** (exit 1) says "This is a bug in ShipFR." and hints "Run `shipfr diagnostics` and include the file in a report; nothing is sent."
- **Tone:** a message says what happened and, when true, that nothing was written. No stack trace reaches a person; [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6)'s log funnel keeps it.
- **No code is added, renamed or removed** for this; hints are text and may improve in any release.

### `shipfr doctor` (SHIP-147; call 3, go note 2)

#### The command

`shipfr doctor [--project <ref> | --all] [--links]`.

- **Scope:** in a project's folder, or with `--project`, it checks that project. Elsewhere, or with `--all`, it checks every registered project. Install, data folder, service and index checks run every time.
- **Read-only.** It never writes a file, never starts or stops the service, never rebuilds the index, never settles the write journal and never removes stale files. Reads never write (SHIP-45).
- **`--links`** adds the record link audit ([ADR 0032](0032-backup-restore-and-format-upgrades.md#the-link-audit)), resolved against the project itself. It is opt-in because it reads every document.

#### Findings

Each check gives one finding: `HealthCheck { group, name, status, code, message, fix, details }`.

- `status` is `ok`, `warn`, `fail` or `skipped`.
- `code` is the error or diagnostic code it found (null when ok).
- `fix` is a command or one step to take (null when ok).
- `details` holds facts such as paths and counts, never a body, a token or a key.

| Group | Name | Finds | Status | Fix |
| --- | --- | --- | --- | --- |
| `install` | `node` | Node older than 24.16.0 (`doctor.node_old`) | fail | Install Node 24.16.0 or later |
| `install` | `path` | `shipfr` not on PATH (`mcp.not_on_path`), or another install first (`mcp.path_mismatch`) | fail, warn | The PATH line to add |
| `install` | `mcp` | This project's MCP client entries for Claude Code and Codex: missing (`mcp.client_not_configured`) or different (`mcp.client_entry_differs`), read-only | warn | `shipfr mcp setup <client> --write`; then `shipfr mcp doctor` to test a live connection |
| `data` | `folder` | The data folder missing, a link, not owned by the user or not 0700 (`doctor.data_folder`) | fail | `chmod 700 <path>`, or the owner to fix |
| `data` | `registry` | `config.json` invalid (`store.registry_invalid`); two entries with one UID (`doctor.duplicate_uid`) | fail | The line to fix; `shipfr project unregister` for one of them |
| `data` | `stores` | `runtime.sqlite`, `index.sqlite` or `activity.sqlite` newer, damaged or not the user's; a credential file not 0600 (`doctor.store`, `details.file` and `details.problem`) | fail, warn | Upgrade ShipFR; `shipfr index rebuild`; `chmod 600 <file>` |
| `service` | `service` | Stale files; another version running (`service.version_mismatch`); `owner_check: "unavailable"` | warn | `shipfr service stop`, then `shipfr open` |
| `project` | `state` | `missing`, `invalid` or `read_only`, with each diagnostic code's count and files | fail | `shipfr project relocate`, or the file to fix |
| `project` | `format` | `schema.upgrade_available` | warn | `shipfr project upgrade --dry-run` |
| `project` | `git` | Paused on another branch (`project.branch_switched`); Git missing (`project.git_unavailable`) | fail | `git -C <path> switch <branch>` |
| `project` | `copies` | A copy of this project that `shipfr home` lists (`project.copy_found`) | warn | `shipfr project add --attach` or `--fork`, run in the copy |
| `project` | `checkouts` | An attached checkout that no longer holds the project (`doctor.checkout_gone`) | warn | `shipfr project detach <path>` |
| `project` | `journal` | An unsettled write (`conflict.write_interrupted`); an open `project.fork` entry for a folder not yet registered | warn | Run any write in the project: it settles first; for a fork, `shipfr project add` in its folder |
| `project` | `bindings` | `project.binding_stale` | warn | `shipfr project unbind --local <key>` |
| `project` | `reviews` | In a fork, reviews trusted only through a restored key, which don't verify there ([below](#fork-call-7)) (`doctor.fork_reviews`) | warn | Approve again in the fork, if they matter there |
| `project` | `fork` | In a fork, a carried record made in the original after the fork (`doctor.fork_after`) | warn | Remove it, or recreate it in the fork |
| `links` | `documents` | Unresolved or ambiguous document and wiki links (`link.document_unresolved`, `link.document_ambiguous`) | warn | `shipfr doc links --problems` |
| `links` | `records` | With `--links`: each record link that resolves nowhere (`doctor.link_unresolved`, `details.from`, `details.key`, `details.to`) | warn | The file and key to fix |
| `index` | `index` | The index `missing`, `older`, `newer`, `damaged`, `foreign` or `unreadable`; FTS5 missing; a project `stale` | warn, fail | `shipfr index rebuild` |

A check whose input can't be read is `skipped`, with `details.reason`. For example, the `project` checks are skipped for a project whose folder is gone, because `state` already fails.

#### The result

- **`HealthReport`:** `{ checks, summary: { ok, warn, fail, skipped }, projects: [{ uid, key, path }], ran_in }`, in the table's order, projects sorted by key then path.
- **Nothing failed** (warnings allowed): `ok: true`, exit 0.
- **Any fail:** `doctor.problems_found` (`validation_failed`, exit 5), with message "N problems found; nothing was changed.", hint "Run each fix above, then `shipfr doctor` again.", and `details.report` holding the whole `HealthReport`.
- **Human output:** an aligned `status group/name message` table, each `warn` and `fail` followed by a dimmed `fix:` line, then the summary.

#### Surfaces

- **`ShipfrApi.checkHealth(input: { scope, all?, links? })`,** in core over ports. Every client gets the same checks.
- **`checkHealth` always succeeds with the report** when it can run: failed checks are inside it, `ok: true`. HTTP and MCP answer that way.
- **CLI:** `shipfr doctor` runs `checkHealth` in the CLI's own process, never through the service, so it works while the service is down and judges the service from outside. Its `service` check reads `service/service.json` as `service status` does. The CLI alone turns a report with a `fail` into `doctor.problems_found` and exit 5.
- **HTTP:** `POST /v1/checkHealth`, a token route and a browser route, read-only, owner-checked, and `local_only` for the browser ([below](#browser-routes-added-amends-adr-0020)). It runs in the service's process.
- **MCP:** `health_check` (`project?`, `links?`), read-only, one more tool (77). Like every MCP call it goes through the running service when there is one, and runs in the MCP server's own process otherwise (`apps/shipfr/src/routed-api.ts`).
- **Where it ran decides three checks.** `install/node`, `install/path` and `install/mcp` judge the process that runs them:
  - **In the service's process** (HTTP, or MCP with a service running) they would judge the service's environment, not the caller's, so they are `skipped` with `details.reason: "in_service"` and the fix "Run `shipfr doctor` in a terminal". `service/service` then reports the service answering, with its version and `owner_check`.
  - **In the CLI's or the MCP server's own process** (`shipfr doctor`, or MCP with no service running) they run, and judge that process's environment: the terminal's, or the one the MCP client started the server with. `service/service` reads the service's files from outside, as `service status` does.
  - The report's `ran_in` says which: `"cli"`, `"mcp"` or `"service"`.

#### `shipfr doctor` and `shipfr mcp doctor` (go note 2)

Each check lives in one place, so a stranger never has to choose between two doctors:

- **`path`** moves from `apps/shipfr/src/mcp-doctor.ts` into core's health checks. `mcp doctor` calls it there.
- **The client entries** (`mcp`) are read by one reader in `apps/shipfr`, through a port. `doctor` and `mcp doctor` both call it, and neither writes.
- **The handshake** (spawn `shipfr mcp start`, initialize, list tools, call `server_info`) and the agent profile stay in `mcp doctor` only. They start processes and the service, which `doctor` never does.
- **`doctor`'s `mcp` finding names `shipfr mcp doctor`** as the step that tests a live connection. `mcp doctor`'s help names `shipfr doctor` for everything else.
- `docs/mcp-setup.md` and the guide say the same: run `shipfr doctor` first.

#### Speed

Without `--links`, a doctor run reads the registry, the data folder's file headers, each project as `project show` does, the index status and the document link problems. Its budget on the 19.7 fixture is 3 s of CPU, measured by `pnpm bench` once it is built ([performance](../performance.md)).

### Empty screens (SHIP-192; call 4)

- **One component.** `apps/web/src/components/empty-state.tsx` shows a title, one sentence and one action ([DESIGN.md](../../DESIGN.md#voice--content-strategy): "one short sentence and the next action").
  - The action is a button or link when the web can take the step.
  - Otherwise it is a `CopyCommand`.
- **No workspace project:** first run offers three ways in:
  - create a project (as today);
  - add a folder you have (in the web);
  - import a backlog: the command for your file, for `csv`, `json`, `markdown`, `backlog-md` and `bundle`, with a link to the guide.
- **A project with no issues** offers **New issue** (C) and the import commands.
- **No docs mounted** offers **Mount a folder**, in the docs screen and the overview's mounts.
- **Epics, cycles and releases** offer their page's own **New** button instead of a command.
- **Milestones, changelog, blocked, agents and ready work** keep a command, since [ADR 0020](0020-browser-writes.md) gives the browser no write for them.
- **Home, activity and inbox** link onward: to the board, to My work, or to **Clear filters**, a new control on activity's filtered empty state.
- **No format changes.** The screens' text is not a contract.

#### Browser routes added (amends ADR 0020)

| Method | Reach | Why |
| --- | --- | --- |
| `addProject` | browser, loopback only, as the user | Add a folder that already holds `.shipfr/project.md`, and answer the copy question in it ([below](#where-the-question-is-asked)) |
| `mountDocs`, `unmountDocs` | browser, loopback only, as the user | Mount and unmount from the docs screen and settings |
| `checkHealth`, `home`, `workspace` | browser, loopback only | The settings screen's health, home and data folder |
| `showSettings` | browser, any peer the service answers | The settings screen's limits and retention |

- **`addProject` from a page never initialises a folder.** A browser request with `init` is `invalid_input` ("Initialise a folder with `shipfr project add --init`."). The folder must already hold `.shipfr/project.md`. This supersedes [ADR 0020](0020-browser-writes.md#2026-12-05-the-browser-creates-a-project-in-the-home-ship-2993)'s "Not `addProject`", in a dated section there.
- **As the user.** `addProject`, `mountDocs` and `unmountDocs` join `NEEDS_USER` and `asBrowser` in `packages/service/src/app.ts`, as `createProject` did: for a browser request the service sets `actor` to the user it runs as, and a service that can't name its user refuses with the command to run instead. This amends [ADR 0024](0024-activity-is-a-machine-local-log.md)'s "none of these is a browser write", in a dated section there.
- **`local_only`.** A browser request for `addProject`, `mountDocs`, `unmountDocs`, `checkHealth`, `home` or `workspace` from a peer that isn't loopback is refused with `403 service.refused`, `details.reason: "local_only"`. With [ADR 0022](0022-the-service-can-listen-on-the-local-network.md)'s network listening on, that covers this machine's LAN address and every LAN peer.
  - The three writes reach the user's files and registry: `addProject` any folder on the machine, `mountDocs` a folder in a project, and `unmountDocs` the descriptor.
  - The three reads show the data folder, the home, the registry's paths, PATH, MCP client configuration and file modes, which a LAN peer has no need of.
  - Token requests are unchanged.
- **The page knows before it asks.** `RefusedReason` in `app.ts` gains `local_only`. The web's `accessOf` (`apps/web/src/state.ts`) treats it as that action's error, never as the whole app refused, so a LAN user keeps the board.
  - `GET /v1/service` gains `local`, true when the request came over loopback.
  - Off loopback, the page doesn't offer **Add a folder** or **Mount a folder**, shows their commands to copy instead, and the settings screen shows "Shown on this machine only" in place of health, home and data folder.
- **Every write keeps its revision.** `mountDocs` and `unmountDocs` take the descriptor's `expected_revision`, as the CLI's do, and the dialogs show the dry answer first.
- **Import stays off the browser** (call 4-C left out): a config file to edit and a dry run to read are the CLI's and an editor's work.

### One settings screen (SHIP-193; call 5)

- **Routes:** `/settings` (the workspace) and `/settings/projects/$ref`, one screen with a section list: **Workspace**, then each registered project. It is reached from the sidebar, the palette's `settings.open`, and a go-to key chosen with the shortcut table.
- **Workspace,** read from:
  - `home`: the ShipFR home (on this machine only);
  - `workspace`: the data folder and the registry's count (on this machine only);
  - `GET /v1/service`: port, network and `owner_check`;
  - `showSettings`: limits, and retention once SHIP-346.8 adds it ("not set up yet" until then);
  - `listAgents`: agent profiles;
  - `checkHealth`: health, each finding with its fix (on this machine only);
  - the browser's own preferences (theme, issue view), editable as today.
- **A project,** read from `showProject` and `showWorkflow`:
  - name, key, UID and description;
  - where it lives: path, home branch, attached checkouts and `forked_from`;
  - the workflow's states and categories;
  - doc mounts, with **Mount a folder** and **Unmount** (call 4);
  - repositories and this machine's bindings;
  - archive (as today).
- **Read-only except preferences, archive and mounts.** Each other setting the browser can't change shows the command that changes it, with a copy button, for example:
  - `shipfr settings set limits.document_bytes 2MiB`
  - `shipfr service set --network`
  - `shipfr workflow use software`
  - `shipfr project bind`

  [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-commands) kept `setSettings` token-only and out of MCP, so an agent can't raise its own limits through a browser route.
- **Narrowed:** brief 7.1's project "templates" and "custom fields" have no format in [ADR 0001](0001-file-format-v1.md). The screen says so in one line, and SHIP-193 is narrowed by a note at this record's merge (go note 3).
- **Live:** the screen refreshes on `project.edited`, `project.relocated`, `project.checkouts_changed` and a new event, **`settings.changed`** (`{ name, previous, value }`). `setSettings` publishes it, through the service only, as every event is.

### A copied project: attach or fork (SHIP-73; calls 6, 7, 8)

#### Where the question is asked

- **`shipfr project add`, run in a copy.** Today that is `conflict.project_moved`.
  - **At a terminal** (stdin and stdout a TTY, no `--json`), it asks:

    ```text
    ATL (uid 01a2…) is registered at ~/dev/atlas, which still holds it.
    Is ~/dev/atlas-2
      1) another checkout of ATL, sharing its issues, or
      2) a fork: a new project with its own issues from here on?
    ```

  - **Otherwise** it needs `--attach` or `--fork`. Without one it is **`project.copy_found`**, a new `ErrorCode` (`ambiguous_project`, exit 4), `details: { uid, key, registered_path, path, revision }`, where `revision` is the copy's descriptor revision. Its hint is "Run `shipfr project add --attach` to share ATL's issues, or `--fork` to make a new project." Nothing is written.
- **`AddProjectInput`** gains three optional keys:
  - `copy`: `"attach"` or `"fork"`;
  - `expected_revision`: the copy's descriptor revision, required with `copy: "fork"` (the CLI passes the one it read before asking, and `--fork` without a prompt reads it first);
  - `name`: the fork's new name, with `copy: "fork"` only.

  A `copy` for a folder that isn't a copy, `expected_revision` without `copy: "fork"`, or `name` with `init` and `copy` both, is `invalid_input`.
- **Every other command run in a copy** still refuses with `conflict.project_moved`. Its hint becomes "Run `shipfr project add` here to attach this checkout or fork it."
- **`project relocate`'s copy refusal** (`conflict.project_present`) hints the same.
- **`shipfr home`, `doctor` and the web's add dialog** ask or point the same way.
- **Unchanged:** a Git worktree of the registered checkout stays [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)'s, with no question. A copy whose project isn't registered here is simply added.

#### Attach (call 6)

- **The registry entry gains `checkouts`:** a list of `{ "path": <absolute real path>, "added_at": <UTC timestamp> }`, sorted by path. It is written under the registry lock, keeping every other key, unknown ones included. Absent means none.
- **Resolution.** `resolveProject` treats a folder inside an attached checkout as [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)'s worktrees are treated: the scope is the registered entry, and every read and write goes to the registered checkout's `.shipfr/`.
  - The human project line adds "(from checkout `<path>`)".
  - `--json` adds **`meta.checkout`** (the attached path), beside `meta.worktree`.
- **The attached folder's own `.shipfr/` is ignored while ShipFR runs,** as a worktree's is. Hand edits there arrive only if that folder's changes reach the registered checkout another way (a merge, a copy), and then they are an outside change.
- **Attach says what it hides.** Its answer lists `differs`: each path under `.shipfr/` whose bytes differ between the copy and the registered checkout, or that only one holds, at most 50 with a count of the rest. When the list isn't empty, it warns `project.checkout_differs` ("N files in this checkout's .shipfr/ differ from the registered checkout's and will be ignored"). At a terminal the question shows the count before the answer.
- **It works with or without Git:** a second clone, a copied folder or a synced folder.
- **The rules:**
  - A path is in at most one place in the registry: never both an entry's `path` or binding and a checkout (`conflict.path_registered`).
  - A checkout whose folder no longer holds the project's UID is skipped in resolution (so the folder resolves as if not attached), reported by `doctor` (`doctor.checkout_gone`), and kept in the file until detached.
  - `project relocate` run in an attached checkout moves the entry's `path` there and lists the old registered path as a checkout, since it still holds the project. When the two `.shipfr/` folders differ, the move would make the attached copy's files the queue, so it is refused with **`conflict.checkout_differs`**, a new `ErrorCode` (`conflict`, exit 4), `details.differs` as attach lists them, unless the person confirms at a terminal or passes `--accept-differences`. Nothing is written on a refusal.
  - An entry holds at most 32 checkouts; a 33rd is `invalid_input`, naming `shipfr project detach`.
  - Unregistering the project removes its checkouts with it.
- **Detach:** `shipfr project detach [path]` (`CommandName` `project.detach`; `ShipfrApi.detachCheckout`, `POST /v1/detachCheckout`, token only) removes one checkout. It writes nothing in either folder.
- **Event:** attach and detach publish **`project.checkouts_changed`** (`{ project, checkouts }`).
- **Never two entries with one UID:** attach adds none, so [ADR 0032](0032-backup-restore-and-format-upgrades.md)'s call 7 holds.

#### Fork (call 7)

- **The descriptor gains `forked_from`:** a YAML list, newest first, of mappings `{ uid, at }`: a former UID (lowercase) and when the fork was made (a UTC timestamp). A fork of a fork lists its parent, then the parent's `forked_from`. It is optional; absent means none.
- **`project add --fork [--name <name>]`,** or answer 2, writes one source-preserving edit to the copy's `.shipfr/project.md`. It makes three changes, and every other byte is kept:
  1. `uid` becomes a new UUIDv7;
  2. `forked_from` is inserted after `uid`, or prepended to when present;
  3. `name` changes only when `--name` is given.
- **How the edit is written:**
  1. `copy_found`'s `details.revision` is the descriptor's revision, sent back as `expected_revision`. A descriptor changed after the prompt is `conflict.stale_revision`, nothing written.
  2. Under the new UID's project lock, it opens a journal entry (operation `project.fork`, the descriptor's path, both revisions, the copy's folder), then writes the descriptor.
  3. It registers the folder under the registry lock, then ends the entry. Event `project.added`, with `forked_from` in its payload.
- **A fork killed part-way:**
  - **Before the descriptor was written:** the folder is still a copy, and the entry names an unregistered UID. Open entries are kept by project UID (`interruptedWrites`), and the folder still holds the old one, so the runtime store gains a lookup of open `project.fork` entries by the folder they record (`openForks(path)`), which `project add` calls in a copy. `project add` run in that folder settles it (the descriptor still holds the old revision, so the entry ends with nothing written) and asks again.
  - **Between the descriptor and the registry:** the folder holds a project with a new, unregistered UID. Nothing resolves it until `project add` runs there. That registers it, as for any unregistered project (it is no longer a copy), and settles the entry forward, since the descriptor holds the new revision. The project's first write would settle it too.
  - Until then, `settleOnStart` reports the entry `skipped` (`not registered`, as for any unregistered project's entry), and `doctor`'s `journal` check names the folder and `shipfr project add`.
  - **Tests:** a failure injected after the journal entry and before the descriptor write, and another after the descriptor write and before the registry write, each followed by `project add` in the folder, by a service start, and by `doctor`.
- **After a downgrade,** an older ShipFR (follows from the code, not measured) settles an open `project.fork` entry as any journaled file write, by the descriptor's revision, once the fork's UID is registered. Before that it leaves the entry open, as it leaves any unregistered project's.
- **Carried records are the fork's own.** Every reader that compares a record's `project_uid` with the descriptor's `uid` (issues, comments, milestones, executions, reviews, evidence, Git links, requests, controls, planning records) does it through one rule: the record belongs when its `project_uid` is the `uid` or is in `forked_from`. Any other `project_uid` is still `validation.project_mismatch`. New records get the new UID. A record's `project_uid` is never rewritten.
- **So nothing else is written, and nothing is lost:**
  - Issue UIDs, readable IDs, `blocked_by`, `parent_uid`, `milestone_uid` and the other record links, comments' `issue_uid`, document paths, wiki links and mounts are unchanged, and resolve inside the fork.
  - A review or request resolution sealed with this machine's `review.key` still verifies. Its seal covers its own `project_uid`, which didn't change.
  - Links from other projects keep naming the original by its UID, which is still registered.
  - A link entry in the fork naming another project by UID (`{ project_uid, issue_uid }`) keeps naming that project. Only bare UIDs resolve in the fork.
- **Imports carried into a fork.** An import's UIDs are named under the project's UID ([ADR 0019](0019-importing-from-any-source.md#6-identity-and-links)), which a fork changes. So `--verify`, resuming and a dry run of an import take as their project UID the first of the descriptor's `uid` and each `forked_from` UID under which the import's own records are found in the project (by the UIDs its plan names). With none found, they take the descriptor's `uid`. A carried import then verifies and resumes as before, and a new import in the fork names its records under the fork's UID. Tested with an import made, then forked, then verified, and a stopped import forked and resumed.
- **Records that arrive from the original later.** A fork is meant to diverge. If files the original makes after the fork reach the fork (a Git merge or a copy), they carry a `forked_from` UID and are read as the fork's own:
  - A readable ID taken on both sides is ADR 0001's duplicate readable ID error.
  - A review the original approved after the fork verifies in the fork with this machine's key and counts for the fork's gates.
  - `doctor` warns **`doctor.fork_after`** for each carried record whose `created_at` is later than its `forked_from` entry's `at`, with the fix "This came from the original after the fork; remove it or recreate it in the fork". Merging an original's `.shipfr/` into its fork isn't supported.
- **What starts fresh:** the fork has its own UID in the machine's stores, so:
  - no claims, no claim epoch, no receipts;
  - no activity;
  - its own index entry, built on first use;
  - its own project lock.
- **Executions carried from the original** have no runtime row under the new UID. They read as `orphaned` ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)'s state for a file with no row), or as their own outcome when the file ended them.
  - They can't be resumed in the fork: resuming needs their row.
  - A new execution gets a new UID, so `runtime.sqlite`'s `executions.uid` never collides.
- **The decisions given on this machine** ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)) are kept under the project's UID, so a fork starts with none and its carried reviews count by their files alone. So are the controls given here ([ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-control-given-here-outlives-its-file-ship-749)).
- **Trusted keys** ([ADR 0032](0032-backup-restore-and-format-upgrades.md#amendment-to-adr-0026-trusted-review-keys)) list projects by UID, so a review verified only through a restored key is `no_key` in the fork. That is the safe side, and `doctor` warns `doctor.fork_reviews`.
- **A fork made by hand,** by editing `uid` and adding `forked_from` the same way, is read the same. Editing `uid` alone leaves every carried record `validation.project_mismatch`, as today, and `doctor` names the command.
- **Backups and exports** carry `forked_from` as a descriptor key, byte for byte. A restored fork's identity is its new UID; [ADR 0032](0032-backup-restore-and-format-upgrades.md)'s identity check compares each record's UID and readable ID, never its `project_uid`, so a restore keeps carried records as they are.

#### A fork's key (call 8)

- **The fork keeps the key.** The key is fixed in v1 ([ADR 0001](0001-file-format-v1.md)), and every readable ID and issue file name carries it.
- **While both are registered:** every view warns `registry.duplicate_key`, and `--project ATL` is `scope.ambiguous`, whose candidates and hint ("Pass the project's path or UID to --project instead.") already say how to choose.
- **Inside each folder** the project resolves by path.
- **Changing a project's key is left out:** a later item, since it renames every issue file and readable ID.

### Generic Markdown import (SHIP-232; call 9)

**Narrowed.** `csv` and `json` were built in M3 ([ADR 0019](0019-importing-from-any-source.md#2026-12-05-as-built-ship-2934)). This record adds `markdown`, the last generic format the brief names. Named sources (Linear, Jira, Asana, GitHub) keep decision-48's rule, "in the order pilots ask"; none has asked. Their exports already import through `import csv` or `import bundle`. The guide gains recipes for Linear's and Jira's CSV exports on the `csv` reader. SHIP-232 is narrowed by a note at this record's merge (go note 3).

#### The command

`shipfr import markdown <path>` takes the bundle readers' flags: `--init`, `--dry-run`, `--apply`, `--verify`, `--name`, `--source-revision`, `--config-revision` and `--plan-revision`. Its `CommandName` is `import.markdown`.

- It runs on [ADR 0019](0019-importing-from-any-source.md)'s pipeline unchanged: read, map, plan, apply, and a level 1 check. The in-use rules (SHIP-293.3) apply, and a second run is `conflict.already_imported`.
- **Reader union:** `ImportReader` gains `markdown`, and `ImportFileInput.reader` becomes `"csv" | "json" | "markdown"` over `POST /v1/importFile` (token only, as today). There is no MCP tool and no browser route, as for every import.
- **`<path>`** is a folder or one `.md` file.
  - **A folder** gives every `*.md` file under it, sorted by path. Names starting with `.` and what is under them are skipped. A symbolic link is never followed.
  - A file over `limits.document_bytes` is refused for that file with `limit.exceeded`, listed in the report's `invalid`, and the plan fails, nothing written.
  - The files together are bounded by `limits.import_bytes`, as a bundle is (`limit.exceeded`, `limit: "import_bytes"`, with the bundle's hint to split the source), and a folder holds at most 10,000 Markdown files (`import.source_invalid`, `details.reason: "too_many_files"`). Both are checked while listing, before any file is parsed.
  - `ImportFileInput.file`'s description becomes "the file, or for `markdown` the folder or file, to read".
- **The source is only read.** The revision is a SHA-256 over each file's path, a line feed, its bytes' SHA-256 and a line feed, as the Backlog.md reader's revision is.

#### Records

| `split` | One issue per | Title | Body | Source ID |
| --- | --- | --- | --- | --- |
| `file` (default for a folder) | file | the mapped `title` key, else the first heading, else the file name without `.md` | the file after its frontmatter and that heading | the mapped `id` key, else the path relative to `<path>` |
| `heading` (default for one file) | heading of level `heading_level` | the heading's text | the section under it, up to the next heading of that level or higher | the mapped `id` key in that section's key lines, else `<file>#<n>`, the heading's position counted from 1 |
| `task` | top-level task-list item (`- [ ]`, `- [x]`) | the item's first line | its nested lines, unindented | `<file>#<n>`, the item's position counted from 1 |

- **Bodies are Markdown** (`body.format: "markdown"`), byte for byte apart from the removed heading or item marker and the indentation `task` takes off.
- **Text before the first split point** is not imported. It is listed as the lossy item `preamble`, with its file and line count.
- **Keys:**
  - In `file` mode, the keys are the frontmatter's.
  - In `heading` mode, they are the `key: value` lines that open a section, before its first blank line.
  - In `task` mode there are none.
  - Nested frontmatter keys are named as JSON paths are ([ADR 0019](0019-importing-from-any-source.md#2026-12-05-as-built-ship-2934)): joined with `.`, a `.` or `\` escaped with `\`.
- **Status:** the status the config's `statuses` maps is:
  - the value of the key mapped to `status`;
  - or, with no key mapped to `status`, the fixed word `open`, or in `task` mode `checked` and `unchecked`.

  `--init` writes these words with the workflow's first backlog state, or `"?"` when it can't decide.
- **Links:** a key mapped to `blocked_by` or `parent` names other records by source ID. A relative `.md` path to another imported file counts as that file's source ID. Body text, its links and its wiki links are never rewritten.

#### The config file

`.shipfr/imports/<name>.md`, `<name>` defaulting to `markdown`. It has [ADR 0019](0019-importing-from-any-source.md#4-the-per-import-config-file)'s keys, plus three:

| Key | Values | Default |
| --- | --- | --- |
| `source` | `markdown` | (required) |
| `split` | `file`, `heading` or `task` | `file` for a folder, `heading` for one file |
| `heading_level` | 1 to 6, used by `heading` only | 2 |
| `keys` | A mapping of each key found to one target: the CSV reader's targets (`id`, `key`, `title`, `status`, `priority`, `type`, `labels`, `assignee`, `created_at`, `updated_at`, `due`, `parent`, `milestone`, `blocked_by`, `url`, `estimate.points`, `estimate.hours`, `estimate.days`, `field`, `skip`) or `"?"`; `body` is refused, since the body is the text | written by `--init` |

- **Refused for `markdown`,** by name (`import.config_invalid`): `columns`, `paths`, `delimiter`, `list_separator`, `records`, `comments`, `attachments` and `relations`.
- **Coverage, as the file readers' rule is:** a key the source has and `keys` doesn't list, or a `"?"`, is `import.config_incomplete`; a key `keys` lists that the source lacks is `import.config_invalid`.
- **`--init`** lists every key with its count and up to three samples, matches targets by name, never overwrites the file, and answers `unmapped` and `stale` when it is there.
- **UIDs** are `<namespace>:issue:<source id>` under the project's UID, as every reader's are (in a fork, [as above](#fork-call-7)).

### A read-only static site (SHIP-202; calls 10, 11, 12)

#### The command

```text
shipfr export site [--output <folder>] [--title <text>]
  [--issues <ref>...] [--status <s>] [--label <l>] [--milestone <m>] [--epic <e>] [--cycle <c>] [--release <r>] [--view <ref>] [--all-issues]
  [--docs <mount-or-path>...] [--decisions] [--comments] [--allow-secret]
```

- **Issues:**
  - explicit refs;
  - the filters of `issue list` ([ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md)'s one query), which select every issue that matches;
  - a saved view;
  - or `--all-issues`.
- **Documents:** each `--docs` names a mount key or a path from the project root. `--decisions` adds the documents of the `decision` series.
- **Comments:** only with `--comments`, shown on their issue's page.
- **No selection** is `invalid_input`, naming the flags. Nothing is shared by accident.
- **CLI only,** in its own process. `ArchiveExporter`'s pattern is reused as `SiteExporter`: no HTTP route and no MCP tool, since it writes a path its caller names ([ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md#who-writes-it)). Its `CommandName` is `export.site`.

#### The folder (call 11)

- **The target:** `--output`, or `<project folder name>-site` in the current folder.
  - An existing path there is `export.exists`.
  - A target inside the project's `.shipfr/` is `invalid_input`.
  - The site is written to a hidden temporary folder beside the target and renamed into place. A failure removes it, and nothing is left.

```text
atlas-site/
  index.html                               the project's name, what was selected, the search box and its index, every page by kind
  issues/ATL-1.html                        one page per issue
  docs/docs/guide.html                     one page per document: docs/ + its path from the project root, .md becoming .html
  docs/decisions/decision-1-use-links.html
  assets/docs/flow.png                     each local image a selected page shows, at its path from the project root
  shipfr-site.json
```

- **An issue page** shows its ID, title, status, type, priority, labels, assignee, milestone, epic, parent and children, `blocked_by`, criteria, the body and, with `--comments`, its comments.
- **A document page** shows its title, ID, status and date when it has them, and the body.
- **No clock.** The pages and the manifest hold no time but the records' own, and each file takes the newest selected file's modification time. The same project and selection give the same bytes.

#### Pages work from `file://` with no server

- **Every link is relative and names a file,** never a folder: `../issues/ATL-1.html`, never `issues/`.
- **Nothing but images is a separate file,** so no page depends on how a browser treats `file://` origins (Firefox gives each file its own). Each page carries its CSS inline. `index.html` also carries the search script inline and the search index as data (`<script type="application/json" id="search-index">`, never run). Every other page links to `index.html` to search.
- **The search index** lists each page: ID, kind, title, page and up to 32 KiB of plain text (`plainText`).
  - Its JSON is written with `<`, `>` and `&` escaped as `\u003c`, `\u003e` and `\u0026`, and U+2028 and U+2029 as `\u2028` and `\u2029`, so no record text can close the `<script>` element or be read as markup. `JSON.parse` gives the same text back.
  - **Tested** with a record whose title and body hold `</script><img src=x onerror=alert(1)>`: the page has one `<script type="application/json">` element, no `<img>` outside the rendered body, and search finds the record by that text.
- **The search script** (no library) matches every word of the query as a prefix of a word in the ID, title or text, lowercased and NFC-normalised. It ranks a match in the ID, then in the title, then in the text, then by ID.
- **No request leaves a page.** Each page has `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-…'; script-src 'sha256-…'; img-src 'self' file:; form-action 'none'; base-uri 'none'">`, the hashes being those of its own inline style and script. Pages use system fonts.
  - A hashed `style-src` also blocks every `style=` attribute, so no page has one: the static mode renders a GFM table column's alignment as a class (`align-left`, `align-center`, `align-right`) that the inline CSS styles, and anything else the board styles inline gets a class the same way. The static rendering test fails on any `style=` attribute.
- **Tested** in the installed Chrome from `file://` (search, links, images, no request in Playwright's log). Firefox and Safari are checked by hand for SHIP-357.8 and recorded in its PR.
- **Light and dark** follow `prefers-color-scheme`, with [DESIGN.md](../../DESIGN.md)'s colour tokens.

#### Rendering and links (call 10)

- **Bodies are rendered by the web app's own `Markdown` component** through `react-dom/server`'s `renderToStaticMarkup`, in a build entry `apps/web/src/static/render.tsx`.
  - That entry takes records and a link map, and returns HTML strings. It imports nothing the web app may not (no core, store or `node:*`).
  - `apps/shipfr` bundles it and gives it core's records. So the site's Markdown is the board's: GFM tables and task lists, code, wiki links, issue and record references, with raw HTML still shown as text.
- **The component gains a static mode,** a prop the entry sets. In it:
  - images come from the site's asset map (`assets/...`, or alt text), never from `imageQuery`, so no `QueryClient` is needed;
  - Mermaid blocks render as their source in a code block (no `DiagramBlock`, no script);
  - no copy, anchor or append buttons, and no `AppendContext`;
  - no `style` attribute: table alignment and any other inline style become classes;
  - links come from the link map, by the rules that follow.
- **Tested** by rendering a fixture with an image, a Mermaid block, code, a heading, a wiki link, an issue reference and an aligned table through `renderToStaticMarkup` with no providers: no `<button>`, no `<script>`, no `style=` attribute, every `href` and `src` from the maps.
- **Links:**
  - A link whose target is selected goes to its page.
  - A link to a record or document not selected is plain text with the title "Not in this snapshot". It is never a broken link, and it is listed in the manifest's `left_out`.
  - `http`, `https` and `mailto` links stay.
  - Any other link is plain text.
- **Images:** a local image is copied to `assets/` when it passes `images.ts`'s rules: inside the project root, an allowed type, at most `limits.image_bytes`, never through a link. Otherwise it is its alt text, listed in `left_out`. A remote image (`http`, `https`) is always its alt text and listed in `left_out`, so no page loads anything from the network.

#### The manifest

`shipfr-site.json`, UTF-8 JSON indented by two spaces, ending in a line feed, its keys in this order:

| Key | Holds |
| --- | --- |
| `shipfr_site` | The format's version, `1` |
| `shipfr_version` | The ShipFR that wrote it |
| `project` | `uid`, `key` and `name`, from the descriptor |
| `title` | `--title`, else the project's name |
| `selection` | The flags as given: `issues` (`refs`, `query`, `view`, `all`), `docs`, `decisions`, `comments` |
| `pages` | Each page, sorted by path: `path`, `kind` (`index`, `issue` or `document`), `id` (null for the index and documents without one), `title` and `revision` (the record's file revision) |
| `files` | Every file but the manifest, sorted by path: `path`, `size` and `sha256` |
| `left_out` | Each record, document or image a page links to but the site doesn't hold, sorted: `target`, `kind` and `from` (the pages linking to it) |
| `allowed_secrets` | Each kind of secret of each page written with `--allow-secret`: `path` and `pattern`; empty otherwise |

**Versions:** `shipfr_site` stays `1` while keys are only added; renaming or removing one, or changing what one means, makes it `2`, as the archive's rule is. The pages' HTML, their CSS and the search script are not a format. A later ShipFR may change them freely.

#### Consistency and refusals

- **Each selected record is read once with its revision.** After the site is written, the revisions are read again; any difference is `export.changed` (conflict, retryable), and the temporary folder is removed.
- **Secrets (call 12).** A selected page whose text holds a secret ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-secret-patterns)'s detector) refuses the export with `content.secret`, `details: { path, field, pattern, line }`, before anything is written. `--allow-secret` writes it, names it in `allowed_secrets` and warns `content.secret_allowed`.
- **Never in a site:** claims, activity, execution runtime state, agent sessions, holder tokens, machine paths (the project's own path included), the index and unselected records.

### Error, diagnostic and event names at a glance

| Name | Kind | Category or status | Where |
| --- | --- | --- | --- |
| `project.copy_found` | new `ErrorCode`, and a `doctor` finding | `ambiguous_project` (exit 4) / warn | `project add` in a copy without an answer; `doctor`'s `copies` |
| `conflict.checkout_differs` | new `ErrorCode` | `conflict` (exit 4) | `project relocate` into an attached checkout whose `.shipfr/` differs |
| `doctor.problems_found` | new `ErrorCode`, the CLI's only | `validation_failed` (exit 5) | `shipfr doctor` with a failed check; `checkHealth` itself answers `ok: true` |
| `project.checkout_differs` | warning | | attach, when the copy's `.shipfr/` differs |
| `doctor.node_old` | finding | fail | Node below 24.16.0 |
| `doctor.data_folder` | finding | fail | the data folder missing, a link, not the user's, or not 0700 |
| `doctor.duplicate_uid` | finding | fail | two registry entries with one UID |
| `doctor.store` | finding | fail or warn | a store newer, damaged or not the user's; a credential file not 0600 |
| `doctor.checkout_gone` | finding | warn | an attached checkout that no longer holds the project |
| `doctor.fork_reviews` | finding | warn | a fork's reviews trusted only through a restored key |
| `doctor.link_unresolved` | finding | warn | with `--links`, a record link that resolves nowhere |
| `doctor.fork_after` | finding | warn | a carried record made in the original after the fork |
| `import.source_invalid`, `reason: "too_many_files"` | error | `validation_failed` (exit 5), as the code is | a Markdown folder of more than 10,000 files |
| `service.refused`, `reason: "local_only"` | error, a new reason | `store_unavailable`, answered 403 | `addProject`, `mountDocs`, `unmountDocs`, `checkHealth`, `home` or `workspace` from the browser off loopback |
| `project.checkouts_changed` | event | | attach and detach |
| `settings.changed` | event | | `setSettings` through the service |

`doctor.*` findings other than `doctor.problems_found` are not `ErrorCode`s: they are the `code` of a `HealthCheck`, typed as their own union in `packages/contracts`. The new `ErrorCode`s are `project.copy_found`, `conflict.checkout_differs` and `doctor.problems_found`. Every other code a finding carries is one ShipFR already has. No code is renamed or removed.

### Files and keys at a glance

| What | Where | Default | New in |
| --- | --- | --- | --- |
| `forked_from` (a list of `{ uid, at }`) | `.shipfr/project.md`, top level | absent | SHIP-357.6 |
| `checkouts` (at most 32 `{ path, added_at }`) | `config.json`, in a project's entry | absent | SHIP-357.6 |
| `source: markdown`, `split`, `heading_level`, `keys` | `.shipfr/imports/<name>.md` | as the table says | SHIP-357.7 |
| `shipfr-site.json` and the site's files | the folder `export site` writes | | SHIP-357.8 |
| The journal operation `project.fork` | `runtime.sqlite`'s write journal | | SHIP-357.6 |
| `local` | `GET /v1/service`'s answer | | SHIP-357.9 |

| Route, command or tool | Reach |
| --- | --- |
| `POST /v1/checkHealth`, `/v1/home`, `/v1/workspace` | token, and now browser from loopback only (reads) |
| `POST /v1/showSettings` | token, and now browser (a read) |
| `POST /v1/addProject`, `/v1/mountDocs`, `/v1/unmountDocs` | token, and now browser from loopback only, as the user |
| `POST /v1/detachCheckout` | token only |
| `shipfr doctor` (`doctor`), `shipfr completion` (`completion`), `shipfr project detach` (`project.detach`), `shipfr import markdown` (`import.markdown`), `shipfr export site` (`export.site`), bare `shipfr` (`shipfr.start`) | CLI, with each one's `CommandName` |
| `project add --attach`, `--fork` | CLI, and `copy` over HTTP and the browser |
| `health_check` | MCP (77 tools) |

### Versioning: format v1 holds

`schema_version` stays 1 in every project. The two additions follow existing rules:

- **`forked_from` is a new optional top-level descriptor key.** v1 keeps a key it doesn't know byte for byte and notes it ([ADR 0001](0001-file-format-v1.md#unknown-keys-and-extensions)).
- **`checkouts` is a new optional key in a registry entry.** `config.json` has kept unknown keys in an entry since it was introduced ([data folder](../../packages/store/docs/data-folder.md#the-registry-configjson)).

A fork read by an older ShipFR shows its carried records as invalid and refuses to write them (below). That is the safe side: nothing is changed or lost, and upgrading ShipFR restores them. Upgrade every copy of ShipFR that reads a fork.

### What the current release does with these files

Measured on 2026-12-09 with v0.12.0-pre.1, installed, in a temporary HOME and `SHIPFR_HOME`, on Linux. The project ATL had two issues, one blocking the other.

- **A copy** registered by `project add`: `conflict.project_moved` ("…so …/fork is a copy"), with the hint "use …/atlas, or remove this copy".
- **The copy as a fork,** made by hand: `uid` replaced and `forked_from` added after it (measured with a list of one UID, before the `{ uid, at }` form was settled in review; the release keeps any unknown key's value as written, whatever its shape).
  - `project add` registered it with the new UID, warning `registry.duplicate_key` ("--project ATL is ambiguous; use a path or UID").
  - `project show` noted `forked_from` as `metadata.unknown_key` and kept it.
  - `issue list` listed both issues as invalid files, `validation.project_mismatch` ("the file may have been copied from another project").
  - `issue edit ATL-1` was refused with `validation.failed` and wrote nothing.
- **`checkouts`** written into ATL's registry entry, naming a third copy:
  - `project archive` and `unarchive` rewrote `config.json` and kept it.
  - A command in that copy was still `conflict.project_moved`: the release attaches nothing.
- **`.shipfr/imports/markdown.md`** with `source: markdown`, `split` and `keys`:
  - `project show` reported nothing about it.
  - An import run under that name was refused with `import.config_invalid`, naming `split` and `keys` as keys it doesn't know. Nothing was planned.

What follows from the code, not measured:

- The current release has no `doctor`, `completion`, `project detach`, `import markdown`, `export site`, `checkHealth`, `health_check` or settings screen.
- Its web app ignores `settings.changed` and `project.checkouts_changed`, as it ignores any event type it doesn't know.
- A static site needs no ShipFR at all to open.

## Amendment to ADR 0001: `forked_from`

The descriptor gains `forked_from`, an optional list, newest first, of the UIDs this project was forked from and when (`{ uid, at }`, [fork](#fork-call-7)). A record whose `project_uid` is in it belongs to the project, as one whose `project_uid` is the `uid` does. Every other mismatch is still `validation.project_mismatch`, and a UID still never changes for a record. Only a fork, which makes a new project, gives a descriptor a new `uid`.

## Amendment to ADR 0008: attached checkouts

An attached checkout ([attach](#attach-call-6)) shares the registered checkout's queue as another worktree does, with or without Git, and reports itself as `meta.checkout`. This closes the out-of-scope line "Attaching or forking a copied project (another clone, a copied folder): SHIP-73". A folder in another repository, or outside Git, holding the registered UID is still `conflict.project_moved` until it is attached or forked.

## Amendment to ADR 0016: a copy has a command

The `registered_elsewhere` state's hint names `shipfr project add` in the copy, which asks whether to attach or fork it ([where the question is asked](#where-the-question-is-asked)). The accepted limit "Two clones of one repository on one machine are two repositories to ShipFR" still holds for repository bindings. A clone attached as a checkout shares the project's queue, not its binding.

## Amendment to ADR 0019: the `markdown` reader

Section 3's generic readers gain `markdown` ([generic Markdown import](#generic-markdown-import-ship-232-call-9)), on the same pipeline, config file and checks. SHIP-232's named sources keep decision-48's rule: built when a pilot asks, each from its own export file.

## Amendment to ADR 0020: seven browser routes

The browser gains four reads (`showSettings`, `home`, `workspace`, `checkHealth`) and three writes (`addProject`, `mountDocs`, `unmountDocs`), [above](#browser-routes-added-amends-adr-0020). Every one but `showSettings` is refused off loopback with `service.refused`, `reason: "local_only"`, and the three writes name the local user, as `createProject` does. `addProject` from a page only registers a folder that already holds a project, never with `init`. This supersedes the 2026-12-05 section's "Not `addProject`": the reach that section kept from pages, writing a descriptor into any folder, stays kept. Import, `setSettings`, `useWorkflow`, the home's change and the service's settings stay token-only.

## Amendment to ADR 0024: three browser writes name the user

`addProject`, `mountDocs` and `unmountDocs` become browser writes ([above](#browser-routes-added-amends-adr-0020)). For a browser request the service names the user it runs as, so their activity entries say who added a project or changed its mounts, as for the CLI. This amends the 2026-12-06 section's "none of these is a browser write".

## Amendment to ADR 0025: `export site`

`shipfr export site` sits beside `export archive` and `export bundle` in the `export` group. It keeps the archive's rules: the CLI's process only, no route or tool, never replacing a file, a change during the export caught as `export.changed`, and no clock. It writes a folder of HTML pages for a person to read, with its own manifest `shipfr-site.json` ([the manifest](#the-manifest)). It is not a way to move a project: the archive and the backup are.

## Amendment to ADR 0032: call 7 holds

Attach adds no registry entry, and a fork has a new UID, so the machine never holds two copies of one UID. A restore refused as `conflict.project_moved`, because the backup's UID is registered here with its folder present, is unchanged. Its hint gains one way out: restore the backup on another machine, copy the restored folder here, and run `shipfr project add --fork` in it, which keeps both projects on this machine under two UIDs.

## Amendment to ADR 0033: the settings screen

The web gains its settings screen ([one settings screen](#one-settings-screen-ship-193-call-5)). It shows the limits and retention read-only through `showSettings`, now a browser read, with the `shipfr settings set` command for each. `setSettings` stays token-only and out of MCP, and its changes are published as `settings.changed`.

## Calls

| # | Call | Chosen |
| --- | --- | --- |
| 1 | The noun hierarchy | A: keep every command; the rule `<noun> <verb>` with named single-action words; `next` and `context` as shortcuts; aliases and `mcp start` hidden. B, strict renames with deprecated aliases, breaks agents' instructions; C left help as it was |
| 2 | Completion's reach | A: static scripts from the command table. B, project keys and IDs through a hidden command, costs a Node start at each Tab; C, no completion |
| 3 | Doctor's surfaces and fixes | A: read-only with a fix per finding; the CLI in its own process, `checkHealth` over HTTP and the browser, MCP `health_check`. B, the CLI only; C, A with `--fix` |
| 4 | What the browser does on an empty screen | A: add a folder that holds a project (never `init`) and mount docs, loopback only, as the user; import as the command for your file. B, commands only; C, an import wizard too |
| 5 | The settings screen | A: one screen, read-only except preferences, archive and mounts, with each other setting's command. B made limits, retention, the network and the workflow browser writes |
| 6 | Attach | A: share the registered checkout's queue, recorded as `checkouts` in the entry. B moved the registration to the copy; C, two entries with one UID, breaks every first-match lookup |
| 7 | Fork identity | A: a new `uid` and `forked_from`; records keep their `project_uid`. B rewrote every record and broke sealed reviews; C, export and import into a new project, is lossy |
| 8 | A fork's key | A: kept; `--project` by path or UID. B renamed every issue file and ID |
| 9 | Which importers | A: the generic `markdown` reader, and CSV recipes for Linear and Jira. B added a built-in `linear` reader; C, one issue per file only |
| 10 | How the site renders | A: the web app's `Markdown` component through `renderToStaticMarkup`. B, a second renderer kept equal by hand |
| 11 | The site's form and selection | A: a folder; issues by refs, filters or a view; docs by mount or path; decisions as a flag; comments opt-in; no selection refused; links outside it as text. B, a zip; C, the whole project only |
| 12 | Secrets in a site | A: refused with `content.secret`, `--allow-secret` to go on. B masked them; C checked nothing |

The go note's additions:

1. SHIP-346.7 is merged, and SHIP-346.8's retention appears on the settings screen when it lands. Whichever of SHIP-346.8 and SHIP-357.10 lands second takes main first.
2. `doctor` and `mcp doctor` keep one place for each check ([above](#shipfr-doctor-and-shipfr-mcp-doctor-go-note-2)).
3. SHIP-232 (call 9) and SHIP-193 (templates and custom fields) are narrowed by notes at this record's merge.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **A command table read from Commander** | One source for help, completion and usage errors; Commander stays | **Chosen** |
| A declarative table that builds Commander | Cleaner, but rewrites every command file at once | Rejected |
| **Doctor in the CLI's own process** | Works with the service down; judges it from outside | **Chosen** |
| Doctor through the service, like `diagnostics` | One process, but a dead service can't report itself | Rejected |
| **`forked_from` and carried records** | One file changes; seals and links hold | **Chosen** (call 7) |
| Rewrite `project_uid` everywhere | No new key, but every file changes and sealed reviews fail | Rejected |
| **Attach as a shared queue** | ADR 0008's model, extended; one queue | **Chosen** (call 6) |
| Attach as a second live queue | Two queues to reconcile: the conflict ADR 0008 avoided | Rejected |
| **A folder of static pages** | Opens with a double click, from `file://` | **Chosen** (call 11) |
| A single HTML file | One file to send, but every page in one document and no per-page links | Rejected |
| **A search index as a script** | Works on `file://` | **Chosen** |
| A JSON index fetched at runtime | Refused by browsers on `file://` | Rejected |

## Consequences

What a user will notice:

- **`shipfr` alone and every `--help` say where to start,** and Tab completes commands after one `shipfr completion <shell>`.
- **Every error ends with a command or a step.**
- **`shipfr doctor` is the first thing to run** when something is wrong. It changes nothing, and an agent can run it over MCP.
- **Empty screens in the web offer the next step,** and on this machine a project folder can be added and its docs mounted without a terminal.
- **One settings screen** shows everything, and says how to change what the web doesn't.
- **A copied project asks instead of refusing.** A fork's Git diff is one file.
- **A Markdown backlog imports as issues,** and a snapshot of chosen work can be handed to anyone with a browser.

For the next tasks:

- Completing keys and IDs (call 2-B), `doctor --fix` (call 3-C), an import wizard in the web (call 4-C) and settings changed from the browser (call 5-B) can follow this record without a format change.
- Changing a project's key is its own item.
- Named import sources come when a pilot asks.
- Windows: `doctor`'s permission checks report `skipped` where the platform has no modes, until slice 5.

## 2026-12-09: The grammar and help, as built (SHIP-357.2)

Built as [decided](#one-grammar-and-help-ship-99-call-1), with these choices the decision left open:

- **Bare `shipfr` with a registry it can't read** fails as `project list` does (`store.registry_invalid`, exit 6, `command: "shipfr.start"`), rather than exit 0: the start text would otherwise say "No projects yet" over a broken `config.json`.
  With `--project` naming a project it can't show, it fails with that error; a folder in no project is `current: null`, exit 0.
- **The start text** names `shipfr doctor` only once the command table has `doctor` (SHIP-357.5), so it never points to a missing command.
- **`CommandName`** is `typeof COMMAND_NAMES[number]`, a constant table in `@shipfr/contracts`, so the table test walks both ways; `shipfr.start` is the one name added.
- **The table** takes a command's `CommandName` from its path joined with dots, with a short override list (`home` is `home.show`, `next` and `context` are `issue next`'s and `issue context`'s, `settings unset` reports `settings.set`); `issue evidence` reports `issue.evidence-list` without `--ac`.
  A Commander `preAction` hook gives every command its name before its action runs, so a usage error the action finds carries it.
- **Help:** `help [command]` is listed under This machine, so Shortcuts is the last group. Each shortcut's line starts with what it runs as (``as `shipfr issue next`: ``).
  An unknown word close to a hidden command (`shipfr mcp strat`) is still pointed to it.
- **`shipfr mcp` alone** writes its help to stderr, since stdout is the protocol's under `mcp`; every other noun without its verb writes it to stdout.

## 2026-12-09: The Markdown import, as built (SHIP-357.7)

Built as [decided](#generic-markdown-import-ship-232-call-9), with these choices the decision left open:

- **`--init`'s status words:** `open` goes to the workflow's first state, where a new issue starts; `unchecked` to its first `backlog` state, else its first state (the default Simple workflow has no `backlog` state); `checked` to its first `done` state; `"?"` when there is none.
- **`--init` on one file** writes `split: task` when the file has no heading of `heading_level` but has task items, so a TODO list needs no edit; the default when `split` is absent stays `heading`.
- **Key lines** (`split: heading`) are found after any blank lines that follow the heading, and every line of that first block must be `key: value`, or the section has none. They stay in the body.
- **Bodies** lose the blank lines at their start and end, and the line break that ends them; their line endings become LF, as in every ShipFR file.
- **`preamble`** counts the non-blank lines outside every record: before the first split point, a frontmatter in `heading` and `task` mode, a heading above the level with the text under it, and lines between task items. Its `records` is the number of files, its `values` each file with its line count.
- **A refused file** (over `limits.document_bytes`, not UTF-8, or with `split: file` a frontmatter that can't be read) is a record in the report's `invalid`, with `limit.exceeded` or `import.source_invalid`; `limit.exceeded` is now a `DiagnosticCode` too.
- **2026-12-09, review r1 (decision-63):** a record without the key mapped to `status` is not refused: key lines are optional in Markdown, unlike a CSV column, so it takes the word `open`, the workflow's first state. A CSV row with an empty status cell is still refused.
- **2026-12-09, review r1: key names.** Of a section's key lines, only a key ShipFR knows by name (as `--init` matches columns, `body` aside) or one the config's `keys` names is a key, so a one-line paragraph such as `Note: see the docs.` stays prose and blocks nothing.
- **2026-12-09, review r1: file names and links.** A Markdown file's name ends in `.md` or `.markdown`, in any case. A symbolic link under the folder (to a file or a folder, of any name, review r2) or an entry neither a file nor a folder is never followed and never silent: every mode's `source.skipped` names it (the CLI's `Not read` line), and the dry run and `--verify` list it as the lossy item `unread`.
- **The store's journal** read an interrupted `import.*` entry (and `issue.next`, `cycle.move-unfinished`, `workflow.create`) as damaged, so a killed import blocked every write. Its list of operations is now a table over the whole `KeyedOperation` union, and a killed `import markdown --apply` resumes.
## 2026-12-09: Copied projects, as built (SHIP-357.6)

As decided, with these details the decision left open:

- **Imports carried into a fork.** The first `forked_from` UID an import's records are found under names its record UIDs only (`namedUnder`); every file it writes and its report carry the fork's own `uid`.
  So `--verify` accepts a carried record's `project_uid` when it is one the project owns, and a resume takes a file the stopped run wrote before the fork as written when its bytes are the plan's with that `project_uid`. Files written by the resume get the fork's `uid`.
- **One folder, one change at a time.** A fork and an attach of the same folder both take the lock of the UID the folder holds, and read the descriptor again under it: a second fork finds it stale (`conflict.stale_revision`), an attach finds it no longer holds the project. The fork then takes the new UID's lock for its journaled write, and holds the original's lock until it is registered, so a write to the original project waits for the fork to finish.
- **Differences that can't be checked** (a `.shipfr/` that can't be listed) count as differences: attach warns `project.checkout_differs` without a list, and relocating into the checkout needs the same yes (`conflict.checkout_differs`, `details.differs` null).
- **A path in one place:** relocating to a folder drops it from the entry's checkouts on every path (the registered folder gone too), and `project bind` refuses an attached checkout's path (`conflict.path_registered`).
- **`forked_from` items** keep keys other than `uid` and `at` as written, as ADR 0001 keeps unknown keys.

## 2026-12-09: Doctor, as built (SHIP-357.5)

As decided, with these details the decision left open:

- **A registry that can't be read** fails `data/registry`, and no project is checked: the content store reads its limits from `config.json`, so nothing past the registry can be read the same way.
- **The service row's codes:** a stale `service.json` and a service owned by another user are `service.unavailable` with `details.problem` (`stale`, `owner_check`); another version is `service.version_mismatch`.
- **The index row's codes:** `store.index_unavailable` when it is damaged, foreign, newer, unreadable or without FTS5, and `index.bypassed` when it is missing, older or behind.
- **MCP's `health_check`** goes through a running service of this version, and otherwise runs in the MCP server's process. It never starts the service itself, though `shipfr mcp start` starts one in the background as it begins.
- **`project/reviews`:** a carried review that only a trusted key verifies stops counting as lost once a later review of the same issue verifies in the fork, so approving again clears the warning.
- **`project/journal` and a fork left part-way:** the runtime store's open `project.fork` entries name the copy's folder and its former UID, so the check runs for the project the copy was forked from, while the new UID is registered nowhere.
- **One check never ends the report:** a read that throws makes that check `skipped`, with the failure's code in `details.reason`. A record folder under `.shipfr/` that can't be listed fails `project/state` (`io.failure`), since every command reading it fails.
- **Doctor changes no mode either:** `project/reviews` checks seals without `review.key`'s repair, which would set a looser key back to 0600.
- **2026-12-09, a fresh machine is not a failure** (the coordinator's decision): with no data folder yet, `data/folder` warns that ShipFR isn't set up yet, with the fix `shipfr project add` (or `--init` to start one), and doctor exits 0. An absent index with no project is ok. The start text already names `shipfr doctor`.

## 2026-12-09: Empty screens, as built (SHIP-357.9)

As decided, with these details the decision left open:

- **Where `local_only` is checked:** one list of routes (`LOCAL_ONLY`), `checkHealth` and the three writes, checked as the request is let in, before its body is read, so a page elsewhere is refused even with a body that isn't JSON. Off loopback only with the network setting on, since off it every peer is loopback. A write's hint is the command to run on this machine.
- **`local` is optional** on `ServiceStatus`: only `GET /v1/service` answers it, never `shipfr service status`.
- **2026-12-09, review r1: no owner check, no browser writes.** Where the service has no owner check (Windows, or a UID it can't tell, [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md)), nothing says a page on this machine is the owner's, so a browser's `addProject`, `mountDocs` and `unmountDocs` are refused with `local_only` even from loopback, and `local` is false: the page shows the commands to copy.
- **2026-12-09, review r1: a page's revision is required.** A browser's `mountDocs` or `unmountDocs` without `expected_revision` is `invalid_input` (`details.field: "expected_revision"`); a token call may still leave it out, as the CLI's `doc mount` does.
- **2026-12-09, review r1: a departure, no dry answer.** "The dialogs show the dry answer first" is not built: the service has no dry run of `addProject`, `mountDocs` or `unmountDocs`, and none was added. The mount dialog and the unmount confirmation say what will be written (the mount, the file, the descriptor revision read) before anything is sent; Add a folder you have registers on its first submit, and a copy's question (`project.copy_found`) stops it before anything is written. A dry run for these writes is left for a later change.
- **A page names a folder by its whole path,** sent with `cwd: "/"`, as every page call is. The dialog says so before anything is sent: no `~`, no relative path.
- **The revision a dialog read is kept while it is open.** The mount dialog and the unmount confirmation send the descriptor's revision as it was when they opened, even after a live event moves it on, so a change made meanwhile is `conflict.stale_revision` with nothing written; the dialog then reads it again. Each attempt has its own idempotency key.
- **Where unmount is:** each mount on the overview, and a missing mount under the docs tree; the settings screen (SHIP-357.10) adds its own.
- **Empty sections too:** Home's sections, My work, the overview's sections and the issue list's no-match use the same component, as a section: a short title and one sentence.
- **The import commands** show each kind's first step (`--init`, or `--dry-run` for Backlog.md), with `--project` inside a project.

## 2026-12-09: The settings screen, as built (SHIP-357.10)

As decided, with these details the decision left open:

- **The go-to key is G then `,`,** the comma as settings goes in most apps; G then S was search's already. The shortcut and the palette's command share the ID `settings.open`. In a project, the sidebar's Settings, the key and the palette open that project's settings; elsewhere the workspace's.
- **`settings.changed` is a change with no project:** `project`, `issue`, `revision` and `fields` are null, and `name`, `previous` and `value` are the values in effect before and after. `setSettings` publishes it only when the value in effect changed (a set to the same value, or an unset of an unset setting, sends none), and the activity log doesn't keep it.
- **2026-12-09, review r1: a page is told no path.** `showSettings` answers any page, one on the network included, so a page's answer leaves out `path`, the data folder's `config.json`; a token call still has it, as the CLI shows it. The data folder and the home stay `local_only` through `workspace` and `home`.
- **This machine only is the service's refusal, not `local`.** `home` and `workspace` are browser reads refused off loopback with `local_only`, as `checkHealth` is, and read even where the service has no owner check, since they write nothing. The screen says "Shown on this machine only" with the command when a section's read is refused that way, and never uses `GET /v1/service`'s `local` to hide one: `local` says whether the page may write.
- **Live without a reload:** the limits and retention are read again on `settings.changed`, and health, the home and the data folder when the registry or a project's place changes (`project.added`, `restored`, `relocated`, `checkouts_changed`, `archived`, `unarchived`, `unregistered`; review r1), not on every `project.edited`, since health runs `doctor --all` and agents write milestones, views and mounts often. `GET /v1/service` is read afresh as the screen opens, since `shipfr service set` publishes nothing; Health has Check again.
- **The commands name their placeholders** (`<folder>`, `<workflow>`, `<name> --client <client>`) where the screen can't know the value, and a limit's command carries its value now. The browser test runs `--help` for each command shown and checks its words and flags.
- **The name and description show no command:** no command edits a project's name or description yet, so the screen points to its descriptor, `.shipfr/project.md`.
- **Archive** is the projects page's, shared (`useArchive`); unregistering shows its command.
- **A project's settings are in that project (review r1).** On `/settings/projects/$ref` the shell takes the project as current, as on its other views: the sidebar shows its views, the palette acts on it, and its Paused and Archived notices show, since they hold for the page's project.

## 2026-12-09: Shell completion, as built (SHIP-357.3)

Built as [decided](#completion-ship-99-call-2), with these choices the decision left open:

- **Fixed values the table didn't have.** No flag declared Commander's `.choices()`, and adding it would change those flags' errors. So the table's `VALUES` (`packages/cli/src/commands/table.ts`) names each flag's and argument's fixed values by command, mostly from the contracts' constants: `--direction`, `--sort`, `--layout`, `--priority`, `--isolation`, `--format`, `--kind`, `--state`, `--clear`, `--drop`, `--type` of `issue block`, `--status` of milestones and epics, `--client` of `mcp doctor`, `mcp setup <client>`, `settings set|unset <name>` and `workflow use|validate`'s presets.
  The `--clear` lists are the ones the commands check (`issue edit`'s, the part of it `issue bulk` changes, and `doc update`'s). A test fails for a key the table doesn't have, and for a value its command's `--help` doesn't name, so `settings set|unset` now describe `<name>` with every setting.
- **Comma lists:** a flag whose help says it takes values separated with commas (`--clear`, `--kind`, `--state`, `--drop`, `issue list --priority`) completes the value after the last comma too.
- **Paths:** a value whose placeholder is `<path>`, `<file>` or `<bundle>` completes file names, and `<folder>` folders; any other completes nothing.
- **What is offered:** hidden commands, `help` and the aliases are never offered, but an alias typed (`doc edit`) walks to its command's flags. `--json`, `--project` and `--help` go with every command; `--version` only with `shipfr` itself.
- **`--json`** gives `command: "completion"`, `data: { shell, version, script }`.
- **Loading:** help and the guide say `eval "$(shipfr completion bash)"`, since bash 3.2 reads `source <(...)` as empty; zsh's line is the same with `zsh`.
- **The scripts:** bash's uses `case` lookups, no associative arrays, so it loads in macOS's bash 3.2, and joins a `--flag=value` bash split at `=`. zsh's works sourced after `compinit` or saved as `_shipfr` in `fpath`, and keeps compsys's options. fish's walks `commandline` tokens; fish 4 reads `?` as itself in a pattern, so the script never relies on it.
- **Tests:** bash through `COMP_WORDS` and `COMPREPLY`, with a walk of the whole table; zsh through compsys on a terminal (`zpty`); fish through `complete -C`; a `shipfr` on `PATH` that fails the run if any completion starts it.

## 2026-12-09: Calm errors, as built (SHIP-357.4)

Built as [decided](#calm-errors-that-name-the-next-step-ship-99), with these choices the decision left open:

- **Every code has a fallback,** so the test (`packages/cli/test/next-steps.test.ts`) needs no list of raise sites: it fails on a code without one, on a hint that isn't plain sentences, and on a `shipfr` command or flag in a hint that the command table doesn't have.
- **One table for every client.** `NEXT_STEPS` and `withNextStep` are in `@shipfr/contracts`, beside `isRetryable`: the CLI's runner, MCP's envelope and the service's answers apply it, so a hint reads the same on each, and MCP's envelope equals the CLI's `--json` one. Applying it twice changes nothing.
- **A command that throws** is `internal` in a terminal, with no stack. Where stderr is a log (`service start --foreground`, `mcp start`), the CLI throws it on, so the crash handler logs it with its frames and the process exits, as a process serving must.
- **`internal` at the source.** The places that catch an unexpected error (core's `caught`, the service, MCP's server, service control, `mcp doctor`'s `mcp.no_tools`, the MCP client config's self-check) now say "This is a bug in ShipFR." in the message and point to `shipfr diagnostics` in the hint, so MCP and the web say what the CLI says.
  `withNextStep` adds the sentence to any other `internal` message.
- **The text and the envelope agree:** the CLI applies the hint before printing either.

## 2026-12-09: Two codes, and these routes in API 1.0 (ADR 0035)

[ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#amendment-to-adr-0034-two-codes-and-its-routes-in-10) adds `access.read_only` and `api.version_unsupported`, each with its fallback next step, as [calm errors](#calm-errors-that-name-the-next-step-ship-99) asks of every code. The routes this record added (`checkHealth` as a read, `addProject`, `mountDocs` and `unmountDocs` as writes, with `local_only`) are part of the HTTP API's version 1.0. Under a read-only connection `checkHealth` is answered and the three writes are refused.

## 2026-12-09: A page on the network is told no paths

`local_only` kept `home`, `workspace` and `checkHealth` from a page off loopback, so it couldn't learn the data folder or the machine's layout. A review of the settings screen found the other reads undo that: `listProjects` named the home and every project's folder, and nearly every answer names its project's folder in its project reference. So, in this record's terms:

- **Who:** a page off loopback is a request without the token, with the [network setting](0022-the-service-can-listen-on-the-local-network.md) on, from a peer that isn't this machine's loopback (this machine's own network address included), as for `local_only`.
- **What it is told:** no place on the machine ShipFR runs on. A project is named by its UID, key, name, state and location (in the home or a folder of its own). Paths relative to a project root, a document's or an issue file's, are kept: they say nothing of the machine.
- **Every answer, by field:** the service applies one rule (`packages/service/src/paths.ts`) to every answer such a page gets, the browser writes' included, and to `GET /v1/service`, the event stream's changes and the image route's refusals and an error a route throws, so a new read is covered as it is added.
  - A field that names a place (`path`, `folder`, `dir`, `root`, `checkout`, `cwd`, `worktree`, or a name ending `_path`, `_folder`, `_dir` or `_root`) whose value is an absolute path (POSIX, `~`, a Windows drive or a UNC share) answers `""`. That blanks a project's folder, its Git directory, its attached checkouts, its bound repositories' checkouts, an execution's worktree, the home, the data folder (`data_folder`, `listAgents`' `agents.json`, `indexStatus`' index file) and an event's project folder.
  - An absolute path in ShipFR's own words (`message`, `hint`, `fix`: an error's, a diagnostic's, an unreadable project's) reads "a folder on the machine ShipFR runs on", and `<folder>` in a command: a code span, or an `undo`. Core writes a folder into its words unquoted, so a place with a space in it is replaced whole: every place the answer names in a place field, the data folder and the user's home, and when the words name a path that isn't exactly one of the answer's places or the data folder, every place `listProjects` names, longest first, with a file under it, in one pass however many projects there are. The home never spares that lookup: it is a parent of most projects, and `/home/dana/My Projects/atlas` under it is a folder only the projects' places name whole. A path no place names is found by its shape, up to the next space.
  - What a person or an agent wrote is never changed: a body, a title, a document's `frontmatter`, an execution entry's `facts` and `fields`, and every field that neither names a place nor is ShipFR's words. A field that names a place is blanked only when it holds an absolute path, wherever it is (a document entry's, an agent's workspace), so nothing a page reads and saves back loses a byte, and a path someone wrote in a body is shown as written.
- **`""`, not a missing field:** the answer keeps its shape, so every client reads the same types. The web app shows "Shown on the machine ShipFR runs on" where a folder would be, names a project with no name by its key or UID, shows the descriptor as `.shipfr/project.md`, and its commands name `<folder>` (`git -C <folder> switch main`, `shipfr project detach <folder>`).
- **Unchanged:** a page on loopback, and every call with the token or the read token from anywhere, gets the paths as before: whoever holds a token got it from the owner's data folder. `home`, `workspace` and `checkHealth` stay `local_only`. What a call from another machine may send, a token's too, was narrowed 2026-12-26 ([ADR 0022](0022-the-service-can-listen-on-the-local-network.md#2026-12-26-another-machine-names-no-folder-of-this-one-ship-515)): it names a project by key or UID and no folder, and `local_only` also refuses the fields that hold one.
- **Tests:** a service test over the real core calls every read `API_ACCESS` classes `read` that a page may call, as a page on another machine, and finds no path under its machine's folders in any body (a project paused in a folder with spaces included), no absolute path in a field that names a place and no `~/`, and the same read from loopback differs only where a place was named; a read a page may call that the test has no input for fails it.

## 2026-12-28: Every secret named, and excluded pictures left out of a site (SHIP-585, SHIP-586)

`--allow-secret` is a person's word that what a site shows may be shared, so the export says all of it first.

- **Every secret, not the first of each file or page.** The detector runs over every selected file, every field of every page, and the text and attributes of every page as rendered, which is what a reader sees. So a token is found however its Markdown writes it (an escaped underscore, an entity, emphasis or a link inside it), in a comment and past the search index's first 32 KiB too.
- **The check is after the rendering,** which is in memory, and before anything is written, so a refusal still leaves nothing.
- **Named by file, kind and line,** never by value. One found only as shown is traced back to the line that writes it. One that no selected file writes, such as a milestone's title, is named by the page and its field.
- **The refusal** keeps `path`, `field`, `pattern` and `line` for the first, and `details.secrets` has every one, each with its `page`. The text names ten and says how many more.
- **With `--allow-secret`** each is a `content.secret_allowed` warning and an entry of the answer's `allowed_secrets`: `path` and `pattern` as before, with `field`, `line`, `source` (the project file, or null) and `count` when a line holds several of the kind.
- **A picture that a mount excludes** is left out ([ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-28-a-mounts-exclusions-hold-for-every-picture-that-leaves-the-project-ship-586)), and its entry in the answer's `left_out` has `reason: "excluded"`, as one the default exclusions leave out has.
- **The answer and the manifest differ on purpose.** `shipfr-site.json` lies in the site's folder and is published with it. It lists every kind of secret of each page, as `path` and `pattern` alone, and `left_out` with its three keys. A visitor learns neither the line and project file of a secret, nor that a name is one its owner keeps private. The person who runs the command gets both from its answer.

## 2026-12-29: A body nested too deep is shown as its text (SHIP-711)

[Rendering and links](#rendering-and-links-call-10) has the web app's `Markdown` component draw every body. Its library calls itself for each level of nesting, so one document with thousands of nested quotes, lists or emphasis failed the whole export, or kept it busy for minutes.

- **A body nested more than 100 levels deep is not drawn.** Its page shows its text, without formatting, links or pictures. The levels are counted before anything is drawn (`nestingOf`): quotes, list items, emphasis and brackets.
- **The count decides, never the time,** so the same selection still gives the same bytes. The limit is no setting: a text people write has fewer than ten levels.
- **A page the library fails on for another reason** is shown the same way, and the others are drawn.
- **What the text leaves out:** the addresses of the links, pictures and definitions that ShipFR reads in the body are cut from it. What the site leaves out is in `left_out`, as for a drawn page, and every secret check runs on the text.
- **The person is told:** one `file.unreadable` warning names the files. The manifest has nothing new.

## Sources

- The product brief, sections 7.1, 7.3, 8.4, 16.1, 16.4, 16.9, 21.3.
- SHIP-357's plan and its go (2026-12-09), in the tracker.
- The code on main at 5616896d, and v0.12.0-pre.1 for the measurements above.
