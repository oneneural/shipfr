# Moves and gates

How core decides whether an issue may change state ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#moves-and-gates)). The code is `src/move.ts`, called by `editIssue` and `createIssue`.

## One rule

Every status change goes through `editIssue`: `issue move`, `issue edit --status`, MCP's `issue_move` and `issue_edit`, and `POST /v1/editIssue`. When the status asked for differs from the file's, the change is a **move**, and `moveReasons` returns every reason it is refused, in this order:

1. **The transition:** the target must be in the current state's `next`, or `next` is `any`. Reason `transition`, with `next` (the slugs it may move to).
2. **The gates** of the target state's `requires`, in the order written:

| Gate | Holds when | A reason names |
| --- | --- | --- |
| `claim` | The caller holds the issue's live claim (`holdsLiveClaim` on the fence state read under the lock) | Nothing more |
| `prerequisites` | Every `blocked_by` entry names an issue whose state is in the `done` or `canceled` category (of its own project's workflow, for another project's issue). An entry that names no issue counts as open, as does one whose project is unavailable or not registered | `uid`, `id`, `status`, `category`; for another project's issue also `project_uid`, `project_key` and `disclosure` ([ready](ready.md#one-prerequisite-rule)) |
| `acceptance_criteria` | Every acceptance criterion, removed ones aside, is checked. Items without an ID count by their box | `id` (null without one), `text` |
| `definition_of_done` | The same for the Definition of Done | `id`, `text` |
| `plan_approval` | The plan's state, read from verified reviews only, is Approved ([reviews](reviews.md)) | `problem` (`no_plan`, `no_approval`, `plan_changed`, `changes_requested`, `unverified`, `invalid`), the plan's `state`, the `review` and why it is `unverified` |
| `evidence` | Every acceptance criterion, removed ones aside, has current evidence (its newest record that isn't stale) that passed ([evidence](evidence.md)) | `problem` (`no_id`, `no_evidence`, `stale`, `failed`), the criterion's `id` and `text`, the `evidence` record and its `stale` reasons |
| `observed_evidence` | The same, counting only `observed` records | As `evidence`, and `self_reported_only` when only a self-reported record would pass |

**The completion gates** ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-gates-as-built-ship-3294)) are `src/completion-gates.ts`. They read the issue's review and evidence files (`loadCompletionFiles`, seals checked), only when the state entered requires one of them (`needsCompletionFiles`); a folder that can't be read is `io.failure` (`details.folder` names it) and nothing is written.
- `plan_approval` gives the plan's reason first ("ATL-44 has no plan", "The plan has no approval", "The plan changed since dana approved it (ATL-44-r2)", "dana requested changes to the plan (ATL-44-r5)"), then one reason for each review of the current revision that doesn't count ("ATL-44-r6 is unverified, so it doesn't count", or "has errors").
- The evidence gates name each criterion that fails, in the body's order: "AC-2 has no evidence", "AC-2's evidence ATL-44-ev1 is stale: the plan changed", "AC-4's evidence ATL-44-ev5 failed", "AC-1 has only self-reported evidence (ATL-44-ev3)", or for an item without an ID that it can't have evidence. They never cover the Definition of Done, and an issue with no acceptance criteria passes them.

