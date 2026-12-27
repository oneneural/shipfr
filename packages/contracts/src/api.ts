import type { ActivityList, ListActivityInput } from "./activity.ts";
import type {
	AddAgentInput,
	AgentChange,
	AgentList,
	AgentProfile,
	RemoveAgentInput,
	ShowAgentInput,
} from "./agents.ts";
import type { BackupCreated, BackupList, CreateBackupInput } from "./backup.ts";
import type {
	BindingResult,
	BindingRoute,
	BindRepositoryInput,
	UnbindRepositoryInput,
} from "./bindings.ts";
import type { BulkEditIssuesInput, IssueBulkEdit } from "./bulk.ts";
import type {
	ClaimHolder,
	ClaimIssueInput,
	ClaimsReset,
	IssueClaim,
	ListLiveClaimsInput,
	LiveClaimList,
	ReleaseClaimInput,
	RenewClaimInput,
	ResetClaimsInput,
	RevokeClaimInput,
} from "./claim.ts";
import type { AddCommentInput, CommentAdd, CommentList, ListCommentsInput } from "./comment.ts";
import type { IssueContext, IssueContextInput } from "./context.ts";
import type {
	AckControlInput,
	CancelExecutionInput,
	ControlAck,
	ControlCreate,
	ControlList,
	ControlShow,
	ListControlsInput,
	RetryExecutionInput,
	ShowControlInput,
} from "./control.ts";
import type {
	CreateCycleInput,
	CycleCreate,
	CycleEdit,
	CycleList,
	CycleMoveUnfinished,
	CycleShow,
	EditCycleInput,
	ListCyclesInput,
	MoveUnfinishedInput,
	ShowCycleInput,
} from "./cycle.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { DiagnosticsBundle } from "./diagnostics.ts";
import type {
	AppendDocInput,
	CreateDocInput,
	DocAppendResult,
	DocLinks,
	DocList,
	DocMountResult,
	DocRenameResult,
	DocShow,
	DocWriteResult,
	ListDocLinksInput,
	ListDocsInput,
	MountDocsInput,
	RenameDocInput,
	ShowDocInput,
	UnmountDocsInput,
	UpdateDocInput,
} from "./docs.ts";
import type {
	CreateEpicInput,
	EditEpicInput,
	EpicCreate,
	EpicEdit,
	EpicList,
	EpicShow,
	ListEpicsInput,
	ShowEpicInput,
} from "./epic.ts";
import type { ShipfrError } from "./errors.ts";
import type { AddEvidenceInput, EvidenceAdd, EvidenceList, ListEvidenceInput } from "./evidence.ts";
import type {
	ExecutionList,
	ExecutionPost,
	ExecutionResume,
	ExecutionShow,
	ExecutionStart,
	IssueSubmit,
	ListExecutionsInput,
	PostHandoffInput,
	PostProgressInput,
	ResumeExecutionInput,
	ShowExecutionInput,
	StartExecutionInput,
	SubmitIssueInput,
} from "./execution.ts";
import type { AddGitLinkInput, GitLinkAdd, GitLinkList, ListGitLinksInput } from "./git-link.ts";
import type { CheckHealthInput, HealthReport } from "./health.ts";
import type {
	CreateProjectInput,
	CreateProjectResult,
	HomeInfo,
	SetHomeInput,
	SetHomeResult,
} from "./home.ts";
import type { ImageShow, ShowImageInput } from "./images.ts";
import type { BacklogImportResult, ImportBacklogInput } from "./import.ts";
import type {
	BundleCheck,
	BundleExport,
	BundleImportResult,
	CheckImportBundleInput,
	ExportBundleInput,
	ImportBundleInput,
	ImportFileInput,
} from "./import-bundle.ts";
import type {
	CriteriaEditInput,
	IssueCreate,
	IssueEdit,
	IssueList,
	IssueShow,
	IssueSortKey,
	OverrideVia,
	SectionEditInput,
	SortDirection,
	TaskItemInput,
} from "./issue.ts";
import type { SettingsSet, SettingsSetInput, SettingsShow } from "./limits.ts";
import type {
	CreateMilestoneInput,
	EditMilestoneInput,
	ListMilestonesInput,
	MilestoneCreate,
	MilestoneEdit,
	MilestoneList,
	MilestoneShow,
	ShowMilestoneInput,
} from "./milestone.ts";
import type { ProjectHome, ProjectHomeInput } from "./project-home.ts";
import type { ProjectPrune, PruneProjectInput } from "./prune.ts";
import type { IssueRank, MilestoneRank, RankIssueInput, RankMilestoneInput } from "./rank.ts";
import type { NextIssue, NextIssueInput, ReadyIssuesInput, ReadyList } from "./ready.ts";
import type {
	AddProjectResult,
	DetachCheckoutResult,
	ProjectArchiveResult,
	ProjectDetail,
	ProjectList,
	ProjectUnregisterResult,
	RelocateProjectResult,
	WorkspaceInfo,
} from "./records.ts";
import type {
	CreateReleaseInput,
	EditReleaseInput,
	ListReleasesInput,
	ReleaseChangelog,
	ReleaseChangelogInput,
	ReleaseCreate,
	ReleaseEdit,
	ReleaseList,
	ReleaseNotes,
	ReleaseNotesInput,
	ReleaseShow,
	ShowReleaseInput,
} from "./release.ts";
import type {
	AnswerRequestInput,
	AskRequestInput,
	ListRequestsInput,
	RequestAsk,
	RequestList,
	RequestResolve,
	RequestShow,
	ShowRequestInput,
	WithdrawRequestInput,
} from "./request.ts";
import type { BackupRestored, RestoreBackupInput } from "./restore.ts";
import type { ListReviewsInput, ReviewAdd, ReviewList, ReviewPlanInput } from "./review.ts";
import type {
	IndexRebuild,
	IndexStatus,
	IndexStatusInput,
	RebuildIndexInput,
	SearchInput,
	SearchResult,
} from "./search.ts";
import type { SecretAllowance } from "./secrets.ts";
import type { ProjectUpgrade, UpgradeProjectInput } from "./upgrade.ts";
import type {
	EditViewInput,
	ListViewsInput,
	RemoveViewInput,
	SaveViewInput,
	ShowViewInput,
	ViewEdit,
	ViewList,
	ViewRemove,
	ViewSave,
	ViewShow,
} from "./view.ts";
import type {
	ShowWorkflowInput,
	UseWorkflowInput,
	ValidateWorkflowInput,
	WorkflowUse,
	WorkflowView,
} from "./workflow.ts";

/**
 * The result of every operation: a value with any warnings, or one typed error. `worktree` is set when the command
 * ran in another Git worktree of the project's repository and reached the registered checkout's queue from there
 * (ADR 0008): the root of the worktree it ran in. Envelopes print it as `meta.worktree`. `binding` is set when the
 * command reached its project through a repository binding (ADR 0016); envelopes print it as `meta.binding`.
 * `checkout` is set when the command ran in an attached checkout (ADR 0034) and reached the registered checkout's
 * queue from there: the attached folder. Envelopes print it as `meta.checkout`.
 */
export type Outcome<T> =
	| {
			readonly ok: true;
			readonly value: T;
			readonly warnings: readonly Diagnostic[];
			readonly worktree?: string;
			readonly binding?: BindingRoute;
			readonly checkout?: string;
	  }
	| { readonly ok: false; readonly error: ShipfrError };

/**
 * A `cwd` for a caller with no folder on this machine: a call the service gets from another one. Such a scope finds a
 * registered project by its key or UID only, no folder is looked up for it, and there is no checkout to read.
 */
export const NO_CALLER_FOLDER = "";

/** Where a command runs, and the project the caller named, if any (`--project`: a key, a UID or a path). */
export interface Scope {
	readonly cwd: string;
	readonly project?: string;
}

