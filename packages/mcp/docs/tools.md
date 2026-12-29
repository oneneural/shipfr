# MCP tools

`shipfr mcp start` serves these 78 tools (`TOOLS` in `src/tools.ts`).
Every result is the `--json` envelope of the matching CLI command ([output](../../cli/docs/output.md)), so an agent branches on `error.code` exactly as a script does.

## The tools

Every tool takes an optional `project`: a key (`ATL`), a UID or a folder path, as `--project`.
Without it, the scope is the project the server's working folder is in (MCP clients start the server in their own folder).
An agent in another Git worktree of a registered checkout's repository works on the registered checkout's queue, and each result's `meta.worktree` names its worktree; an agent in a code repository a project binds, or any worktree of it, works on that project,
and `meta.binding` names the binding ([ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)); binding is a person's setup step, with no tool; while the registered checkout is off its home branch, `issue_create`, `issue_edit`,
`issue_claim` and `issue_renew` fail with `conflict.branch_switched` and reads carry a warning; while a Git command is still checking files out there, writes and claims wait up to 5 s, then fail with `store.git_busy`, retryable ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md), [output](../../cli/docs/output.md#from-another-git-worktree)).

Each tool below names the CLI command it matches, its arguments beyond `project`, and the `data` of its result.

- `project_list`, as `shipfr project list`
  - Arguments: `limit?`, `cursor?` (no `project`)
  - `data`: `projects` (this page, each with its `location`: `home` or `folder`, and `archived_at`: archived projects are listed too), `home`, `total`, `next_cursor`
- `project_show`, as `shipfr project show`
  - Arguments: none
  - `data`: `ProjectDetail`, with the descriptor's `revision` and its `repositories`, each with where it is bound on this machine (`local`, or null), whose `folder` is null when the bound folder isn't on the disk now
- `workflow_show`, as `shipfr workflow show`
  - Arguments: none
  - `data`: `WorkflowView`: where the workflow comes from (`source`, `file` and its `revision`), its `states` in workflow order (`slug`, `label`, `category`, `order`, `next`, `requires`), `definition_of_done`, `valid` and `diagnostics`
- `issue_list`, as `shipfr issue list`
  - Arguments: `status?` (a list of slugs or labels), `blocked?` (true: only blocked issues; false: only the others), `claimed?` (true: only issues with a live claim; false: only the others), `parent?` (its children only), `milestone?` (a milestone's ID such as `m-1`, or UID: its issues only), `epic?` (an epic's ID such as `epic-1`, or UID: its issues only; `none`: the issues in no epic), `cycle?` (a cycle's ID such as `cycle-1`, UID, `current` or `next`: its issues only; `none`: the issues in no cycle), `release?` (a release's ID, UID or version: the issues planned for it; `none`: those in no release), each one reference or a list of them, any of which matches, `label?`, `assignee?`, `delegate?`, `type?` and `priority?` (lists: any of the values, ignoring case; `none` for no priority),
    `sort?` (`manual`, the default, `priority`, `created`, `updated`, `title` or `id`, as the web sorts), `direction?` (`asc` or `desc`; each key has the web's default), `view?` (a saved view's ID such as `view-1`, or UID: its query first, the other filters narrowing it, `sort` and `direction` replacing its order; `data.view` names it), `limit?`, `cursor?`
  - `data`: `IssueList` with this page's `issues` in the project's manual order (each with its `revision`, `updated_at`, `rank`, `type`, `milestone_uid`, `epic_uid`, `cycle_uid` and `release_uid` (each only when it is in one), `created_at`, block, `waits_on` (the prerequisites still open, each `{ uid, id, project_uid? }`; only when there is one) and live `claim`: who holds it and until when, or null), `total` (every issue file), `next_cursor`
- `issue_ready`, as `shipfr issue ready`
  - Arguments: `limit?` (1 to 100, default 20), `cursor?`
  - `data`: `ReadyList`: this page's `issues` (bounded rows: `uid`, `id`, `title`, `status`, `status_label`, `priority`, `labels`, `criteria_progress`, `revision`, `prerequisites`, `rank`; no body), `ready` (every ready issue),
    `excluded` (the others by first reason: `invalid`, `state`, `blocked`, `waiting`, `sub_issues`, `claimed`), `next_cursor`
- `issue_next`, as `shipfr issue next`
  - Arguments: `claim?` (true: claim it for this session in the same step), `lease_minutes?` (with `claim`; 1 to 1440, default 60), `start?` (with `claim`: open an execution too), `runner?`, `workspace?`, `folder?`, `dispatch_key?` and `retry_of?` (with `start`, as `issue_claim`), `idempotency_key?` (with `claim`)
  - `data`: `NextIssue`: `issue` (the `issue_ready` row of the first ready issue, with its `revision`) and `claim` (this session's, or null without `claim`).
    Nothing ready is `ready.none` with `details.excluded`
  - From a session started with `--agent`, issues delegated to another agent profile are skipped, and `ready.none` adds `details.delegated` ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md#the-agent-delegate-call-7)); without a profile nothing is skipped
- `issue_show`, as `shipfr issue show`
  - Arguments: `ref` (ID in any case, or UID)
  - `data`: `IssueShow`: every field, the body, `blockers` (what it waits on) and `blocks` (what waits on it), each with `id`, `title` and `status`, linked `documents` (each with its `title`, or `resolved: false` and a `reason`),
    `criteria` (acceptance criteria and Definition of Done: each item's `id`, `text`, `checked`, `removed`, `line`, and `checked`/`total` per section), problems and `revision`
- `issue_context`, as `shipfr context` (`shipfr issue context`)
  - Arguments: `ref`, `budget_bytes?` (1,024 to 1,048,576, default 49,152), `format?` (`markdown`, the default, or `json`)
  - `data`: `IssueContext`: `project`, `issue`, `format`, `budget_bytes`, `bytes`, `estimated_tokens` (`token_estimate: "bytes/4"`), `pack_revision`, `sources` (every file read, with `included`), `omitted` (each part left out or cut, with its `reason` and `read_with`), `instructions` (`AGENTS.md` and what became of it: `absent`, `whole`, `cut`, `omitted`, `too_large` or `unreadable`),
    then `markdown` (the whole pack) or `sections` (the same content, structured)
- `doc_list`, as `shipfr doc list`
  - Arguments: `mount?` (a mount's key), `series?` (such as `decision`), `status?`, `archived?` (`true` lists archived documents too), `limit?`, `cursor?`
  - `data`: `DocList` with this page's `documents` (each with its `path`, `title`, `revision`, record `id` and `status`, and `archived_at`, or null), every `mount` with its state and count, `skipped`, `total`, `archived_left_out` (the archived documents left out), `next_cursor`
- `doc_show`, as `shipfr doc show`
  - Arguments: `path` (relative to the project root, as `doc_list` gives it, or a record ID such as `decision-1`)
  - `data`: `DocShow`: the document's `frontmatter`, `body`, `title` and `revision`, `linked_documents`: the other documents whose body links to it with a relative Markdown link or a wiki link, and `linked_issues`: the issues that link to it through `documents` or their body ([ADR 0027](../../../docs/adr/0027-connected-documents.md))
- `doc_links`, as `shipfr doc links --problems`
  - Arguments: `problems?` (default true: only the broken and ambiguous links; false: every link), `limit?` (1 to 200, default 50), `cursor?` (bound to `problems`)
  - `data`: `DocLinks`: this page's links of the project's document and issue bodies by `file` and `line` (the file's, frontmatter counted), with its `form`, `target`, `state` and its `reason` (`missing`, `outside_mount`, `excluded`, `not_markdown`, `too_large`, `case_mismatch` with `listed_path`, `no_record`) or `candidates`; `checked`, which counts the whole project; `total` and `next_cursor` ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-06-broken-and-ambiguous-links-as-built-ship-3303)).
    `doc_show` and `issue_show` carry the same problems of their body as `link.document_unresolved` and `link.document_ambiguous` warnings with `details`
- `search`, as `shipfr search`
  - Arguments: `query?`, `kind?` (`issue`, `document`, `comment`, any of them), `type?`, `status?` (a state's slug or label, or a category), `label?` (all must match), `assignee?`, `claimed_by?`, `all?`, `archived?` (with `all`: search archived projects too), `limit?` (1 to 100, default 20), `cursor?` (bound to the query and the filters)
  - With a filter and no `query`, it lists what the filter keeps; an unknown status or type is `invalid_input` with the known ones in `details.allowed`
  - `data`: `SearchResult` with this page's `hits` (exact ID, UID or path first, then text matches: every word in the ID, path or title, then in the headings or labels, then anywhere, the more linked first, an archived document after the active hits of its band; each with a plain-text `snippet`, `highlights`, `heading` and `archived` (its project's), a document's `archived_at`, and an issue's `status_label` and `status_category` from its workflow), `filters`, `kinds` (matches per kind under the other filters), `kinds_left_out` (documents and comments, with an issue filter), `total`, `next_cursor`, and for a workspace search `unavailable` and `archived_left_out`
- `issue_create`, as `shipfr issue create`
  - Arguments: `title`, `parent?` (ID or UID: a child, `ATL-42.3`), `milestone?` (ID or UID), `epic?` (ID or UID; null: no epic; left out, a child is in its parent's epic), `cycle?` (ID, UID, `current` or `next`; null or left out: no cycle, as a child doesn't take its parent's), `release?` (a planned release's ID, UID or version; null or left out: none), `type?`, `status?`, `priority?`, `assignee?`, `delegate?` (an agent profile name), `labels?`, `estimate?` (`{ "value": 2, "unit": "days" }`), `due?` (`YYYY-MM-DD`),
    `documents?` (paths from `doc_list` to link, each once, as `--add-doc`: one that is not a document is `not_found.document` with `details.reason`, and no issue is created), `body?`, `acceptance_criteria?` (texts, written as AC-1 up; the project's Definition of Done follows),
    `blocked?` with `blocked_type?`, `blocked_reason?`, `blocked_owner?` and `blocked_next_action?`, `blocked_by?`, `related?` (lists of IDs or UIDs, another project's by ID), `duplicate_of?` (it is then created in the first canceled state unless `status` says another),
    `idempotency_key?`
  - `data`: `IssueCreate`: the new issue with its `revision`
- `issue_comment`, as `shipfr issue comment`
  - Arguments: `ref`, `body` (Markdown, up to 64 KiB), `idempotency_key?`
  - `data`: `CommentAdd`: `project`, `issue` (`uid`, `id`) and `comment`: its `id` (`ATL-42-c3`), `uid`, `file`, `actor`, `agent`, `via`, `session`, `created_at`, `body` and `revision`.
    The author is always this session's, never an argument
- `issue_evidence`, as `shipfr issue evidence --ac`
  - Arguments: `ref`, `criteria` (`AC-1` or `1`, 1 to 64), `outcome` (`passed` or `failed`), `source` (one line, at most 1024 bytes), `observed?`, `artifact?` (a path in the project or an `http`/`https` URL), `commit?`, `body?` (Markdown, up to 64 KiB), `idempotency_key?`
  - `data`: `EvidenceAdd`: `project`, `issue`, `evidence` (`EvidenceView`, with the `provenance` ShipFR derived) and `criteria`, the evidence of each criterion it covers after it.
    The author is always this session's, never an argument
- `issue_ask`, as `shipfr issue ask`
  - Arguments: `ref`, `kind` (`question` or `decision`), `title` (one line, up to 200 characters), `body?` (the context, Markdown, up to 16 KiB), `options?` (a decision's 2 to 10, each `{ "key", "label", "description"? }`), `answer_by?` (`person`, the default, or `anyone`), `to?`, `idempotency_key?`
  - `data`: `RequestAsk`: `project`, `issue` and `request` (`RequestView`: its `id` (`ATL-42-q1`), `state: "pending"`, `execution`, options and `revision`). It returns at once; the request waits for a person, in the web inbox or a terminal.
    The author is always this session's, never an argument
- `request_show`, as `shipfr request show`
  - Arguments: `id` (`ATL-42-q1`, any case, or UID), `wait_seconds?` (0 to 50, under the 60-second tool timeout several clients have: read again every second until it is answered or withdrawn, the time runs out, or the client cancels the call; call again to wait longer)
  - `data`: `RequestShow`: `project` and `request`, with its `state` and `resolution` (the answer, its `option` and `option_label`, who, from where and whether it `counts`). `request_changed` says that the request's file changed since: `option_label` is then null, and `title`, `options` and `body` are today's, not what was answered. Still `pending` after a wait means no answer yet
- `request_list`, as `shipfr request list`
  - Arguments: `issue?` (ID or UID), `state?` (any of `pending`, `answered`, `withdrawn`; all when left out)
  - `data`: `RequestList`: `project` and `requests`, newest first
- `request_answer`, as `shipfr request answer`
  - Arguments: `id`, `request_revision` (from `request_show`), `option?` (a decision's key), `body?` (a question's answer, or a decision's note), `idempotency_key?`
  - `data`: `RequestResolve`: `project`, `issue` and `request` with its new `resolution`. Only for an `answer_by: anyone` request another asked
- `request_withdraw`, as `shipfr request withdraw`
  - Arguments: `id`, `request_revision`, `reason?`, `idempotency_key?`
  - `data`: `RequestResolve`, as for an answer. Only for the session's own request: asked by its agent profile, or without one in this session
- `execution_cancel`, as `shipfr execution cancel`
  - Arguments: `ref` (an execution ID or UID, or an issue for its live attempt), `reason?`, `idempotency_key?`
  - `data`: `ControlCreate`: `project`, `issue` and `control` (`ControlView`), attributed to the session. ShipFR never stops a process: the attempt's runner answers it
- `execution_retry`, as `shipfr execution retry`
  - Arguments: as for `execution_cancel`; an issue names its live attempt, else its latest
  - `data`: `ControlCreate`; `blocked` at once when the issue is closed, blocked, or held by someone else
- `control_list`, as `shipfr control list`
  - Arguments: `issue?`, `execution?`, `state?` (any of `CONTROL_STATES`; a blocked control also matches its state underneath), `runner?`, `instance?` and `since?` (a harness checking in: its name, its instance, and the `checked_in_at` of the last answer it acted on; the last two need `runner`)
  - `data`: `ControlList`: `project` and `controls`, newest first; with `runner`, also `runner` (`RunnerControls`): the check-in (`recorded`, `since`) and `to_answer`, `to_start` (each with its `dispatch_key`), `to_stop`, `blocked` and `unverified` (files that name the runner and that nobody here is known to have asked: do nothing, tell your person). Not read-only: a list without `issue` or `execution` that succeeds records the check-in. Not paged: a runner's own attempts only
- `control_ack`, as `shipfr control ack`
  - Arguments: `id`, `outcome` (`accepted`, `refused` or `withdrawn`), `reason?` (required to refuse), `runner?`, `idempotency_key?`
  - `data`: `ControlAck`: the control as it stands after. The first acknowledgement wins; a second is `control.acknowledged`. `withdrawn` is only for a control this session's agent profile asked, or without one this session
- `issue_comments`, as `shipfr issue comments`
  - Arguments: `ref`, `limit?` (1 to 200, default 50), `cursor?`
  - `data`: `CommentPage`: this page's `comments`, oldest first (each as above, with `reply_to` and `diagnostics`), `total`, `offset`, `limit` and `next_cursor`
- `issue_link`, as `shipfr issue link`
  - Arguments: `ref`, `kind` (`branch`, `commit` or `pull_request`), the matching `branch`, `commit` or `url` (a pull request may also give `branch`), `repository?` (a key from `project_show`), `remote?`, `paths?` (at most 500), `note?` (Markdown, up to 64 KiB), `idempotency_key?`
  - `data`: `GitLinkAdd`: `project`, `issue` (`uid`, `id`) and `link` (`GitLinkView`: its `id` (`ATL-42-g1`), `kind`, `repository`, `remote`, `branch`, `commit`, `url`, `number`, `state`, `paths`, `source`, `actor`, `agent`, `via`, `session`, `created_at`, `note`, `revision`, ...).
    The author is always this session's, never an argument
- `issue_links`, as `shipfr issue links`
  - Arguments: `ref`
  - `data`: `GitLinkList`: `current` (the newest record of each target that isn't a removal) and `records` (every record, oldest first)
- `issue_edit`, as `shipfr issue edit`
  - Arguments: `ref`, `expected_revision`, then any of `title`, `type`, `parent`, `milestone` (ID or UID; null takes it out), `epic` (ID or UID; null takes it out), `cycle` (ID, UID, `current` or `next`; null takes it out), `release` (ID, UID or version of a planned release, else `release.wrong_status`; null takes it out, and a release that shipped it keeps it), `status`, `priority`, `assignee`, `delegate`, `due`, `labels`, `add_labels`, `remove_labels`, `documents`, `add_documents`, `remove_documents`, `estimate`, `body`; `idempotency_key?`
  - `data`: `IssueEdit`: `changes`, `previous_revision` and the new `revision`
- `issue_bulk_edit`, as `shipfr issue bulk --yes`
  - Arguments: `items` (1 to 500: each `ref`, `project?` (key, UID or path; default the readable ID's project, else this one) and `expected_revision`, which every item needs unless `dry_run`), `change` (any of `status`, `priority`, `assignee`, `delegate`, `labels`, `add_labels`, `remove_labels`, `type`, `milestone`, `epic`, `cycle` and `release`, as `issue_edit` takes them), `dry_run?`, `idempotency_key?`
  - `data`: `IssueBulkEdit`: each item's `result` (`changed`, `unchanged`, `failed` with its `error`, or `not_reached`), its `project`, `issue`, `revision` (the current one in a dry run: send it back to apply) and own `warnings` (`idempotency.replayed` when a resend answered it from its receipt), a count per project (`projects`) and in all (`counts`)
  Each item is its own `issue_edit` under its project's lock, with no rollback: one that fails (a stale revision, someone else's claim) fails alone; an archived, unavailable or locked project (`store.locked` or `store.git_busy`, waited for once) fails its items, and the other projects apply; only an unexpected `internal` error stops the rest (`not_reached`). More than 500 items is `bulk.too_many`. With a key, each item is keyed `<key>:<issue UID>`, so a resend applies each at most once ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#bulk-edits-ship-151-call-10)).
- `issue_move`, as `shipfr issue move`
  - Arguments: `ref`, `to` (a state's slug or label), `check?` (true: only check, write nothing), `expected_revision`; `idempotency_key?`
  - `data`: `IssueEdit` with `move`: `from`, `to`, `check`; a refusal is `workflow.transition_refused` with every reason in `details.reasons`
- `issue_rank`, as `shipfr issue rank`
  - Arguments: `ref`, `to` (`top`, `bottom`, `before`, `after` or `none`), `anchor` (for `before` and `after`: the issue to go next to), `expected_revision?`, `idempotency_key?`
  - `data`: `IssueRank`: the `issue`, `change`, `previous_rank` and `rank`, `position` (1-based), the `previous` and `next` issues now, `rebalanced` (other issues re-ranked to make room), `previous_revision`, `revision`
- `issue_block`, as `shipfr issue block`
  - Arguments: `ref`, `expected_revision`, `type` (`prerequisite`, `decision`, `environment`, `external` or `conflict`), `reason`, `next_action`, `owner?`; `idempotency_key?`
  - `data`: `IssueEdit`, the status kept
- `issue_unblock`, as `shipfr issue unblock`
  - Arguments: `ref`, `expected_revision`; `idempotency_key?`
  - `data`: `IssueEdit`; `change: "unchanged"` when it wasn't blocked
- `issue_dep_add`, as `shipfr issue dep add`
  - Arguments: `ref`, `on` (readable IDs or UIDs, at least one; another registered project's readable ID, `WEB-7`, waits on its issue), `expected_revision`; `idempotency_key?`
  - `data`: `IssueEdit` with `dependencies`: `changed`, `already` and the `blockers` after it; another project's issue carries `project_uid`, `project_key`, `project_name`, `status_label` and `disclosure`
  - Errors: `dependency.cycle` (across projects with `details.path` and `details.unread`), `project.archived`, `project.unavailable`, `dependency.cross_project` (a key no registered project has)
- `issue_dep_remove`, as `shipfr issue dep remove`
  - Arguments: `ref`, `on`, `expected_revision`; `idempotency_key?`
  - `data`: `IssueEdit` with `dependencies`; by UID an entry is matched as written, in any project
- `issue_criteria`, as `shipfr issue ac` or `issue dod`, with the action
  - Arguments: `ref`, `section` (`acceptance_criteria` or `definition_of_done`), `action` (`add`, `check`, `uncheck` or `remove`), `ids` (check, uncheck, remove) or `texts` (add), `expected_revision`; `idempotency_key?`
  - `data`: `IssueEdit` with `criteria`: `changed`, `already` and the section's `list` after it; the `issue` row's `criteria_progress` agrees with it.
    The envelope's `command` is `issue.ac.<action>` or `issue.dod.<action>`
- `issue_section`, as `shipfr issue note`
  - Arguments: `ref`, `section` (a heading's text; `plan`, `notes`, `summary` also match Backlog.md's), `mode` (`append` or `set`), `text`; `expected_revision` (required for `set`), `idempotency_key?`
  - `data`: `IssueEdit` with `section`: the heading, `mode`, `created`, the `entry` as written and its `line`.
    The envelope's `command` is `issue.note`
- `issue_claim`, as `shipfr issue claim`
  - Arguments: `ref`, `lease_minutes?` (1 to 1440, default 60), `start?` (true: open an execution under the claim), and with `start` ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)):
    `runner?` (`name`, `instance?`, `controls?` from `cancel` and `retry`: what runs the attempt; default the server's `SHIPFR_RUNNER`, `SHIPFR_RUNNER_INSTANCE` and `SHIPFR_RUNNER_CONTROLS` (checked when `mcp start` runs), else this session, named after its client with `controls: ["cancel"]`),
    `folder?` (an absolute folder on this machine whose Git says where the work is, when it isn't the server's folder; never written), `workspace?` (`repository?`, `branch?`, `worktree?`, `isolation?`, `paths?`: the place as told, for a sandbox ShipFR can't read),
    `dispatch_key?` (1 to 200 characters of `A-Z a-z 0-9 . _ : / -`: names the attempt for good, so a call sent again with it returns that attempt in any state and starts nothing) and `retry_of?` (the execution ID this attempt retries, of the same issue)
  - `data`: `IssueClaim`: `change` (`claimed`, or `renewed` when this session already held it) and the `claim`; with `start`, `execution` (`change` `started`, or `unchanged` for this session's live one, and the `ExecutionSummary`).
    An attempt found by its `dispatch_key`, even when its file is gone, is `change: "none"` with `execution.dispatched: true`: nothing was claimed or written, and `claim` is this session's live claim on its issue, or null
- `issue_renew`, as `shipfr issue renew`
  - Arguments: `ref`, `lease_minutes?` (default: the claim's own length)
  - `data`: `IssueClaim` with `change: "renewed"`
- `issue_release`, as `shipfr issue release`
  - Arguments: `ref`, `control?` (the cancel or retry of the attempt this release answers, recorded in its Ended entry)
  - `data`: `IssueClaim` with `change: "released"`, or `none` when this session held no claim on it; `execution` (`change: "ended"`) when it ended the live execution
- `execution_list`, as `shipfr execution list`
  - Arguments: `issue?`, `agent?` (a profile name), `live?` (true: running or waiting; false: the others), `limit?` (1 to 100, default 20), `cursor?`
  - `data`: `ExecutionList`: this page's `executions`, newest first (bounded rows: each with its `phase`, its `latest` progress report, handoff or submit as short plain text, while waiting its `blocker`, its `runner`, its latest `workspace`, its `worktree_path` on this machine and its `overlaps` with other live attempts; with `issue`, a live row's `work_folder`, the folder of that work tree to start in, or null when it isn't on the disk now; never the whole text), `total`, `next_cursor`
- `activity_list`, as `shipfr activity`
  - Arguments: `all?` (true: every project), `actor?` (an actor or agent profile, any case), `kind?` (a list of activity kinds, such as `issue.moved` and `comment.added`), `limit?` (1 to 200, default 50), `cursor?`
  - `data`: `ActivityList`: this page's `entries`, newest first (each with `cursor`, `at`, `kind`, `origin`, `project`, `actor`, `agent`, `issue` with its current `title`, `document`, `comment`, `execution`, `fields` and `move`), `workflow_states` (each named project's workflow states by UID, to show a move's statuses by label), `next_cursor`, and `retention` (90 days, 100,000 entries); the same entries as `shipfr activity --json` ([activity](../../cli/docs/output.md#activity), [ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md))
- `execution_show`, as `shipfr execution show`
  - Arguments: `ref` (an execution's ID such as `ATL-44-e1` or UID; or an issue, for its live execution, else its latest), `limit?` (1 to 50 entries, default 10), `cursor?`
  - `data`: `ExecutionShow`: the `execution` summary, `preamble`, `last_handoff` in full, `attempts` (the issue's executions chained to it by `retry_of`, oldest first) and a page of `entries`, newest first
  - A live attempt that shares a known path with another live attempt of the project in one repository warns `execution.overlap`, and one in the same worktree on this machine `execution.shared_worktree`, each naming the other attempt, its issue and the shared paths; `issue_show`, `issue_claim` and `issue_next` with `start`, `execution_progress` and `execution_handoff` warn the same, the writes after they record the place ([overlap](../../cli/docs/output.md#executions), [ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md))
- `execution_progress`, as `shipfr execution progress`
  - Arguments: `ref` (the live execution's ID or UID, or the issue), `summary`, `phase?`, `links?` (up to 100, one line each), `blocker?`, `checkout?` (true: also record where the work is, read from Git in the server's folder or `folder`, as a `Workspace` entry in the same write; outside a work tree it warns `execution.no_checkout`), `workspace?` (the place as told, not with `checkout`), `folder?`, `idempotency_key?`
  - `data`: `ExecutionPost`: `opened` (true when no execution was live, so one was opened first), the renewed `claim`, the `execution` after the entry and the `entry` as written
- `execution_handoff`, as `shipfr execution handoff`
  - Arguments: `ref`, `done`, `remaining`, `next_step`, and optionally `summary`, `branch`, `revision`, `files`, `decisions`, `checks_run`, `problems`, `open_input`, `checkout`, `workspace` and `folder` (as `execution_progress`), `idempotency_key`
  - `data`: `ExecutionPost`, as `execution_progress`
- `execution_resume`, as `shipfr execution resume`
  - Arguments: `ref` (the handle: an execution's ID such as `ATL-44-e1`, any case, or UID; never an issue)
  - `data`: `ExecutionResume`: `execution_show`'s answer (the summary, `last_handoff`, the newest entries) with `change` (`resumed`, or `unchanged` when this session holds it already), `issue` and `claim` (this session's now, at the next generation)
- `issue_submit`, as `shipfr issue submit`
  - Arguments: `ref`, `summary`, `expected_revision`, and optionally `revision` (the commit), `branch`, `to` (a review state), `keep_claim`, `check`, `folder` (whose Git gives the `Workspace` entry written just before `Submitted`; default the folder this session's start named, else the server's folder, whose entry is written only when the attempt's latest place was read from the same repository and worktree), `idempotency_key`
  - `data`: `IssueSubmit`: the `issue` with its `status` now, `move` (`from`, `to`; null when it was in review already), `check`, `opened`, the `execution` ended as `submitted`, its `Submitted` `entry`, `claim` (null once released; this session's when kept), `previous_revision` and `revision`
- `doc_create`, as `shipfr doc create`
  - Arguments: `path` (a new `.md` file inside a mount, or with `series` the folder for the record), `series?`, `title?` and `status?` (with `series` only), `body?`, `idempotency_key?`
  - `data`: `DocWriteResult`: `change` `created`, the `document` with its `revision`
- `doc_update`, as `shipfr doc update`, `shipfr doc review`, `shipfr doc archive` and `shipfr doc unarchive`
  - Arguments: `path` (or a record ID), `expected_revision`, `body?`, and `title?`, `status?`, `date?`, `superseded_by?` (a record ID or a document path), `type?`, `owner?` (`null` clears one), `review?` (`true` records a review of the body as it is, `false` clears it; not with `body`), `archived?` (`true` writes `archived_at` today, the file staying where it is, and keeps the day of one archived already; `false` clears it), `idempotency_key?`
  - On a document without frontmatter, setting only lifecycle keys (`status`, `type`, `owner`, `superseded_by`, `review`, `archived`) adds a frontmatter block at its start; `doc_show` and `doc_list` give `review_state` (`current`, `changed`, null) ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-06-lifecycle-as-built-ship-3304))
  - `data`: `DocWriteResult`: `change` `updated` or `unchanged`, the `document` read back, `previous_revision`
- `doc_append`, as `shipfr doc append`
  - Arguments: `path` (or a record ID), `expected_revision`, `heading` (`## Notes` also fixes the level), `heading_line?` (from an `ambiguous_heading` refusal's `candidates`), `text`, `idempotency_key?`
  - `data`: `DocAppendResult`: as `doc_update`'s, plus the `heading` (`line`, `level`, `text`, `parents`) and the text's first `line`
- `doc_rename`, as `shipfr doc rename`
  - Arguments: `from` (a path or a record ID), `to`, `plan?` (the digest to apply; without it the call only plans), `allow_broken?`
  - `data`: `DocRenameResult`: `change` `planned` or `renamed`, the `plan` (`from`, `to`, `digest`, `files` with each file's revision and changed lines, `will_break`), and the `document` at its new path once renamed ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-07-rename-as-built-ship-3306))
- `doc_mount`, as `shipfr doc mount`
  - Arguments: `path` (a folder, `.` or one Markdown file, relative to the project root), `key?` (made from the path when left out), `exclude?` (patterns relative to the mount), `landing?`, `expected_revision?` (the descriptor's, from `project_show`), `idempotency_key?`
  - `data`: `DocMountResult`: `change` `mounted`, the `mount`, the descriptor's `previous_revision` and `revision`.
    The CLI's errors: `invalid_input` with `details.reason` (`path_form`, `excluded`, `key`, `exclude`, `landing`, `missing`, `outside_root`, `not_markdown`), `conflict.mount_exists`, `conflict.stale_revision`, `edit.refused`
- `doc_unmount`, as `shipfr doc unmount`
  - Arguments: `key`, `expected_revision?`, `idempotency_key?`
  - `data`: `DocMountResult`: `change` `unmounted` and the `mount` removed; with the last mount the `documentation` key goes too. An unknown key is `not_found.mount` with `details.mounts`
- `milestone_list`, as `shipfr milestone list`
  - Arguments: `limit?`, `cursor?`
  - `data`: `MilestoneList` with this page's `milestones` in the project's order of them (each with `status`, `due`, `rank`, `revision` and `progress`: `done` out of `total`, the issues not canceled, with `open`, `canceled` and `by_status`), `total`, `next_cursor`
- `milestone_show`, as `shipfr milestone show`
  - Arguments: `ref` (`m-1` in any case, or UID)
  - `data`: `MilestoneShow`: the `milestone` with its `body` and `progress`, and its `issues` by state in workflow order
- `milestone_create`, as `shipfr milestone create`
  - Arguments: `title`, `status?` (`open`, the default, or `done`), `due?`, `body?`, `idempotency_key?`
  - `data`: `MilestoneCreate`: the new milestone, `m-<n+1>`, with its `revision`
- `milestone_edit`, as `shipfr milestone edit`
  - Arguments: `ref`, `expected_revision`, then any of `title`, `status`, `due` (null clears it), `body`; `idempotency_key?`
  - `data`: `MilestoneEdit`: `changes`, `previous_revision` and the new `revision`.
    Done is a person's call: a done milestone may still have open issues
- `milestone_rank`, as `shipfr milestone rank`
  - Arguments: `ref`, `to` (`top`, `bottom`, `before`, `after` or `none`), `anchor` (the other milestone, for `before` and `after`), `expected_revision?`, `idempotency_key?`
  - `data`: `MilestoneRank`, as `IssueRank` with the `milestone`. `milestone_list` follows the order; a milestone never ranked sorts at the number in its ID, and a done one keeps its place
- `epic_list`, as `shipfr epic list` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#epics-ship-156-calls-1-to-3))
  - Arguments: `limit?`, `cursor?`
  - `data`: `EpicList` with this page's `epics` (each with `status`, `due`, `revision`, `diagnostics` and `progress`: `done` out of `total`, the issues not canceled), `total`, `next_cursor`
- `epic_show`, as `shipfr epic show`
  - Arguments: `ref` (`epic-1` in any case, or UID)
  - `data`: `EpicShow`: the `epic` with its `body` and `progress`, and its `issues` by state in workflow order
- `epic_create`, as `shipfr epic create`
  - Arguments: `title`, `status?` (`open`, the default, `done` or `canceled`), `due?`, `body?`, `idempotency_key?`
  - `data`: `EpicCreate`: the new epic, `epic-<n+1>`, with its `revision`
- `epic_edit`, as `shipfr epic edit`
  - Arguments: `ref`, `expected_revision`, then any of `title`, `status`, `due` (null clears it), `body`; `idempotency_key?`
  - `data`: `EpicEdit`: `changes`, `previous_revision` and the new `revision`.
    Done and canceled are a person's call: an epic may be closed with open issues
- `cycle_list`, as `shipfr cycle list` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#cycles-ship-157-call-4))
  - Arguments: `limit?`, `cursor?`
  - `data`: `CycleList` with this page's `cycles` by start date (each with `starts`, `ends`, `phase` (`upcoming`, `current` or `past` by today's local date), `days`, `days_left`, `starts_in`, `revision`, `diagnostics` and `progress`), `today`, `total`, `next_cursor`
- `cycle_show`, as `shipfr cycle show`
  - Arguments: `ref` (`cycle-1` in any case, UID, `current` or `next`)
  - `data`: `CycleShow`: the `cycle` with its `body` and `progress`, and its `issues` by state in workflow order
- `cycle_create`, as `shipfr cycle create`
  - Arguments: `starts?`, `ends?` (a date left out follows the latest cycle: the day after it ends, with its length; the first cycle needs both), `title?`, `body?`, `idempotency_key?`
  - `data`: `CycleCreate`: the new cycle, `cycle-<n+1>`, with its `revision`.
    Dates that share a day with another cycle are `cycle.overlap` (`details.cycle`), and nothing is written
- `cycle_edit`, as `shipfr cycle edit`
  - Arguments: `ref`, `expected_revision`, then any of `title` (null removes it), `starts`, `ends`, `body`; `idempotency_key?`
  - `data`: `CycleEdit`: `changes`, `previous_revision` and the new `revision`; an overlap is refused as on create.
    Moving a cycle's unfinished issues on has no tool: `issue_edit` each one's `cycle`, or ask a person to run `shipfr cycle move-unfinished`
- `release_list`, as `shipfr release list` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-07-releases-as-built-ship-3377))
  - Arguments: `limit?`, `cursor?`, `format?` (`releases`, the default, or `changelog`)
  - `data`: `ReleaseList` with this page's `releases` (each with `version`, `status`: `planned`, `released` or `rolled_back`, `due`, `released_at`, `shipped_count`, `revision`, `diagnostics` and `progress` of the issues planned for it), `total`, `next_cursor`
  - With `format: "changelog"`, as `shipfr release changelog --json`: `ReleaseChangelog`, the `markdown` (the marker line, `# Changelog`, then each released and rolled-back release newest first with its notes) and its `releases` in order. Not paged: `limit` or `cursor` with it is `invalid_input`
- `release_show`, as `shipfr release show`
  - Arguments: `ref` (`release-1` in any case, a UID or the version; a version two releases have is `identity.ambiguous_id`)
  - `data`: `ReleaseShow`: the `release` with its `body`, `source`, `tag`, `url` and roll back, its `issues` by state in workflow order, and `shipped`: each frozen UID with the issue it names now
- `release_create`, as `shipfr release create`
  - Arguments: `version`, `title?`, `due?`, `tag?`, `url?`, `body?`, `idempotency_key?`
  - `data`: `ReleaseCreate`: the new planned release, `release-<n+1>`, with its `revision`. A version another release has is `release.version_taken`
- `release_edit`, as `shipfr release edit`, `ship` and `rollback`
  - Arguments: `ref`, `expected_revision`, then any of `version` (only while planned), `title`, `due`, `tag`, `url` (each but `version` null clears it), `body`; or `status`:
    `released` ships a planned release (with `commit?`, `repository?`, and `leave_out?` or `move_open_to?`), `rolled_back` rolls back a released one (with `reason`); or `regenerate_notes: true` alone; `idempotency_key?`
  - `data`: `ReleaseEdit`: `changes`, `previous_revision`, the new `revision` and, for a ship, `ship` (`shipped`, `canceled`, each open issue's edit in `open`, and `source_from`).
    Open issues refuse a ship with `release.open_issues` (`details.issues`); another status move is `release.wrong_status`. Ship and roll back are a person's decision
    A ship writes the notes into an empty body from the issues it shipped (Added, Fixed, Changed by type). `regenerate_notes` replaces the body with notes regenerated from them, over what people wrote, so it too is done only when asked; on a planned release it is `release.wrong_status`, on one that shipped no issue `invalid_input` (the body is kept), and with `body` or `status` `invalid_input`; a resend with the same `idempotency_key` replays the first result even though the release's revision moved
- `view_list`, as `shipfr view list` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-saved-views-as-built-ship-33711))
  - Arguments: `limit?`, `cursor?`
  - `data`: `ViewList` with this page's `views` (each with `name`, `query`: `issue_list`'s filters as written, `sort`, `direction`, `layout` (`list` or `board`, for the web), `state`, `diagnostics` and `revision`), `total`, `next_cursor`.
    A view holds a query, never issues: list its issues with `issue_list` and `view`. A query key ShipFR doesn't know is the warning `view.unknown_query_key`, and the view runs without it; a view that breaks a rule doesn't run (`validation.failed`). Saving, changing and removing a view are the CLI's and the web's
- `backup_create`, as `shipfr backup create` ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#making-a-backup-calls-6-11))
  - Arguments: `project?`, `review_key?` (true by default; false leaves the key out), `dry_run?`
  - `data`: `BackupCreated`: the `path` in the data folder's `backups/` (null on a dry run), `size`, `created_at`, `content_revision`, the files' and runtime rows' `counts`, `review_key` (`included` and its `key_id`, never its bytes), `skipped`, `left_out` and `links_leaving` (every link leaving the backup, with why).
    It writes only into `backups/`, never to a path the caller names: there is no `output`, and the CLI's `--output` is the CLI's alone. It never replaces a file (`export.exists`), a project file that changes while it runs is `export.changed`, and `dry_run` writes nothing
- `backup_list`, as `shipfr backup list`
  - Arguments: none
  - `data`: `BackupList`: the `folder` and its `backups`, newest first, each with `name`, `path`, `size`, `project`, `created_at`, `review_key` and a `problem` when its manifest can't be read
- `backup_restore`, as `shipfr backup restore --json` ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#restoring-calls-3-4-6-7))
  - Arguments: `backup` (relative to the server's folder, or absolute; only read), `folder?` (one name directly in the home; default the backup's top folder's name), `mode` (`dry_run`, `apply` or `verify`)
  - `data`: `BackupRestored`, ADR 0032's restore report: the `target`, the `project`, `files` (`written`, `present` on a rerun, or `would_write`), `registration` (`registered`, `relocated` or `already_registered`), `runtime` (`import`, the rows, the epoch moved on, `live_claims`: 0), `review_key` (its `key_id` and `trust`, never its bytes), `seals` (`verified_at_source`, `verified_here`, each `lost` with why), the agent `profiles` added and kept, the `index` entries and one `shipfr project bind` command per repository the source bound; and `identity`, `links` (each link that resolved on the source and doesn't here, with why: `not_registered`, `unavailable`, `archived`, `not_bound`, `not_in_backup` or `missing`; the links already unresolved on the source apart, never losses), `attachments`, `handoffs` and `ok`.
    It writes only a new folder in the home and never into one that holds anything (`conflict.folder_exists`); a UID registered here with its folder present is `conflict.project_moved`, and an execution UID held here for another project `restore.runtime_conflict`. A backup holding a Git folder or a file a backup never holds, or whose descriptor isn't its project, is `restore.invalid_backup`. It never trusts the backup's review key: approvals verified on the source answer `restore.seal_unverified` with the command a person runs at a terminal, `shipfr backup trust <file>`. Run again after an interruption, it finishes; `dry_run` writes nothing and lists every link it would lose. `verify` reads the restored project against the backup and writes nothing; a loss is `restore.differences`, the report in `details.report`
- `project_upgrade`, as `shipfr project upgrade --json` ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#format-upgrades-calls-8-9))
  - Arguments: `mode` (`dry_run` or `apply`), `plan_revision?` (needed to apply: the dry run's)
  - `data`: `ProjectUpgrade`: the `versions` found per folder, the `steps` it would use, each changed file in `files` (`from`, `to`, `revision`, `new_revision`, and its `diff` on a dry run), the files `left` and why (`newer`, `invalid`, `refused`, `no_step`), `sealed` (reviews and resolutions, never upgraded), the `plan_revision` and, after an apply, the `snapshot` it took first in the data folder's `backups/`.
    A plan that changed since the dry run is `upgrade.stale_plan` and nothing is written; a file changed during an apply is `conflict.stale_revision`, the files already done stay done, and a new dry run plans the rest. This ShipFR has no step yet, so every project is `up_to_date`
- `settings_show`, as `shipfr settings show --json` ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8))
  - Arguments: none
  - `data`: `SettingsShow`: the size limits' and the retention settings' values, each with its default and bounds, and the `config.json` path. Read-only: no tool changes a setting, so an agent can't raise its own limits or change what is kept, and no tool prunes.
  - With `retention.transcripts` `refuse`, `issue_evidence`'s `artifact` and `execution_progress`'s `links` that name a place outside the project are refused with `retention.transcript_refused`.
- `health_check`, as `shipfr doctor --json` ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2), [doctor](../../core/docs/doctor.md))
  - Arguments: `project?`, `links?` (adds the record link audit, which reads every document)
  - `data`: `HealthReport`: `checks` (each `group`, `name`, `status` `ok`, `warn`, `fail` or `skipped`, `code`, `message`, `fix` and `details`), `summary`, the `projects` checked and `ran_in`.
    Failed checks are in the answer, which is `ok`. It reads only: no file written, no service started, no index rebuilt, no journal settled.
    Through a running service (`ran_in: "service"`) the install checks are `skipped` (`in_service`); with none running it runs in this server's process (`ran_in: "mcp"`) and judges the environment the client started it with. Each fix is a command for the person's terminal, or one step.
- `server_info` (no CLI command; `shipfr mcp doctor` checks the same from outside)
  - Arguments: none
  - `data`: `ServerInfo`: `shipfr_version`, `protocol_version` (agreed) and `protocol_versions` (pinned), `client` (from `initialize`), `session` (`id`, `agent`, `actor`, `via`; never a token), `cwd`,
    `project` (`uid`, `key`, `name`, `path`, `state`, `workflow`, `worktree`, `route`: `option`, `descriptor`, `worktree` or `binding`, and `binding`: `key`, `path_base`, `root`, or null) or `project_problem` (the resolution's `code`, `message`, `hint`, `details`),
    `access` (`read` on a [read-only](#read-only) server, else `write`), `service` (`version`, `current`) and `tools` (`count`, `names`).
    The envelope's `command` is `server.info`

- **Values** follow the CLI's rules, checked by the same core: statuses, priorities, dates, estimate units, single-line text, labels. A bad value is `invalid_input` and nothing is written.
- **Clearing:** on `issue_edit`, `null` clears `priority`, `assignee`, `delegate`, `due`, `labels`, `documents` or `estimate` (as `--clear`); `labels: []` and `documents: []` clear those lists too. The title, status and body can't be cleared. A field left out is not touched.
- **Blocks** ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#blocked)): when work can't go on, `issue_block` says why with a type, a note (`reason`), what unblocks it (`next_action`) and who acts next (`owner`);
  the issue keeps its status, and `issue_unblock` writes `blocked: false` and nulls.
  `issue_edit` doesn't take the blocked keys.
  A type outside the five is `invalid_input` with `details.allowed`.
- **Parents and children** ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md)): `issue_create` takes `parent` (a readable ID or UID) to create a child with a dotted ID (`ATL-42.3`) and `type` (a slug);
  `issue_edit` takes `parent` (null makes the issue top-level; only `parent_uid` changes, the ID stays) and `type` (null clears it); a parent that is the issue or below it is `invalid_input` with `details.reason` `cycle`.
  `issue_show` has `parent`, `children` (each with ID, title and status) and `children_progress`; `issue_list` takes `parent` to list only that issue's children.
- **Dependencies across projects** ([ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#cross-project-entries-in-blocked_by)): `issue_dep_add` takes another registered project's readable ID and writes only the waiting issue's file.
  `issue_show`'s `blockers` and `blocks` cover the other registered projects: such an issue carries `project_uid`, `project_key`, `project_name`, `status_label` and `disclosure` (`archived`, `unavailable`, `not_registered`, `unresolved`; the last three count as open), and `unread` lists the projects it couldn't read. There is no `issue_deps` tool. `issue_ready`, `issue_next`, `issue_move` and `issue_submit` judge such a prerequisite by its own project's workflow, and `issue_context` lists it with its project.
- **The plan's revision** ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#the-plans-revision)): `issue_show` has `issue.plan` (`revision`, the heading as written, its line), null when the issue has no plan; `issue_section`'s answer has `section.plan_revision` after the write, and `issue_context` names it in the issue's facts.
  Any edit of the plan, an `issue_section` append included, gives a new revision; an approval names the revision it approved.
- **Diagnostics** ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7), call 7-A): there is no tool to collect diagnostics. A person runs `shipfr diagnostics` and reads the file before sharing it; an agent asked for diagnostics tells the person to run it.
- **Plan reviews** ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)): there is no tool to approve a plan or request changes to it. Only a person reviews, from the web app or `shipfr issue approve` in a terminal; the service refuses a call without the terminal mark (`review.person_required`), and this server never sends one.
  `issue_show` carries `reviews`: the plan's `state` (`no_plan`, `unreviewed`, `approved`, `changes_requested` or `stale`) and each review with its `standing`. A review written or edited by hand is `unverified` and never counts, so writing a file in `.shipfr/reviews/` never approves a plan.
  A decision given on this computer whose file is gone or altered, as after a `git pull`, is in `reviews.missing` and the warning `review.missing` of `issue_show` and `issue_context`, with what a person does next in `next`; `issue_move` and `issue_submit` refuse a state that needs `plan_approval` with the problem `decision_missing` ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)). Ask the person to decide again: no tool can.
  A person's override is among them, as an `override` review with its `move`, `reason` and `refused` (the reasons it skipped), and `activity_list` gives the move's `override` ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-overrides-as-built-ship-3295)); this server still has no override. A review written or edited by hand is `unverified` and never counts, so writing a file in `.shipfr/reviews/` never approves a plan.
- **Evidence** ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence)): `issue_evidence` writes one new file, `.shipfr/evidence/<issue ID>-ev<n>.md`, attributed to the session; it needs no revision and never changes the issue file.
  Provenance is derived: `self_reported` when this session is the issue's own worker: it holds or last held the newest claim, or ran the newest attempt, also after its submit or release (with the execution's ID while it is live), `observed` otherwise. Asking for `observed` as the worker is `invalid_input` (`details.reason: "self_reported"`), so a worker can't vouch for its own work.
  There is no list tool: `issue_show` carries `evidence`, each criterion's `current` record, its `stale` ones with their reasons (`plan_changed`, `criterion_changed`, `reopened`) and `history`, then every record; `issue_context` puts each criterion's current and stale evidence on its line. A checked box stays separate and self-reported.
  Each record's `commit_check` sets its commit beside the head the issue's newest branch link recorded, or a merged pull request's merge commit (`made at 4f1e2ab; branch atl-44 was linked at 9d81b07`); a criterion's entries carry it only when they differ. A linked head is never refreshed, so it claims no order. It is informational: nothing goes stale for it.
- **Requests to people** ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md)): `issue_ask` writes one new file, `.shipfr/requests/<issue ID>-q<n>.md`, attributed to the session and naming its live execution when it holds the issue's claim; it needs no claim or revision and never changes the issue file.
  A client that declares MCP elicitation shows its person a form for the request in the same call (a decision's options and a note, or a question's text box), on 2026-07-28 connections through `inputRequired` and an HMAC-sealed `requestState`, on 2025 ones through the server's own `elicitation/create`, waiting up to 10 minutes. An accepted form is the person's answer (`via: elicitation <client>`) and the call returns the answered request. A decline, a cancel or no answer returns it pending with the warning `request.waits_in_inbox`; an answer given first elsewhere wins, and the call says so with `request.inline_answer_not_recorded`. A tampered or old `requestState`, or one another tool made, is refused, and the request stays answerable. An ask sent again with its `idempotency_key` after the person answered shows no form again: it returns the request as it is now.
  While it is pending the execution is `waiting`, its `blocker` the request's title. A person answers in the web inbox, a terminal or the client's form, whatever name the session runs under (without `--actor` or `SHIPFR_ACTOR` it is the person's own); nothing signals, restarts or reconnects the agent.
  The agent reads the answer with `request_show` (`wait_seconds` to wait on the same connection), and `issue_show`, `execution_show`, `execution_resume` and `issue_context` carry the issue's `requests`: the pending ones and those resolved since the issue's execution before the live one started, with their answers, so a new session after a restart, or after the asking session's claim lapsed, still sees it.
  A request whose file changed since its answer says so in each: `request_changed` in its `resolution`, and in `issue_context` also its Markdown and the warning `request.changed_since_answer`.
  Apart from the form, this server never answers as a person: `request_answer` on an `answer_by: person` request is `request.person_required`, and on one asked under the session's own name or profile `request.own_request`. An answer `via` `web`, `terminal` or `elicitation <client>` is the person's, also when its `actor` is the session's; the context pack says so (`by dana (web), a person's answer`). Its tools' results are the CLI's envelopes, with the same errors (`not_found.request`, `request.resolved` naming the first answer, `conflict.stale_revision`).
- **Dependencies** ([ADR 0001](../../../docs/adr/0001-file-format-v1.md#dependencies), [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#writing-and-checking-dependencies-across-projects)): `issue_dep_add` records that an issue waits on others, of the same project (their UIDs in its `blocked_by`) or of another registered project (`WEB-7`, a mapping of `project_uid` and `issue_uid`); `issue_dep_remove` takes them off.
  One already listed (or not listed) changes nothing and is in `dependencies.already`.
  Waiting on itself or closing a cycle is `dependency.cycle` with `details.cycle` (the path, each with `uid` and `id`), and, when the path crosses a project, `details.path` with project keys and `details.unread`; a key no registered project has is `dependency.cross_project`. An add whose cycle search couldn't read some registered projects is written with the warning `dependency.unread_projects` (`details.unread`).
  Dependencies aren't fenced by a claim.
  `issue_edit` doesn't take them.
  `issue_show` derives `blocks` from every registered project's files, so it is always current; a hand-made cycle or an entry that names no issue is a `link.cycle` or `link.unresolved` warning on the issue.
- **Related issues and duplicates** ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#related-and-duplicate-links-ship-150-calls-8-9)): `issue_edit`'s `add_related` and `remove_related` link and unlink issues of this or another registered project (`WEB-7`); each link is written once, on the issue it was made on, and `issue_show` shows it on both (`related`). One already related from either side is in `related.already`; removing a link the other issue holds writes that issue too, in `other_sides`, by its ID or its UID.
  `duplicate_of` marks the issue a duplicate (`issue_show`'s `duplicate_of`, and `duplicates` on the other) and moves an open one to the workflow's first canceled state in the same write, so on a claimed issue it needs this session's live claim; `keep_status: true` only marks it, and `null` clears it without a move. A loop is `dependency.cycle` with `details.reason` `duplicate`.
  An entry `issue_show` can't show is `link.related_unresolved` or `link.duplicate_unresolved` with `details.disclosure`; a loop made by hand is `link.duplicate_cycle`.
- **Workflows** ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#the-descriptors-workflow-key)): statuses are the slugs of the project's workflow, which `workflow_show` lists (the simple preset, `todo` to `canceled`, without one);
  `issue_list` and `issue_show` carry the same `states`.
  While the workflow is invalid (`valid: false`), every issue write is `workflow.invalid` with the reasons in `details.diagnostics`; reads go on.
  Choosing a workflow is a person's call, with `shipfr workflow use`, so no tool writes it.
  Nothing in a workflow file is ever run.
- **Moves** ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#moves-and-gates)): `issue_move`, and a status change through `issue_edit`, go through one rule: the target must be in the current state's `next` (`workflow_show`), and the gates of the state entered must hold:
  `claim` (this session's live claim: `issue_claim` first), `prerequisites` (every `blocked_by` issue done or canceled), `acceptance_criteria` and `definition_of_done` (every item checked, removed ones aside),
  and ADR 0026's completion gates ([Gates](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#gates)):
  `plan_approval` (a verified approval of the plan's current revision, which only a person gives), `evidence` (each acceptance criterion's newest evidence that isn't stale passed: `issue_evidence`) and `observed_evidence` (the same, counting observed evidence only; the Definition of Done is never covered).
  A refused move writes nothing and is `workflow.transition_refused` with `details.from`, `details.to` and `details.reasons`:
  every reason, each with a `code` (`transition` or the gate), a `message` and its facts (`next`; the criterion's `id` and `text`; the prerequisite's `uid`, `id`, `status` and `category`;
  for `plan_approval` the `problem`, the plan's `state`, the `review` and why it is `unverified`; for the evidence gates the `problem`, the criterion's `id` and `text`, the `evidence` record and its `stale` reasons).
  `check: true` answers the same without writing, or `change: "unchanged"` with `move.check` true.
  There is no override over MCP: a person overrides with the CLI ([the rule](../../core/docs/moves.md)).
  A move out of a done state into one that is neither done nor canceled reopens the issue ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-07-reopening-as-built-ship-3296)): a `reopened` review is written with the move, both or neither, naming the session's actor, agent and session and `via` `mcp <client>`.
  `issue_move` takes `reopen_reason` (optional, one line; on a move that isn't a reopen, `invalid_input` with `details.field: "reopen.reason"`); `issue_edit` with a `status` reopens the same way, without a reason.
  The answer's `reopen` is `{ review, reason, evidence, approvals, claim, consequences }`: the review's ID (null with `check: true`), the evidence records now stale (recorded before the reopen's second, as `issue_show` then shows), the approvals of the unchanged plan that still count, the claim (unchanged) and the sentences that say so, worded as would with `check: true`. `issue_show` then lists the reopen in `reviews` and the evidence before it as stale (`reopened`), and `activity_list` gives the move's `review`.
- **Acceptance criteria and Definition of Done** ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#acceptance-criteria-and-definition-of-done)): task lists in the issue's body, items `AC-1` up and `DOD-1` up.
  `issue_criteria` adds items (after the section's last item, numbered after its highest ID, removed ones included; the section is created when missing), checks or unchecks them (one character), or removes them (the text struck through; the ID is never reused).
  `checked` is self-reported: check an item when it is met, not as evidence.
  An item already in the asked state is in `criteria.already` and nothing is written.
  An ID no item has, a removed item, or an ID two items share is `not_found.criterion` with `details.reason` (`missing`, `removed` or `duplicate`); an ID of the other section is `invalid_input`.
  On a claimed issue only this session's live claim may check or uncheck, by `issue_criteria` or by an `issue_edit` body that changes a box (`conflict.claim_held`, `details.fields` naming the section); adding and removing stay open.
  `issue_edit` doesn't take `criteria`.
  Items without an ID are `criteria.missing_id` notes on the issue and count by their box; two items with one ID are a `criteria.duplicate_id` warning.
- **Plans, notes and summaries** ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#issue-body-sections)): `issue_section` writes one `##` section of the body and no other byte.
  `append` adds `YYYY-MM-DD <who>: <text>` (today in UTC; this session's agent profile, else its actor) after the section's text; `set` replaces its text.
  A text that starts with a code block, a list, a table or another block goes under `YYYY-MM-DD <who>:` on a line of its own, a blank line between.
  A missing section is added at the end.
  An append needs no revision (it is made on the file as it is) and checks one when given; a set without one is `invalid_input` on `expected_revision`.
  Acceptance criteria and Definition of Done are `invalid_input` with `details.reason` `criteria_section`; a level-1 or level-2 heading in the text, or an open fence, is `heading_in_text` or `unclosed_fence`.
  `unclosed_fence` with `details.where` `issue` means the issue's own body holds a code block that is never closed, at `details.line` of its file: close it, then write again.
  No claim is needed.
  `issue_edit` doesn't take `section` ([the rules](../../core/docs/sections.md)).
- **Comments** ([ADR 0021](../../../docs/adr/0021-comments-are-one-markdown-file-each.md)): `issue_comment` writes one new file, `.shipfr/comments/<issue ID>-c<n>.md`, attributed to the session (`actor`, `agent`, `via`, `session`, also in `meta.attribution`).
  It needs no claim and no revision and never changes the issue file, so it can't go stale; two writers at once get `-c1` and `-c2`.
  An empty body or one over 64 KiB is `invalid_input` (field `body`).
  `issue_show` carries `comments` (`total` and the `latest` 20), `issue_context` a Comments section (the latest 20 that fit, the rest named with `read_with: issue_comments <ref>`), and `search` finds a comment's words as a hit of kind `comment` naming its issue.
- **Git links** ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md)): `issue_link` writes one new file, `.shipfr/git-links/<issue ID>-g<n>.md`, attributed to the session, as told: it needs neither Git nor the network, so it works offline and without Git.
  A told commit the session folder's repository has is stored in full with its subject and paths.
  With `checkout: true` (and an optional `base`) it reads the session folder's checkout instead, as `shipfr issue link --checkout` does: the branch, head, origin and the paths changed since the base, or a commit on a detached HEAD; `git_link.no_checkout` outside a work tree or without `git`, and the warnings `git_link.dirty` and `git_link.no_base`.
  It needs no claim and no revision and never changes the issue file. A bad branch name, commit or URL (or a URL with a user or password) is `invalid_input` with `details.field`.
  A later word on a target is a new record that wins ([changes](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-changes-removal-and-merged-proof-ship-3313)): `state` and `merge_commit` tell a pull request's state (a merge commit implies merged), `removed: true` removes a link, and `link` (an ID from `issue_links`) names the target instead of `kind` and its target. Facts left out are carried forward; the same facts again write nothing (`change: "unchanged"`); a target never linked can't be removed (`not_found.git_link`).
  A branch is never proof of a merge. `issue_show` carries `git_links` (`current`, `records`, `invalid`, `derived`), and `issue_links` the same `current` and `derived`: each current link has `local` and `proof`, as told and as local Git finds the newest 20 commits, without fetching.
- **Manual order** ([ADR 0018](../../../docs/adr/0018-manual-order.md)): a project has one order that `issue_list` (every filter) follows, and `issue_ready` after priority.
  An issue sorts by its `rank`, else at its readable number, so a project nobody ordered lists by number.
  `issue_rank` puts an issue at the `top` or `bottom` (new issues still arrive after it), `before` or `after` an `anchor`, or takes it out of the order with `none`.
  It writes only that issue's `rank`, unless the place has no room, when a rebalance also re-ranks the ranked issues around it (`rebalanced`).
  The anchor is found where it is now, so two agents moving at once each land as asked; an issue already in place is `change: "unchanged"`.
  The order isn't fenced by claims; `expected_revision` is optional ([the rules](../../core/docs/order.md)).
- **List filters**: `issue_list` combines `status`, `blocked`, `claimed`, `parent`, `milestone`, `epic`, `cycle`, `release`, `label`, `assignee`, `delegate`, `type` and `priority`; each list keeps an issue with any of its values, ignoring case, and the result names it (`label_filter`, `assignee_filter`, `delegate_filter`, `type_filter`, `priority_filter`, `claimed_filter`). A reference filter is named in a `*_filters` list (`milestone_filters` and the rest, each `{ uid, id }` or `"none"`) whenever it is used, and in today's singular `*_filter` when one value is given; read the list. `sort` and `direction` order the rows as the web does, missing values last ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#one-issue-query-ship-151-call-10)).
- **The delegate** ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md#the-agent-delegate-call-7)): `delegate` names the agent profile an issue's work is handed to, beside the `assignee`, the person accountable. Every issue row has it (null when none). A claim by another agent is allowed; `issue_context`'s pack says `not the delegate (X)` on its claim line.
- **Labels** are real lists, so a label may contain a comma (the CLI can't name one).
- **Documents** are read where they are ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)); mounting is a person's choice, with `shipfr doc mount`, and has no tool.
  `doc_create`, `doc_update`, `doc_append` and `doc_rename` ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents), [ADR 0027](../../../docs/adr/0027-connected-documents.md#append-under-a-heading)) write only inside a mount that isn't `editable: false`, never over a file and never through a link out of the mount;
  an update or an append needs the `expected_revision` it read, so a change made since by a person or another agent is `conflict.stale_revision` and never overwritten.
  A `path` outside the mounts, excluded, not Markdown, larger than `limits.document_bytes` or leading out through a link is `not_found.document` with `details.reason`, and ShipFR never reads that file ([documents](../../core/docs/documents.md)).
- **Links**: `issue_edit` with `add_documents` links documents by their `doc_list` path, `remove_documents` removes links (one that no longer resolves too), `documents` replaces the list.
  An added path that is not a document now is `not_found.document` with `details.reason`, and nothing is written; the file gets the listed spelling.
  A link stored on the issue that no longer resolves is a `link.document_unresolved` warning on it, never an error.
  `doc_show`'s `linked_documents` and `linked_issues` are always current and never written to the document.
  A body link that names no document or several is a warning on `doc_show` and `issue_show`, and `doc_links` lists every one of the project's, always current; none is ever an error.
- **Search** ([ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md)) is always current: files changed since the last search are read again before it answers.
  It writes only ShipFR's own index, never a project file, so it is a read for an agent.
  Words must all match, `"a phrase"` matches in order, the last word matches as a prefix; nothing else is syntax.
  Open a hit with `issue_show` (its `id`) or `doc_show` (its `path`).
- **Ready work** ([ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#ready-work)): `issue_ready` answers "what can I start?": the issues that are valid, in a state of the `unstarted` category (`todo`, or `ready` in software), not blocked,
  waiting on no prerequisite that isn't done or canceled, with no sub-issue that isn't done or canceled (a parent waits for its sub-issues), and held by no live claim, this session's included.
  By priority (urgent first, none last), then the manual order (`issue_rank`; an issue never ranked at its readable number).
  To take one, call `issue_next` with `claim: true`: it picks the first and claims it for this session in one step under the project lock, so two agents asking at once get two issues, or one gets `ready.none` (`details.excluded` says why nothing is ready).
  It never changes the status; a paused project refuses it with `conflict.branch_switched`.
  With an `idempotency_key`, a call sent again after a lost answer returns the same issue and claim; the same key with another `lease_minutes` is `conflict.idempotency_reused`.
  A claim it takes is released with the session's others when the session ends.
  An invalid workflow is `workflow.invalid`.
  It reads only, and never creates `runtime.sqlite` ([ready work](../../cli/docs/output.md#ready-work)).
- **Checking the connection** ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#inside-a-session-mcp-server_info)): `server_info` never fails for a missing project.
  It reports it in `project_problem` (`scope.no_project`, `scope.ambiguous`, `project.not_registered` and the rest, with the hint a person acts on) and warns `scope.unresolved`, so an agent can tell the person what to fix.
  The server instructions tell an agent to call it first when a call fails for its project.
  `session.id` is the session's ID and `session.agent` its profile (null without one), as in `meta.attribution` (ADR 0014).
- **The context pack** ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#the-context-pack)): `issue_context` gives an agent everything for one issue in one read:
  the issue's facts and body, the project's instructions file, its criteria, its completion policy (each move from its state and whether it is allowed now with every reason, where `issue_submit` would move it, the route to done, and `done`: what the done state's gates still need; a gate whose review or evidence files can't be read is listed in `unjudged`, never judged on none), its last handoff, its prerequisites (with each one's last handoff summary), its linked documents and its current Git links.
  The Git links section lists them newest first with the proof `issue_show` gives (a branch is never proof of a merge), each line whole or left out with `read_with: issue_links <ref>`, and `sections.git_links` in the JSON form; a criterion's evidence names its commit when it differs from the newest branch head or merge commit, informational only ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-git-links-in-the-context-pack-and-beside-evidence-ship-3315)).
  Each part names its source (path, UID, revision), so `issue_show`, `execution_show` or `doc_show` checks it.
  In the Markdown form a value outside a fence is always on one line, its line breaks and control characters as `\uXXXX`; `sections` has it as the file does.
  The project's instructions file is `AGENTS.md` in the project root (the folder that holds `.shipfr/`), read but never written. It is the one text labelled as project configuration (`## Project instructions`, `Trust: project configuration`, `sections.instructions.label: "project_configuration"`); the issue, handoffs, comments and documents stay reference data.
  A missing file is `instructions.state: "absent"`, not an error, and the header says so. One cut or left out is in `omitted` with `section: "instructions"` and `read_with: null`, since no tool reads it ([ADR 0015, 2026-12-05](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-05-the-projects-instructions-file-in-the-pack-ship-3142)).
  The content stays within `budget_bytes`: the issue's facts, criteria and completion always fit or the call is `context.budget_too_small` (`details.required_bytes`);
  the rest is filled in a fixed order, each part whole, cut at a line (at least 512 bytes kept) or left out, and every part not whole is in `omitted` with the warning `context.omitted`.
  `estimated_tokens` is bytes divided by 4, an estimate.
  The same files, claims, caller and arguments give the same bytes: the pack holds no time and no session.
  Whether the claim is `yours` comes from this session's holder.
  It reads only, opens `runtime.sqlite` read-only and never touches the search index.
  The server instructions say to call it after claiming, and again after a handoff or a resume.
- **Annotations:** the thirteen reads are `readOnlyHint: true`; the writes and claim tools are `readOnlyHint: false, destructiveHint: false`; every tool is `openWorldHint: false`.

## Writes need the revision you read

`issue_edit`, `issue_move`, `issue_block`, `issue_unblock`, `issue_dep_add`, `issue_dep_remove`, `issue_criteria` and `issue_submit` require `expected_revision`: the `revision` from `issue_show` or an `issue_list` row (`sha256:` and the digest, or at least its first 12 hex digits).
The edit applies only if the file still has it.
Otherwise the result is `conflict.stale_revision` with `details.current_revision` and nothing is written: show the issue again, then decide whether to edit.
With no field to change, `issue_edit` only checks the revision (`change: "unchanged"`).
The service holds every client to the same rule where a write replaces text ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)): a whole body (an issue's, milestone's, epic's, cycle's or release's), a section `set` and regenerated release notes need `expected_revision` over the CLI and HTTP too, and without it are `invalid_input` with `details: { field: "expected_revision", reason: "revision_required" }`. An `append` needs none.

A ShipFR write that was killed mid-way is settled when the service starts, or by the next write to the project.
If the issue's file was changed by something else meanwhile, ShipFR leaves it alone and `issue_edit` on that issue is `conflict.write_interrupted` (`details` has the revisions and `idempotency_key`) until a call passes the issue's current revision:
show the issue, then call `issue_edit` with that `expected_revision` (with a change, or none).
Other issues are unaffected ([the write journal](../../store/docs/data-folder.md#the-write-journal)).

## Claims

Claim an issue with `issue_claim` before working on it, so no other agent or person takes it ([ADR 0009](../../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md)).
The claim is a lease: renew it with `issue_renew` before `expires_at`, and `issue_release` it when done.
To start agents on ready work, claim with `issue_next` and `claim: true` before making a worktree or starting anything ([the launch recipe](launch-recipe.md)).

- **Who holds it:** this MCP session.
  Each `mcp start` process makes its own random token, which no tool takes or returns, so two sessions are two holders even for one user.
  The claim is shown as the actor (`mcp start --actor`, else `SHIPFR_ACTOR`, else the OS user), `via` (`mcp` and the client's name from `initialize`, such as `mcp claude-code`), the agent profile (`agent`, from `mcp start --agent`, else null) and the session's ID (`session`, [below](#attribution)).
- **Someone else holds it:** `conflict.claim_held`, with the owner's `actor`, `via`, `agent` and `session`, and `expires_at`, in `details`. Pick other work.
- **Your lease ended:** `issue_renew` is `conflict.claim_lost` with `details.reason` (`expired`, `released`, `revoked`, `superseded` when someone claimed it after yours ended, or a new session resumed your execution (then `details.execution` and `details.session` name it: stop,
  your work goes on there), `reset` when the project's claims were reset or ShipFR recovered an interrupted write, or `never` when the claim isn't this session's).
  The hint ends with the `issue_claim` call to claim it again.
- **Changing the status or the block**: on a claimed issue only the session holding the live claim may set `status` with `issue_edit`, or call `issue_block` or `issue_unblock`; the server sends the session's claim with every edit.
  Otherwise the edit is `conflict.claim_held` or `conflict.claim_lost`, nothing is written, and `details.submitted` has the arguments you sent.
  The fence is checked before `expected_revision`.
  Other fields stay open, and an issue nobody holds is open to anyone.
- `issue_show` gives the current owner as `claim` (null when nobody holds a live claim), and the live `execution` under it (`id`, `state`, `agent`, `actor`, `session`, `last_update`; null when none).
- **Executions** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-execution-file)):
  `issue_claim` with `start: true` (or `issue_next` with `claim` and `start`) also opens an execution, a file in `.shipfr/executions/` named for the issue and a number (`ATL-42-e1`) that records this session's work under the claim.
  Claiming with start again returns the live one as it is.
  Releasing the claim ends it as `released`; a person's revoke as `revoked`; an expiry or a reset is recorded by the next claim on the issue.
  Read them with `execution_list` and `execution_show`.
- **Progress and handoffs** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#progress-and-handoff)): `execution_progress` appends `## Progress <n>` (a summary, a phase, links,
  and a `blocker` that makes the execution `waiting`) and `execution_handoff` appends `## Handoff <n>` (done, remaining and next step, and branch, revision, files, decisions, checks run, problems and `open_input`, which makes it `waiting`).
  Each needs this session's live claim on the issue and renews its lease; without it the answer is `conflict.claim_held` or `conflict.claim_lost` with `details.reason`, and nothing is written.
  With the claim and no live execution, one is opened first (`opened: true`); naming an execution that ended is `execution.ended`.
  Text fields are Markdown without a heading of level 1 to 3, a setext heading or an open code fence (`invalid_input` with `details.field` and `details.line`); a fact is one line of at most 200 characters, a list item one line of at most 500, a list at most 100 items and the entry at most 64 KiB.
  With an `idempotency_key`, a resend after a lost answer appends nothing more.
  A new session reads the last handoff with `execution_show`.
- **Submit for review** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#submit-for-review)): `issue_submit` is the last step.
  Under this session's live claim, in every workflow (checked first: `conflict.claim_held` or `conflict.claim_lost`), it moves the issue to a review state by the workflow's rule:
  `to`, or the first state of the `review` category the issue may move to (an issue in one already moves nothing, so the same submit sent again after a crash finishes the rest, without a second `## Submitted`).
  Then it appends `## Submitted` (`At`, `Branch`, `Revision`, `To`, and the summary) to the live execution, opening one first when none is live, ends it as `submitted` and releases the claim; `keep_claim: true` keeps the claim, and later work under it opens a new execution.
  A refused submit writes nothing and is `workflow.transition_refused` with every reason in `details.reasons` and `details.submit: true`:
  `transition`, `prerequisites`, `acceptance_criteria`, `definition_of_done`, `plan_approval`, `evidence` and `observed_evidence` as for `issue_move`, or `review_state` (with `review`, the workflow's review states, and `next`) when no review state can be reached; a check also lists `secret` (`path`, `field`, `pattern`, `line`) for a summary that would add a secret, which a submit itself refuses with `content.secret`.
  A `to` that isn't a review state is `invalid_input`.
  Without `revision` the result warns `execution.no_revision`.
- **After a restart** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-reconnect-handle)), a new session takes over its work by the execution's ID, the handle, which is not a secret:
  `execution_list` with `live: true` (and `agent`) finds it, or `issue_show`'s `execution`.
  `execution_resume` then gives this session the claim at the next generation, with the claim's lease length from now, moves the execution with it, appends a `Resumed` entry (`At`, `Session`, `Actor`, `Via`, `Generation`), and answers as `execution_show`, last handoff included,
  so the agent carries on from its next step.
  The session that held it before is fenced out: its next renew, move, block, criterion check or entry is `conflict.claim_lost` with `superseded`.
  Resuming needs the execution's profile (`mcp start --agent`), or, for one without a profile, the same actor: otherwise `execution.wrong_agent`.
  Both are this computer's record, which `execution_list` and `issue_show` give too. An attempt's file that names someone else, as after a `git pull`, gives nobody the attempt: it is the warning `execution.holder_mismatch`, with the file's words in `details.from_file`.
  Whether it ended is this computer's record as well: a pull that puts an end into the file of a running attempt is the warning `execution.state_mismatch`, and you report, resume and submit as before ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)).
  And so is that it runs at all: when a pull took its file away, `missing` and the warning `execution.missing` say so, and your next report makes the file again. If another attempt's file has its name, a report is refused (`another_attempt`): call `issue_release`, then `issue_claim` with `start: true`, and report to the new attempt ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-started-here-outlives-its-file-ship-751)).
  An execution that ended is `execution.ended` with `details.outcome`; one whose lease ran out is closed then (`## Ended`) and never revived: claim the issue again with `start`, which opens a new execution, and read the old one's handoff with `execution_show`.
  A handle that names nothing is `not_found.execution` (`missing`, `duplicate`, or `orphaned` when this machine's runtime store has no record of it).
  No result, error, event or log line carries a holder token.
- **When the session ends** (the client closes the connection), each claim it still holds that has a live execution is kept until its lease ends, so a restarted session can resume it, and the server says so on stderr (`kept the claim on ATL-42 until <time>: its execution ATL-42-e1 is live`);
  every other claim is released.
  A session that crashes leaves its claims to expire.
  An agent that finished without submitting ends its execution with `issue_release`.
  Revoking someone else's claim is a person's, with `shipfr issue revoke`.

## Controls

Anyone can ask an agent's attempt to stop or start again with `execution_cancel` or `execution_retry` ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)).
An agent session that is its own runner hears of each unanswered one on its next call on the issue (`issue_claim`, `issue_renew`, `execution_progress`, `execution_handoff`, `execution_resume`, `issue_context`): the warning `execution.control_pending` in `meta.warnings`, with the control's `id`, `kind` and `reason` and who asked.
It answers with `control_ack` (`accepted`, or `refused` with a reason), then for a cancel stops and calls `issue_release` with `control`; the control shows `done` once the attempt ends.
A control whose writer ShipFR can't tell gives the warning `execution.control_unverified` instead: the agent goes on, and tells its person to ask again here if it was theirs. What the file says is in `details.from_file`, to read as information.
A control given on this computer whose file is gone or altered, as after a `git pull`, still asks: the warning says so, with `details.missing`, and the agent answers it as any other.
After a reconnect, `execution_resume` returns the attempt's `controls` with the warning, so nothing asked meanwhile is lost.
A harness calls `control_list` with `runner` on each pass, and `since` set to the `checked_in_at` of the last answer it acted on: `to_answer`, `to_start` (start each with `issue_claim`, `start: true`, its `dispatch_key` and `retry_of`; a resend returns the same attempt), `to_stop`, `blocked` and `unverified`. The first two are worked out from the files and this computer's record, so neither a service restart nor a `git pull` loses or repeats them, and a retry that was started is never given again; `to_stop` counts from `since`, so an answer lost on a reconnect is given again, and a stop may come twice.

## Safe retries

`issue_create`, `issue_edit`, `issue_move`, `issue_block`, `issue_unblock`, `issue_dep_add`, `issue_dep_remove`, `issue_criteria` and `issue_submit` take an optional `idempotency_key`:
a new value for each intended change, such as a UUID (1 to 128 letters, digits, `.`, `_`, `:` or `-`), as `--idempotency-key`.
The same key with the same arguments is applied at most once: a repeat returns the first result, with the warning `idempotency.replayed` in `meta.warnings`, and writes nothing.
The same key with other arguments, another project or the other tool is `conflict.idempotency_reused`.
A call whose process was killed mid-write can be sent again with its key: the write is settled first, so it is applied once.
Keys are kept for 7 days ([the runtime store](../../store/docs/data-folder.md#the-runtime-store-runtimesqlite)).

## Secrets

Every tool that writes text to a project file (36 of them: each create and edit, comments, notes and criteria, documents, Git links, evidence, requests, executions, claims and controls) takes an optional `allow_secret` ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#project-files-call-4-a)).

- Without it, a call whose write would add a secret (an API key, a private key block, the service's own token) is `content.secret` (`validation_failed`) with `details` `path`, `field`, `pattern` and `line`, never the value, and nothing is written. The hint says to remove it or send the call again with `allow_secret`.
- With `allow_secret: true`, the same call writes it and warns `content.secret_allowed` in `meta.warnings`; the activity log marks the change ([secrets](../../core/docs/secrets.md)).
- A secret a file already held doesn't stop an unrelated write; `issue_show` warns `content.secret_suspected` where one is, and `search` never finds or shows one.


- `structuredContent` is the envelope: `schema_version`, `ok`, `command` (`project.list`, `issue.edit` and so on, as the CLI), then `data` and `meta.warnings`, or `error` with `code`, `category`, `message`, `hint`, `retryable` and `details`.
  `hint` is never null for a known code: core's hint, or the code's next step from `NEXT_STEPS` in `@shipfr/contracts`, as the CLI prints it.
- The one `text` content block holds the same JSON, for clients that read only text, except for a successful `issue_context` in the `markdown` format: its text block is the Markdown pack (ADR 0015, call 5), which holds every fact the envelope has.
- A failed call sets `isError: true`.
- There is no `outputSchema` yet; the records are described in [output](../../cli/docs/output.md).

## Checking arguments

The tools' JSON Schemas (with `additionalProperties: false`) are listed in `tools/list`, but the SDK's own check is not used, since it answers a wrong shape with bare text and no code.
Each tool checks its arguments itself: a missing or unknown key, or a value of the wrong type, is `invalid_input` with `details.issues` (each a dotted `path` and a `message`), and nothing is called.

## Pagination

`limit` is 1 to 200 (default 50); for `search`, 1 to 100 (default 20), and the service pages it, so a page is never read whole.
`activity_list` is paged by the log itself: its cursor is an entry's place in the log, so entries recorded between pages never shift one.
When more rows follow, `next_cursor` is a string to pass back as `cursor` for the next page; on the last page it is null.
A cursor is opaque: it holds the offset and the list it was made for (the tool, `project`, and `status`, `mount`, or `all`, `archived` and `query`), so one from another list, a broken one, or one past the end is `invalid_input` with `details.field: "cursor"`; leave it out to start again.
The list is read whole on each call: an issue created between pages appears on a later page (it has the highest number), and one deleted can shift the rest by one.

`issue_ready` is paged by the API with a keyset cursor: 1 to 100 rows, 20 when `limit` is left out.
Its cursor holds the project and the last row's place in the order, so an issue claimed between pages drops out without shifting the rest; a cursor from another project or one that doesn't parse is `invalid_input` with `details.field: "cursor"`.

`issue_list` and `doc_list` are paged by the API itself, the same pages as `shipfr issue list --limit <n> --cursor <c>` and `shipfr doc list` with them:
the cursor is bound to the project (by UID, however it was named) and the filters as resolved (`status` by slug, so `In Progress` and `in_progress` share one), and a cursor from the CLI works here and the other way round.
`project_list` and `view_list` are paged by the MCP server.

## Attribution

Every step an agent takes is attributable to a named agent profile ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#sessions-and-attribution)).

- **The profile:** `shipfr mcp start --agent <name>` picks one of the user's profiles (`shipfr agent add`, [agent profiles](../../cli/docs/output.md#agent-profiles)), looked up before anything is served: an unknown name exits 2 with `invalid_input` and `details.agents` listing the known names.
  Without `--agent` the session has no profile and attributes to its actor alone, as before.
  There is no tool to name or change it: an agent doesn't name itself.
  A profile is a label, not proof.
- **The session:** each `mcp start` process makes a session ID, a UUIDv7, and logs it to stderr with the profile and actor (`shipfr mcp: session 019b…, agent claude-1, actor dana.`). It is not a secret and proves nothing; the token stays the only proof of a claim and never leaves the process.
- **In every write's result:** a successful `issue_create`, `issue_edit`, `issue_move`, `issue_rank`, `issue_block`, `issue_unblock`, `issue_dep_add`, `issue_dep_remove`, `issue_criteria`, `issue_claim`, `issue_renew`, `issue_release`, `issue_next`, `execution_progress`,
  `execution_handoff` or `issue_submit` names who made it in `meta.attribution`: `{ "agent": "claude-1", "actor": "dana", "via": "mcp claude-code", "session": "019b…" }` (`agent` null without a profile).
  Reads and failures carry none.
- **In the claim and the change events:** the claim keeps `agent` and `session` beside `actor` and `via` (`issue_show`'s `claim`, `shipfr issue show`, `conflict.claim_held`).
  The service's change event of every claim call and of every edit made under the session's holder (moves, blocks, criterion checks and other edits) carries `actor`, `agent` and `session`.
  `issue_create`'s `issue.created` event, `doc_create`'s, `doc_update`'s, `doc_append`'s and `doc_rename`'s `document.changed`, and the `project.edited` of `doc_mount`, `doc_unmount`, `milestone_create`, `milestone_edit`, `epic_create`, `epic_edit`, `cycle_create`, `cycle_edit`, `release_create` and `release_edit` name the session's actor.
- **In the activity log:** the service keeps every one of those changes in this machine's activity log, with its actor and agent profile; `activity_list` reads it ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md)).

## Read-only

`shipfr mcp start --read-only`, or `mcp start` with `SHIPFR_READ_ONLY` set (any value but empty or `0`), serves a read-only session ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#read-only-through-mcp-the-cli-and-http-ship-190-calls-3-5)).
`shipfr mcp setup <client> --read-only --write` writes the flag into the client's entry, and `shipfr mcp doctor --read-only` checks it.

- **Every tool stays listed.** Each call carries the service's read token instead of its token, so the service refuses every write before it runs: the result is the envelope with `error.code: "access.read_only"` and `isError: true`, and nothing is written or published. The reads answer as usual, `issue_next` without `claim` and `control_list` without `runner` among them; with either it is a write.
- **`server_info` says `access: "read"`**, and the instructions end with one more line: this session is read-only, so read, then tell the person what to change.
- **No claim token:** the session makes none, since every claim is refused, and an answer given in the client's form (`issue_ask`) is a write too.
- **A service without a read token** (from before it), or of another API major, is `service.version_mismatch`: the session never sends the full token instead. An older service is used, and never replaced: the first answer asks you to have a person restart it.
- **Not a sandbox:** it stops ShipFR's own connections. An agent that runs a shell as you can still edit the Markdown files, read the full token from `service/service.json` or call the service as the board's page does ([what read-only does not stop](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#what-read-only-does-not-stop)). `SHIPFR_READ_ONLY` and `--read-only` guard an agent's mistakes, not an agent that sets them itself, or rewrites its own entry with `mcp setup`. Use the client's own sandbox for that.

## The service

Every call goes through the one local service, never in-process, so any number of agents share one write authority ([architecture](../../../ARCHITECTURE.md)).
The one exception is `health_check` with no service of this version running: it runs in this server's process and starts nothing, since it only reads ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#surfaces)).
`mcp start` starts the service when none runs, at once in the background and again on any call that finds none (after `service stop`, a crash or the idle exit).
A call that never reached the service is sent once more after the start.
One that was sent and lost its answer (a reset, a 30 s timeout) may have been applied: with an `idempotency_key` it is sent once more (starting the service again if it is gone), and the key makes it apply at most once; without one it is `service.unavailable` and never sent again.
`issue_claim` (with or without `start`), `issue_renew` and `issue_release` are sent once more the same way: a repeat by the same holder changes nothing more.
Before that one resend the server waits, for up to 5 s, until the service that lost the answer answers its status again or is gone: a service killed mid-call looks alive for a moment, and a resend sent to it then would be lost too.
A keyed call lost twice is `service.unavailable` too.
A call the service refused because it couldn't check who is calling (`service.refused`, `details.reason: "owner_unchecked"`) wasn't carried out, so any call, a write without a key too, is sent once more. Refused again, it is the answer, `retryable: true`. Another user's refusal (`reason: "owner"`) is never sent again.
A newer service is used as it is.
An older one is replaced when ShipFR started it in the background and no claim is live ([the rule](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-26-a-service-of-another-version-ship-421)). Otherwise it is used, and the session's first answer has a `service.version_mismatch` warning that says why it stays and what to do.
A call the older service lacks is the error `service.version_mismatch` (`details`: `needs`, `supported`, `reason: "older_service"`), and nothing is sent.
A service of another API major is `service.version_mismatch` for every call; `shipfr service stop` fixes it.
A [read-only](#read-only) session sends the read token on every call, its status checks included, and never the token.

## Protocol versions

Pinned in `MCP_PROTOCOL_VERSIONS`: `2026-07-28` (`server/discover`), `2025-11-25` and `2025-06-18` (`initialize`). A client offering only an older version gets `2025-11-25` back and can't connect. Each is tested with the SDK's client.

## The process

Stdout carries only newline-delimited JSON-RPC; every log line (such as the service it started) goes to stderr, as `shipfr mcp: <message>` through the app's one funnel ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6)): secrets, the session's claim token and the service token are masked, a line stays one line of at most 500 characters of message, and the transport's errors, which can quote what the client sent, are said by their class (`shipfr mcp: (ZodError)` for a line that is JSON but not a message). No argument or result is ever logged. A library's console output and Node's warnings come through the funnel too (`shipfr console:`, `shipfr warning:`), and an uncaught error is one `shipfr crash:` line before `mcp start` exits with 1. When the client closes stdin or exits, `mcp start` exits 0; the service keeps running for other clients until its own idle exit (30 minutes without a request).
