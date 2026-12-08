# @shipfr/contracts

The types and constants every ShipFR package shares, so the CLI, the MCP server and later the web UI see the same records, codes and results.

## Interface

- **Records:** `ProjectSummary` (with `issue_count`, `archived_at` (ADR 0013), and `git`, a `ProjectGit`: the repository and home branch the registry records), `ProjectDetail` (with `state`: `ok`, `read_only`, `invalid` or `missing`), `ProjectList`, `WorkspaceInfo`, `AddProjectResult`,
  `RelocateProjectResult` (with `PreviousPathState` and `previous_home_branch`); `IssueSummary` (with `criteria_progress`, a `CriteriaProgress` of each section's `SectionProgress`, derived from the body, the file's `revision` and `updated_at`, when the file last changed on this machine:
  its modification time, read and never written, so an editor or a `git checkout` sets it as much as ShipFR), `IssueDetail` (with `state`: `ok`, `read_only` or `invalid`, and `valid`, and `body_line`, the file line its body starts on), `IssueList` (its rows `IssueListItem`s: the summary, `type`,
  `milestone_uid` and `created_at` as `IssueDetail` has them, `epic_uid` when the issue is in an epic, `cycle_uid` when it is in a cycle, `release_uid` when it is filed in a release, and the live `claim`), `IssueShow`, `IssueCreate` (the new issue as `IssueShow` reads it), `IssueEdit` (with its `changes`, each a `FieldChange`: a text field's strings, labels as lists, the estimate as an `Estimate`, the body as text),
  `Blocker`, `ProjectRef`.
- **Size limits** (`limits.ts`, [ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8)): `LIMIT_NAMES`, `LIMIT_SPECS` (each limit's default, bounds and unit), `DEFAULT_LIMITS`, `MAX_REQUEST_BYTES`, `SETTING_NAMES`, `LimitExceededDetails` and the settings types (`Settings`, `SettingEntry`, `SettingsShow`, `SettingsSetInput`, `SettingsSet`).
- **The issue query and bulk edits** (`issue.ts`, `bulk.ts`, ADR 0031): `ISSUE_SORT_KEYS` (`IssueSortKey`), `SortDirection` and `RefFilter` (`{ uid, id }` or `"none"`, each entry of `IssueList`'s `*_filters` lists); `BULK_MAX_ITEMS` (500, the default of `limits.bulk_items`), `BULK_FIELDS`, `BulkChange`, `BulkItemInput`, `BulkEditIssuesInput`, `BulkItem` (`BulkItemResult`: `changed`, `unchanged`, `failed`, `not_reached`), `BulkCounts` and `IssueBulkEdit`.
- **Saved views** (`view.ts`, ADR 0031): `VIEWS_FOLDER`, `ISSUE_QUERY_FIELDS` (`IssueQueryField`), `IssueQuery`, `ViewQuery`, `VIEW_LAYOUTS` (`ViewLayout`), `VIEW_FIELDS` (`ViewField`), `ViewSummary`, `ViewDetail`, `ViewList`, `ViewShow`, `ViewSave`, `ViewChange`, `ViewEdit`, `ViewRemove`, `IssueListView` (`IssueList.view`) and the inputs `ListViewsInput`, `ShowViewInput`, `SaveViewInput`, `EditViewInput` and `RemoveViewInput`; `ListIssuesInput.view`, `IssueListItem.parent_uid`, the error code `not_found.view` and the warnings `view.unknown_query_key` and `views.unreadable`.
- **Workflows** (`workflow.ts`, ADR 0012): `WORKFLOW_CATEGORIES`, `WORKFLOW_GATES`, `WorkflowState`, `WorkflowDefinition`, the presets `SIMPLE_WORKFLOW` and `SOFTWARE_WORKFLOW` (`WORKFLOW_PRESETS`), `stateLabel`, `WorkflowView`, `WorkflowUse` with `WorkflowMove`, and the inputs `ShowWorkflowInput`,
  `ValidateWorkflowInput` and `UseWorkflowInput`.
  An issue's status (`IssueStatus`) is a state's slug.
- **Issue constants:** `PRIORITIES`, `ESTIMATE_UNITS` with `Estimate`, and `EDITABLE_FIELDS` (`EditableField`: title, status, the five blocked keys, priority, assignee, delegate, labels, estimate, due, documents, body; `TextField` for the single strings), the fields `issue edit` changes;
  `BLOCKED_TYPES` with `BLOCKED_TYPE_LABEL` (ADR 0012).
- **The API:** `ShipfrApi` (`addProject`, `relocateProject`, `archiveProject`, `unarchiveProject`, `unregisterProject` (`ArchiveProjectInput`, `ProjectArchiveResult`, `ProjectUnregisterResult`), `listProjects`, `showProject`, `workspace`, `listIssues`, `readyIssues`, `nextIssue`, `showIssue`,
  `editIssue`, `createIssue` with `CreateIssueInput`), each returning an `Outcome<T>`: a value with warnings (and `worktree`, the Git worktree a command reached its project from), or one `ShipfrError`.
- **Diagnostics:** `Diagnostic` (`code`, `severity`, `message`, `key`, `line`, `column`, and for a body's link to a document `details`, `LinkDiagnosticDetails` with a `LinkProblemReason`) and its codes: `malformed.*` and `refused.*` from the editing profile; ADR 0001's `validation.*`, `identity.*`, `link.*`, `schema.unsupported` and `metadata.unknown_key`;
  `file.unreadable` for an issue entry that can't be read; and `registry.*` for registrations that no longer match the disk.
- **Errors:** `ErrorCode`, each with one `ErrorCategory` from the product brief's taxonomy (`ERROR_CATEGORY`), and `isRetryable`.
- **Parsed files:** `ParsedSource`, what `@shipfr/markdown` returns for a file and the content store hands to core.
- **The service:** `ServiceStatus`, `ServiceStart`, `ServiceStop`, `ServiceStartInput` and `ServiceControl` (what the `service` commands call); the route table `API_ROUTES` with `SERVICE_STATUS_ROUTE` and `SERVICE_STOP_ROUTE`;
  `HTTP_STATUS`, the HTTP status for each error category ([the HTTP API](../service/docs/http-api.md)).
- **Events:** `Change` (what changed: `ChangeKind`, its `ChangeOrigin` (`shipfr` or `external`), the project, the issue as a `ChangedIssue` with its `file` and `previous_file`, the new revision, the changed fields, and for a service edit who made it, `actor`), what core gives its event sink;
  `ServiceEvent` (`change`, `ready`, `resync` with a `ResyncReason`, `stopped` with a `StoppedReason`, each with a `cursor`), what the service streams; `SERVICE_EVENT_TYPES` and `EVENTS_ROUTE` ([the events](../service/docs/http-api.md#events)).
- **Search** (`search.ts`): `SearchInput` (with `archived`), `SearchResult` (with `unavailable`, each an `UnavailableProject`, and `archived_left_out`) with `SearchHit` (`IssueHit`, `DocumentHit`, `CommentHit`, each with `match`, `snippet` and `highlights`),
  `IndexStatus` (`IndexFileView`, `IndexProjectView`), `IndexRebuild`, and the limits `SEARCH_LIMIT_DEFAULT`, `SEARCH_LIMIT_MAX`, `SEARCH_QUERY_MAX`;
  the error `store.index_unavailable` and the warnings `index.rebuilt` and `index.bypassed` ([ADR 0011](../../docs/adr/0011-search-through-a-rebuildable-index.md)).
- **Document links** (`docs.ts`, [ADR 0027](../../docs/adr/0027-connected-documents.md#2026-12-06-broken-and-ambiguous-links-as-built-ship-3303)): `ListDocLinksInput`, `DocLinks` and `DocLink`, `listDocLinks`'s report of a project's links to documents, paged like `listDocs`; the warnings `link.document_unresolved` and `link.document_ambiguous`.
- **Paging:** `LIST_PAGE_DEFAULT` (50, MCP's page when it isn't told) and `LIST_PAGE_MAX` (200); `limit` and `cursor` on `ListIssuesInput` and `ListDocsInput`, `next_cursor` on `IssueList` and `DocList`.
- **Ready work** (ADR 0013): `ReadyIssuesInput`, `ReadyList` (a page of `ReadyIssue` rows, `ready`, `excluded` by `ReadyExclusion`, `next_cursor`), `READY_EXCLUSIONS` (the order an issue's first reason is counted in), `READY_PAGE_DEFAULT` (20) and `READY_PAGE_MAX` (100).
  Next: `NextIssueInput` (`claim?`, `holder?`, `lease_minutes?`, `idempotency_key?`) and `NextIssue` (`issue`, the ready row, and `claim`), with the error code `ready.none` (`not_found`).
- **Agent profiles** (`agents.ts`, ADR 0014): `AgentProfile`, `AgentList`, `AgentChange`, `AddAgentInput`, `ShowAgentInput`, `RemoveAgentInput`, `AGENT_LIMITS`, and `Attribution` (who made a write: profile, actor, `via`, session; `meta.attribution` on MCP write results).
  `ClaimHolder` takes an optional `agent` and `session`, and `ClaimView` shows them.
- **Comments** (`comment.ts`, [ADR 0021](../../docs/adr/0021-comments-are-one-markdown-file-each.md)):
  `CommentAuthor`, `CommentView`, `IssueComments` (`comments` on `IssueShow`), `AddCommentInput`, `CommentAdd`, `ListCommentsInput`, `CommentList` (`CommentPage` for MCP), `COMMENTS_FOLDER`, `COMMENT_BODY_MAX`, `COMMENTS_SHOWN`, `COMMENTS_LIMIT_DEFAULT` and `COMMENTS_LIMIT_MAX`;
  the context pack's `ContextComment` and `CONTEXT_COMMENT_LIMIT`; the warning `comments.unreadable` and the event kind `comment.added`.
- **Git links** (`git-link.ts`, [ADR 0028](../../docs/adr/0028-git-links-are-one-markdown-file-each.md)):
  `GitLinkView`, `IssueGitLinks` (`git_links` on `IssueShow`), `AddGitLinkInput`, `GitLinkAdd`, `GitLinkChange`, `ListGitLinksInput`, `GitLinkList`, `GitLinkKind`, `GitLinkSource`, `GitLinkLocal`, `DerivedGitLink`, `PullRequestState`, `GIT_LINKS_FOLDER`, `GIT_LINK_NOTE_MAX`, `GIT_LINK_PATHS_MAX` and `GIT_LINK_LOCAL_CHECK_MAX`;
  the warnings `git_links.unreadable` and `git_links.invalid`, the error `not_found.git_link`, the event kind `git_link.added` (with its `change` and `state`) and the activity kind of the same name.
- **Requests to people** (`request.ts`, [ADR 0029](../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md)):
  `RequestView`, `ResolutionView`, `RequestAuthor`, `AskRequestInput`, `RequestAsk`, `ShowRequestInput`, `RequestShow`, `ListRequestsInput`, `RequestList`, `AnswerRequestInput`, `WithdrawRequestInput`, `RequestResolve`, `RequestKind`, `RequestState`, `RequestAnswerBy`, `RequestOption`, `ResolutionOutcome`, `ResolutionFault`, `REQUESTS_FOLDER`, the bounds (`REQUEST_TITLE_MAX`, `REQUEST_BODY_MAX` and the option limits) and the waits (`REQUEST_WAIT_SECONDS_MAX`, `REQUEST_CLI_WAIT_SECONDS_MAX`, `REQUEST_WAIT_POLL_MS`);
  `requests` on `IssueShow` and `ExecutionShow`, the context pack's `ContextRequest` and `CONTEXT_REQUEST_LIMIT`, the warning `requests.unreadable`, the errors `not_found.request`, `request.resolved`, `request.person_required` and `request.own_request`, and the event kinds `request.created`, `request.resolved` and `request.changed` (`request` on the change).
  The inbox's `Inbox`, `InboxItem`, `InboxExecution` and `INBOX_RESOLVED_DAYS`, and its rules `requestIsFor` (a request's `to` is one of these names), `resolvedRecently`, `inboxTime` and `byInboxTime`.
- **Controls** (`control.ts`, [ADR 0030](../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)):
  `ControlView`, `ControlAckView`, `ControlAuthor`, `CancelExecutionInput`, `RetryExecutionInput`, `ControlCreate`, `ShowControlInput`, `ControlShow`, `ListControlsInput`, `ControlList`, `AckControlInput`, `ControlAck`, `ControlKind`, `ControlOutcome`, `ControlState`, `ControlBlockedReason`, `RunnerControls`, `RunnerStop`, `CONTROL_KINDS`, `CONTROL_OUTCOMES`, `CONTROL_STATES`, `CONTROL_BLOCKED_REASONS`, `CONTROLS_FOLDER`, `CONTROL_BODY_MAX` and `CONTROL_RUNNER_MAX`;
  `control` on `ReleaseClaimInput`, `controls` on `ExecutionShow`, the diagnostic `control.ack_ignored` and the warning `execution.control_pending` (`ControlPendingDetails`), the errors `not_found.control`, `control.acknowledged`, `control.person_required`, `conflict.control_pending` and `conflict.control_exists`, and the event kinds `control.created`, `control.acknowledged` and `control.changed` (`control` on the change).
- **Executions** (`execution.ts`, ADR 0014): `ExecutionSummary`, `ExecutionView`, `ExecutionEntry`, `ExecutionChange`, `ExecutionState`, `ExecutionOutcome`, the inputs and answers of `startExecution`, `listExecutions`, `showExecution`, `resumeExecution` (`ExecutionResume`),
  `postProgress` and `postHandoff` (`PostProgressInput`, `PostHandoffInput`, `ExecutionPost`), `submitIssue` (`SubmitIssueInput`, `IssueSubmit`), `EXECUTIONS_FOLDER`,
  what runs an attempt and where it works ([ADR 0030](../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md): `ExecutionRunner`, `ExecutionWorkspace`, their inputs, `EXECUTION_CONTROLS`, `EXECUTION_ISOLATIONS`, `TOLD_ISOLATIONS`, `EXECUTION_RUNNER_NAME` (at most 64 characters), `parseControls`, `runnerFromEnvironment` (checked, its error naming the variable), `runnerText`, `workspaceText`, `isSingleLine`; overlap between live attempts: `ExecutionOverlap`, `EXECUTION_OVERLAP_PATHS_MAX` (20), `overlapText`, and in `diagnostic.ts` `OverlapDiagnosticDetails` for the warnings `execution.overlap` and `execution.shared_worktree`),
  the page bounds (`EXECUTION_LIST_DEFAULT` and `_MAX`, `EXECUTION_ENTRIES_DEFAULT` and `_MAX`) and the bounds of an entry an agent posts (`EXECUTION_FACT_MAX`, `EXECUTION_ITEM_MAX`, `EXECUTION_ITEMS_MAX`, `EXECUTION_ENTRY_MAX_BYTES`).
- **Activity** (`activity.ts`, [ADR 0024](../../docs/adr/0024-activity-is-a-machine-local-log.md)): `ActivityKind`, `ACTIVITY_KINDS`, `ActivityEntry`, `ListActivityInput`, `ActivityList`, `ACTIVITY_RETENTION_DAYS` (90), `ACTIVITY_MAX_ENTRIES` (100,000), `ACTIVITY_LIST_DEFAULT` (50) and `ACTIVITY_LIST_MAX` (200); the warning `activity.unavailable`;
  `move` on an `issue.edited` change that moved the issue, and `actor` on a `document.changed`.
- **The context pack** (`context.ts`, ADR 0015): `IssueContextInput`, `IssueContext` (the head fields, `sources`, `omitted`, `instructions`, then `markdown` or `sections`),
  its section records (`ContextIssueSection`, `ContextCriteriaSection`, `ContextCompletionSection`, `ContextHandoffSection`, `ContextPrerequisite`, `ContextDocument`, `ContextInstructions`), `ContextInstructionsReport`, `ContextSource`, `ContextOmission`, `CONTEXT_FORMATS` and the bounds `CONTEXT_BUDGET_DEFAULT` (49,152), `CONTEXT_BUDGET_MIN`,
  `CONTEXT_BUDGET_MAX`, `CONTEXT_ROW_LIMIT`, `CONTEXT_PREREQUISITE_HANDOFF_BYTES` and `CONTEXT_CUT_MIN_BYTES`, and `CONTEXT_INSTRUCTIONS_FILE` (`AGENTS.md`).
- **The Backlog.md import** (`import.ts`, ADR 0017): `ImportBacklogInput` (`mode: "dry_run"`),
  `BacklogImportReport` and its rows (`ImportCount`, `ImportStatusMapping`, `ImportPlannedFile`, `ImportFieldMapping`, `ImportLossy`, `ImportCollision`, `ImportUnresolved`, `ImportReference`, `ImportInvalidRecord`),
  the diagnostic codes `ImportCode` (`import.heading_unmovable` and the rest) and the errors `import.source_invalid`, `import.unmapped_status` and `import.records_invalid`.
- **The import bundle** (`import-bundle.ts`, `import-bundle-schema.ts`, ADR 0019): the records (`ImportBundleHeader`, `BundleRecord` and its kinds, `BUNDLE_RECORD_KEYS`),
  the published JSON Schema `IMPORT_BUNDLE_SCHEMA` (`$id` `IMPORT_BUNDLE_SCHEMA_ID`, one line of `bundle.jsonl`, the subset of draft 2020-12 core's checker reads), and `import check`'s `CheckImportBundleInput`, `BundleCheck`, `BundleProblem`,
  the `import.bundle_*` diagnostic codes and the error `import.bundle_invalid`; `export bundle`'s `ExportBundleInput`, `BundleExport` and `ExportNotHeld`.
- **The archive** (`export-archive.ts`, ADR 0025): `ArchiveExporter`, `ExportArchiveInput` and `ArchiveExport`, the manifest `ExportManifest` (`EXPORT_MANIFEST_VERSION`, `EXPORT_MANIFEST_NAME`), its roles, skip reasons and `EXPORT_LEFT_OUT` table, the limits, and the errors `export.changed`, `export.exists` and `export.too_large`; `restore.invalid_backup`, an archive the zip reader refuses (ADR 0032).
- **Diagnostics** (`diagnostics.ts`, [ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7)): `DiagnosticsBundle` and its sections, `DIAGNOSTICS_FORMAT`, `DIAGNOSTICS_VERSION`, `DIAGNOSTICS_LOG_LINES` and `DIAGNOSTICS_SECTIONS`, the CLI's `DiagnosticsWritten`, and the error `diagnostics.exists`.
- **Format upgrades** (`upgrade.ts`, ADR 0032): `UpgradeProjectInput`, `ProjectUpgrade` and its rows (`UpgradeVersionCount`, `UpgradeStepUse`, `UpgradeFile`, `UpgradeDiffLine`, `UpgradeLeft`, `UpgradeSnapshot`), the error `upgrade.stale_plan`, the warning `upgrade.file_invalid` and the note `schema.upgrade_available`.
- **MCP:** `McpControl` (what `shipfr mcp start` calls, with the actor and the profile), `SearchPage` and `ProjectPage` (a list page with `next_cursor`; `ProjectPage` adds `total`).
- **The `--json` envelope:** `Envelope`, `ENVELOPE_VERSION`; documented in [the CLI's output reference](../cli/docs/output.md).
- `FORMAT_VERSION`: the file format version, 1 ([ADR 0001](../../docs/adr/0001-file-format-v1.md)).

Codes are added when a task first uses them.

## Owns, and never

- **Owns:** the shapes and names other packages agree on.
- **Never:** depends on another package or holds logic beyond constant tables. The service's request schemas (Zod) live in `@shipfr/service`, typed against these inputs.

## Test

`pnpm exec vitest run --project contracts` from the repo root.