export interface AddProjectInput extends SecretAllowance {
	readonly cwd: string;
	/** The folder to register, relative to `cwd`. Defaults to `cwd`. */
	readonly path?: string;
	/** Write a new descriptor first, at exactly `path`. */
	readonly init?: {
		readonly key: string;
		/** Defaults to the folder name. */
		readonly name?: string;
	};
	/** Who adds it, named in its change event and the activity log, never written to a file (ADR 0024). */
	readonly actor?: string;
	/**
	 * For a copy of a project registered at another path (ADR 0034): attach it as another checkout of that project, or
	 * fork it into a new project. Without it, a copy is `project.copy_found`.
	 */
	readonly copy?: "attach" | "fork";
	/** With `copy: "fork"`, required: the copy's descriptor revision, as `project.copy_found` gave it. */
	readonly expected_revision?: string;
	/** With `copy: "fork"` only: the fork's new name; the descriptor's `name` is kept without it. */
	readonly name?: string;
}

/**
 * Removes a folder from the checkouts attached to a registered project (ADR 0034). The folder is the attached
 * checkout at or above `path`. Writes only the registry.
 */
export interface DetachCheckoutInput {
	readonly cwd: string;
	/** A folder in the attached checkout, relative to `cwd`. Defaults to `cwd`. */
	readonly path?: string;
	/** Who detaches it, named in its change event and the activity log, never written to a file (ADR 0024). */
	readonly actor?: string;
}

/**
 * Points a registered project's registration at the folder it now lives in. The project is the one whose
 * `.shipfr/project.md` is at or above `path`; its UID picks the registry entry. Writes only the registry.
 */
export interface RelocateProjectInput {
	readonly cwd: string;
	/** A folder in the moved project, relative to `cwd`. Defaults to `cwd`. */
	readonly path?: string;
	/** Who relocates it, named in its change event and the activity log, never written to a file (ADR 0024). */
	readonly actor?: string;
	/**
	 * Relocating into an attached checkout whose `.shipfr/` differs from the registered checkout's (ADR 0034): go on,
	 * making this checkout's files the queue. Without it, that is `conflict.checkout_differs`.
	 */
	readonly accept_differences?: boolean;
}

/**
 * Names the project `project archive`, `unarchive` or `unregister` changes (ADR 0013): by key (any case), UID or path
 * relative to `cwd`. Required, so a command run in a project folder never changes it unasked. A key can't name an
 * unavailable project: its key is in the descriptor, which can't be read.
 */
export interface ArchiveProjectInput {
	readonly cwd: string;
	readonly ref: string;
	/**
	 * Who archives, unarchives or unregisters it, named in the change event and never written to a file. For a browser
	 * the service sets it to the local user it runs as, replacing any the page sent (ADR 0020, SHIP-301).
	 */
	readonly actor?: string;
}

/** How many rows an MCP list gives when it isn't told, and the most a paged list gives at once. */
export const LIST_PAGE_DEFAULT = 50;
export const LIST_PAGE_MAX = 200;

export interface ListIssuesInput {
	readonly scope: Scope;
	/**
	 * Statuses to keep, states of the project's workflow: slugs (`in_progress`) or labels (`In Progress`), any case;
	 * each may hold several, comma-separated.
	 */
	readonly status?: readonly string[];
	/** True keeps only blocked issues, false only issues not blocked. */
	readonly blocked?: boolean;
	/**
	 * Reference filters (`parent`, `milestone`, `epic`, `cycle`, `release`) each take one value or a list (ADR 0031's
	 * issue query), each entry possibly comma-separated: an issue matching any of them is kept, and `none` keeps the
	 * issues without the key (for `parent`, the top-level issues). The result's `*_filters` lists them as resolved;
	 * its singular `*_filter` names the one value, as before, when only one is given.
	 *
	 * Keeps only the children of this issue (ADR 0017): its readable ID (any case) or UID, an issue of the project.
	 * `parent_filter` in the result names it.
	 */
	readonly parent?: string | readonly string[];
	/**
	 * Keeps only the issues filed under this milestone (ADR 0017): its ID (`m-1`, any case) or UID, a milestone of the
	 * project. `milestone_filter` in the result names it.
	 */
	readonly milestone?: string | readonly string[];
	/**
	 * Keeps only the issues in this epic (ADR 0031): its ID (`epic-3`, any case) or UID, an epic of the project, or
	 * `none` for the issues in no epic. `epic_filter` in the result names it.
	 */
	readonly epic?: string | readonly string[];
	/**
	 * Keeps only the issues in this cycle (ADR 0031): its ID (`cycle-12`, any case) or UID, `current` for the cycle
	 * holding today, or `none` for the issues in no cycle. `cycle_filter` in the result names it.
	 */
	readonly cycle?: string | readonly string[];
	/**
	 * Keeps only the issues planned for this release (ADR 0031): its ID (`release-4`, any case), UID or version, or
	 * `none` for the issues in no release. `release_filter` in the result names it.
	 */
	readonly release?: string | readonly string[];
	/**
	 * Labels to keep (SHIP-282.8): an issue with any of them, compared ignoring case; each value may hold several,
	 * comma-separated. `label_filter` in the result names them.
	 */
	readonly label?: readonly string[];
	/** Assignees to keep: an issue assigned to any of them, compared ignoring case; comma-separated as for `label`. */
	readonly assignee?: readonly string[];
	/** Delegates to keep (ADR 0029): an issue delegated to any of these agent profiles, any case; comma-separated as for `label`. */
	readonly delegate?: readonly string[];
	/** Types to keep (ADR 0017): an issue of any of these type slugs, any case; comma-separated as for `label`. */
	readonly type?: readonly string[];
	/**
	 * Priorities to keep (ADR 0031): `urgent`, `high`, `medium`, `low` or `none` (no priority), any case;
	 * comma-separated as for `label`. `priority_filter` in the result names them.
	 */
	readonly priority?: readonly string[];
	/** True keeps only issues with a live claim now, false only issues without one. */
	readonly claimed?: boolean;
	/**
	 * The order (ADR 0031, as the web sorts): `manual` (the project's manual order, the default) or a field, `priority`,
	 * `created`, `updated`, `title` or `id`. Issues without the field's value go last in either direction, and issues
	 * with the same value keep the manual order.
	 */
	readonly sort?: IssueSortKey;
	/** `asc` or `desc`; each field's first direction when left out (`priority`, `created`, `updated`: `desc`). */
	readonly direction?: SortDirection;
	/**
	 * A saved view of the project (ADR 0031), by ID (`view-2`, any case) or UID: its query applies first and the filters
	 * given narrow it further; `sort` and `direction` given replace its order. `view` in the result names it.
	 */
	readonly view?: string;
	/** How many issues to return, 1 to `LIST_PAGE_MAX`; every issue from the cursor on when left out. */
	readonly limit?: number;
	/** `next_cursor` from the previous page of the same list (same project and filters); the start when left out. */
	readonly cursor?: string;
}

