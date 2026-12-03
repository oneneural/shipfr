# MCP tools

`shipfr mcp start` serves these seventeen tools. Every result is the `--json` envelope of the matching CLI command ([output](../../cli/docs/output.md)), so an agent branches on `error.code` exactly as a script does.

## The tools

Every tool takes an optional `project`: a key (`ATL`), a UID or a folder path, as `--project`. Without it, the scope is the project the server's working folder is in (MCP clients start the server in their own folder). An agent in another Git worktree of a registered checkout's repository works on the registered checkout's queue, and each result's `meta.worktree` names its worktree; while the registered checkout is off its home branch, `issue_create`, `issue_edit`, `issue_claim` and `issue_renew` fail with `conflict.branch_switched` and reads carry a warning ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md), [output](../../cli/docs/output.md#from-another-git-worktree)).

| Tool | As | Arguments beyond `project` | `data` |
| --- | --- | --- | --- |
| `project_list` | `shipfr project list` | `limit?`, `cursor?` (no `project`) | `projects` (this page), `total`, `next_cursor` |
| `project_show` | `shipfr project show` | none | `ProjectDetail`, with the descriptor's `revision` |
| `workflow_show` | `shipfr workflow show` | none | `WorkflowView`: where the workflow comes from (`source`, `file` and its `revision`), its `states` in workflow order (`slug`, `label`, `category`, `order`, `next`, `requires`), `definition_of_done`, `valid` and `diagnostics` |
| `issue_list` | `shipfr issue list` | `status?` (a list of slugs or labels), `blocked?` (true: only blocked issues; false: only the others), `limit?`, `cursor?` | `IssueList` with this page's `issues` (each with its `revision`, `updated_at` and block), `total` (every issue file), `next_cursor` |
| `issue_show` | `shipfr issue show` | `ref` (ID in any case, or UID) | `IssueShow`: every field, the body, `blockers` (what it waits on) and `blocks` (what waits on it), each with `id`, `title` and `status`, linked `documents` (each with its `title`, or `resolved: false` and a `reason`), problems and `revision` |
| `doc_list` | `shipfr doc list` | `mount?` (a mount's key), `limit?`, `cursor?` | `DocList` with this page's `documents` (each with its `path`, `title` and `revision`), every `mount` with its state and count, `skipped`, `total`, `next_cursor` |
| `doc_show` | `shipfr doc show` | `path` (relative to the project root, as `doc_list` gives it) | `DocShow`: the document's `frontmatter`, `body`, `title` and `revision`, and `linked_issues`: the issues that link to it |
| `search` | `shipfr search` | `query`, `all?`, `limit?` (1 to 100, default 20), `cursor?` | `SearchResult` with this page's `hits` (exact ID, UID or path first, then text matches, each with a snippet and `highlights`), `total`, `next_cursor` |
| `issue_create` | `shipfr issue create` | `title`, `status?`, `priority?`, `assignee?`, `labels?`, `estimate?` (`{ "value": 2, "unit": "days" }`), `due?` (`YYYY-MM-DD`), `body?`, `idempotency_key?` | `IssueCreate`: the new issue with its `revision` |
| `issue_edit` | `shipfr issue edit` | `ref`, `expected_revision`, then any of `title`, `status`, `priority`, `assignee`, `due`, `labels`, `add_labels`, `remove_labels`, `documents`, `add_documents`, `remove_documents`, `estimate`, `body`; `idempotency_key?` | `IssueEdit`: `changes`, `previous_revision` and the new `revision` |
| `issue_block` | `shipfr issue block` | `ref`, `expected_revision`, `type` (`prerequisite`, `decision`, `environment`, `external` or `conflict`), `reason`, `next_action`, `owner?`; `idempotency_key?` | `IssueEdit`, the status kept |
| `issue_unblock` | `shipfr issue unblock` | `ref`, `expected_revision`; `idempotency_key?` | `IssueEdit`; `change: "unchanged"` when it wasn't blocked |
| `issue_dep_add` | `shipfr issue dep add` | `ref`, `on` (readable IDs or UIDs, at least one), `expected_revision`; `idempotency_key?` | `IssueEdit` with `dependencies`: `changed`, `already` and the `blockers` after it |
| `issue_dep_remove` | `shipfr issue dep remove` | `ref`, `on`, `expected_revision`; `idempotency_key?` | `IssueEdit` with `dependencies` |
| `issue_claim` | `shipfr issue claim` | `ref`, `lease_minutes?` (1 to 1440, default 60) | `IssueClaim`: `change` (`claimed`, or `renewed` when this session already held it) and the `claim` |
| `issue_renew` | `shipfr issue renew` | `ref`, `lease_minutes?` (default: the claim's own length) | `IssueClaim` with `change: "renewed"` |
| `issue_release` | `shipfr issue release` | `ref` | `IssueClaim` with `change: "released"`, or `none` when this session held no claim on it |

- **Values** follow the CLI's rules, checked by the same core: statuses, priorities, dates, estimate units, single-line text, labels. A bad value is `invalid_input` and nothing is written.
- **Clearing:** on `issue_edit`, `null` clears `priority`, `assignee`, `due`, `labels`, `documents` or `estimate` (as `--clear`); `labels: []` and `documents: []` clear those lists too. The title, status and body can't be cleared. A field left out is not touched.
- **Blocks** (SHIP-83, [ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#blocked)): when work can't go on, `issue_block` says why with a type, a note (`reason`), what unblocks it (`next_action`) and who acts next (`owner`); the issue keeps its status, and `issue_unblock` writes `blocked: false` and nulls. `issue_edit` doesn't take the blocked keys. A type outside the five is `invalid_input` with `details.allowed`.
- **Dependencies** (SHIP-76, SHIP-77, [ADR 0001](../../../docs/adr/0001-file-format-v1.md#dependencies)): `issue_dep_add` records that an issue waits on others of the same project, storing their UIDs in its `blocked_by`; `issue_dep_remove` takes them off. One already listed (or not listed) changes nothing and is in `dependencies.already`. Waiting on itself or closing a cycle is `dependency.cycle` with `details.cycle` (the path, each with `uid` and `id`); an issue of another project is `dependency.cross_project`, until cross-project dependencies arrive. Dependencies aren't fenced by a claim (decision-28). `issue_edit` doesn't take them. `issue_show` derives `blocks` from the project's files, so it is always current; a hand-made cycle or an entry that names no issue is a `link.cycle` or `link.unresolved` warning on the issue.
- **Workflows** ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#the-descriptors-workflow-key)): statuses are the slugs of the project's workflow, which `workflow_show` lists (the simple preset, `todo` to `canceled`, without one); `issue_list` and `issue_show` carry the same `states`. While the workflow is invalid (`valid: false`), every issue write is `workflow.invalid` with the reasons in `details.diagnostics`; reads go on. Choosing a workflow is a person's call, with `shipfr workflow use`, so no tool writes it. Nothing in a workflow file is ever run.
- **Labels** are real lists, so a label may contain a comma (the CLI can't name one).
- **Documents** are read where they are and never written over MCP: mounting is a person's choice, with `shipfr doc mount` ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)). A `path` outside the mounts, excluded, not Markdown, larger than 1 MiB or leading out through a link is `not_found.document` with `details.reason`, and ShipFR never reads that file ([documents](../../core/docs/documents.md)).
- **Links** (SHIP-13.4): `issue_edit` with `add_documents` links documents by their `doc_list` path, `remove_documents` removes links (one that no longer resolves too), `documents` replaces the list. An added path that is not a document now is `not_found.document` with `details.reason`, and nothing is written; the file gets the listed spelling. A link stored on the issue that no longer resolves is a `link.document_unresolved` warning on it, never an error. `doc_show`'s `linked_issues` is always current and never written to the document.
- **Search** ([ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md)) is always current: files changed since the last search are read again before it answers. It writes only ShipFR's own index, never a project file, so it is a read for an agent. Words must all match, `"a phrase"` matches in order, the last word matches as a prefix; nothing else is syntax. Open a hit with `issue_show` (its `id`) or `doc_show` (its `path`).
- **Annotations:** the eight reads are `readOnlyHint: true`; the writes and claim tools are `readOnlyHint: false, destructiveHint: false`; every tool is `openWorldHint: false`.

## Writes need the revision you read

`issue_edit`, `issue_block`, `issue_unblock`, `issue_dep_add` and `issue_dep_remove` require `expected_revision`: the `revision` from `issue_show` or an `issue_list` row (`sha256:` and the digest, or at least its first 12 hex digits). The edit applies only if the file still has it. Otherwise the result is `conflict.stale_revision` with `details.current_revision` and nothing is written: show the issue again, then decide whether to edit. With no field to change, `issue_edit` only checks the revision (`change: "unchanged"`).

A ShipFR write that was killed mid-way is settled when the service starts, or by the next write to the project. If the issue's file was changed by something else meanwhile, ShipFR leaves it alone and `issue_edit` on that issue is `conflict.write_interrupted` (`details` has the revisions and `idempotency_key`) until a call passes the issue's current revision: show the issue, then call `issue_edit` with that `expected_revision` (with a change, or none). Other issues are unaffected ([the write journal](../../store/docs/data-folder.md#the-write-journal)).

## Claims

Claim an issue with `issue_claim` before working on it, so no other agent or person takes it (SHIP-12.5, [ADR 0009](../../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md)). The claim is a lease: renew it with `issue_renew` before `expires_at`, and `issue_release` it when done.

- **Who holds it:** this MCP session. Each `mcp start` process makes its own random token, which no tool takes or returns, so two sessions are two holders even for one user. The claim is shown as the actor (`mcp start --actor`, else `SHIPFR_ACTOR`, else the OS user) and `via`: `mcp` and the client's name from `initialize` (`mcp claude-code`).
- **Someone else holds it:** `conflict.claim_held`, with the owner's `actor` and `via`, and `expires_at`, in `details`. Pick other work.
- **Your lease ended:** `issue_renew` is `conflict.claim_lost` with `details.reason` (`expired`, `released`, `revoked`, `superseded` when someone claimed it after yours ended, `reset` when the project's claims were reset or ShipFR recovered an interrupted write, or `never` when the claim isn't this session's). The hint ends with the `issue_claim` call to claim it again.
- **Changing the status or the block** (SHIP-12.6, SHIP-83): on a claimed issue only the session holding the live claim may set `status` with `issue_edit`, or call `issue_block` or `issue_unblock`; the server sends the session's claim with every edit. Otherwise the edit is `conflict.claim_held` or `conflict.claim_lost`, nothing is written, and `details.submitted` has the arguments you sent. The fence is checked before `expected_revision`. Other fields stay open, and an issue nobody holds is open to anyone.
- `issue_show` gives the current owner as `claim` (null when nobody holds a live claim).
- **When the session ends** (the client closes the connection), the server releases the claims it still holds. A session that crashes leaves them to expire. Revoking someone else's claim is a person's, with `shipfr issue revoke`.

## Safe retries

`issue_create`, `issue_edit`, `issue_block`, `issue_unblock`, `issue_dep_add` and `issue_dep_remove` take an optional `idempotency_key`: a new value for each intended change, such as a UUID (1 to 128 letters, digits, `.`, `_`, `:` or `-`), as `--idempotency-key` (SHIP-36). The same key with the same arguments is applied at most once: a repeat returns the first result, with the warning `idempotency.replayed` in `meta.warnings`, and writes nothing. The same key with other arguments, another project or the other tool is `conflict.idempotency_reused`. A call whose process was killed mid-write can be sent again with its key: the write is settled first, so it is applied once. Keys are kept for 7 days ([the runtime store](../../store/docs/data-folder.md#the-runtime-store-runtimesqlite)).

## Results

- `structuredContent` is the envelope: `schema_version`, `ok`, `command` (`project.list`, `issue.edit` and so on, as the CLI), then `data` and `meta.warnings`, or `error` with `code`, `category`, `message`, `hint`, `retryable` and `details`.
- The one `text` content block holds the same JSON, for clients that read only text.
- A failed call sets `isError: true`.
- There is no `outputSchema` yet; the records are described in [output](../../cli/docs/output.md).

## Checking arguments

The tools' JSON Schemas (with `additionalProperties: false`) are listed in `tools/list`, but the SDK's own check is not used, since it answers a wrong shape with bare text and no code. Each tool checks its arguments itself: a missing or unknown key, or a value of the wrong type, is `invalid_input` with `details.issues` (each a dotted `path` and a `message`), and nothing is called.

## Pagination

`limit` is 1 to 200 (default 50); for `search`, 1 to 100 (default 20), and the service pages it, so a page is never read whole. When more rows follow, `next_cursor` is a string to pass back as `cursor` for the next page; on the last page it is null. A cursor is opaque: it holds the offset and the list it was made for (the tool, `project`, and `status`, `mount`, or `all` and `query`), so one from another list, a broken one, or one past the end is `invalid_input` with `details.field: "cursor"`; leave it out to start again. The list is read whole on each call: an issue created between pages appears on a later page (it has the highest number), and one deleted can shift the rest by one.

## The service

Every call goes through the one local service, never in-process, so any number of agents share one write authority (doc-3). `mcp start` starts the service when none runs, at once in the background and again on any call that finds none (after `service stop`, a crash or the idle exit). A call that never reached the service is sent once more after the start. One that was sent and lost its answer (a reset, a 30 s timeout) may have been applied: with an `idempotency_key` it is sent once more (starting the service again if it is gone), and the key makes it apply at most once; without one it is `service.unavailable` and never sent again. `issue_claim`, `issue_renew` and `issue_release` are sent once more the same way: a repeat by the same holder changes nothing more. A keyed call lost twice is `service.unavailable` too. A running service of another version is `service.version_mismatch` and nothing is written; `shipfr service stop` fixes it.

## Protocol versions

Pinned in `MCP_PROTOCOL_VERSIONS`: `2026-07-28` (`server/discover`), `2025-11-25` and `2025-06-18` (`initialize`). A client offering only an older version gets `2025-11-25` back and can't connect. Each is tested with the SDK's client.

## The process

Stdout carries only newline-delimited JSON-RPC; every log line (such as the service it started) goes to stderr. When the client closes stdin or exits, `mcp start` exits 0; the service keeps running for other clients until its own idle exit (30 minutes without a request).
