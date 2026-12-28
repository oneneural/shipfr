# Doctor

How core answers `checkHealth`, what `shipfr doctor` prints, MCP's `health_check` and `POST /v1/checkHealth` give ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2)).
`health.ts` holds every check; the CLI, HTTP and MCP only carry its `HealthReport`.

## Read-only

Doctor writes no file, starts or stops no service, rebuilds no index, settles no journal and removes nothing.
Its reads are chosen so that they change no byte either:

- **The runtime store** (`runtime.sqlite`, write-ahead logged) is never opened through the store. `readJournal` opens it `immutable=1` when it has no `-wal` file, or an empty one; otherwise it copies the database and its `-wal` into a private temporary folder, reads the copy and removes it. A plain read-only open would make `-wal` and `-shm` files beside it.
- **The index** is read as `index status` reads it (`journal_mode` DELETE, so a read-only open makes nothing).
- **The other stores** are known by their headers only (`inspectDataFolder`, the store's `createDiagnosticsFiles`).
- **Projects** are read as `project show` reads them, with no claim reader and no index update.

The end-to-end test hashes every file of the data folder and the project (bytes, mode and modification time) before and after each form of the command.

## The ports

`HealthPorts` (optional on `Ports`; without it `checkHealth` is `internal`), next to `DiagnosticsPorts`:

- `ranIn`: `"cli"`, `"mcp"` or `"service"`, which the app sets for the process it composes.
- `shell`: the shell the fixes are written for, `"powershell"` on Windows (its default shell) and `"sh"` elsewhere or when none is given ([fixes](#fixes)).
- `inspectFolder()`: the data folder's kind (`folder`, `link`, `file`, `other` or none), mode and whether this user owns it; on Windows, for a folder, its access list (`acl`): `private`, `open` with the other accounts' SIDs and the `icacls` command that makes it private, or `unreadable` with the cause ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#2026-12-11-the-data-folders-access-list-as-built-ship-3646)).
- `schemas`: the runtime, index and activity schema versions this ShipFR knows.
- `readJournal()`: the write journal's unsettled entries (project, operation, file, `open` or `blocked`, started), or `unreadable`.
- `install` (none in the service's process): Node's version, `findShipfr()` (the `shipfr` on PATH and whether it is this one) and `readMcpClients(ask)` (Claude Code's and Codex's entries, read by `apps/shipfr/src/mcp-clients.ts`, the reader `mcp doctor` uses: one answer for each client, that of its worst entry; `mcp doctor --client` shows them all).

The store's `createHealthFiles(dataFolder)` and `findShipfr` give the first four.

## Which projects

- `--project <ref>` (`scope.project`): that project, or the error resolving it gives (`not_found.project`, say).
- In a project's folder: that project. In a folder that resolves to none (a copy, say: `copies` finds it), or with `--all`: every registered project, sorted by key, then path.
- An invalid `config.json`: no project. `data/registry` fails and says why; every other check still runs.

Install, data, service and index checks run every time.

## The checks

In this order, each `{ group, name, status, code, message, fix, details }`; `code` and `fix` are null when ok.

| Check | Status | Code | Fix |
| --- | --- | --- | --- |
| `install/node` | fail on a Node outside `^24.16.0 \|\| >=26.1.0` (`NODE_RANGE`; `details.range`) | `doctor.node_old` | Install Node 24 (24.16.0 or later) or Node 26.1.0 or later |
| `install/path` | fail with none on PATH; warn for another one first | `mcp.not_on_path`, `mcp.path_mismatch` | The PATH line, or put this one first |
| `install/mcp` | warn when an entry runs something else (a path has to lead to the `shipfr` on PATH or to this one), has an `env` that can make ShipFR run other code, is an older ShipFR's (Windows), or is in a file that ShipFR doesn't read (a project's Codex file, or a `.mcp.json` that links out of the project), or no client has one | `mcp.client_entry_differs`, `mcp.client_not_configured` | `shipfr mcp setup <client> --write`, or the command that repairs the entry and keeps its settings, then `shipfr mcp doctor` |
| `data/folder` | warn when not set up yet (no folder); fail when a link, another user's, open to others or not usable by you; on Windows, fail when its access list lets in anyone but you, SYSTEM and Administrators (`problem: "acl"`, `details.others`), skipped when it can't be read | `doctor.data_folder` | `shipfr project add` (or `--init`), `chmod 700 <path>`, the `icacls` command on Windows, or the owner to fix |
| `data/registry` | fail; warn, one per project, when the report leaves out a registered project whose descriptor is invalid | `store.registry_invalid`, `doctor.duplicate_uid`; the descriptor's first error (`details.project`) | The file to fix; `shipfr project unregister <path>`; the descriptor and line to fix |
| `data/stores` | fail or warn, one finding per problem | `doctor.store` (`details.file`, `details.problem`) | Upgrade, move the file away, `chmod`, or `chown` |
| `service/service` | warn | `service.unavailable` (`stale`, `owner_check`), `service.version_mismatch` | `shipfr service stop`, then `shipfr open` |
| `project/state` | fail when missing, invalid, read-only, or a record folder can't be listed | Its first error's code (`registry.project_missing`, a descriptor's diagnostic), or `io.failure` (`details.unreadable`) | `shipfr project relocate`, the file and line to fix, an upgrade, or `chmod u+rwx <folder>` (on Windows `icacls <folder> /reset`) |
| `project/format` | warn | `schema.upgrade_available` | `shipfr project upgrade --dry-run --project <KEY>` |
| `project/git` | fail | `project.branch_switched`, `project.git_unavailable` | `git -C <path> switch <branch>` |
| `project/copies` | warn | `project.copy_found` | `shipfr project add --attach` or `--fork`, run in the copy |
| `project/checkouts` | warn | `doctor.checkout_gone` (`details.gone`) | `shipfr project detach <path>` |
| `project/journal` | warn | `conflict.write_interrupted` | Run any write in the project: it settles first; for a fork left part-way (`details.forks`), `shipfr project add` in its folder |
| `project/bindings` | warn; `skipped` when a bound repository's folder can't be read or doesn't answer within half a second | `project.binding_stale` | `shipfr project unbind --local <key> --project <KEY>` |
| `project/reviews` | warn, in a fork | `doctor.fork_reviews` (`details.reviews`) | Approve again in the fork |
| `project/fork` | warn, one per record, in a fork | `doctor.fork_after` (`details.file`, `from`, `created_at`, `at`) | Remove it, or recreate it in the fork |
| `links/documents` | warn | `link.document_unresolved`, `link.document_ambiguous` | `shipfr doc links --problems --project <KEY>` |
| `links/documents` | warn, beside the finding above, when ShipFR fails to read a file | `file.unreadable` | Look at the file's last change |
| `links/records` | warn, one per link (`--links` only) | `doctor.link_unresolved` (`details.from`, `key`, `to`) | The file and key to fix |
| `index/index` | fail when damaged, foreign, newer, unreadable or without FTS5; warn when missing (ok with no project), older or behind | `store.index_unavailable`, `index.bypassed` | `shipfr index rebuild` |

- **`data/stores`:** the runtime store damaged or newer fails, the activity log damaged warns; any file in the data folder another user owns fails; a credential (`review.key`, `browser.key`, `holders/`, `service/service.json`) other users can reach warns.
- **Skipped:** a check whose input can't be read is `skipped` with `details.reason`; a read that throws skips only its own check, never the report. A project whose folder is gone fails `state`, and its other project and link checks are skipped (`missing`). In the service's process the three install checks are skipped (`in_service`).
- **Details** hold paths, counts and codes, at most 20 of a list (`DETAILS_MAX`), never a body, a token or a key.

## Fixes

A fix is a command a person pastes as it is, so it is written for `HealthPorts.shell` (`shell-words.ts`, [ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#2026-12-11-doctor-on-windows-as-built-ship-36414)):

- **A machine path in it** is joined with the system's separator (`MachinePaths.join`: `C:\work\atlas\.shipfr\issues` on Windows) and is one word of that shell (`shellWord`). sh: bare when plain, else single-quoted. PowerShell: bare when only letters, digits and `_ . : \ / ~ -`, which cmd takes bare too; else double-quoted, which PowerShell and cmd both read, unless it holds `$`, a backtick or PowerShell's curly double quotes, then single-quoted with each single quote twice (PowerShell only).
- **On Windows** `install/path` names `$env:Path = "$(npm prefix -g);$env:Path"` for the PowerShell profile, since npm puts `shipfr.cmd` in its prefix itself; `install/mcp` with no entry names Claude Code's local command through `cmd /c` ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#the-mcp-entry-on-windows-ship-197-call-11)) or Codex's setup; `project/state` gives a folder back with `icacls <folder> /reset`, which drops the folder's own access entries for those it inherits. The `chmod` and `chown` fixes need a file owner, which Windows doesn't give, so they never show there.
- **Proven** by `apps/shipfr/test/doctor.test.ts`, which runs each fix it plants as printed: in Windows PowerShell on Windows, in sh elsewhere.

What the copies checks judge ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#a-copied-project-attach-or-fork-ship-73-calls-6-7-8)):

- **`project/copies`:** a folder in the home holding the project's UID, registered elsewhere and not attached.
- **`project/checkouts`:** each attached checkout whose folder no longer holds the project's UID, which resolution skips.
- **`project/journal`:** also an open `project.fork` entry whose copy was forked from this project and whose new UID no entry registers (`readJournal` gives each fork entry's `planned` folder and former UID).
- **`project/reviews`:** checks seals without `review.key`'s repair (`createSealChecks`), so a looser key keeps its mode. In a fork, a carried review (its `project_uid` one of `forked_from`) that this machine's key can't check as the fork's, but a trusted key verifies as the original's. Trusted keys list projects by UID, so it doesn't count in the fork. A later review of the same issue that verifies here replaces it.
- **`project/fork`:** in a fork, each record under `.shipfr/` whose `project_uid` is a `forked_from` UID and whose `created_at` is later than that entry's `at`: the original made it after the fork, and a merge or a copy brought it. It lists `.shipfr/` and reads only its Markdown records, so only a fork runs it.

## Where it runs

- **CLI:** `shipfr doctor` runs `checkHealth` in its own process, never through the service (`routed-api.ts`), so it works with the service down and judges it from outside. It alone turns a report with a fail into `doctor.problems_found` (exit 5, `details.report`).
- **HTTP:** `POST /v1/checkHealth` runs in the service's process, `ran_in: "service"`.
- **`service/service` and versions:** a newer service of this API major is ok, and the line names both versions. An older one, or one of another major, warns.
- **MCP:** `health_check` goes through the service when one of this version runs, and runs in the MCP server's own process (`ran_in: "mcp"`) otherwise. Unlike every other tool's call, it never starts the service itself (`mcp-api.ts`, the `local` route), though `mcp start` starts one in the background as it begins.

## Speed

Without `--links` a run reads the registry, the data folder's headers, each project as `project show` does, the document link problems and the index status. Its budget is 3 s of CPU on the 19.7 fixture ([performance](../../../docs/performance.md)).