export interface ShowIssueInput {
	readonly scope: Scope;
	/** A readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
}

/**
 * Changes one issue's fields in one write. Give at least one field; a field left out is not touched, and null clears
 * an optional one (the file gets `null` in place of the value).
 */
export interface EditIssueInput extends SecretAllowance {
	readonly scope: Scope;
	/** A readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	/** The new title: a non-empty single line without control characters or surrounding spaces. Never cleared. */
	readonly title?: string;
	/**
	 * The new type (ADR 0017): a slug of 1 to 32 characters, a lowercase letter, then lowercase letters, digits and
	 * hyphens (`feature`, `bug`); given in any case, written in lowercase. Null clears it.
	 */
	readonly type?: string | null;
	/**
	 * The new parent (ADR 0017): an issue of the same project by readable ID (any case) or UID; the file gets its UID in
	 * `parent_uid`. Null clears it, making the issue top-level. Only `parent_uid` changes: the ID stays, so links that
	 * name it still resolve. The issue itself or one of its descendants is refused (`invalid_input`,
	 * `details.reason` `cycle`, with `details.path`).
	 */
	readonly parent?: string | null;
	/**
	 * Files the issue under a milestone of the project (ADR 0017), by its ID (`m-1`, any case) or UID; the file gets its
	 * UID in `milestone_uid`. Null clears it. A done milestone still takes issues.
	 */
	readonly milestone?: string | null;
	/**
	 * Puts the issue in an epic of the project (ADR 0031), by its ID (`epic-3`, any case) or UID; the file gets its UID
	 * in `epic_uid`. Null takes it out of its epic. A done or canceled epic still takes issues.
	 */
	readonly epic?: string | null;
	/**
	 * Puts the issue in a cycle of the project (ADR 0031): its ID (`cycle-12`, any case) or UID, `current` (the cycle
	 * holding today) or `next` (the first one starting after today); the file gets its UID in `cycle_uid`. Null takes
	 * it out of its cycle.
	 */
	readonly cycle?: string | null;
	/**
	 * Plans the issue for a release of the project (ADR 0031), by its ID (`release-4`, any case), UID or version; the
	 * file gets its UID in `release_uid`. Only a planned release takes issues (`release.wrong_status`). Null takes it
	 * out of its release. A release that shipped it keeps it in its `shipped` list either way.
	 */
	readonly release?: string | null;
	/**
	 * The new status: a state of the project's workflow (ADR 0012), by slug (`in_progress`) or label (`In Progress`),
	 * any case. The file gets the slug.
	 */
	readonly status?: string;
	/**
	 * Blocks the issue (true) or unblocks it (false), keeping its status (ADR 0012). False clears the other four
	 * blocked keys: each that has a value gets null, and none of them may be given a value with it. A blocked key with
	 * a value needs `blocked: true` in the same edit.
	 */
	readonly blocked?: boolean;
	/** `prerequisite`, `decision`, `environment`, `external` or `conflict`, any case; null clears it. */
	readonly blocked_type?: string | null;
	/** The note saying why: a non-empty single line, as for the title; null clears it. */
	readonly blocked_reason?: string | null;
	/** Who acts next, a person or an agent: a non-empty single line; null clears it. */
	readonly blocked_owner?: string | null;
	/** What unblocks the issue: a non-empty single line; null clears it. */
	readonly blocked_next_action?: string | null;
	/** `urgent`, `high`, `medium` or `low`, any case; null clears it. The file gets the lowercase value. */
	readonly priority?: string | null;
	/** One person or agent: a non-empty single line, as for the title; null clears it. */
	readonly assignee?: string | null;
	/** The agent profile the work is delegated to (ADR 0029): an ADR 0014 profile name; null clears it. */
	readonly delegate?: string | null;
	/** A real calendar date, `YYYY-MM-DD`; null clears it. */
	readonly due?: string | null;
	/**
	 * The whole new list of labels, each a non-empty single line without control characters or surrounding spaces,
	 * each once; `[]` or null clears it. Not with `add_labels` or `remove_labels`.
	 */
	readonly labels?: readonly string[] | null;
	/** Labels to add at the end of the list, in this order; one already there is left where it is. */
	readonly add_labels?: readonly string[];
	/** Labels to remove (every copy, matched exactly); one that isn't there is ignored. Never also in `add_labels`. */
	readonly remove_labels?: readonly string[];
	/**
	 * The whole new list of linked documents (ADR 0010): document paths relative to the project root, each once; `[]`
	 * or null clears it. Each must be a document of the project now (else `not_found.document`, with the reason); the
	 * file gets its listed spelling. Not with `add_documents` or `remove_documents`.
	 */
	readonly documents?: readonly string[] | null;
	/** Documents to link at the end of the list, in this order; one already linked is left where it is. As above. */
	readonly add_documents?: readonly string[];
	/**
	 * Links to remove, matched in Unicode NFC; one that isn't there is ignored. Need not be a document any more, so a
	 * broken link can always be removed. Never also in `add_documents`.
	 */
	readonly remove_documents?: readonly string[];
	/**
	 * Issues this one waits on, appended to `blocked_by` in this order (ADR 0001): readable IDs (any case) or UIDs of
	 * issues in the same project; the file gets their UIDs. One already listed is left where it is. Refused when it
	 * names the issue itself or would close a cycle (`dependency.cycle`, with the path), or names an issue in another
	 * project (`dependency.cross_project`). Not with `remove_blocked_by`.
	 */
	readonly add_blocked_by?: readonly string[];
	/**
	 * Issues this one no longer waits on: readable IDs, resolved in the project, or UIDs, removed as written without
	 * looking them up, so an entry that matches no issue can always be removed; one not listed is ignored. Not with
	 * `add_blocked_by`.
	 */
	readonly remove_blocked_by?: readonly string[];
	/**
	 * Issues related to this one (ADR 0031), appended to `related` in this order: readable IDs (any case) or UIDs of
	 * issues in this project, or readable IDs of another registered project's issues, which the file gets as mappings.
	 * The target must be readable: `project.unavailable`, `project.archived` and `not_found.issue` refuse it. One
	 * already related, on either side, is left as it is; the issue itself is `invalid_input`. Not with
	 * `remove_related`.
	 */
	readonly add_related?: readonly string[];
	/**
	 * Issues no longer related to this one: readable IDs, or UIDs matched as written. An entry on this issue is removed
	 * here; one on the other issue is removed there, in its own write (`other_sides` in the result). One related on
	 * neither side is ignored. Not with `add_related`.
	 */
	readonly remove_related?: readonly string[];
	/**
	 * The issue this one duplicates (ADR 0031): a readable ID or UID, in this project or another registered one; null
	 * clears it. One that names the issue itself, or whose own `duplicate_of` chain leads back here, is
	 * `dependency.cycle` with `details.reason: "duplicate"`. Unless `keep_status`, an issue in neither a `done` nor a
	 * `canceled` state moves to the workflow's first `canceled`-category state in the same write, through the move's
	 * transition, gates and claim fence; clearing moves nothing.
	 */
	readonly duplicate_of?: string | null;
	/** With `duplicate_of`: only link it, leaving its status as it is. */
	readonly keep_status?: boolean;
	/**
	 * A positive, finite number and a unit: `points`, `hours` or `days`, any case, singular or plural (the file gets
	 * the plural). Null clears it.
	 */
	readonly estimate?: { readonly value: number; readonly unit: string } | null;
	/**
	 * The new body: everything after the closing `---` line, as Markdown text without NUL characters, at most 1 MiB
	 * in UTF-8. Its line breaks are written as the file's newline (the one ending the closing `---` line). It replaces
	 * text the caller must have read, so it needs `expected_revision` (ADR 0035): without it, `invalid_input` with
	 * `details.reason: "revision_required"`.
	 */
	readonly body?: string;
	/**
	 * Adds, checks, unchecks or removes acceptance criteria or Definition of Done items in the body (ADR 0012), changing
	 * only their characters. Not with `body`. On an issue someone holds, checking and unchecking need the holder's
	 * live claim, as a protected field does; adding and removing stay open.
	 */
	readonly criteria?: CriteriaEditInput;
	/**
	 * Appends an entry to one `##` section of the body or sets its text (ADR 0017), changing no other byte. Not with
	 * `body`, `criteria` or `task_item`. Open on a claimed issue too, under the revision check. An append is made on the
	 * file as read under the project lock, so it needs no revision; a set needs `expected_revision` (ADR 0035).
	 */
	readonly section?: SectionEditInput;
	/**
	 * The new description (SHIP-427), as Markdown: the text of the body before its Acceptance criteria, Definition of
	 * Done, plan, notes and summary, wherever the first of them starts, or the whole body when it has none. Only the
	 * lines that differ are written: every other byte, line ending and section stays, and so do the blank lines around
	 * the description. `""` empties it. Text that would start one of those sections (`## Plan`) or leave a code block or
	 * an HTML comment open is refused, since it would take over what isn't the description's. Not with `body`,
	 * `criteria`, `task_item` or `section`; needs `expected_revision` (ADR 0035). The web page sends it.
	 */
	readonly description?: string;
	/**
	 * Only check the edit (ADR 0012, Moves and gates): every check a write would make runs, the claim fence, the
	 * revision, the values and the move's transition and gates, and nothing is written. A refused move is the same
	 * `workflow.transition_refused` with the same reasons; an allowed one answers `change: "unchanged"` with
	 * `move.check` true. Needs `status`; not with `idempotency_key` or `override`.
	 */
	readonly check?: boolean;
	/**
	 * A person's override (ADR 0012): the move skips the workflow's transition and gates, never the claim fence, the
	 * revision check or the file's validity. When the move was refused, an `override` review recording the reasons it
	 * skipped is written with it, in the same journaled write (ADR 0026); the result's `move.override` names it. Needs
	 * `status`. The CLI sends it (`--override --reason`); MCP has no override, and the web gets none.
	 *
	 * `via` is how it was made, as the review records it: `terminal` (the CLI with a terminal on standard input and
	 * output and without `--json`), else `cli`. A refusal that includes `plan_approval` needs `terminal`: anything else
	 * is `review.person_required`, and nothing is written.
	 */
	readonly override?: { readonly reason: string; readonly via?: OverrideVia };
	/**
	 * A reopen's details (ADR 0026, Reopening). Every move from a `done`-category state to one in neither the `done` nor
	 * the `canceled` category is a reopen, given this or not: a `reopened` review is written with it, in the same
	 * journaled write, and the result's `reopen` states the consequences. `reason` (one line) goes in the review; on a
	 * move that isn't a reopen, or without `status`, it is `invalid_input`. `via` is how it was made, as the review
	 * records it: `terminal` or `cli` from the CLI, `web` from the browser (the service sets it); a claim holder's `via`
	 * comes first, and `cli` is the default.
	 */
	readonly reopen?: { readonly reason?: string; readonly via?: string };
	/**
	 * Only show what the edit would do (SHIP-300.6): every check a write makes runs against the files and claims as they
	 * are now (the values, the branch, the claim fence, the revision, documents, parents, dependencies, criteria and a
	 * move's transition and gates), and the result is the one a write would give, with `dry_run` true and the current
	 * revision. It reads as `issue show` does, without the project lock, and writes nothing: no file, lock, journal
	 * entry, index row, receipt, registry change or change event, and an interrupted write is neither settled nor
	 * dropped. An idempotency key is neither recorded nor replayed. Not with `check`. A value written in a form ShipFR
	 * can't splice (`edit.refused`) is found only by the write.
	 */
	readonly dry_run?: boolean;
	/**
	 * Checks or unchecks one task-list item in the body by its file line (SHIP-271.8), changing only its box. Not with
	 * `body` or `criteria`. A box under Acceptance criteria or Definition of Done on an issue someone holds needs the
	 * holder's live claim, as `criteria` check does; any other task item is open.
	 */
	readonly task_item?: TaskItemInput;
	/**
	 * The revision the caller read: `sha256:` and the full hex digest, or at least its first 12 digits (as
	 * `issue show` prints it). The edit applies only to a file that still has it. Without it, the edit applies to
	 * the bytes ShipFR reads under the project lock.
	 */
	readonly expected_revision?: string;
	/**
	 * A key that makes the write safe to send again (SHIP-36): 1 to 128 letters, digits, `.`, `_`, `:` or `-`, such
	 * as a new UUID for each intended change. A second call with the same key and the same input returns the first
	 * call's result and writes nothing; with other input it fails with `conflict.idempotency_reused`. Receipts are
	 * kept for 7 days.
	 */
	readonly idempotency_key?: string;
	/**
	 * Who edits, as a claim holder (SHIP-39): on an issue someone holds, setting a protected field
	 * (`CLAIM_PROTECTED_FIELDS`) needs the holder's live claim. Not part of the idempotency comparison.
	 */
	readonly holder?: ClaimHolder;
	/**
	 * Who edits when no `holder` is sent (a CLI actor that never claimed): it names them in the command a fenced edit's
	 * hint gives, and a section entry they append. Not part of the idempotency comparison.
	 */
	readonly actor?: string;
	/**
	 * Where the edit was made, for the activity log (ADR 0024): `web` for a page's. Set by the service itself, never
	 * taken from a request, and not part of the idempotency comparison.
	 */
	readonly via?: string;
}

/**
 * Creates one issue in the project the scope names, with the next readable ID, a new UID, `created_at` now, and the
 * values given; the same value rules as `EditIssueInput`. A field left out is not written (status defaults to
 * the first state of the project's workflow, `todo` in the simple preset); there is nothing to clear.
 */
export interface CreateIssueInput extends SecretAllowance {
	readonly scope: Scope;
	/** A non-empty single line without control characters or surrounding spaces. */
	readonly title: string;
	/**
	 * Creates the issue as a child of this one (ADR 0017): an issue of the same project by readable ID (any case) or UID.
	 * The new ID is the parent's, `.` and one more than the highest number held under it (`SHIP-277.8`), and the file
	 * gets the parent's UID in `parent_uid`.
	 */
	readonly parent?: string;
	/** Files the new issue under a milestone of the project (ADR 0017), open or done, by its ID (`m-1`) or UID. */
	readonly milestone?: string;
	/**
	 * Puts the new issue in an epic of the project (ADR 0031), by its ID (`epic-3`, any case) or UID; null for none.
	 * Left out, a child gets its parent's `epic_uid` (call 3), and a top-level issue none.
	 */
	readonly epic?: string | null;
	/**
	 * Puts the new issue in a cycle of the project (ADR 0031), as `EditIssueInput.cycle`; left out or null, none. A
	 * child doesn't take its parent's cycle.
	 */
	readonly cycle?: string | null;
	/**
	 * Plans the new issue for a planned release of the project (ADR 0031), by its ID, UID or version; null or left out
	 * for none. A child doesn't take its parent's.
	 */
	readonly release?: string | null;
	/** A slug, as for `EditIssueInput.type` (ADR 0017). */
	readonly type?: string;
	/** A state of the project's workflow, by slug or label, any case; the workflow's first state when left out. */
	readonly status?: string;
	/** `urgent`, `high`, `medium` or `low`, any case. */
	readonly priority?: string;
	/** One person or agent, as for the title. */
	readonly assignee?: string;
	/** The agent profile the work is delegated to (ADR 0029): an ADR 0014 profile name. */
	readonly delegate?: string;
	/** Each a non-empty single line as for the title, each once; `[]` is the same as none. */
	readonly labels?: readonly string[];
	/** A positive, finite number and `points`, `hours` or `days`, any case, singular or plural. */
	readonly estimate?: { readonly value: number; readonly unit: string };
	/** A real calendar date, `YYYY-MM-DD`. */
	readonly due?: string;
	/**
	 * Documents to link (ADR 0010, SHIP-305.1), as `EditIssueInput.add_documents` links them: paths relative to the
	 * project root, each once; `[]` is the same as none. Each must be a document of the project when the issue is
	 * created (else `not_found.document`, with the reason, and no file is written); the file gets its listed spelling.
	 */
	readonly documents?: readonly string[];
	/**
	 * Whether the issue starts blocked (ADR 0012), whatever its status. The four parts below go only with `true`, by
	 * `EditIssueInput`'s rules.
	 */
	readonly blocked?: boolean;
	/** `prerequisite`, `decision`, `environment`, `external` or `conflict`, any case. */
	readonly blocked_type?: string;
	/** Why it is blocked: a single line, as for the title. */
	readonly blocked_reason?: string;
	/** Who acts next, a person or an agent. */
	readonly blocked_owner?: string;
	/** What unblocks it. */
	readonly blocked_next_action?: string;
	/**
	 * The issues it waits on, as `EditIssueInput.add_blocked_by` adds them (ADR 0013): readable IDs or UIDs of this
	 * project, or readable IDs of another registered project's; `[]` is the same as none. They count at once for the
	 * `prerequisites` gate of the state it is created in.
	 */
	readonly blocked_by?: readonly string[];
	/** The issues it is related to, as `EditIssueInput.add_related` adds them (ADR 0031); `[]` is the same as none. */
	readonly related?: readonly string[];
	/**
	 * The issue it duplicates, as `EditIssueInput.duplicate_of` (ADR 0031). Without a `status`, it is created in the
	 * workflow's first `canceled` state; a status given is kept.
	 */
	readonly duplicate_of?: string;
	/** Markdown text without NUL, at most 1 MiB in UTF-8, written after the closing `---` line with LF newlines. */
	readonly body?: string;
	/**
	 * The text before the issue's sections, by `EditIssueInput.description`'s rules: a heading that would start one of
	 * them, and a code or HTML block left open, are refused at their line. Never with `body`.
	 */
	readonly description?: string;
	/**
	 * Acceptance criteria, numbered `AC-1` up and added to the body as ADR 0012 says: each a non-empty single line, as
	 * for `CriteriaEditInput.texts`. The project's Definition of Done, if its workflow has one, is added after them.
	 */
	readonly acceptance_criteria?: readonly string[];
	/**
	 * A key that makes the write safe to send again (SHIP-36): 1 to 128 letters, digits, `.`, `_`, `:` or `-`, such
	 * as a new UUID for each intended change. A second call with the same key and the same input returns the first
	 * call's result and writes nothing; with other input it fails with `conflict.idempotency_reused`. Receipts are
	 * kept for 7 days.
	 */
	readonly idempotency_key?: string;
	/**
	 * Only show what the create would make (SHIP-300.6): every check a create makes runs against the files as they are
	 * now, and the result is the issue the file would hold, with the ID it would take now, and `dry_run` true. It reads
	 * as `issue show` does, without the project lock, and writes nothing, as an edit's dry run. An idempotency key is
	 * neither recorded nor replayed. The ID may differ when the create is made, if another issue is created first.
	 */
	readonly dry_run?: boolean;
	/**
	 * Who creates: named in the `issue.created` change event, never written to the file (ADR 0020). A signed-in browser's
	 * is always the local user the service runs as. Not part of the idempotency comparison.
	 */
	readonly actor?: string;
}

/**
 * Everything a client can ask of ShipFR. Core implements it in-process; the service client implements the same
 * interface later (SHIP-10), so the CLI does not change.
 */
export interface ShipfrApi {
	addProject(input: AddProjectInput): Promise<Outcome<AddProjectResult>>;
	relocateProject(input: RelocateProjectInput): Promise<Outcome<RelocateProjectResult>>;
	/**
	 * Removes an attached checkout from its project's registry entry (ADR 0034): commands in that folder no longer reach
	 * the project's queue. Writes nothing in either folder.
	 */
	detachCheckout(input: DetachCheckoutInput): Promise<Outcome<DetachCheckoutResult>>;
	/**
	 * Archives a project on this machine (ADR 0013): sets `archived_at` on its registry entry and writes no project
	 * file. Refused while it has a live claim or a write that never finished. Archiving an archived one changes nothing.
	 */
	archiveProject(input: ArchiveProjectInput): Promise<Outcome<ProjectArchiveResult>>;
	/** Removes `archived_at` from the project's registry entry; never refused for claims. */
	unarchiveProject(input: ArchiveProjectInput): Promise<Outcome<ProjectArchiveResult>>;
	/**
	 * Deletes the project's registry entry and nothing else (ADR 0013). Refused while it has a live claim or a write
	 * that never finished, unless its folder can't be read. `project add` in its folder brings it back.
	 */
	unregisterProject(input: ArchiveProjectInput): Promise<Outcome<ProjectUnregisterResult>>;
	/** Binds the repository holding a folder to a project (ADR 0016): the descriptor's item and this machine's half. */
	bindRepository(input: BindRepositoryInput): Promise<Outcome<BindingResult>>;
	/** Removes a repository binding, both halves or (`local`) only this machine's. */
	unbindRepository(input: UnbindRepositoryInput): Promise<Outcome<BindingResult>>;
	/**
	 * Makes a project folder in the home, with its `docs` and `decisions` mounts, and registers it (ADR 0016). Refuses
	 * a key a registered project has and a folder that exists, before writing anything.
	 */
	createProject(input: CreateProjectInput): Promise<Outcome<CreateProjectResult>>;
	/** The home, its Git state and its projects (ADR 0016). Reads only; never creates the home. */
	home(): Promise<Outcome<HomeInfo>>;
	/** Records the home in the data folder's `config.json`; nothing moves (ADR 0016). */
	setHome(input: SetHomeInput): Promise<Outcome<SetHomeResult>>;
	listProjects(): Promise<Outcome<ProjectList>>;
	showProject(scope: Scope): Promise<Outcome<ProjectDetail>>;
	workspace(): Promise<Outcome<WorkspaceInfo>>;
	listIssues(input: ListIssuesInput): Promise<Outcome<IssueList>>;
	showIssue(input: ShowIssueInput): Promise<Outcome<IssueShow>>;
	/**
	 * The context pack (ADR 0015): everything an agent needs for one issue in one bounded read, each part named by its
	 * source and revision, with what was left out. Reads only the files it names; the same inputs give the same bytes.
	 */
	issueContext(input: IssueContextInput): Promise<Outcome<IssueContext>>;
	/**
	 * The project's ready work (ADR 0013): the issues free to take, in order, a page at a time, with what was left out
	 * and why. Reads only: never a project file, never the runtime store's creation or migration.
	 */
	readyIssues(input: ReadyIssuesInput): Promise<Outcome<ReadyList>>;
	/**
	 * What the web app's Home shows of one project (SHIP-410.2): its open and blocked issues, its last changes, its next
	 * ready work and how its open issues' executions ended, in one read of the issue files. Reads only.
	 */
	projectHome(input: ProjectHomeInput): Promise<Outcome<ProjectHome>>;
	/**
	 * The next ready issue (ADR 0013): the first row of `readyIssues`, or `ready.none`. With `claim`, it is picked and
	 * claimed for the holder in one step under the project lock; the status never changes.
	 */
	nextIssue(input: NextIssueInput): Promise<Outcome<NextIssue>>;
	editIssue(input: EditIssueInput): Promise<Outcome<IssueEdit>>;
	/**
	 * One change to many issues (ADR 0031): each item its own revision-checked `editIssue` in its own project, with a
	 * result per item and a count per project, and no rollback. More than `limits.bulk_items` items is `limit.exceeded`.
	 */
	bulkEditIssues(input: BulkEditIssuesInput): Promise<Outcome<IssueBulkEdit>>;
	/**
	 * Moves an issue in its project's manual order (ADR 0018): to the top or bottom, before or after another issue, or
	 * out of the order. Writes only its `rank`, but for a rebalance.
	 */
	rankIssue(input: RankIssueInput): Promise<Outcome<IssueRank>>;
	createIssue(input: CreateIssueInput): Promise<Outcome<IssueCreate>>;
	/**
	 * Adds a comment to an issue (ADR 0021): one new file in `.shipfr/comments/`, numbered `<issue ID>-c<n>` under the
	 * project lock and never written over another, attributed to its author. The issue file doesn't change.
	 */
	addComment(input: AddCommentInput): Promise<Outcome<CommentAdd>>;
	/** An issue's comments, oldest first, paged; reads only. */
	listComments(input: ListCommentsInput): Promise<Outcome<CommentList>>;
	/**
	 * Records a Git link on an issue as told (ADR 0028): one new file in `.shipfr/git-links/`, numbered
	 * `<issue ID>-g<n>` under the project lock and never written over another, attributed to its author. The issue file
	 * doesn't change, and nothing asks Git or the network.
	 */
	addGitLink(input: AddGitLinkInput): Promise<Outcome<GitLinkAdd>>;
	/** An issue's Git links: the current ones and every record; reads only. */
	listGitLinks(input: ListGitLinksInput): Promise<Outcome<GitLinkList>>;
	/**
	 * A person approves, or asks for changes to, the plan revision they were shown (ADR 0026): one new sealed file in
	 * `.shipfr/reviews/`, numbered `<issue ID>-r<n>` under the project lock. Only from the web page or the CLI in a
	 * terminal (`review.person_required` otherwise); a plan changed since is `conflict.stale_revision`.
	 */
	reviewPlan(input: ReviewPlanInput): Promise<Outcome<ReviewAdd>>;
	/** An issue's plan, its state, every review and what changed since the last approval; reads only. */
	listReviews(input: ListReviewsInput): Promise<Outcome<ReviewList>>;
	/**
	 * Records evidence on acceptance criteria (ADR 0026): one new file in `.shipfr/evidence/`, numbered
	 * `<issue ID>-ev<n>` under the project lock, its provenance derived from the issue's live claim and execution. A
	 * criterion the issue lacks or removed is `not_found.criterion`; the issue's own worker asking for `observed` is
	 * refused. The issue file doesn't change.
	 */
	addEvidence(input: AddEvidenceInput): Promise<Outcome<EvidenceAdd>>;
	/** An issue's evidence by criterion (current, stale with why, history) and every record; reads only. */
	listEvidence(input: ListEvidenceInput): Promise<Outcome<EvidenceList>>;
	/**
	 * Asks a person, or anyone, on an issue (ADR 0029): one new file in `.shipfr/requests/`, numbered `<issue ID>-q<n>`
	 * under the project lock, naming the asker's live execution. The issue file doesn't change.
	 */
	askRequest(input: AskRequestInput): Promise<Outcome<RequestAsk>>;
	/** One request with its resolution and state; reads only. */
	showRequest(input: ShowRequestInput): Promise<Outcome<RequestShow>>;
	/** A project's requests, or one issue's, newest first, filtered by state; reads only. */
	listRequests(input: ListRequestsInput): Promise<Outcome<RequestList>>;
	/**
	 * Answers a request (ADR 0029): its resolution file, created under a fixed name, so the first answer wins and a
	 * second is `request.resolved`. A request changed since it was shown is `conflict.stale_revision`; an `answer_by:
	 * person` request needs a person's surface (`request.person_required`); the asker can't
	 * answer its own from any other (`request.own_request`).
	 */
	answerRequest(input: AnswerRequestInput): Promise<Outcome<RequestResolve>>;
	/** Withdraws a request (ADR 0029): by its asker, or by a person dismissing it; written as an answer is. */
	withdrawRequest(input: WithdrawRequestInput): Promise<Outcome<RequestResolve>>;
	/**
	 * Asks an attempt to stop (ADR 0030): one new file in `.shipfr/controls/`, `<execution ID>-c<n>`, numbered under the
	 * project lock. The execution file doesn't change; the runner acts, ShipFR never signals a process. An ended attempt
	 * is `execution.ended`, and a cancel already pending on it is `conflict.control_pending`.
	 */
	cancelExecution(input: CancelExecutionInput): Promise<Outcome<ControlCreate>>;
	/** Asks for an attempt to be started again (ADR 0030): written as a cancel is; a live attempt may be retried. */
	retryExecution(input: RetryExecutionInput): Promise<Outcome<ControlCreate>>;
	/** A project's controls, or one issue's or attempt's, newest first, filtered by state; reads only. */
	listControls(input: ListControlsInput): Promise<Outcome<ControlList>>;
	/** One control with its acknowledgement and state; reads only. */
	showControl(input: ShowControlInput): Promise<Outcome<ControlShow>>;
	/**
	 * Acknowledges a control (ADR 0030): its acknowledgement file under a fixed name, so the first one wins and a
	 * second is `control.acknowledged`, naming it.
	 */
	ackControl(input: AckControlInput): Promise<Outcome<ControlAck>>;
	/** The project's milestones (ADR 0017), each with its progress derived from its issues; reads only. */
	listMilestones(input: ListMilestonesInput): Promise<Outcome<MilestoneList>>;
	/** One milestone by ID or UID, with its issues by state; reads only. */
	showMilestone(input: ShowMilestoneInput): Promise<Outcome<MilestoneShow>>;
	/** Creates a milestone file in `.shipfr/milestones/` with the next ID. */
	createMilestone(input: CreateMilestoneInput): Promise<Outcome<MilestoneCreate>>;
	/** Changes a milestone's title, status, due date or body, checked against the revision read. */
	editMilestone(input: EditMilestoneInput): Promise<Outcome<MilestoneEdit>>;
	/** Moves a milestone in the project's order of milestones (ADR 0018); the list then gives them in that order. */
	rankMilestone(input: RankMilestoneInput): Promise<Outcome<MilestoneRank>>;
	/** The project's epics (ADR 0031), each with its progress derived from its issues; reads only. */
	listEpics(input: ListEpicsInput): Promise<Outcome<EpicList>>;
	/** One epic by ID or UID, with its issues by state; reads only. */
	showEpic(input: ShowEpicInput): Promise<Outcome<EpicShow>>;
	/** Creates an epic file in `.shipfr/epics/` with the next ID. */
	createEpic(input: CreateEpicInput): Promise<Outcome<EpicCreate>>;
	/** Changes an epic's title, status, due date or body, checked against the revision read. */
	editEpic(input: EditEpicInput): Promise<Outcome<EpicEdit>>;
	/** The project's cycles (ADR 0031), each with its phase from today and its progress; reads only. */
	listCycles(input: ListCyclesInput): Promise<Outcome<CycleList>>;
	/** One cycle by ID, UID or `current`, with its issues by state; reads only. */
	showCycle(input: ShowCycleInput): Promise<Outcome<CycleShow>>;
	/** Creates a cycle file in `.shipfr/cycles/` with the next ID; overlapping dates are refused. */
	createCycle(input: CreateCycleInput): Promise<Outcome<CycleCreate>>;
	/** Changes a cycle's title, dates or body, checked against the revision read; overlapping dates are refused. */
	editCycle(input: EditCycleInput): Promise<Outcome<CycleEdit>>;
	/** Moves a cycle's unfinished issues to another cycle, each issue its own edit, reported one by one. */
	moveUnfinished(input: MoveUnfinishedInput): Promise<Outcome<CycleMoveUnfinished>>;
	/** The project's releases (ADR 0031), each with its planned issues' progress and what it shipped; reads only. */
	listReleases(input: ListReleasesInput): Promise<Outcome<ReleaseList>>;
	/** One release by ID, UID or version, with its planned issues and its frozen `shipped` list; reads only. */
	showRelease(input: ShowReleaseInput): Promise<Outcome<ReleaseShow>>;
	/** Creates a planned release file in `.shipfr/releases/` with the next ID. */
	createRelease(input: CreateReleaseInput): Promise<Outcome<ReleaseCreate>>;
	/**
	 * Changes a release's values, checked against the revision read; `status` ships a planned release or rolls back a
	 * released one, each in one write of the release file.
	 */
	editRelease(input: EditReleaseInput): Promise<Outcome<ReleaseEdit>>;
	/** A release's notes and what regenerating them from what it shipped would write, with the diff; reads only. */
	releaseNotes(input: ReleaseNotesInput): Promise<Outcome<ReleaseNotes>>;
	/** The project's changelog from its released and rolled-back releases, newest first; reads only. */
	releaseChangelog(input: ReleaseChangelogInput): Promise<Outcome<ReleaseChangelog>>;
	/** The project's saved views (ADR 0031): queries, never issues; reads only. */
	listViews(input: ListViewsInput): Promise<Outcome<ViewList>>;
	/** One saved view by ID or UID; reads only. */
	showView(input: ShowViewInput): Promise<Outcome<ViewShow>>;
	/** Saves a view: a new file in `.shipfr/views/` with the next ID. */
	saveView(input: SaveViewInput): Promise<Outcome<ViewSave>>;
	/** Changes a view's name, query, sort, direction, layout or body, checked against the revision read. */
	editView(input: EditViewInput): Promise<Outcome<ViewEdit>>;
	/** Removes a view's file, and only it, checked against the revision read when given. */
	removeView(input: RemoveViewInput): Promise<Outcome<ViewRemove>>;
	/** Claims an issue for the holder, or renews the holder's own live claim (SHIP-37). */
	claimIssue(input: ClaimIssueInput): Promise<Outcome<IssueClaim>>;
	/** Renews the holder's live claim; an expired one is `conflict.claim_lost` (SHIP-38). */
	renewClaim(input: RenewClaimInput): Promise<Outcome<IssueClaim>>;
	/** Ends the holder's own claim; nothing to do when no one holds the issue. */
	releaseClaim(input: ReleaseClaimInput): Promise<Outcome<IssueClaim>>;
	/** Ends anyone's live claim on the issue: a person taking it back. */
	revokeClaim(input: RevokeClaimInput): Promise<Outcome<IssueClaim>>;
	/** Ends every claim in a project by moving it to the next claim epoch (SHIP-40). */
	resetClaims(input: ResetClaimsInput): Promise<Outcome<ClaimsReset>>;
	/**
	 * The live claims across the registered projects, or one project's with `scope` (ADR 0031): one read of the runtime
	 * store, never an issue file. A store that can't be read gives none, with the warning `claims.unavailable`.
	 */
	listLiveClaims(input: ListLiveClaimsInput): Promise<Outcome<LiveClaimList>>;
	/** The documents of the project's mounts (ADR 0010); reads only, never writes (SHIP-45). */
	listDocs(input: ListDocsInput): Promise<Outcome<DocList>>;
	/**
	 * One document by its path relative to the project root, or by its record ID (ADR 0017); any refused path is
	 * `not_found.document`.
	 */
	showDoc(input: ShowDocInput): Promise<Outcome<DocShow>>;
	/**
	 * Every link to a document in the project's document and issue bodies, checked against its documents now: resolved,
	 * unresolved (with why) or ambiguous (with the candidates), by file and line (ADR 0027). Reads only.
	 */
	listDocLinks(input: ListDocLinksInput): Promise<Outcome<DocLinks>>;
	/**
	 * An image a document or an issue body shows (SHIP-305.3): its address resolved and bounded by ADR 0010's rules,
	 * its type and pixel size read from its bytes; any refusal is `not_found.image`. Reads only.
	 */
	showImage(input: ShowImageInput): Promise<Outcome<ImageShow>>;
	/** Creates a document inside a writable mount, or numbers a new record of a series (ADR 0017). */
	createDoc(input: CreateDocInput): Promise<Outcome<DocWriteResult>>;
	/** Replaces a document's body or sets its record keys, guarded by the revision read (ADR 0017). */
	updateDoc(input: UpdateDocInput): Promise<Outcome<DocWriteResult>>;
	/**
	 * Appends text at the end of a named heading's section, guarded by the revision read (ADR 0027). An ambiguous heading
	 * is `invalid_input` with reason `ambiguous_heading` and the candidates; none is `not_found.heading`.
	 */
	appendDoc(input: AppendDocInput): Promise<Outcome<DocAppendResult>>;
	/**
	 * Renames a document with a plan of the link updates (ADR 0027): a dry run plans only; applying re-plans under the
	 * project lock and refuses the whole rename when any file changed since the plan given.
	 */
	renameDoc(input: RenameDocInput): Promise<Outcome<DocRenameResult>>;
	/** Adds a mount to the descriptor's `documentation` list (SHIP-28). */
	mountDocs(input: MountDocsInput): Promise<Outcome<DocMountResult>>;
	/** Removes a mount from the descriptor's `documentation` list. */
	unmountDocs(input: UnmountDocsInput): Promise<Outcome<DocMountResult>>;
	/**
	 * Finds issues and documents by their text, ID or path (SHIP-31, SHIP-32). Writes only the derived index,
	 * `index.sqlite`, which it first brings up to date with the files; never a project file or the runtime store.
	 */
	search(input: SearchInput): Promise<Outcome<SearchResult>>;
	/** How current the index is for each project; reads only, never writes (SHIP-45). */
	indexStatus(input: IndexStatusInput): Promise<Outcome<IndexStatus>>;
	/** Empties the index (or one project's part) and builds it again from the files (SHIP-69). */
	rebuildIndex(input: RebuildIndexInput): Promise<Outcome<IndexRebuild>>;
	/** The project's workflow (ADR 0012): its states, categories, transitions and gates; reads only. */
	showWorkflow(input: ShowWorkflowInput): Promise<Outcome<WorkflowView>>;
	/** Chooses the project's workflow, writing the descriptor's `workflow` value (SHIP-79 to SHIP-81). */
	useWorkflow(input: UseWorkflowInput): Promise<Outcome<WorkflowUse>>;
	/** Checks a workflow: `workflow.invalid`, with its diagnostics, when issue writes would be refused under it. */
	validateWorkflow(input: ValidateWorkflowInput): Promise<Outcome<WorkflowView>>;
	/** The user's agent profiles (ADR 0014), from `agents.json` in the data folder; reads only, never creates it. */
	listAgents(): Promise<Outcome<AgentList>>;
	/** Adds a profile; a name in use is `conflict.agent_exists`. */
	addAgent(input: AddAgentInput): Promise<Outcome<AgentChange>>;
	/** One profile; an unknown name is `not_found.agent`, with the known names in `details.agents`. */
	showAgent(input: ShowAgentInput): Promise<Outcome<AgentProfile>>;
	/** Removes a profile and changes nothing else; an unknown name is `not_found.agent`. */
	removeAgent(input: RemoveAgentInput): Promise<Outcome<AgentChange>>;
	/**
	 * Starts work on an issue (ADR 0014): claims it, or renews the caller's live claim, and opens an execution under the
	 * claim, one file in `.shipfr/executions/`. The caller's live execution is returned as it is.
	 */
	startExecution(input: StartExecutionInput): Promise<Outcome<ExecutionStart>>;
	/** A project's executions, newest first, with their state now; reads only. */
	listExecutions(input: ListExecutionsInput): Promise<Outcome<ExecutionList>>;
	/** One execution, its last handoff and its entries, newest first; reads only. */
	showExecution(input: ShowExecutionInput): Promise<Outcome<ExecutionShow>>;
	/**
	 * Attributed changes, newest first (ADR 0024): one project's, or with `all` every registered project's, from the
	 * activity log in the data folder. Reads only; never creates the log.
	 */
	listActivity(input: ListActivityInput): Promise<Outcome<ActivityList>>;
	/**
	 * Resumes an execution by its handle (its ID or UID) after a restart (ADR 0014): the caller takes its live claim at
	 * the next generation, under the execution's own profile (or, without one, its actor), and its file gets a
	 * `Resumed` entry. The caller's own live execution is returned as it is.
	 */
	resumeExecution(input: ResumeExecutionInput): Promise<Outcome<ExecutionResume>>;
	/**
	 * Appends a progress report to the caller's live execution (ADR 0014), under its live claim, whose lease it renews;
	 * opens an execution first when none is live under the claim.
	 */
	postProgress(input: PostProgressInput): Promise<Outcome<ExecutionPost>>;
	/** Appends a handoff to the caller's live execution, as `postProgress` does: what the next session needs. */
	postHandoff(input: PostHandoffInput): Promise<Outcome<ExecutionPost>>;
	/**
	 * Submits an issue for review under the caller's live claim (ADR 0014): moves it to a `review` state by the
	 * workflow's rule, records the summary and source revision on the execution, ends it as `submitted`, and releases
	 * the claim unless `keep_claim`. A refusal lists every reason and writes nothing.
	 */
	submitIssue(input: SubmitIssueInput): Promise<Outcome<IssueSubmit>>;
	/**
	 * The Backlog.md import (ADR 0017), by `mode`. `dry_run` reads a Backlog.md folder and the project, and reports every
	 * file the import would write and everything that doesn't map; a refused or invalid record is
	 * `import.records_invalid`, with the whole report in `details.report`. `apply` writes that plan into an empty project
	 * under its lock, journaled, all or nothing, once (`conflict.project_not_empty`, `conflict.already_imported`,
	 * `conflict.source_changed`, `conflict.import_diverged`). `verify` maps every imported record back and compares it
	 * with the source; any difference is `import.differences`, with the check in `details.report`. Only `apply` writes,
	 * and never the source.
	 */
	importBacklog(input: ImportBacklogInput): Promise<Outcome<BacklogImportResult>>;
	/**
	 * `shipfr import check` (ADR 0019): reads an import bundle and checks every line against `IMPORT_BUNDLE_SCHEMA` and
	 * the rules one line can't say, writing nothing. A bundle with any error is `import.bundle_invalid`, with the check in
	 * `details.report`; one that can't be read is `import.source_invalid`. Needs no project.
	 */
	checkImportBundle(input: CheckImportBundleInput): Promise<Outcome<BundleCheck>>;
	/**
	 * `shipfr import bundle <bundle>` (ADR 0019, SHIP-293.5): a bundle into a project through its config file
	 * `.shipfr/imports/<name>.md`. `init` writes the config file pre-filled, never over one; `dry_run` reports the plan
	 * and writes nothing, refusing while the config leaves a value undecided (`import.config_incomplete`); `apply` writes
	 * the plan once, all or nothing, only while the bundle and the config file have the revisions given; `verify`
	 * compares the project with the plan (`import.differences`).
	 */
	importBundle(input: ImportBundleInput): Promise<Outcome<BundleImportResult>>;
	/**
	 * `shipfr export bundle` (SHIP-315.1): the project as an import bundle (ADR 0019) that passes `import check`, with
	 * what the format can't hold listed in `not_held`. Reads only, and the same project gives the same bytes.
	 */
	exportBundle(input: ExportBundleInput): Promise<Outcome<BundleExport>>;
	/**
	 * `shipfr backup create` (ADR 0032, SHIP-345.3): the project and its runtime state in one zip, written only into
	 * the data folder's `backups/` (0700, the file 0600), never over a file. A file changed while backing up is
	 * `export.changed`, and nothing is left. `dry_run` lists what it would hold and every link leaving it, and writes
	 * nothing. The answer never carries the review key, only its fingerprint.
	 */
	createBackup(input: CreateBackupInput): Promise<Outcome<BackupCreated>>;
	/** `shipfr backup list` (ADR 0032): the data folder's backups, newest first, each read from its `backup.json`. */
	listBackups(): Promise<Outcome<BackupList>>;
	/**
	 * `shipfr backup restore` (ADR 0032, SHIP-345.4): reads the backup the caller names (relative to `scope.cwd`) and
	 * restores it only into a new folder in the home, registers it, imports its runtime rows and moves its claim epoch
	 * on, so no old claim is live. Never trusts the backup's review key: only a person at the CLI's terminal does.
	 * `dry_run` checks the backup and says what it would do, and writes nothing.
	 */
	restoreBackup(input: RestoreBackupInput): Promise<Outcome<BackupRestored>>;
	/**
	 * `shipfr project upgrade` (ADR 0032, SHIP-345.6): moves the project's files to the newest format this ShipFR knows.
	 * `dry_run` reads each file's `schema_version` and answers the files each step changes, with a line diff, the files
	 * it leaves (newer, invalid) and `plan_revision`, and writes nothing. `apply`, under the project lock, plans again
	 * (`upgrade.stale_plan` when the plan changed), takes a snapshot (a backup without the key in `backups/`), then
	 * replaces each file by a journaled write expecting the dry run's revision, record files first and the descriptor
	 * last; a file changed meanwhile stops it (`conflict.stale_revision`), with the files already done kept. Never runs
	 * from a read.
	 */
	upgradeProject(input: UpgradeProjectInput): Promise<Outcome<ProjectUpgrade>>;
	/**
	 * `shipfr import csv|json <file>` (ADR 0019 section 3, SHIP-293.4): a CSV or JSON file into a project through its
	 * config file's `columns` or `paths`, with `importBundle`'s modes, revisions and answers.
	 */
	importFile(input: ImportFileInput): Promise<Outcome<BundleImportResult>>;
	/**
	 * The settings in `config.json` (ADR 0033): each limit and retention setting with its value, default and bounds.
	 * Reads only.
	 */
	showSettings(): Promise<Outcome<SettingsShow>>;
	/**
	 * Sets one setting, or unsets it (`value` null), under the registry lock with every other key kept (ADR 0033). A
	 * value out of bounds is `invalid_input` and writes nothing.
	 */
	setSettings(input: SettingsSetInput): Promise<Outcome<SettingsSet>>;
	/**
	 * `shipfr diagnostics` (ADR 0033, SHIP-346.6): this machine's ShipFR, settings, data folder, service, projects (by
	 * key and UID, counts and diagnostic codes only) and the service log's last lines, with every secret masked and no
	 * content or absolute path. Reads only; the CLI writes the file. Token only, never a browser route; no MCP tool.
	 */
	collectDiagnostics(): Promise<Outcome<DiagnosticsBundle>>;
	/**
	 * `shipfr doctor` (ADR 0034, SHIP-357.5): the install, the data folder, the service, each project, its links and the
	 * index, each check with its status, code and fix. Reads only: it writes no file, starts no service, rebuilds no
	 * index and settles no journal. Failed checks are in the report, `ok: true`; only the CLI turns one into
	 * `doctor.problems_found`. A token route, a browser route from loopback only, and MCP's `health_check`.
	 */
	checkHealth(input: CheckHealthInput): Promise<Outcome<HealthReport>>;
	/**
	 * `shipfr prune` (ADR 0033, SHIP-346.8): evidence files and finished executions the rules name, older than the age
	 * asked or set. `dry_run` lists each with its ID, issue, age and digest, and writes nothing. Otherwise, under the
	 * project lock, it removes each file of `expected` the rules still name, journaled, only if its bytes still have the
	 * listed digest (else `changed`, and the rest go on), and records one activity entry per file. Token only: no MCP
	 * tool and no browser route.
	 */
	pruneProject(input: PruneProjectInput): Promise<Outcome<ProjectPrune>>;
}
