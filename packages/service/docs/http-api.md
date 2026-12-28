# The service's HTTP API

API version 1.6, under `/v1/` ([versions](#versions)), on `http://127.0.0.1:<port>`, and with the network setting on, also at this machine's network addresses ([on the local network](#on-the-local-network)).
The route table and the statuses are constants in `@shipfr/contracts` (`API_ROUTES`, `HTTP_STATUS`); `@shipfr/client` is the one client.
The reference, built from the code, is [`openapi.json`](openapi.json) (OpenAPI 3.1), and the service answers it at `GET /v1/openapi.json` ([the reference](#the-reference)); this page is the guide to it.
The same port serves the web app, which needs no sign-in ([below](#the-web-app), [ADR 0023](../../../docs/adr/0023-the-board-opens-without-signing-in.md)).

## Routes

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/<method>`, for each method listed below | The method's input as JSON (`AddProjectInput`, `ArchiveProjectInput` (`cwd`, `ref`, an optional `actor`), `ScopeInput`, `EditIssueInput`, `ClaimIssueInput`, `ShowDocInput` and the rest) | The method's `Outcome` |
| `POST /v1/listProjects`, `POST /v1/workspace`, `POST /v1/home`, `POST /v1/listAgents`, `POST /v1/listLiveClaims` | `{}` (`listLiveClaims` also takes a `scope` for one project) | The method's `Outcome` |
| `POST /v1/collectDiagnostics` | `{}` | `Outcome<DiagnosticsBundle>`, what `shipfr diagnostics` writes; token only (below) |
| `POST /v1/checkHealth` | `{ scope, all?, links? }` | `Outcome<HealthReport>`, what `shipfr doctor` checks; a page's call from loopback only (below) |
| `GET /v1/service` | none | `Outcome<ServiceStatus>`; `requests` counts the requests answered before this one, `api_version` is the API version it serves ([versions](#versions)), and `local` says whether this request came over loopback ([this machine only](#this-machine-only)) |
| `GET /v1/image?project=<ref>&src=<address>[&document=<path>]` | none | An image's bytes, or its refusal as an `Outcome` ([images](#images)) |
| `GET /v1/web/key` | none | `Outcome<WebKey>`: the data folder's `browser.key`, base64url, with `Cache-Control: no-store` ([the browser key](#the-browser-key)) |
| `GET /v1/events` | none; optionally `Last-Event-ID: <cursor>` | `text/event-stream` of `ServiceEvent`s ([events](#events)) |
| `GET /v1/openapi.json` | none | The API's reference this service was built with, the document itself (not an `Outcome`), `application/json`, `Cache-Control: no-cache` ([the reference](#the-reference)) |
| `POST /v1/service/stop` | `{}` | `Outcome<ServiceStop>`, then the service stops |
| `GET /signin?code=<code>&to=<path>` | none | `303` to `to`, for old sign-in links; sets nothing ([the web app](#the-web-app)) |
| `GET` anything else outside `/v1/` | none | The web app ([below](#the-web-app)) |

The methods with an input: `addProject`, `createProject`, `setHome`, `relocateProject`, `detachCheckout`, `archiveProject`, `unarchiveProject`, `unregisterProject`, `showProject`, `listIssues`, `readyIssues`, `projectHome`, `nextIssue`, `showIssue`, `issueContext`, `editIssue`, `bulkEditIssues`, `createIssue`, `addComment`, `listComments`, `reviewPlan`, `listReviews`, `addEvidence`, `listEvidence`, `askRequest`, `showRequest`, `listRequests`, `answerRequest`, `withdrawRequest`,
`listMilestones`, `showMilestone`, `createMilestone`, `editMilestone`, `listEpics`, `showEpic`, `createEpic`, `editEpic`, `listCycles`, `showCycle`, `createCycle`, `editCycle`, `moveUnfinished`, `listReleases`, `showRelease`, `createRelease`, `editRelease`, `releaseNotes`, `releaseChangelog`, `listViews`, `showView`, `saveView`, `editView`, `removeView`, `claimIssue`, `renewClaim`, `releaseClaim`, `revokeClaim`, `resetClaims`, `listDocs`, `showDoc`, `listDocLinks`, `showImage`, `createDoc`, `updateDoc`, `appendDoc`, `renameDoc`, `mountDocs`, `unmountDocs`, `showWorkflow`, `validateWorkflow`, `useWorkflow`, `search`, `indexStatus`,
`rebuildIndex`, `addAgent`, `showAgent`, `removeAgent`, `startExecution`, `listExecutions`, `showExecution`, `listActivity`, `resumeExecution`, `postProgress`, `postHandoff`, `submitIssue`, `importBacklog`, `checkImportBundle`, `importBundle`, `importFile`, `exportBundle`, `createBackup`, `restoreBackup`, `setSettings`, `upgradeProject`, `pruneProject`.

The answer is the same `Outcome` the in-process API returns, warnings included, so a client sees the same contract either way.
`home`, `setHome`, `createProject`, `listProjects` and `workspace` resolve the ShipFR home with the service's own environment (`SHIPFR_PROJECTS_HOME`, else the registry's `home`, else `~/ShipFR`; [ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md));
the CLI runs them in-process when its own environment sets the variable.
A project `createProject` makes is followed by the watching before the answer, as for `addProject`.
`listIssues`, `listDocs` and `listDocLinks` take optional `limit` (1 to 200) and `cursor` and answer with `next_cursor`: the same pages as the CLI's `--limit` and `--cursor` ([paging](../../cli/docs/output.md#paging-a-list)); without them the list is whole. `listDocs` leaves archived documents out unless `archived: true` (`doc list --archived`).
`releaseNotes` (`scope`, `ref`) answers `ReleaseNotes`, the CLI's `release notes` (the body, the notes regenerated from what the release shipped, and the line diff between them), and `releaseChangelog` (`scope`) answers `ReleaseChangelog`, the CLI's `release changelog` ([releases](../../cli/docs/output.md#releases), [rules](../../core/docs/releases.md#notes-and-the-changelog)); both read only. `editRelease` takes `regenerate_notes: true` to replace the notes with the regenerated ones.
`listIssues` takes the one issue query ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#one-issue-query-ship-151-call-10)): `status`, `label`, `assignee`, `delegate`, `type` and `priority` lists, `blocked` and `claimed`, `parent`, `milestone`, `epic`, `cycle` and `release` as one reference or a list (`none` for none), and `sort` and `direction`; `IssueList` names a reference filter in its `*_filters` list whenever it is used. `view` (a saved view's ID or UID) runs the view's query first, the other filters narrowing it, and `IssueList.view` names it.
`listViews`, `showView`, `saveView`, `editView` and `removeView` are the CLI's `view list`, `show`, `save`, `edit` and `remove` ([saved views](../../core/docs/views.md)): `saveView` creates the next `view-<n>` file, `editView` is revision-checked (`query` replaced whole, null for every issue), `removeView` deletes only the view's file and needs `expected_revision` ([write guards](#write-guards)); each write takes `idempotency_key`.
`bulkEditIssues` (`BulkEditIssuesInput`: `scope`, `items` (1 to `limits.bulk_items`, each `ref`, `project?` and `expected_revision`, which a write needs on every item), `change` (the bulk fields of `EditIssueInput`), `dry_run?`, `idempotency_key?`, `holder?`, `actor?`, `reopen?` (`{ via }`, only with a status change)) edits each item as its own `editIssue`, keyed `<key>:<issue UID>`, and answers `IssueBulkEdit` with a result per item and counts per project; more than 500 items is `bulk.too_many` (400) ([bulk edits](../../core/docs/bulk.md)).
`listActivity` (`ListActivityInput`: `scope`, `all?`, `actor?`, `kind?` (a list of `ActivityKind`s), `limit?` 1 to 200 (50 when left out), `cursor?`) answers `ActivityList`, the CLI's `activity` ([activity](../../cli/docs/output.md#activity)): the machine's activity log, newest first ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md)); it reads only, and a log it can't use answers an empty page with the warning `activity.unavailable`.
`reviewPlan` (`ReviewPlanInput`: `scope`, `ref`, `decision` `approved` or `changes_requested`, `plan_revision`, `reason?`, `author?`, `idempotency_key?`) writes a person's review of the plan as its own sealed file and answers `ReviewAdd`; `listReviews` (`scope`, `ref`) answers `ReviewList`, the CLI's `issue plan` and `issue reviews` ([plan reviews](../../cli/docs/output.md#plan-reviews), [ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)).
A token call to `reviewPlan` must carry the CLI's terminal mark, `author.via: "terminal"`: without it the answer is `review.person_required` (422), checked before the rest of the body is read, and nothing is written. A browser's is made as the local user (below).
`addEvidence` (`AddEvidenceInput`: `scope`, `ref`, `criteria`, `outcome` `passed` or `failed`, `source`, `observed?`, `artifact?`, `commit?`, `body?`, `author?`, `idempotency_key?`; no `provenance`, which ShipFR derives from the claim) records evidence on acceptance criteria as its own file and answers `EvidenceAdd`; `listEvidence` (`scope`, `ref`) answers `EvidenceList`, the CLI's `issue evidence` ([evidence](../../cli/docs/output.md#evidence), [ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence)). A token call needs no terminal mark: evidence may come from CI or an agent.
`askRequest` (`AskRequestInput`: `scope`, `ref`, `kind` `question` or `decision`, `title`, `body?`, `options?`, `answer_by?` `person` or `anyone`, `to?`, `author`, `idempotency_key?`) writes a request to a person as its own file and answers `RequestAsk`, the CLI's `issue ask`; `showRequest` (`scope`, `id`) answers `RequestShow` and `listRequests` (`scope`, `issue?`, `state?`, a list of `pending`, `answered` and `withdrawn`) answers `RequestList`, the CLI's `request show` and `request list` ([requests](../../cli/docs/output.md#requests), [ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md)).
`answerRequest` (`AnswerRequestInput`: `scope`, `id`, `request_revision`, `option?`, `body?`, `author?`, `idempotency_key?`) and `withdrawRequest` (`WithdrawRequestInput`: `scope`, `id`, `request_revision`, `reason?`, `author?`, `idempotency_key?`) write the request's one sealed resolution and answer `RequestResolve`, the CLI's `request answer` and `request withdraw`. A second resolution is `request.resolved` (409), a person's request answered from a program `request.person_required` (422) and the asker's own answer from a program `request.own_request` (422).
`cancelExecution` and `retryExecution` (`CancelExecutionInput`: `scope`, `ref`, `reason?`, `author?`, `idempotency_key?`) write a control on an attempt and answer `ControlCreate`, the CLI's `execution cancel` and `execution retry`; `showControl` (`scope`, `id`) answers `ControlShow` and `listControls` (`scope`, `issue?`, `execution?`, `state?`, `runner?`, `instance?`, `since?`) answers `ControlList`, with `runner` (its check-in, recorded for a whole list that succeeds, and the groups `to_answer`, `to_start`, `to_stop`, `blocked` and `unverified`) when `runner` is given; `ackControl` (`AckControlInput`: `scope`, `id`, `outcome` `accepted`, `refused` or `withdrawn`, `reason?`, `runner?`, `author?`, `idempotency_key?`) writes its one acknowledgement and answers `ControlAck` ([controls](../../cli/docs/output.md#controls), [ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)). A cancel of an ended attempt is `execution.ended` (409), a second open control `conflict.control_pending` (409), a second acknowledgement `control.acknowledged` (409) and another's withdrawal from a program `control.person_required` (422). A token call names `author` (else `invalid_input`) and can't claim `via: web` or `elicitation`. A page may call `cancelExecution`, `retryExecution` and `ackControl` to withdraw (below), never `listControls` or `showControl`: it reads an attempt's controls on `showExecution`. `releaseClaim` takes `control?`, the control the release answers.
A token call to `askRequest`, `answerRequest`, `withdrawRequest` or `addComment` can't claim `author.via: "web"`, and only `answerRequest` may claim `elicitation <client>` (the MCP server's inline form; its author is then the service's user, with no agent or session): otherwise either is `invalid_input` (400, `details.field` `author.via`), checked before the rest of the body is read, and nothing is written. A page may call `showRequest`, `listRequests`, `answerRequest` and `withdrawRequest`, never `askRequest`; its answer or withdrawal is made as the local user (below), and a page's `elicitation` via is refused likewise.
`createBackup` (`CreateBackupInput`: `scope`, `review_key?`, `dry_run?`) backs the project up into the data folder's `backups/` and answers `BackupCreated`, the CLI's `backup create`; `listBackups` (no input) answers `BackupList`, the CLI's `backup list` ([backups](../../cli/docs/output.md#backing-up-a-project), [ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#making-a-backup-calls-6-11)).
Neither takes a path: an `output` is `invalid_input` (400), so no call writes where its caller names. Both need the token and are not browser routes (a page's call is 401), and the answer carries the review key's `key_id`, never its bytes.
`restoreBackup` (`RestoreBackupInput`: `scope`, `backup` relative to the scope's `cwd` or absolute, `folder?` a name directly in the home, `mode` `dry_run`, `apply` or `verify`, `actor?`) restores a backup into a new folder of the home and answers `BackupRestored`, the restore report, the CLI's `backup restore` ([restoring](../../cli/docs/output.md#restoring-a-backup), [ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#restoring-calls-3-4-6-7)).
It reads the backup and writes only the new folder, never a path its caller names beyond one name in the home. It needs the token, is not a browser route, and never trusts the backup's review key: approvals verified on the source answer `restore.seal_unverified` until a person runs `shipfr backup trust <file>` at a terminal. `verify` reads the project registered under the backup's UID against the backup and writes nothing; a loss is `restore.differences` (`validation_failed`, 422) with the report in `details.report`.
`collectDiagnostics` (no input) answers `DiagnosticsBundle`, what `shipfr diagnostics` writes ([diagnostics](../../cli/docs/output.md#diagnostics), [ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7)): this machine's ShipFR, settings, data folder, service, projects by key and UID, and the service log's last 200 lines, secrets masked and no content or absolute path. It reads only and takes no path: the CLI writes the file. It needs the token and is not a browser route (a page's call is 401); no MCP tool calls it.
`checkHealth` (`CheckHealthInput`: `scope`, `all?`, `links?`) answers `HealthReport`, the checks `shipfr doctor` runs ([doctor](../../core/docs/doctor.md), [ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2)), in the service's process: `ran_in` is `"service"`, and the three install checks are `skipped` (`in_service`), since the service's Node, PATH and client files aren't the caller's. Failed checks are in the report, which is `ok`: only the CLI turns one into exit 5. It reads only and changes nothing. `all` with `scope.project` is `invalid_input`. It is a browser route for a page on this machine only: with the network setting on, a page's call from another peer is 403 `reason: "local_only"`, since it shows paths and file modes; a token call is answered from anywhere the service answers.
`detachCheckout` (`{ cwd, path?, actor? }`) answers `DetachCheckoutResult`: it removes one attached checkout from its project's registry entry ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)), writing no file, and publishes `project.checkouts_changed`. It needs the token and is not a browser route. `addProject` takes `copy` (`attach` or `fork`), `expected_revision` and `name` for a copy, and `relocateProject` takes `accept_differences`.
`upgradeProject` (`UpgradeProjectInput`: `scope`, `mode` `dry_run` or `apply`, `plan_revision` with `apply`, `actor?`) answers `ProjectUpgrade`, the CLI's `project upgrade` ([upgrading](../../cli/docs/output.md#upgrading-a-projects-format), [ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#format-upgrades-calls-8-9)).
A plan that changed since the dry run is `upgrade.stale_plan` (409) and a file changed during the apply `conflict.stale_revision` (409). It needs the token and is not a browser route.
`readyIssues` (`ReadyIssuesInput`: `scope`, `limit?` 1 to 100, `cursor?`) answers `ReadyList`, the CLI's `issue ready` ([ready work](../../cli/docs/output.md#ready-work)); it reads only.
`projectHome` (`ProjectHomeInput`: `scope`) answers `ProjectHome`, what the web app's Home shows of one project, in one read of its files: the open and blocked issues and the 10 whose files changed last, how many have a last change, the first 10 ready issues and how many there are, and the ended executions of the open issues.
Its size follows the open work, not the Done issues ([how core reads it](../../core/docs/ready.md#what-home-shows-of-a-project)). Ready work or executions that can't be read are null with `ready_error` or `ended_error`; issues that can't be read refuse the call. It reads only.
`nextIssue` (`NextIssueInput`: `scope`, `claim?`, `holder?`, `lease_minutes?`, `idempotency_key?`) answers `NextIssue`, the CLI's `issue next` ([next](../../cli/docs/output.md#next)):
without `claim` a read, with `claim` and the caller's `holder` the first ready issue claimed in one step, safe to send again with its key; nothing ready is `ready.none` (404).
`createDoc` (`CreateDocInput`) and `updateDoc` (`UpdateDocInput`, whose `expected_revision` is required; it also sets a document's lifecycle, `type`, `owner`, `status`, `superseded_by`, `review` and `archived`, ADR 0027) write a document inside a mount and answer `DocWriteResult`, the CLI's `doc create` and `doc update` ([documents](../../cli/docs/output.md#documents)).
`appendDoc` (`AppendDocInput`: `scope`, `path`, `expected_revision` (required), `heading`, `heading_line?`, `text`, `idempotency_key?`, `actor?`) appends under a heading and answers `DocAppendResult`, the CLI's `doc append` ([ADR 0027](../../../docs/adr/0027-connected-documents.md#append-under-a-heading)).
`renameDoc` (`RenameDocInput`: `scope`, `from`, `to`, `plan?` (a dry run's digest), `dry_run?`, `allow_broken?`, `actor?`) plans a rename with every link to the document, or applies it, and answers `DocRenameResult`, the CLI's `doc rename` ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-07-rename-as-built-ship-3306)); a file changed since the plan is `conflict.stale_revision` (409) with `details.plan`.
`listDocLinks` (`ListDocLinksInput`: `scope`, `problems?`, `limit?`, `cursor?`) answers `DocLinks`, the CLI's `doc links`: every link to a document in the project's document and issue bodies, or with `problems` only the broken and ambiguous ones, by file and line ([broken links](../../cli/docs/output.md#broken-and-ambiguous-links)); it reads only.
`importBacklog` (`ImportBacklogInput`: `scope`, `folder` relative to the scope's `cwd`, `mode` `dry_run`, `apply` or `verify`,
and with `apply` the dry run's `source_revision`) reads a Backlog.md folder with the service's own permissions and answers the CLI's `import backlog` ([the import](../../cli/docs/output.md#importing-from-backlogmd)): `dry_run` and `verify` write nothing;
`apply` writes the plan into a project under its lock, as additions only (a project in use needs `plan_revision`), and publishes one `project.edited` with `fields: ["import"]` for the whole import.
With `completed: true`, `dry_run` and `apply` take only the finished tasks an earlier import left out, and `apply` needs both revisions; with `verify` it is `invalid_input`.
`checkImportBundle` (`CheckImportBundleInput`: `scope`, `bundle` relative to the scope's `cwd`) reads an import bundle with the service's own permissions and answers the CLI's `import check` ([checking a bundle](../../cli/docs/output.md#checking-an-import-bundle)); it needs no project, writes nothing, and is not a browser route.
`importBundle` (`ImportBundleInput`: `scope`, `bundle` relative to the scope's `cwd`, `mode` `init`, `dry_run`, `apply` or `verify`, `name?`, and with `apply` the dry run's `source_revision` and `config_revision`) answers the CLI's `import bundle` ([importing a bundle](../../cli/docs/output.md#importing-a-bundle)):
`dry_run` and `verify` write nothing; `init` writes `.shipfr/imports/<name>.md` once, under the project lock; `apply` writes the plan into a project under its lock, as additions only (a project in use needs `plan_revision`), and publishes one `project.edited` with `fields: ["import"]`. It is not a browser route.
`importFile` (`ImportFileInput`: `scope`, `reader` `csv`, `json` or `markdown`, `file` relative to the scope's `cwd` (for `markdown` the folder or file), then `importBundle`'s `mode`, `name?` and revisions) answers the CLI's `import csv`, `import json` and `import markdown` ([importing a CSV or JSON file](../../cli/docs/output.md#importing-a-csv-or-json-file), [importing Markdown](../../cli/docs/output.md#importing-markdown)), with `importBundle`'s results and writes. It is not a browser route, and MCP has no tool for it.
`showSettings` (no input) and `setSettings` (`SettingsSetInput`: `name`, such as `limits.document_bytes`, and `value`, a number, a size such as `2MiB`, or null for the default) answer `SettingsShow` and `SettingsSet`, the CLI's `settings show`, `set` and `unset` ([settings](../../cli/docs/output.md#settings), [ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8)). `showSettings` is a browser read too, from any page the service answers, for the web app's settings screen; a page's answer leaves out `path` (the data folder's `config.json`), so a page on the network is told no path on this machine ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#amendment-to-adr-0033-the-settings-screen)). `setSettings` is token only, never a browser route nor an MCP tool, so no agent raises its own limits; when the value in effect changes it publishes `settings.changed` ([events](#events)). A `retention.*` name ([retention](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#retention-ship-201-call-9)) takes a number, a word (`keep` or `refuse`) or, for `retention.activity_kinds`, a list of kinds.

`pruneProject` (`PruneProjectInput`: `scope`, `dry_run`, `evidence`, `executions`, `older_than_days`, `expected` and `actor`) answers `ProjectPrune`, the CLI's `prune` ([pruning old records](../../cli/docs/output.md#pruning-old-records)): a dry run lists, and a call with `expected` (the dry run's `path` and `sha256` pairs) removes each file only at its listed digest. It is token only and not a browser route; no MCP tool calls it.
`exportBundle` (`ExportBundleInput`: `scope`) answers `BundleExport`, the CLI's `export bundle` with the bundle's text in `bundle` ([exporting a bundle](../../cli/docs/output.md#exporting-a-bundle)); it reads the project, writes nothing, and is not a browser route.
`export archive` has no route: the CLI writes the archive in its own process, so no request names a path for the service to write ([ADR 0025](../../../docs/adr/0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)).
`editIssue`, `createIssue`, `createDoc`, `updateDoc` and `appendDoc` take an optional `idempotency_key`:
a request sent again with the same key and body is applied at most once and answers the first `Outcome` (with the warning `idempotency.replayed`), so a client whose answer was lost may send it again ([MCP does once](../../mcp/docs/tools.md#the-service)).
`startExecution`, and `claimIssue` and `nextIssue` with `start`, take an optional `runner`, `workspace`, `folder`, `dispatch_key` and `retry_of` (a resend with the same `dispatch_key` answers that attempt with `dispatched: true` and writes nothing); `postProgress` and `postHandoff` take `checkout`, `workspace` and `folder`, and `submitIssue` takes `folder` ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)). A `folder` is read on the service's machine, which is the caller's, and so are an execution's `worktree_path` and its `overlaps` by worktree.
`claimIssue`, `renewClaim` and `releaseClaim` take the caller's `holder` (`token`, `actor`, `via`), and `editIssue` an optional one, which a status change or a block on a claimed issue needs (`blocked`, `blocked_type`, `blocked_reason`, `blocked_owner` and `blocked_next_action` on `EditIssueInput`),
and an optional `actor` that only names a caller without one in a refusal's hint; `add_blocked_by` and `remove_blocked_by` change dependencies and need no claim (another registered project's readable ID, `WEB-7`, waits on its issue; `showIssue` gives the dependencies across projects with their disclosures and `unread`, ADR 0013); `criteria` (`section`, `action`, `ids` or `texts`) adds, checks, unchecks or removes acceptance criteria and Definition of Done items,
and checking or unchecking one on a claimed issue needs the holder, as does a new `body` that changes a box; `task_item` (`line`, `checked`) sets one task-list box by its file line, the web page's tick,
fenced the same way when the box is a criterion ([criteria](../../core/docs/criteria.md#one-box-by-its-line)); `section` (`name`, `mode` `append` or `set`, `text`) writes one `##` section of the body, open on a claimed issue,
and names the holder's profile or the `actor` in an appended entry ([sections](../../core/docs/sections.md)); `listIssues` also takes `label`, `assignee`, `delegate` and `type` lists; `createIssue` and `editIssue` take `delegate` (null clears it) and `nextIssue` takes `agent`, an agent profile that skips issues delegated to another (ADR 0029); `createIssue` takes `acceptance_criteria`; `editIssue` and `createIssue` take `dry_run`,
which makes every check and writes nothing, answering what the write would with `dry_run: true` ([dry runs](../../cli/docs/output.md#dry-runs));
`check` (only check, write nothing) and `override` (`{ reason, via }`, a person's override of the workflow's transition and gates, recorded as an `override` review, which the CLI sends with `via` `terminal` or `cli` and MCP never does) and `reopen` (`{ reason, via }`, a move out of Done's reason and how it was made, recorded in its `reopened` review) go with a `status` ([moves](../../core/docs/moves.md#a-persons-override), [reopening](../../core/docs/moves.md#reopening));
a refused move is `workflow.transition_refused` with every reason in `details.reasons`; the holder and actor are not part of a key's request; the service keeps only the token's SHA-256 and never answers,
logs or streams it ([ADR 0009](../../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md)).
A repeat by the same holder changes nothing more, so these may be sent again too.
A body that isn't JSON, or doesn't fit the method's input exactly (a missing or unknown key, a wrong type, `null` for a key that is absent when unset), is `invalid_input` with the paths in `details.issues`, and the method isn't called.
Core still checks every value.

## Statuses

| HTTP | When |
| --- | --- |
| 200 | Success |
| 400 | `invalid_argument`, a malformed `ShipFR-API-Version` among them ([versions](#versions)) |
| 401 | The wrong token, no `Authorization: Bearer <token>` on a route outside the browser's list, or a credential in the URL (`service.refused`, `details.reason: "token"`) |
| 403 | `service.refused`: a wrong `Host`, `Origin` or peer, a browser request from another page, another user on this machine, or a caller the service couldn't check ([below](#what-403-refuses)); `access.read_only`: the read token on a write ([below](#the-read-token)) |
| 404 | `not_found`, or an unknown route |
| 409 | `ambiguous_project`, `ambiguous_issue`, `recovery_required`, `conflict` |
| 413 | A body over `limits.request_bytes` (8 MiB by default, read when the service starts): `limit.exceeded` with `limit`, `max` and `size` (from `Content-Length`, or `max + 1` without one) |
| 422 | `validation_failed` (`content.secret` among them), `schema_unsupported` (`api.version_unsupported` among them, [versions](#versions)) |
| 503 | `store_unavailable` |

Every failure's `error.hint` names the next step: core's hint, or the code's own from `NEXT_STEPS` in `@shipfr/contracts`, the same text the CLI and MCP give; an `internal` error's message says it is a bug in ShipFR ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#calm-errors-that-name-the-next-step-ship-99)).
| 500 | `io_failure`, `internal` (a method that throws is `internal`) |

### What 403 refuses

- A connection from this machine, whatever address of it the connection comes from, whose other end belongs to another OS user (`reason: "owner"`), or whose owner can't be found (`reason: "owner_unchecked"`, retryable), token or not, on every route and page ([below](#the-owner-check)).
- A `Host` other than `127.0.0.1:<port>` or `localhost:<port>`, or with the network setting on, one of this machine's IPv4 addresses on the port (`reason: "host"`).
- An `Origin` other than `http://127.0.0.1:<port>` or `http://localhost:<port>` (on a network address: other than `http://<that address>:<port>`), a request without the token whose `Sec-Fetch-Site` isn't `same-origin`, or a POST without the token that has no `Origin` or no JSON `Content-Type` (`reason: "origin"`).
- With the network setting on, a peer that is neither this machine nor on a private network, whatever the `Host` (`reason: "peer"`), and a request for 127.0.0.1 or localhost from a peer that isn't loopback (`reason: "host"`).
- With the network setting on, a browser's `checkHealth`, `home`, `workspace`, `addProject`, `mountDocs` or `unmountDocs` from a peer that isn't loopback, this machine's own network address included (`reason: "local_only"`, [below](#this-machine-only)), and any call from such a peer, a token's too, that names a folder or file of this machine ([below](#what-another-machine-may-send)).

The body of every answer is an `Outcome`; clients read it and not the status.

## Write guards

Every write names how it keeps a caller from changing what it didn't see: `API_GUARD` in `@shipfr/contracts` gives each write method a class ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)).

| Class | What it means |
| --- | --- |
| `revision_required` | The caller names what it read (`expected_revision`, `plan_revision`, `request_revision`, a dry run's revisions, a prune's digests) |
| `revision_optional` | Sets named fields by a splice, with the revision read if given; without one, the write applies to what ShipFR reads under the project lock |
| `create` | A new file or folder, never written over; `idempotency_key` makes a resend safe |
| `first_wins` | One answer with a fixed name; a second is a conflict |
| `claim` | Fenced by the holder's claim ([ADR 0009](../../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md)) |
| `state` | Names the state it wants, so a repeat can't undo another change |
| `derived` | Writes only what is rebuilt from the files |
| `no_write` | Writes nothing; a write only to keep it from the read token |

- **Some modes are stricter,** listed in the guard's `modes`: `editIssue` with `body`, `description` or a section `set`, `editMilestone`, `editEpic`, `editCycle`, `editRelease` and `editView` with `body`, `editRelease` with `regenerate_notes`, and `removeView` need `expected_revision`. Without it the answer is `400 invalid_input`, `details: { field: "expected_revision", reason: "revision_required" }`, with a hint naming the show command that gives it (`shipfr issue show ATL-42`, with `--project` when the request named one) and the key that takes it, and nothing is written.
- **A stale revision** is `409 conflict.stale_revision` (or `upgrade.stale_plan`, `conflict.source_changed`, `conflict.config_changed`, `conflict.target_changed`) with nothing written, and `details.current_revision` where the route gives one.
- **`nextIssue` with `claim`** has the guard `claim`, `when: { claim: true }`: a read otherwise, it takes a claim with it. `listControls` with `runner`, the other read that writes, has no guard: its check-in records the runner's latest, which no one edits.
- The reference shows each guard as the route's `x-shipfr-guard`.

## Versions

The API's version is `1.6`: `API_VERSION` in `@shipfr/contracts`, a major and a minor, each a whole number. The major is the path's, `/v1/` ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#the-api-version-ship-194-calls-6-7)).

- **Told.** Every answer under `/v1/` carries `ShipFR-API-Version: 1.6` (`API_VERSION_HEADER`): a success, every refusal, a route not found, a thrown error and the event stream. The web app's pages don't. `GET /v1/service` has `api_version: "1.6"`, and `shipfr service status --json` shows it, null when no service runs or the running one is from before this version.
- **Asked, if a program wants.** A request may send `ShipFR-API-Version: <major>.<minor>`, the version the program was written for. The service answers it when the major is its own and the minor is its own or lower.
  Otherwise it is `422 api.version_unsupported` (`schema_unsupported`, CLI exit 5), `details: { requested, supported: "1.6" }`, hint "This program needs a newer ShipFR: upgrade it, or use the program's version for API 1.6.", and nothing runs.
  A value that isn't two whole numbers is `400 invalid_input`, `details.field: "ShipFR-API-Version"`. Without the header nothing is checked.
- **Where it is checked:** after the owner, Host, Origin, peer, URL and token checks, and before the read-only check and the body, on every route under `/v1/`.
- **`@shipfr/client`** sends `ShipFR-API-Version: 1.6`, or an older service's own version (`apiVersion`), on the event stream and on every request but the status and the stop, which a service of any 1.x must answer so that an upgraded `shipfr` can restart it. ShipFR's own CLI and MCP work with any service of their API major ([the rule](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-26-a-service-of-another-version-ship-421)), and look in `API_SINCE` (`@shipfr/contracts`) for what an older one lacks. A change that adds a method, an input key or an input value adds it there. A method whose older answer would mislead has `answer` there, the first minor that answers it rightly, and no older service gets the call.

**1.6** adds ten optional inputs of `createIssue`, so a new issue takes every field an edit can set in its one write: `description`, `milestone`, `blocked`, `blocked_type`, `blocked_reason`, `blocked_owner`, `blocked_next_action`, `blocked_by`, `related` and `duplicate_of`
([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-28-a-new-issue-takes-every-field-in-one-create-ship-4302)).

**1.5** adds one optional input, `description` of `editIssue`: the text before the issue's sections, set alone, with `expected_revision` required ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-27-the-browser-edits-an-issues-description-ship-427)). An activity entry gains `via`. The `author` of `addComment` is optional, since a page leaves it out ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-27-a-person-comments-from-the-browser-ship-428)); any other call without one is still `invalid_input`.
It also adds the state `unverified`, which `listControls` takes as a filter ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-27-a-control-counts-when-this-machine-can-verify-it-ship-708)).
A `ControlView` and its `ack` have `unverified` and `from_file`, the view `over` and `runner.here`, and a check-in the group `unverified`. In an unverified one `actor`, `agent`, `via`, `session` and `reason` are null.

**1.4** adds one optional input, `completed` of `importBacklog`, and `importBacklog` reads and checks Backlog.md's `completed/`, which it left out without saying so before ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#2026-12-26-the-finished-tasks-an-earlier-import-left-out-ship-582)).

**1.3** adds no method: a page may call `issueContext` ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-26-the-browser-reads-an-issues-context-pack-ship-419)).
A call from another machine no longer names a folder of this one ([what it may send](#what-another-machine-may-send)): a security fix, and the one exception to the promise below. Calls over 127.0.0.1 are as in 1.2.

**1.2** adds one method, `projectHome`, a read ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-26-the-browser-reads-home-in-one-call-a-project-ship-4102)).

**1.1** adds one method, `rankMilestone` ([ADR 0018](../../../docs/adr/0018-manual-order.md#2026-12-25-milestones-keep-a-manual-order-ship-3471)), and `rank` on each milestone a read gives.

**The promise within a major:**

| Allowed in a minor | Never without a new major |
| --- | --- |
| A new method or route | Removing or renaming a method, route, input key or output key |
| A new optional input key | Making an optional input key required, or a new required key |
| A new output key, event kind or output enum value | Narrowing what an input accepts: a removed enum value, a tighter type or bound |
| A new error code, in an existing category | Changing a code's category, a status, or what a key means |
| A wider input: a new enum value, a looser bound | Changing the envelope (`Outcome`) |

A client branches on the error's category, which every failure carries as `error.category` (from 0.13.0-beta.5), and treats an unknown code as its category, an unknown output key as absent and an unknown event kind as "something changed" ([events](#events)).
A breaking change is a new major at `/v2/`, served beside `/v1/` for at least one shipfr minor release; the CHANGELOG names the date `/v1/` ends.

**How the promise is tested.** `test/fixtures/api/requests-1.0/` holds a file of fixed requests for each method, with what the API version that added it answered each (1.0 for all but `rankMilestone` and `projectHome`), and `seed.json`, the requests that set up the project they act on.
`apps/shipfr/test/api-requests-1.0.test.ts` sends every one through the service over the real core, each method's on a fresh copy of the seeded project, and fails on a success that became a refusal, a refusal whose category changed, or a missing `ShipFR-API-Version`.
In a request, `{home}` and `{project}` name the test's folders, and a whole string `{<n>.<path>}` is a value from the file's earlier answer number n (counted from 0), as a program reads a revision before it writes.
`test/api-requests.test.ts` checks there is a file for every method in `API_ROUTES`, and that every body fits its input schema.
A new method adds its own file, with the answers it gets; a file already there changes only with a new major.

### The reference

[`openapi.json`](openapi.json) is OpenAPI 3.1, built from the code by `src/reference.ts`: the routes from `API_ROUTES` and the six routes beyond the methods, each method's body from its input schema (`INPUT_SCHEMAS`, through zod's JSON Schema), the `Outcome` envelope, and every error code with its category and status.
`GET /v1/openapi.json` answers the same bytes, to the token, the read token and a page, so a program reads the reference of the service it talks to.

- **Bodies** are the shape the service checks before ShipFR's rules, not the rules that join keys (`start` only with `claim`, say), which the method's docs give.
- **Answers are named, not modelled:** `value` is an open object whose `x-shipfr-type` names its type in `@shipfr/contracts`, such as `IssueShow`.
- **Each route says** `x-shipfr-access` (`read` or `write`, and `write_when`, the key that makes a read write), `x-shipfr-browser` (whether a page may call it, and `local_only`: with the network setting on, from this machine's loopback only, as for the web key), `x-shipfr-guard` ([write guards](#write-guards)) and `x-shipfr-type`. `security` lists `token`, `read_token` and `browser` as it may be called.
- **Every code** is in `components.schemas.ErrorCode`, its category in `components.x-shipfr-errors` and each category's status in `components.x-shipfr-statuses`.

`pnpm api:reference` (from the root) builds and writes the file: keys sorted, two-space indent, a final newline. Run it after a change to a route, an input schema, a guard or an error code.

### How the reference is checked

- **Fresh:** `test/api-reference.test.ts` fails when the committed file differs from what the code builds.
- **Versioned:** `test/fixtures/api/versions.json` records each API version's digest of the reference's `paths` (its routes, inputs and guards), descriptions left out. `pnpm api:reference` adds the entry for a new version and refuses to write over one: a change to the routes, their inputs or their guards raises `API_VERSION`'s minor. A new error code or a reworded description changes the file, not the digest. The test also keeps a fixture for every recorded version but the current one, and fails when a fixture's digest isn't the one its version recorded (an emptied fixture, or one made again from a later build). The first `pnpm api:reference` after a fixture is added pins the whole file's SHA-256 in its entry (`fixture`), and the test fails when any byte of it changes, its error codes and envelope included.
- **Compatible:** the reference is compared with each released minor's, `test/fixtures/api/v<major>.<minor>.json` (`v1.0.json` first). It fails on a removed route, input key or parameter, a key or parameter that became required or a new required one, a narrowed type, enum or bound, an object closed to other keys, a read that became a write, a status a route no longer answers (a new one is allowed), a removed code or one whose category or status changed, a change to the envelope, and any guard change but a loosening. Each mode either reference names, and a call in none of them, is compared on its own, what it meets now against what it met (no guard, if none applied): it fails on another class (`revision_optional` to `revision_required`, `state` to `claim`, a guard where there was none), a field renamed, or a field a required revision reads that wasn't read before. A required revision made optional, a new optional field, and a mode or a whole guard removed are loosenings, allowed. So is a mode that applies only with an input the released version refused as unknown, since no call it answered meets the mode.
- A release whose API version is new adds its fixture, a copy of `docs/openapi.json`, and runs `pnpm api:reference` to pin it ([releasing](../../../docs/releasing.md)).

## Checks

- **Token:** 32 random bytes, base64url, new at each start, in the record (`service/service.json`, mode 0600 in a 0700 folder). Compared through SHA-256 in constant time.
- **Read token:** a second token made the same way, `read_token` in the same record, compared the same way ([below](#the-read-token)).
- **Never in a URL** ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#urls)): a request whose query string names `token`, `access_token`, `key` or `read_token` (any case, spaces around it ignored) is refused with 401 `service.refused`, `reason: "token"`, on every route, the pages and the stop included, whatever else it carries. It is judged after the peer and owner checks, so another user is refused as another user first. The token goes in the `Authorization` header only, and no address ShipFR prints holds it.
- **Secrets in writes:** each method that writes text to a project file takes `allow_secret?` (a boolean; anything else is 400 `invalid_input`). Without it, a write that would add a secret is `content.secret` (422) and writes nothing; with it, the write goes ahead and warns `content.secret_allowed` ([secrets](../../core/docs/secrets.md)). The web app asks the person before it sends one again with `allow_secret`.
- **Host and Origin:** the Host check stops DNS rebinding (a page that points its own name at 127.0.0.1). A browser Origin that is not the service's own is refused even with the token. No CORS headers are sent.
- **Loopback by default:** the server listens on 127.0.0.1, and on 0.0.0.0 only with the network setting on ([below](#on-the-local-network)); never on `::`.
- **Browser requests:** a request with no `Authorization` header is a browser's, and needs no sign-in or cookie ([ADR 0023](../../../docs/adr/0023-the-board-opens-without-signing-in.md)).
  It passes only for [ADR 0020](../../../docs/adr/0020-browser-writes.md)'s methods:
  the reads the web app uses (`listProjects`, `showProject`, `listIssues`, `showIssue`, `issueContext` (always [a pack to share](#the-context-pack-a-page-gets)), `listComments`, `listReviews`, `listEvidence`, `listMilestones`, `showMilestone`, `listEpics`, `showEpic`, `listCycles`, `showCycle`, `listDocs`, `showDoc`, `listDocLinks`, `showImage`, `search`, `indexStatus`, `showWorkflow`, `listAgents`, `showExecution` and `listActivity`, `projectHome` for Home, `readyIssues` and `listExecutions`, `listReleases`, `showRelease`, `releaseNotes` and `releaseChangelog` (ADR 0031; the changelog view reads `releaseChangelog`), `listViews` and `showView` (saved views, ADR 0031), and `listLiveClaims` for the status bar's active agents, [ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#active-agents-across-projects-ship-327-call-15), `checkHealth`, `home` and `workspace` from loopback only, and `showSettings` without its `path` for the settings screen, [ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#browser-routes-added-amends-adr-0020)) and the writes `createIssue`,
  `editIssue`, `rankIssue`, `rankMilestone` (`createMilestone` and `editMilestone` still need the token), `resetClaims`, `createProject` (a new folder in the home only: `setHome` still needs the token), `addProject` (a folder that already holds a project, never with `init`, from loopback only), `mountDocs` and `unmountDocs` (from loopback only), `updateDoc`, `appendDoc` and `renameDoc` (a document in a writable mount: `createDoc` still needs the token), `archiveProject` and `unarchiveProject` (`unregisterProject` still needs the token), `reviewPlan` (a person's review of the plan, ADR 0026), `addEvidence` (a person's observation on acceptance criteria, ADR 0026), `addGitLink` with `listGitLinks` (a Git link as told, ADR 0028), `addComment` (a person's comment on an issue, ADR 0021), and `answerRequest` and `withdrawRequest` with `showRequest` and `listRequests` (a person's answer from the inbox, ADR 0029; `askRequest` still needs the token), `createEpic` and `editEpic`, `createCycle`, `editCycle` and `moveUnfinished`, `createRelease` and `editRelease`, `bulkEditIssues`, `saveView`, `editView` and `removeView` (ADR 0031's amendment to ADR 0020), and `cancelExecution`, `retryExecution` and `ackControl` (a person's cancel, retry or withdrawal, ADR 0030's amendment to ADR 0020; `listControls` and `showControl` still need the token); plus `GET /v1/image`, `GET /v1/events`, `GET /v1/service`, `GET /v1/web/key` and `GET /v1/openapi.json`.
  Every other method (`nextIssue` and the execution writes among them: the browser reads ready work and executions, never takes or works one), `rebuildIndex` and stop need the token (401, `reason: "token"`).
  `Sec-Fetch-Site`, if sent, must be `same-origin`, and every POST must carry `Origin` (the service's own) and `Content-Type: application/json`, so no form another page could send without a preflight is read (403, `reason: "origin"`).
  The browser acts as the local user, so a `createIssue`, `editIssue`, `bulkEditIssues`, `rankIssue`, `rankMilestone`, `resetClaims`, `createProject`, `addProject`, `mountDocs`, `unmountDocs`, `archiveProject`, `unarchiveProject`, `createEpic`, `editEpic`, `createRelease`, `editRelease`, `saveView`, `editView` or `removeView` it sends is made as the user the service runs as:
  the service sets its `actor` to that name, replacing any the page sent (ADR 0020), and drops any `holder` (and an edit's `override`), since a page holds no claim and has no override (ADR 0020). A browser move's `reopen` keeps the page's `reason` and has `via` `web`, whatever the page sent. A move out of Done records who made it, so a token call without `actor` or `holder` is `invalid_input` on `actor` for one, and a service that can't name its user refuses a browser's (its hint naming `shipfr issue move`).
  A browser's `reviewPlan`, `addEvidence`, `answerRequest` and `withdrawRequest` get `author: { actor: <that user>, via: "web" }`, replacing any the page sent, and so does a browser's `addGitLink`, which also loses any `checkout` and `base`: a page links only as told. So do a browser's `cancelExecution`, `retryExecution` and `ackControl`, which also lose any `runner`; a browser's `ackControl` may only withdraw, and an `outcome` of `accepted` or `refused` from a page is `invalid_input` (`details.field` `outcome`).
  A browser's `addComment` gets the same author, with no agent or session, and may not name one: a page that sends `author`, whatever it holds, is `invalid_input` (`details.field` `author`), and nothing is written.
  A browser's `updateDoc`, `appendDoc` and `renameDoc` are named as that user too, for the activity log (ADR 0024); its `document.changed` event says origin `shipfr`, as the CLI's does.
  A service that can't name its user refuses a browser's `resetClaims`, `createProject`, `addProject`, `mountDocs`, `unmountDocs`, `archiveProject`, `unarchiveProject`, `reviewPlan`, `addEvidence`, `addGitLink`, `answerRequest`, `withdrawRequest`, `createEpic`, `editEpic`, `bulkEditIssues`, `createRelease`, `editRelease`, `saveView`, `editView`, `removeView`, `cancelExecution`, `retryExecution` and `ackControl` (`invalid_input`, the hint naming the terminal command, such as `shipfr project reset-claims`), since each records who made it and a page never says.
  A request with a bearer header is judged on the token alone: a wrong one is 401, never judged as a browser's.
- **The trade-off:** anyone who can reach the service can read and edit every project in it, as the local user: with the network setting on, anyone on the local network. The Host, Origin and peer checks keep other web pages and other networks out, and [the owner check](#the-owner-check) other users of this machine ([ADR 0023](../../../docs/adr/0023-the-board-opens-without-signing-in.md)).

### The context pack a page gets

A page's `issueContext` answers a pack that may leave the machine, whatever the page sends ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-26-the-browser-reads-an-issues-context-pack-ship-419), [how core builds it](../../core/docs/context.md#a-pack-to-share)):

- secrets ShipFR recognizes read `[redacted:<pattern>]`, and ShipFR adds no path of this machine to the pack's text, a bound repository's included;
- the answer's `project.path` still names the project's folder to a page on this machine, as `showProject` does; a page that isn't on loopback gets `""`;
- a page that isn't on loopback gets no `AGENTS.md`: the pack names it as left out, `not_shared`;
- a `holder` is dropped.

The service sets core's `share` itself. It isn't an input: a call that sends it, a token's too, is 400 `invalid_input`. A token call gets the plain pack.

### The read token

A request whose bearer is the record's `read_token` is a read-only connection ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#what-a-read-only-connection-may-call-ship-190-calls-2-4)). It may call:

- each method `API_ACCESS` (`@shipfr/contracts`) classes `read`: 49 of the 115;
- `nextIssue` without `claim`, and `listControls` without `runner` (`API_ACCESS_WRITE_WHEN`): with that key set to anything but `false` or `null`, each writes;
- `GET /v1/service`, `GET /v1/events`, `GET /v1/image` and `GET /v1/openapi.json`.

Everything else answers 403 `access.read_only` (`validation_failed`, exit 5 in the CLI), with nothing run, written or published:

- every method classed `write`, `checkImportBundle` among them (it reads a file at a path the caller names), and a dry run or `verify` with its method. It is refused right after the body parses as JSON, before every other check of the body and before the call is counted in, so a stopping service, an unknown key or a bad value doesn't change the answer;
- `POST /v1/service/stop` and `GET /v1/web/key` (`HEAD` too, which runs the `GET` route), refused before the body is read, and again in their own handlers.

The answer: message `This connection is read-only, and <method> isn't open to it, so the service refused it. Nothing was written.`, hint `Ask the person you work with to make this change.`, `details: { method, access: "read" }` (for the stop and the key, `details.route`, such as `POST /v1/service/stop`, in place of `method`).
The owner, Host, Origin, peer and URL checks run first, as for every request. A service with no read token (a test's) refuses one as a wrong token (401, `reason: "token"`).

Read-only is not a sandbox: a program that runs as you can read the full token from the same record.

### This machine only

A browser's `addProject`, `mountDocs` and `unmountDocs` reach the user's folders and registry, `checkHealth` shows its paths, PATH and file modes, and `home` and `workspace` the home's and the data folder's paths, so only a page on this machine's loopback may call them ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#browser-routes-added-amends-adr-0020)):

- **Off loopback:** with the network setting on, a browser's call from any other peer, this machine's own network address included, is `403 service.refused`, `details.reason: "local_only"`, before its body is read (one that isn't JSON too), with the command to run instead as the hint (`shipfr project add <folder>`, `shipfr doc mount <folder>`, `shipfr doc unmount <key>`, `shipfr doctor`, `shipfr home`, `shipfr workspace`). Nothing is written. A token call is held only to [what another machine may send](#what-another-machine-may-send).
- **No owner check, no writes:** where the service has no [owner check](#the-owner-check) (a UID or Windows account it can't tell), a browser's `addProject`, `mountDocs` and `unmountDocs` are `403 local_only` from loopback too, with the same hint: nothing can tell the page is the owner's.
- **The page knows first:** `GET /v1/service` answers `local: true` over loopback (always, with the network setting off) on a service with an owner check, and `false` otherwise, so the web app shows the commands rather than its buttons. The web app reads `local_only` as that action's error, never as the whole app refused.
- **Never `init`:** a browser's `addProject` with `init` is `invalid_input` (`details.field: "init"`), hint "Initialise a folder with `shipfr project add --init`." It registers a folder that holds `.shipfr/project.md`, and answers a copy's question with `copy` as the CLI does.
- **Revisions:** a browser's `mountDocs` and `unmountDocs` must carry the descriptor's `expected_revision` it read: without it, `invalid_input` (`details.field: "expected_revision"`); a token call may leave it out. The web app sends it with an idempotency key; a descriptor changed since is `conflict.stale_revision` (409), with nothing written.

### The browser key

`GET /v1/web/key` gives the web app the key it seals its two private cookies with ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-browsers-private-preferences-are-sealed-call-3)), so another server on 127.0.0.1, which receives every cookie of the host, learns nothing from them.

- **The answer:** `{ ok: true, data: { key } }`, the 32 bytes of `browser.key` in base64url, made with the first request ([data folder](../../store/docs/data-folder.md#the-browser-key-browserkey)). It is on the browser list, so the owner check, Host, Origin and `Sec-Fetch-Site` guard it; a token call may use it too.
- **Never cached:** every answer, the checks' refusals included, has `Cache-Control: no-store`. The page keeps the key in memory only.
- **On the network** ([below](#on-the-local-network)): a browser gets the key only from a loopback peer (127.0.0.1); from another machine it is `401 service.refused`, `reason: "token"`, while a token call works from anywhere. A page there has no WebCrypto over plain HTTP anyway.
- **A damaged key:** `503 store.browser_key_invalid` (`store_unavailable`), `details: { path, reason }`, `reason` one of `not_a_file`, `wrong_size`, `not_owned` or `unreadable`, with the hint to remove the file. The file is never repaired or replaced; the page then keeps the two preferences in memory only.
- A service started without a key (`browserKey` unset in `ServiceAppOptions`) answers it as an unknown route (404).

### The owner check

Only the OS user the service runs as (the owner) reaches it from this machine ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#only-the-owner-reaches-the-service-ship-61-calls-2-3)).
Before any route runs, each new connection from this machine is looked up once (`owner.ts`), and the answer is kept with the socket, so a kept-alive connection pays once. A failed look-up isn't kept: the next request on that connection is looked up again.

With the network setting off that is every connection, whatever address it comes from: a program may call 127.0.0.1 from any address of its machine.
With it on, it is one from loopback (127/8, `::1`, `::ffff:127.x`), from an address `machineAddresses()` lists, or from one the system says is this machine's (`isOwnAddress`), such as an address of an interface that is down:

| Platform | How |
| --- | --- |
| Linux | The row of `/proc/net/tcp` (an IPv4 peer) or `/proc/net/tcp6` (`::1`, a mapped peer, or an IPv4 client on an IPv6 socket) whose local address is the peer's and whose remote address is the service's; its `uid` column is compared with the owner's. A row of UID 0 with inode 0 is a closed socket no process holds, whatever its state: it is skipped, never taken for root's. When root runs the service, a row of root's must be there at a second look too. |
| macOS | `lsof -nP -a -u <owner uid> -iTCP@<peer>:<port> -F n`, with a 2 s limit: the owner's socket whose local end is the peer's and whose remote end is the service's (an IPv6 socket's mapped `[::ffff:a.b.c.d]` form too). lsof shows only the owner's own processes, so another user's socket isn't found. |
| Windows | `netstat -ano -p TCP` (or `TCPv6` for an IPv6 peer): the row whose local end is the peer's and whose remote end is the service's gives the peer's PID; only addresses, ports and the PID are read (the state column is in the system's language), and a PID of 0 is skipped. Then `tasklist /fi "PID eq <pid>" /fi "USERNAME eq <domain>\<user>" /fo csv /nh`, which lists the process only if the owner runs it. Both share one 2 s limit, and both run by full path from `%SystemRoot%\System32`, never from the `PATH`, in the user's temporary folder ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#2026-12-11-the-owner-check-on-windows-as-built-ship-3646)). |

- **Refused:** `403 service.refused`, `details.reason: "owner"`, message `This ShipFR belongs to another user on this machine.`, hint `Run your own: shipfr service start.`, before the token is judged.
- **Fails closed:** an unreadable table, no row for the connection, or lsof, netstat or tasklist missing, failing or too slow refuses the request too: `403 service.refused`, `details.reason: "owner_unchecked"`, message `ShipFR couldn't check who is calling, so it refused the call. Nothing was read or changed.`
  No route ran and the body wasn't read, so the same request may be sent again. ShipFR's CLI and MCP do that once ([wiring](../../../apps/shipfr/docs/wiring.md#srclocal-clientts)); a client of your own may too, but shouldn't loop: each try is another check on a busy machine.
- **Its log line:** `owner: check failed after <N> ms: <cause>`, with each tool's time where there are tools (`(netstat 1810 ms, tasklist 190 ms)`), once per cause while the service runs. It never names the caller's process, account or command line.
- **The ends a connection opened with:** `runService` keeps each connection's addresses and ports from the server's `connection` event (`createConnectionEnds`), and both the peer and owner checks read those. A peer that resets its connection right after sending a request leaves a socket that no longer knows its peer; it is still judged by the ends it opened with, and a request whose peer can't be told at all is checked, and so refused. A connection reset before the service accepts it has no peer to keep on any system (the system has already forgotten it, which macOS's order of events can bring about on its own), so it is refused that way.
- **The owner** comes from `apps/shipfr/src/bin.ts`: its UID as `ownerUid`; on Windows `runService` asks for its account as it starts (`windowsAccount`: the domain from `whoami`, the user's name from the OS), or a caller passes `ownerAccount` (`RunServiceOptions`, `ServiceAppOptions`); a test passes its own `ownerCheck`. `GET /v1/service` says `owner_check: "enforced"` when it is checked.
- **Its cost:** on Linux, one read of the table and a string search per connection, under 2 ms of CPU with 5,000 sockets (`test/owner.test.ts` measures it against a plain read). On Windows, two process starts per new connection, about 100 to 150 ms on a CI runner; a browser keeps its connections alive.
- **This machine's addresses:** `isOwnAddress` binds a UDP socket to the peer's address, which the system allows only for its own, and sends nothing. Where Linux lets a program bind any address (`net.ipv4.ip_nonlocal_bind`), it also connects the socket to the service's address, which Linux refuses from a foreign one. Any other error counts as this machine, so the connection goes to the owner check. It is asked once per connection, and never for loopback or a listed address.
- **Wait for the answer:** a program that sends its request and closes at once may be refused, the owner's too: once it has closed, the system may no longer say whose it was. Every ShipFR client waits.
- **A peer on another machine** of the private network keeps [the network rules](#on-the-local-network): there is no socket of this machine to look up.

## The web app

The service serves the built app from the `web/` folder beside its code (`apps/shipfr/web/` in the repo, after `pnpm build:web`).

- `GET /`, and any path that isn't a file, answers `index.html` (the app's routes), `cache-control: no-store`.
- `/assets/<name>` and `/<name>` at the root answer that file, if the name is a single segment of letters, digits, `.`, `_` and `-` (not starting with `.`); `assets/` files are content-hashed and `immutable`. No other path reaches the disk.
- Every page and file carries `content-security-policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  `x-content-type-options: nosniff` and `referrer-policy: no-referrer`. Inline style is for Mermaid diagrams, which style their own SVG as they draw; script, images, fonts and calls stay on this origin ([ADR 0007](../../../docs/adr/0007-the-web-app-packaging-and-sign-in.md#2026-12-05-inline-style-for-diagrams-and-the-renderer-loaded-on-demand-ship-3054)).
- The page and files need no sign-in; the Host check (and on the network, the peer check) applies as everywhere.
- `GET /signin`, the old sign-in link, answers `303` to its `to` (a path on this origin; anything else becomes `/`), with or without a code, `no-store`, with `Referrer-Policy: no-referrer`, no body and no cookie.
- A build without `web/` answers a short page that says so.

## Images

The images a document or an issue body shows ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053)). Core decides everything; the service only answers.

- **`showImage`** (`POST /v1/showImage`, `ShowImageInput`: `scope`, `src` the address as written in the Markdown, `document` the document path it is in, absent for an issue body) answers `ImageShow`: `path` (listed spelling), `mount` (null for an issue body), `type`, `size`, `width` and `height`. The web reserves the image's box from these before its bytes load.
- **`GET /v1/image?project=<ref>&src=<address>[&document=<path>]`** takes the same input, each parameter once (`project` and `src` required; a missing or repeated one is `invalid_input`, 400, before anything is read), and answers the bytes from core's `ImageReader`, typed as core read them from the bytes, with
  `content-length`, `x-content-type-options: nosniff`, `content-security-policy: default-src 'none'; sandbox` (nothing loads or runs even if the image is opened as a page), `cross-origin-resource-policy: same-origin`, `referrer-policy: no-referrer` and `cache-control: no-store`, and no `content-disposition`.
- **A refusal** is `not_found.image` (404) as JSON, with `details.path`, `details.resolved` (once there is a project path) and `details.reason`: `path_form`, `remote`, `outside_root`, `outside_mount`, `excluded`, `missing`, `not_image`, `svg`, `lfs_pointer` or `too_large`; a `document` that is not one is `not_found.document`.
- **Limits:** PNG, JPEG, GIF and WebP only, by their bytes; a file named otherwise is never opened. At most `limits.image_bytes` (10 MiB by default; over it `not_found.image` with `reason: "too_large"`, `limit`, `max` and `size`) and 16384 px a side (`MAX_IMAGE_SIDE`).
- **Checks:** the Host, Origin and token checks of every route. A browser may call both from the app's page: an `<img>` there sends `Sec-Fetch-Site: same-origin`. Nothing is written, nothing reaches the network, and the log gets no path.
- A service started without an image reader answers `GET /v1/image` as an unknown route (404).

## Events

`GET /v1/events` streams every change the service makes, and every change made to a registered project's files outside ShipFR while it runs,
as Server-Sent Events ([ADR 0005](../../../docs/adr/0005-live-changes-from-the-local-service.md), [ADR 0006](../../../docs/adr/0006-watching-project-files.md)).
It passes the same token or browser, Host and Origin checks as every route and is refused the same way (401 or 403 with a `service.refused` outcome).
It sends no CORS headers, and the answer is `cache-control: no-store`.

- **Frames.** `retry: 1000` once at the start. Then each event as `id: <cursor>`, `event: <type>` and `data: <the event as one line of JSON>`. A `: ping` comment line comes every 15 s while nothing else does.
- **Events** (`ServiceEvent` in `@shipfr/contracts`). Each has `type` and `cursor`:

  - `change`: one write through the service, or one file changed outside ShipFR ([below](#changes-made-outside-shipfr)).
    Other fields: `at`, `kind`, `origin` (`shipfr` or `external`), `project` (`uid`, `key`, `path`), `issue` (`uid`, `id`, `file`, `previous_file`, or null for a project or document change), `document` (only for `document.changed`: `path`, `mount`, `previous_path`),
    `revision` (the file's new revision; null for a relocate, a delete, an unreadable file, a gone descriptor or a document that is no longer one), `fields` (the changed fields of an edit the service made, else null), and on an `issue.edited` the service made,
    `actor` when the edit named someone (the claim holder's actor, else the edit's `actor`; a browser's is the local user), and on an `issue.created`, `actor` when the create named one (a browser's is the local user, ADR 0020) and `override` for an overridden move.
    An `issue.edited` that changed `status` (an edit, a submit or a workflow switch) carries `move` (`from`, `to`), and a `document.changed` the service wrote carries `actor` when the write named one, as does a project write's `project.added`, `project.relocated` or `project.edited` ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md#2026-12-06-statuses-by-name-and-who-changed-a-project-ship-3144)).
    A `project.claims_reset` carries `actor` when a person reset the claims, and none when a recovery ended them.
    A claim change carries `actor` too (the holder's, or the person who revoked it), and both carry `agent` and `session` when the holder sent them: an MCP session's profile and ID ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#sessions-and-attribution)).
    A request to a person (ADR 0029) gives `request.created` when asked and `request.resolved` when answered or withdrawn, and a request or resolution file changed outside ShipFR `request.changed`; each carries `request` (`uid`, `id`, `file`, `state`), a resolution named by its request's ID and UID with its own `file`.
    A control on an attempt (ADR 0030) gives `control.created` when asked and `control.acknowledged` when acknowledged, and a control or acknowledgement file changed outside ShipFR `control.changed`; each carries `control` (`uid`, `id`, `file`, `state`), an acknowledgement named by its control's ID and UID with its own `file`.
    A setting set or unset through the service (`setSettings`, ADR 0034) gives `settings.changed`, the one change with no project: `project`, `issue`, `revision` and `fields` are null, and it carries `name` (such as `limits.document_bytes`) with `previous` and `value`, the values in effect before and after. A write that left the value as it was gives none, and the activity log doesn't keep it.
    A client tells the shapes apart by `kind`, and treats a kind it doesn't know as "something in this project changed".
  - `ready`: on every connect, after any replay.
  - `resync`: the changes after the client's cursor can't be given.
    Other fields: `reason`: `other_run`, `too_old`, `ahead` or `malformed`.
  - `stopped`: the service is stopping; the stream ends after it.
    Other fields: `reason`: `asked`, `idle` or `signal`.

- **Cursor.** `<run>.<seq>`: run is 16 hex digits, new at each start, and seq counts that run's changes from 1. A `ready`, `resync` or `stopped` event carries the latest change's cursor (`.0` before the first).
- **Reconnecting.** Send the last cursor as `Last-Event-ID`. A cursor within the last 1000 changes of this run gets every change after it, in order, then `ready`. Any other cursor gets one `resync`: read everything again, then follow the live events after it.
- **What counts.** Only writes that changed something: a refused or failed write, an edit that already had its values, and an add or relocate that was already registered send nothing.
  The service's own writes have `origin: "shipfr"` and kinds `issue.created`, `issue.edited`, `project.added` and `project.relocated`, and claim changes `issue.claimed`, `issue.claim_renewed`, `issue.claim_released` and `issue.claim_revoked` (with `revision` and `fields` null: no file changed),
  and `project.claims_reset` (`issue` null too) when a reset or a recovery ended live claims.
  A milestone created or edited (ADR 0017) is `project.edited` with `fields: ["milestones"]` and the descriptor's revision, which it leaves as it was; an epic (ADR 0031), with `fields: ["epics"]`; a cycle, with `fields: ["cycles"]`; and a release, with `fields: ["releases"]`. `moveUnfinished` changes each issue with its own `issue.edited`.
  An execution opened, posted to (a progress report or a handoff) or ended (ADR 0014) is `execution.started`, `execution.updated` or `execution.ended`, with `execution` (`uid`, `id`, `file`, and `outcome` for an end), the execution file's `revision` and the poster's `actor`, `agent` and `session`;
  `.shipfr/executions/` is not watched, so a change made there outside ShipFR sends nothing.
  A comment added ([ADR 0021](../../../docs/adr/0021-comments-are-one-markdown-file-each.md)) is `comment.added`, with `issue` (its `uid`, `id` and `file`), `comment` (`uid`, `id`, `file`), the comment file's `revision` and the author's `actor`, `agent` and `session`, with `via: "web"` for a page's;
  a comment file changed outside ShipFR is `comment.changed` ([below](#changes-made-outside-shipfr)).
  A Git link recorded ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md)) is `git_link.added`, with `issue`, `git_link` (`uid`, `id`, `file`, `kind`, `target`, `change`: `added`, `changed` or `removed`, and the told `state`), the link file's `revision` and the author's `actor`, `agent` and `session`.
  An execution, comment or Git link write never stands for a change of its issue's file, so the issue is never then reported as edited outside ShipFR.
  A claim change never stands for a file change, so a claimed issue is never then reported as edited outside ShipFR.
  A lease that runs out sends nothing; clients judge it by `expires_at`.
  Writes made in-process while no service ran send nothing; the next start takes the files as they are. The activity log keeps them all the same: the CLI records its own writes ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md)).
- **Slow readers.** A stream more than 1000 events behind gets `resync` in place of the backlog.
- **Idle and stop.** An open stream keeps the idle timer from running. On a stop, each stream gets `stopped` and ends; one that isn't read is cut off after 2 s.

### Changes made outside ShipFR

While the service runs it watches `.shipfr/`, `.shipfr/issues/`, `.shipfr/workflows/`, `.shipfr/milestones/`, `.shipfr/epics/`, `.shipfr/cycles/`, `.shipfr/releases/` and `.shipfr/comments/` of every registered project, and the folders of its mounted documents (see **Mounted documents** below).
A file changed there by anything but the service (an editor, `mv`, `rm`, git) gives one `change` with `origin: "external"`, usually within half a second:

| On disk, compared with what the service last saw | `kind` | `issue` and `revision` |
| --- | --- | --- |
| A new issue file | `issue.created` | its `uid` and `id` (null where unreadable), `file`; the new revision |
| A changed issue file | `issue.edited` | the same; `fields` is null |
| A file gone and a new name with the same uid | `issue.renamed` | `file` the new name, `previous_file` the old; the revision now |
| A file gone | `issue.deleted` | the uid, id and file it had; `revision` null |
| `project.md` changed | `project.edited` | `issue` null; the descriptor's revision |
| The workflow file `project.md` names changed, appeared or went | `project.edited` | `issue` null; the descriptor's revision; `fields` `["workflow"]` |
| A milestone file in `.shipfr/milestones/` changed, appeared or went | `project.edited` | `issue` null; the descriptor's revision; `fields` `["milestones"]` (both changes in one event, `["workflow", "milestones"]`, when they come together) |
| An epic file in `.shipfr/epics/` changed, appeared or went (ADR 0031) | `project.edited` | `issue` null; the descriptor's revision; `fields` `["epics"]`, with the others that changed with it |
| A cycle file in `.shipfr/cycles/` changed, appeared or went (ADR 0031) | `project.edited` | `issue` null; the descriptor's revision; `fields` `["cycles"]`, with the others that changed with it |
| A release file in `.shipfr/releases/` changed, appeared or went (ADR 0031) | `project.edited` | `issue` null; the descriptor's revision; `fields` `["releases"]`, with the others that changed with it |
| A comment file in `.shipfr/comments/` created, edited or removed (ADR 0021) | `comment.changed` | `issue` the comment's issue (see below); `comment` its `uid` (null when its file has none), `id` and `file`; the comment file's revision now, or null once it is removed |
| `project.md` gone (the folder moved or was deleted) | `project.edited` | `issue` null, `revision` null; issue changes wait until the project is back or relocated, and are then compared with what was seen |
| A mounted document created, edited, renamed or deleted | `document.changed` | `issue` null; `document` its `path` (relative to the project root), `mount` (its mount's key) and `previous_path` (the old path for a rename, else null); its revision now, or null when it is no longer a document |

- **Never twice.** A write through the service gives its own event only: the service records what it wrote before the watcher can see it.
  A comment's issue is found by its `issue_uid`, else by the ID its name starts with, and is null when no issue file the service has seen is it.
  A start only stamps the comment files, opening none, so a `touch` of one not read since may give one event; a comment ShipFR wrote gives only its `comment.added`.
- **Bursts.** Watch events only say where to look. The service waits for 50 ms of quiet (250 ms at most), then compares the files, so a `git checkout` gives one event per changed file and none for the others, and a file written twice quickly gives one or two.
- **When file events go missing.** macOS's `fseventsd`, when busy (another program writing many files at once), can delay file events by seconds or drop them without any sign to the watcher.
  So the service also compares every watched file's size, times and inode with what it saw a moment before, reading no content: every 5 s, and every second for a minute after it finds a change that no event announced.
  A change younger than a file event's usual delay (1 s) that no event announced yet is looked at at once but counted as unannounced only if no event names it by the next check, so a burst of writes, such as a Backlog.md import, is not taken for dropped events.
  What you can rely on: an outside change shows within 5 s even while the system drops events, and within about a second once the service has seen events go missing.
  A change made just as a watcher starts or stops (a project added, relocated or watched again, a mount added or a folder made in one), which macOS can lose for the process's other watchers or the new one's first moments, shows within about half a second,
  and one made in the next 10 s within about a second, as the checks run every second then.
  These checks cost about 10 µs per watched file, so 5 projects of 500 issues add about half a percent of one core ([ADR 0006](../../../docs/adr/0006-watching-project-files.md#2026-12-02-dropped-events-ship-1311)).
- **Watchers that fail or go quiet.** When a watcher fails it is started again after 500 ms and every file is compared.
  Every 60 s the service also compares every file of every project by content and restarts any watcher whose folder moved or was replaced (macOS goes quiet after a folder move, with no error), so such a watcher costs at most a minute; its changes are still found by the checks above.
- **Mounted documents** ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)).
  The documents are the ones `doc list` lists, and the service watches each mount, never acting on an excluded path (`.git`, `node_modules`, hidden folders and the mount's own exclusions):
  on macOS by one recursive watcher per mount whose events under an excluded path are dropped, elsewhere by a watcher on each folder, never an excluded one.
  A new document, a changed one, a renamed one (the same bytes at a new path, with `previous_path`) and one that is gone (deleted, moved out of view, too large, not text) each give one `document.changed`, with the same bounds as issue files above; a `touch` that changes no byte gives none.
  Mounting or unmounting (through ShipFR or by editing `documentation` by hand) gives only `project.edited`: documents that come into or leave view that way give no event, and the watching follows the new mounts at once.
  A mount or unmount through the service answers only once it has, so a document edited after the answer gives its event.
  Off macOS, a mount with more than 256 folders has its shallowest 256 watched; changes in the others show within 5 s.
  A document ShipFR writes (`createDoc`, `updateDoc`, `appendDoc`, `renameDoc`) gives one `document.changed` from `shipfr` and none from the watcher after it (a rename's names `previous_path`); every other is `external`.
- **Projects added or relocated** through the service are watched from the moment the command answers; a relocated project's old folder no longer is.
- **Just after a start** the service looks at every file once more, and checks every second for 10 s; those reads take turns with requests, about 100 files a turn, so a request waits for one turn's reads, not for every project's ([performance](../../../docs/performance.md#just-after-a-start)).
- An outside change doesn't count as activity for the idle timer.

## On the local network

With `network` on in the data folder's `config.json` (`shipfr service set --network`, [ADR 0022](../../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)), the service listens on 0.0.0.0, every IPv4 interface, and:

- **Hosts:** it also answers `<address>:<port>` for each of this machine's own IPv4 addresses that isn't loopback (`machineAddresses()`, read on each request, so a new address needs no restart). Only IP literals: a DNS name is refused, even one that resolves here.
- **Peers:** every request, whatever its `Host`, must come from loopback or a private range: 10/8, 172.16/12, 192.168/16, 169.254/16 or 100.64/10 (`isLocalPeer`), checked before anything else. Anything else, IPv6 other than `::1` included, is 403 `reason: "peer"`.
  A request for `127.0.0.1:<port>` or `localhost:<port>` must come from a loopback peer (127/8, `::1`, `::ffff:127.x`; `isLoopbackPeer`); another machine naming a loopback host is 403 `reason: "host"`.
- **Origins:** a request for a network address carries no `Origin` or exactly `http://<that address>:<port>`; one for 127.0.0.1 or localhost keeps the loopback rule. A page on one host can't call another.
- **No sign-in:** a browser on another machine of the private network opens `http://<address>:<port>/` and reads and edits as on this machine ([ADR 0023](../../../docs/adr/0023-the-board-opens-without-signing-in.md)). `GET /v1/service` lists the addresses in `network` (`http://192.168.1.20:50445`).
- **Idle:** it never stops when idle.
- **Compressed answers:** a peer that isn't loopback, this machine's own network address included, gets its answers of 2 kB or more in gzip when its `Accept-Encoding` takes it (`compress.ts`): the text ones, JSON and the web app's pages, scripts and styles.
  Each says `Vary: Accept-Encoding`, and `Content-Length` is the length sent. A HEAD's answer, the event stream, images, fonts and the page's key are sent as they are, and so is everything over loopback, where it only costs time ([measured](../../../docs/performance.md#over-the-network)).
- **No paths to a page off loopback:** a request without the token from a peer that isn't loopback, this machine's own network address included, is told no place on this machine ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#2026-12-09-a-page-on-the-network-is-told-no-paths)). `forOffLoopback` (`paths.ts`) rewrites every answer it gets, each method's (writes included), `GET /v1/service`, each event on `GET /v1/events` and `GET /v1/image`'s refusals:
  a field named `path`, `folder`, `dir`, `root`, `checkout`, `cwd`, `worktree` or ending `_path`, `_folder`, `_dir` or `_root` whose value is an absolute path answers `""` (a project's folder, `git.common_dir`, `checkouts`, `home.path`, `data_folder`, `worktree_path`, `listAgents`' and `indexStatus`' files), and an absolute path in a `message`, `hint` or `fix` reads "a folder on the machine ShipFR runs on", or `<folder>` in a code span and in `undo`.
  Where a symbolic link out of a project leads is hidden too, a relative path included (`withoutTargets`): the message still names the link.
  A place with a space in it is replaced whole: the places the answer names, the data folder and the user's home (both passed in by `shipfr`), and when its words name a path that isn't exactly one of the answer's places or the data folder, those `listProjects` names; the rest are found by their shape. A route's thrown error is rewritten too.
  Paths relative to a project root are kept, and what a person or an agent wrote (bodies, titles, `frontmatter`, an execution entry's `facts` and `fields`) is never changed. A page on loopback and a token or read-token call from anywhere are answered as before.

### What another machine may send

With the network setting on, a call from a peer that isn't loopback, this machine's own network address included, names no place on this machine, whether a page or a token makes it. `fromOffMachine` (`off-machine.ts`) judges each method's input, and `GET /v1/image`'s, by its text before anything is looked up. Its table says for each field what happens:

| Field | What happens |
| --- | --- |
| `cwd`, `scope.cwd` | Never used: core gets no caller's folder (`NO_CALLER_FOLDER`). A link's commit is then looked for in the project's own and bound checkouts only |
| `project`, `scope.project`, `items[].project`, and `ref` where it names a project | A registered project's key or UID. Anything else, or no project where the method needs one, is one answer, `404 not_found.project`, the same words whatever is on the disk. `search` and `listActivity` need `all: true` to read every project |
| A folder or file of this machine: `cwd` and `path` of `addProject`, `relocateProject`, `detachCheckout`, `bindRepository` and `setHome`, `folder` of an import, a claim, a start, a post or a submit, `bundle`, `file`, `backup`, and `checkout: true` | `403 service.refused`, `reason: "local_only"`. A start with no `folder` records no checkout; a told `workspace` is kept |
| A path inside the project: `path`, `from`, `to`, `document`, `documents`, `add_documents`, `superseded_by`, `landing`, `exclude`, `paths`, `files`, `workflow`, `artifact` (a web address too) | Allowed when relative. An absolute path, a share, a drive, a backslash, a `..` or a name Windows keeps for a device is `400 invalid_input`, `details: { field, reason: "path" }`, the same on every system |
| An image's `src` | The same, but it may climb with `..`, as documents write it: worked out from the text, and refused when it leaves the project |
| A field with fixed words, such as `decision`, `outcome`, `kind`, `to` of a move, `sort` or `mode` | Allowed. The method's schema takes those words and nothing else, so no table lists it; any other text there is `400 invalid_input`, as from this machine |
| A yes or no, or a number | Allowed, but `checkout: true`, which reads the caller's own checkout |

The answer never repeats what was sent. Free text the table doesn't name is refused, and so is a field that takes fixed words in one form and free text in another (`fixedWordsOf`).
A test reads every method's schema and fails on a text field in no table, on a yes or no or a number it doesn't know by name, and on a type of field it doesn't know, so a new field is judged before it is let through.

So a page on another machine may make the calls a page here makes, but for [what only this machine may do](#this-machine-only).

One answer does depend on a folder: `createProject` is `conflict.folder_exists` when the home has one of that name, or it would write over it.

From loopback nothing is judged: a program there sends any folder, as before.

Everything else (the token, the browser's routes, the headers, the body limit, and [the owner check](#the-owner-check) for a connection from this machine's own address) is as on 127.0.0.1. The traffic is plain HTTP.

## Lifecycle

- **Start:** take `service/service.lock` (O_EXCL), listen, settle the writes a killed process left open in any project ([the write journal](../../store/docs/data-folder.md#the-write-journal)), start watching every registered project (and read each one's files and mounted documents once, as the baseline),
  then write the record.
  So a record always has a listener behind it until the stop begins, and a running service is already watching.
  A start in the background gives up at the lock when `shipfr service stop` was run after it began, or when its folder was removed ([ADR 0004](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-29-a-stop-calls-off-the-starts-under-way-ship-757)).
- **Stop** (on `POST /v1/service/stop`, SIGTERM, SIGINT or the idle timer): remove the record, stop watching, send `stopped` to every event stream and end it, wait for the calls in flight to answer (up to 60 s), stop taking connections, close, release the lock.
  The log gets one line, `stopped: <why>`, and one before it, `stopping: waiting for <n> call(s) in flight`, when the stop has calls to wait for.
  `shipfr service stop` answers once the process has exited.
- **No call runs once a stop begins:** a ShipFR method's route answers 503 `service.unavailable`, `details: { sent: false, reason: "stopping" }`, without running it. The status, stop, event, image and page routes answer as before.
  Together with the wait for calls in flight, a clean stop never cuts a call it ran. So a client whose connection a stop closed with no answer (the stop sweeps a connection it accepted before reading its request, or a reset at the moment it stops listening) knows the call never ran, once the files show that stop: the record of that run gone, and its lock held by a live process or released (`stoppedCleanly` in `@shipfr/store`).
  The CLI then runs the call in-process, and MCP starts the service again and sends it once more.
  The 60 s cap is longer than a client's 30 s answer timeout, so a client never takes a call cut at the cap for one that never ran.
- **Start again:** a client that needs the service starts it with its own Node and ShipFR, or with the installed ShipFR once an upgrade removed one of those ([ADR 0004](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-28-a-session-whose-own-files-are-gone-ship-685)).
- **Idle:** the timer starts when the service starts and again when each request ends or the last event stream closes; it doesn't run while a request is in flight or a stream is open. `SHIPFR_SERVICE_IDLE_MS` sets it (default 30 minutes). With the network setting on there is no idle timer.
- **Port:** `--port`, else `SHIPFR_SERVICE_PORT`, else the `port` setting in `config.json`, else one the OS picks. A port that is taken fails the start with `service.start_failed`, `details.reason: "port_in_use"`; the service never moves to another.
  On Windows and macOS with the network setting on, the port is first bound on 127.0.0.1 and closed, since both would let a bind on every interface succeed beside another program's on loopback (on macOS through `SO_REUSEADDR`, which libuv sets on every socket). A port the system refuses (EACCES: on Windows one in an excluded range, which `netsh interface ipv4 show excludedportrange protocol=tcp` lists; elsewhere one below 1024) is `details.reason: "port_reserved"`, with its own message and hint.
- **The log** (`service/service.log`, 0600, [emptied at each start](../../store/docs/data-folder.md)) holds the start line, a line with the network addresses when the network setting is on, the stop line, errors, a line for each project whose interrupted writes were settled or left at the start, a line for each watcher that failed, and a line naming a file that keeps the service busy, never a request body, a file's content or the token.
  Each line is `<time> <code>: <message>` from the app's one funnel ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6)): the service passes a `LogSink` a code (`service`, `owner`, `watch`, `settle`, `activity`, `busy`) and a short message, and a failure's error rather than its text; the funnel masks every secret and the token (`runService` hands it over with `hold`), keeps one line and at most 500 characters of message, and leaves out a parser's message. An uncaught error is one `crash` line before the process exits. A library's console output and Node's warnings come through the funnel as `console` and `warning` lines, and a failed serve's `error:` line as a `service` line.