A submit for review ([executions](executions.md#submitting-for-review)) runs the same rule, the completion gates included, to the review state it picks, and adds reasons of its own: `review_state` (with `review` and `next`) when no review state can be reached, and, on a check, `secret` (with `path`, `field`, `pattern` and `line`) when its summary would add a secret to the execution's file ([secrets](secrets.md)).

Moving to the current state is not a move: nothing is checked or written. The simple preset has no gates and allows any transition, so a project without a `workflow` key refuses nothing it refused in v0.5.0.

## Order in an edit

Under the project lock, in this order: the workflow's validity (`workflow.invalid`), the claim fence (`conflict.claim_held`, `conflict.claim_lost`), an interrupted write's block, the file's validity (`validation.failed`, `schema.unsupported`), the revision (`conflict.stale_revision`),
the other values (documents, dependencies, criteria), and then the move.
The gates are judged on the issue **as this write would leave it**: the `blocked_by` and body after the same edit.
So one edit can check the last item and enter Review, and one that unchecks an item while entering Review is refused.

## Refused

`workflow.transition_refused` (category `validation_failed`, exit 5): nothing is written and no event is published. The message lists every reason (`ATL-44 can't move from In Progress to Review: AC-2 is not checked; AC-4 is not checked; DOD-2 is not checked. Nothing was written.`). `details`:

| Key | Holds |
| --- | --- |
| `issue`, `file` | The issue as shown and its file; null for a new issue |
| `from`, `to` | The slugs; `from` is null for a new issue |
| `labels` | `{ from, to }`: the states' labels |
| `reasons` | Every reason: `code`, `message` and the facts above (`MoveReason`) |

## Check only

`check: true` (`--check` on the CLI) runs the same edit to the end and writes nothing: the same refusal with the same reasons, or `change: "unchanged"` with `move.check` true.
It needs `status`, and takes no `idempotency_key` and no `override` (`invalid_input`).
The fence and the revision check still run, so a check on someone else's claimed issue is `conflict.claim_held`.

## A person's override

`override: { reason, via }` (`--override --reason` on the CLI) skips the transition and the gates.
It never skips the workflow's validity, the claim fence, the revision check or the file's validity.
`via` is `terminal` when the CLI ran in a terminal without `--json`, else `cli` (the default).

- **Recorded** ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-overrides-as-built-ship-3295)): the move is judged as one without `override`. When it would have been refused, an `override` review (who, when, the reason, the reasons skipped, the move and the plan's revision) is written in the same journaled write as the status: both land or neither does ([reviews](reviews.md#an-overrides-review)). When nothing was refused, only the status is written.
- **A person for a missing approval:** when a reason is `plan_approval` and `via` isn't `terminal`, the move is `review.person_required` (`details.reasons` every reason) and nothing is written.
- **The result's `move.override`** and the `issue.edited` event's `override` carry `{ reason, actor, refused, review }`: each skipped reason's `code` and `message`, and the review's ID (null when none was written). The event also names the review in `review`, with its file's revision.
- **No actor** on a move that writes a review is `invalid_input` on `actor`. A dry run names the review it would write.

MCP's tools have no override; the HTTP API takes one because the CLI goes through it.

## Reopening

A move from a `done`-category state to one in neither `done` nor `canceled` reopens the issue ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-07-reopening-as-built-ship-3296), `isReopen` in `src/reopen.ts`).
It is judged as any other move, and writes a `reopened` review with it in the same journaled write: both land or neither does ([reviews](reviews.md#an-overrides-review)).

- **The input:** `reopen: { reason?, via? }`, each one line, with a `status` (`invalid_input` on `reopen` without one). `--reason` on `issue move` and `issue edit --status` without `--override` is the reason; a reason on a move that isn't a reopen is `invalid_input` on `reopen.reason`, and a move sent again once it landed is `unchanged`. An override that reopens records its own reason on the reopen too.
- **The review:** the move, the plan's revision, the reason when given, the actor (the claim holder's, else the edit's), the holder's agent and session, and `via`: the holder's (`mcp <client>`), else `reopen.via` (`terminal`, `cli`, or `web`, which the service sets for the browser).
- **An override that reopens** writes two reviews with the move, the override's then the reopen's.
- **The result's `reopen`** (`IssueReopen`): `review` (its ID, null on a check), `reason`, `evidence` (the records before the review's `created_at` second, now stale, by staleness's own rule `staleByReopen`; a later one is named as still counting), `approvals` (verified approvals of the plan as the move leaves it, which still count), `claim` (the live claim, unchanged) and `consequences`, the sentences every client shows (`reopenConsequences`), in would-wording for a check or a dry run.
- **Who:** a reopen with no holder and no actor is `invalid_input` on `actor`; from the browser (`via` `web`) the message says the service can't name its user and the hint names `shipfr issue move`.
- **The event** names the reopen's review in `review`, and both in `reviews` when an override reopened the issue.
- **Not recorded:** a status changed out of Done by editing the file writes no review, so its evidence stays current.

## Creating an issue in a state

`createIssue` runs the gates of the state it starts in against the new issue, with no claim and its new items unchecked: refused as above with `from` null and the hint to start in the workflow's first state.
The software preset therefore refuses `issue create --status in_progress`, and `--status review` with any `--ac`.

## What is not a move

`workflow use --map` moves issues from a status the new workflow lacks to one of its states: that is a change of workflow, not a step along one, so it goes through the claim fence but not this rule.
