import {
	ACTIVITY_KINDS,
	ACTIVITY_LIST_DEFAULT,
	ACTIVITY_LIST_MAX,
	type AckControlInput,
	type ActivityKind,
	type AddEvidenceInput,
	type AddGitLinkInput,
	type AnswerRequestInput,
	type AppendDocInput,
	type AskRequestInput,
	BULK_MAX_ITEMS,
	type BulkEditIssuesInput,
	type CancelExecutionInput,
	COMMENT_BODY_MAX,
	COMMENTS_LIMIT_DEFAULT,
	COMMENTS_LIMIT_MAX,
	CONTROL_BODY_MAX,
	CONTROL_OUTCOMES,
	CONTROL_RUNNER_MAX,
	CONTROL_STATES,
	type ControlOutcome,
	type ControlState,
	type CreateCycleInput,
	type CreateDocInput,
	type CreateEpicInput,
	type CreateIssueInput,
	type CreateMilestoneInput,
	type CreateReleaseInput,
	type CriteriaAction,
	type CriteriaSection,
	DISPATCH_KEY,
	DISPATCH_KEY_MAX,
	type EditCycleInput,
	type EditEpicInput,
	type EditIssueInput,
	type EditMilestoneInput,
	type EditReleaseInput,
	EVIDENCE_BODY_MAX,
	EVIDENCE_CRITERIA_MAX,
	EVIDENCE_SOURCE_MAX,
	EXECUTION_CONTROLS,
	EXECUTION_ENTRIES_DEFAULT,
	EXECUTION_ENTRIES_MAX,
	EXECUTION_FACT_MAX,
	EXECUTION_ISOLATIONS,
	EXECUTION_ITEM_MAX,
	EXECUTION_ITEMS_MAX,
	EXECUTION_LIST_DEFAULT,
	EXECUTION_LIST_MAX,
	EXECUTION_RUNNER_INSTANCE_MAX,
	EXECUTION_WORKSPACE_PATHS_MAX,
	type ExecutionControl,
	type ExecutionIsolation,
	type ExecutionRunnerInput,
	type ExecutionWorkspaceInput,
	GIT_LINK_NOTE_MAX,
	GIT_LINK_PATHS_MAX,
	ISSUE_SORT_KEYS,
	LIST_PAGE_DEFAULT,
	LIST_PAGE_MAX,
	type ListControlsInput,
	type ListDocsInput,
	type ListIssuesInput,
	type ListRequestsInput,
	type MountDocsInput,
	type PostHandoffInput,
	type PostProgressInput,
	type RankPlace,
	READY_PAGE_DEFAULT,
	READY_PAGE_MAX,
	REQUEST_BODY_MAX,
	REQUEST_OPTION_DESCRIPTION_MAX,
	REQUEST_OPTION_KEY_MAX,
	REQUEST_OPTION_LABEL_MAX,
	REQUEST_OPTIONS_MAX,
	REQUEST_OPTIONS_MIN,
	REQUEST_TITLE_MAX,
	REQUEST_TO_MAX,
	REQUEST_WAIT_SECONDS_MAX,
	type ReadyIssuesInput,
	type RenameDocInput,
	SEARCH_LIMIT_DEFAULT,
	SEARCH_LIMIT_MAX,
	SEARCH_QUERY_MAX,
	type SearchKind,
	type SecretAllowance,
	type SectionMode,
	type SubmitIssueInput,
	type UnmountDocsInput,
	type UpdateDocInput,
	type WithdrawRequestInput,
} from "@shipfr/contracts";
import { z } from "zod";

/** A and B are assignable both ways. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type Keys<T> = T extends readonly unknown[] ? never : T extends object ? keyof T : never;

/** A and B are the same type, with the same keys at every level, so an optional field can't be missed either. */
type Exact<A, B> =
	Same<A, B> extends true
		? Same<Keys<A>, Keys<B>> extends true
			? A extends readonly unknown[]
				? true
				: A extends object
					? {
							[K in keyof A & keyof B]-?: Exact<NonNullable<A[K]>, NonNullable<B[K]>>;
						}[keyof A & keyof B] extends true
						? true
						: false
					: true
			: false
		: false;

/**
 * Returns the schema unchanged, and fails to compile unless its output is exactly `T`: a field added to a contracts
 * input and missed here fails `tsc` (the same check as `@shipfr/service`'s request schemas).
 */
function exact<T>() {
	return <S extends z.ZodType>(
		schema: S,
		..._check: Exact<z.output<S>, T> extends true ? [] : [never]
	): S => schema;
}

/**
 * What every tool that writes text to a project file takes (ADR 0033): a secret the write would add is refused with
 * `content.secret` unless the call says `allow_secret`.
 */
const allowSecret = z
	.boolean()
	.describe(
		"true: write it even though it holds what looks like a secret (an API key, a token, a private key). Only when a person said the secret belongs there; otherwise remove it.",
	)
	.exactOptional();

/** The project a tool works on: what `--project` takes. Every tool has it. */
interface Project {
	readonly project?: string;
}

/** Paging for the list tools. */
interface Paging {
	readonly limit?: number;
	readonly cursor?: string;
}

export type ProjectListArgs = Paging;
export type ProjectShowArgs = Project;
export type ServerInfoArgs = Project;
export type BackupCreateArgs = Project & {
	readonly review_key?: boolean;
	readonly dry_run?: boolean;
};
export type BackupListArgs = Record<string, never>;
export type SettingsShowArgs = Record<string, never>;
export type HealthCheckArgs = Project & { readonly links?: boolean };
export type BackupRestoreArgs = {
	readonly backup: string;
	readonly folder?: string;
	readonly mode: "dry_run" | "apply" | "verify";
};
export type ProjectUpgradeArgs = Project & {
	readonly mode: "dry_run" | "apply";
	readonly plan_revision?: string;
};
export type WorkflowShowArgs = Project;
export type IssueListArgs = Project & Omit<ListIssuesInput, "scope"> & Paging;
export type IssueReadyArgs = Project & Omit<ReadyIssuesInput, "scope">;
export type IssueShowArgs = Project & { readonly ref: string };
export type IssueContextArgs = Project & {
	readonly ref: string;
	readonly budget_bytes?: number;
	readonly format?: "markdown" | "json";
};
export type DocListArgs = Project & Omit<ListDocsInput, "scope"> & Paging;
export type DocShowArgs = Project & { readonly path: string };
export type DocLinksArgs = Project & {
	readonly problems?: boolean;
	readonly limit?: number;
	readonly cursor?: string;
};
export type DocCreateArgs = Project & Omit<CreateDocInput, "scope" | "actor">;
// A whole source (SHIP-305.5) is the browser's: the tool replaces a body or sets keys. The actor is the session's.
export type DocUpdateArgs = Project & Omit<UpdateDocInput, "scope" | "source" | "actor">;
export type DocAppendArgs = Project & Omit<AppendDocInput, "scope" | "actor">;
export type DocRenameArgs = Project & Omit<RenameDocInput, "scope" | "actor" | "dry_run">;
export type DocMountArgs = Project & Omit<MountDocsInput, "scope" | "actor">;
export type DocUnmountArgs = Project & Omit<UnmountDocsInput, "scope" | "actor">;
export type SearchArgs = Project & {
	readonly query?: string;
	readonly kind?: readonly SearchKind[];
	readonly type?: string;
	readonly status?: string;
	readonly label?: readonly string[];
	readonly assignee?: string;
	readonly claimed_by?: string;
	readonly all?: boolean;
	readonly archived?: boolean;
	readonly limit?: number;
	readonly cursor?: string;
};
/** A dry run is the CLI's for now (SHIP-300.6), and the description alone the web page's: a body holds it. */
export type IssueCreateArgs = Project &
	Omit<CreateIssueInput, "scope" | "actor" | "dry_run" | "description">;
export type IssueCommentArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly body: string;
		readonly idempotency_key?: string;
	};
export type IssueCommentsArgs = Project & {
	readonly ref: string;
	readonly limit?: number;
	readonly cursor?: string;
};
/** Requests to people (ADR 0029): the author is always the session's, never an argument. */
export type IssueAskArgs = Project & Omit<AskRequestInput, "scope" | "author">;
export type RequestShowArgs = Project & { readonly id: string; readonly wait_seconds?: number };
export type RequestListArgs = Project & Omit<ListRequestsInput, "scope">;
export type RequestAnswerArgs = Project & Omit<AnswerRequestInput, "scope" | "author">;
export type RequestWithdrawArgs = Project & Omit<WithdrawRequestInput, "scope" | "author">;
/** Controls (ADR 0030): the author is always the session's, never an argument. */
export type ExecutionCancelArgs = Project & Omit<CancelExecutionInput, "scope" | "author">;
export type ExecutionRetryArgs = ExecutionCancelArgs;
export type ControlListArgs = Project & Omit<ListControlsInput, "scope">;
export type ControlAckArgs = Project & Omit<AckControlInput, "scope" | "author">;
/** The author is always the session's, never an argument (ADR 0028). */
export type IssueLinkArgs = Project & Omit<AddGitLinkInput, "scope" | "author">;
export type IssueLinksArgs = Project & { readonly ref: string };
export type IssueEvidenceArgs = Project & Omit<AddEvidenceInput, "scope" | "author">;
export type MilestoneListArgs = Project & Paging;
export type MilestoneShowArgs = Project & { readonly ref: string };
export type MilestoneCreateArgs = Project & Omit<CreateMilestoneInput, "scope" | "actor">;
/** Moves a milestone in its project's order of milestones (ADR 0018), as an issue is moved. */
export type MilestoneRankArgs = IssueRankArgs;
/** As `EditMilestoneInput`, but the revision the agent read is required, as for issue_edit. */
export type MilestoneEditArgs = Project &
	Omit<EditMilestoneInput, "scope" | "expected_revision" | "actor"> & {
		readonly expected_revision: string;
	};
export type EpicListArgs = Project & Paging;
export type ViewListArgs = Project & Paging;
export type EpicShowArgs = Project & { readonly ref: string };
export type EpicCreateArgs = Project & Omit<CreateEpicInput, "scope" | "actor">;
/** As `EditEpicInput`, but the revision the agent read is required, as for issue_edit. */
export type EpicEditArgs = Project &
	Omit<EditEpicInput, "scope" | "expected_revision" | "actor"> & {
		readonly expected_revision: string;
	};
export type CycleListArgs = Project & Paging;
export type CycleShowArgs = Project & { readonly ref: string };
export type CycleCreateArgs = Project & Omit<CreateCycleInput, "scope" | "actor">;
/** As `EditCycleInput`, but the revision the agent read is required, as for issue_edit. */
export type CycleEditArgs = Project &
	Omit<EditCycleInput, "scope" | "expected_revision" | "actor"> & {
		readonly expected_revision: string;
	};
export type ReleaseListArgs = Project &
	Paging & {
		/** `releases` (the default) pages the releases; `changelog` answers the project's changelog instead (ADR 0031). */
		readonly format?: "releases" | "changelog";
	};
export type ReleaseShowArgs = Project & { readonly ref: string };
export type ReleaseCreateArgs = Project & Omit<CreateReleaseInput, "scope" | "actor">;
/** As `EditReleaseInput`, but the revision the agent read is required, as for issue_edit. */
export type ReleaseEditArgs = Project &
	Omit<EditReleaseInput, "scope" | "expected_revision" | "actor"> & {
		readonly expected_revision: string;
	};
/** The holder and actor come from the server's session, never from the agent. */
export type IssueClaimArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly lease_minutes?: number;
		readonly start?: boolean;
		readonly runner?: ExecutionRunnerInput;
		readonly workspace?: ExecutionWorkspaceInput;
		readonly folder?: string;
		readonly dispatch_key?: string;
		readonly retry_of?: string;
	};
export type IssueRenewArgs = Project & { readonly ref: string; readonly lease_minutes?: number };
export type ExecutionListArgs = Project & {
	readonly issue?: string;
	readonly agent?: string;
	readonly live?: boolean;
	readonly limit?: number;
	readonly cursor?: string;
};
export type ActivityListArgs = Project & {
	readonly all?: boolean;
	readonly actor?: string;
	readonly kind?: readonly ActivityKind[];
	readonly limit?: number;
	readonly cursor?: string;
};
export type ExecutionShowArgs = Project & {
	readonly ref: string;
	readonly limit?: number;
	readonly cursor?: string;
};
/** A progress report from Markdown fields: the holder is the session's, and `body` is the CLI's. */
export type ExecutionProgressArgs = Project &
	Omit<PostProgressInput, "scope" | "holder" | "body" | "summary"> & { readonly summary: string };
/** A handoff from its parts: the holder is the session's, and `body` is the CLI's. */
export type ExecutionHandoffArgs = Project &
	Omit<PostHandoffInput, "scope" | "holder" | "body" | "done" | "remaining" | "next_step"> & {
		readonly done: string;
		readonly remaining: string;
		readonly next_step: string;
	};
/** Submits for review: the holder is the session's, `body` is the CLI's, and the revision the agent read is required. */
export type IssueSubmitArgs = Project &
	Omit<SubmitIssueInput, "scope" | "holder" | "body" | "summary" | "expected_revision"> & {
		readonly summary: string;
		readonly expected_revision: string;
	};
export type IssueReleaseArgs = Project & { readonly ref: string; readonly control?: string };
/** Resumes an execution by its handle; the holder is this session's, never an argument. */
export type ExecutionResumeArgs = Project & SecretAllowance & { readonly ref: string };
/** Takes the next ready issue; with claim, for this session (the holder is the session's, never an argument). */
export type IssueNextArgs = Project & {
	readonly claim?: boolean;
	readonly lease_minutes?: number;
	readonly start?: boolean;
	readonly runner?: ExecutionRunnerInput;
	readonly workspace?: ExecutionWorkspaceInput;
	readonly folder?: string;
	readonly dispatch_key?: string;
	readonly retry_of?: string;
	readonly idempotency_key?: string;
};
/** The keys `issue_block` and `issue_unblock` set: `issue_edit` leaves them to those tools. */
type BlockedKeys =
	| "blocked"
	| "blocked_type"
	| "blocked_reason"
	| "blocked_owner"
	| "blocked_next_action";
/** The keys `issue_dep_add` and `issue_dep_remove` set: `issue_edit` leaves them to those tools. */
type DependencyKeys = "add_blocked_by" | "remove_blocked_by";
/**
 * `issue_criteria` changes criteria items and `issue_section` a body section: `issue_edit` leaves them to those, and a
 * box by line and the description alone to the web page.
 */
type CriteriaKeys = "criteria" | "task_item" | "section" | "description";
/**
 * `issue_move` checks a move and gives a reopen's reason; nothing over MCP overrides one (ADR 0012). A dry run is the
 * CLI's for now (SHIP-300.6).
 */
type MoveKeys = "check" | "override" | "dry_run" | "reopen";
/** As `EditIssueInput`, but the revision the agent read is required; the holder is the session's, never an argument. */
export type IssueEditArgs = Project &
	Omit<
		EditIssueInput,
		| "scope"
		| "expected_revision"
		| "holder"
		| "actor"
		| "via"
		| BlockedKeys
		| DependencyKeys
		| CriteriaKeys
		| MoveKeys
	> & {
		readonly expected_revision: string;
	};
/** Moves an issue along its workflow, or only checks the move (ADR 0012); there is no override over MCP. */
/** ADR 0031's bulk edit: the session's holder goes with it, and the service names the actor. */
export type IssueBulkEditArgs = Project &
	Omit<BulkEditIssuesInput, "scope" | "holder" | "actor" | "reopen">;
export type IssueMoveArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly to: string;
		readonly check?: boolean;
		/** Why a move out of Done reopens the issue (ADR 0026): one line, recorded in its `reopened` review. */
		readonly reopen_reason?: string;
		readonly expected_revision: string;
		readonly idempotency_key?: string;
	};
/** Moves an issue in its project's manual order (ADR 0018). */
export type IssueRankArgs = Project & {
	readonly ref: string;
	readonly to: RankPlace;
	readonly anchor?: string;
	readonly expected_revision?: string;
	readonly idempotency_key?: string;
};
/** Blocks an issue (ADR 0012): a type, a note and the next action are required, the owner optional. */
export type IssueBlockArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly expected_revision: string;
		readonly type: string;
		readonly reason: string;
		readonly next_action: string;
		readonly owner?: string;
		readonly idempotency_key?: string;
	};
/** Adds issues to, or removes them from, what an issue waits on (ADR 0001). */
export type IssueDepArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly on: readonly string[];
		readonly expected_revision: string;
		readonly idempotency_key?: string;
	};
/** One criteria command (ADR 0012): add items by text, or check, uncheck or remove items by ID. */
export type IssueCriteriaArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly section: CriteriaSection;
		readonly action: CriteriaAction;
		readonly ids?: readonly string[];
		readonly texts?: readonly string[];
		readonly expected_revision: string;
		readonly idempotency_key?: string;
	};
/** Appends to or sets one body section (ADR 0017); the entry names this session's agent profile, else its actor. */
export type IssueSectionArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly section: string;
		readonly mode: SectionMode;
		readonly text: string;
		readonly expected_revision?: string;
		readonly idempotency_key?: string;
	};
export type IssueUnblockArgs = Project &
	SecretAllowance & {
		readonly ref: string;
		readonly expected_revision: string;
		readonly idempotency_key?: string;
	};

// Only shapes are checked here; core checks every value, exactly as for the CLI.
const text = z.string();
const list = z.array(text).readonly();
const project = text
	.describe(
		"The project: its key (ATL), UID or folder path. Default: the project the server's working folder is in.",
	)
	.exactOptional();
const ref = text.describe("The issue: its readable ID (ATL-42, any case) or its UID.");
const limit = z
	.number()
	.int()
	.min(1)
	.max(LIST_PAGE_MAX)
	.describe(`How many rows to return, 1 to ${LIST_PAGE_MAX}; default ${LIST_PAGE_DEFAULT}.`)
	.exactOptional();
const cursor = text
	.describe(
		"`next_cursor` from the previous page of the same list; leave it out for the first page.",
	)
	.exactOptional();
const status = text.describe(
	"A state of the project's workflow, by slug or label, any case (workflow_show lists them; without a workflow: todo, in_progress, review, done, canceled).",
);
const priority = text.describe("urgent, high, medium or low, any case.");
const labels = list.describe("Label names, each once: non-empty single lines.");
const due = text.describe("A calendar date, YYYY-MM-DD.");
const title = text.describe(
	"A non-empty single line without control characters or surrounding spaces.",
);
const assignee = text.describe("One person or agent, as a single line.");
const delegate = text.describe(
	"The agent profile to hand the issue's work to (agent_list): a lowercase letter, then up to 31 lowercase letters, digits and - (32 in all); the assignee stays the person accountable.",
);
const body = text.describe("The Markdown after the frontmatter, at most 1 MiB.");
const idempotencyKey = text
	.describe(
		"Optional. A new value for each intended change, such as a UUID (1 to 128 letters, digits, . _ : -). If the answer is lost, send the same call with the same key: it is applied at most once, and a repeat returns the first result with the warning idempotency.replayed. The same key with other values fails with conflict.idempotency_reused.",
	)
	.exactOptional();
const issueType = text.describe(
	"A free type slug (1 to 32 characters: a letter, then letters, digits and hyphens), such as feature or bug; written in lowercase.",
);
/** One reference or a list of them, each entry possibly comma-separated (ADR 0031's issue query). */
const refs = z.union([text, list]);
const milestoneRef = text.describe("A milestone: its ID (m-1, any case) or its UID.");
const epicRef = text.describe("An epic: its ID (epic-1, any case) or its UID.");
const cycleRef = text.describe(
	"A cycle: its ID (cycle-1, any case) or UID, or current or next by today's local date.",
);
const releaseRef = text.describe(
	"A release: its ID (release-1, any case), its UID or its version.",
);
const estimate = z
	.strictObject({
		value: z.number().describe("A positive number."),
		unit: text.describe("points, hours or days, singular or plural."),
	})
	.readonly()
	.describe("How much work it is, such as { value: 3, unit: points }.");

export const projectListSchema = exact<ProjectListArgs>()(z.strictObject({ limit, cursor }));

export const projectShowSchema = exact<ProjectShowArgs>()(z.strictObject({ project }));

export const serverInfoSchema = exact<ServerInfoArgs>()(z.strictObject({ project }));

export const backupCreateSchema = exact<BackupCreateArgs>()(
	z.strictObject({
		project,
		review_key: z
			.boolean()
			.describe(
				"Put the review key that seals approvals in the backup. Default true; false leaves it out, and a restored project's approvals then show as unverified.",
			)
			.exactOptional(),
		dry_run: z
			.boolean()
			.describe(
				"List what the backup would hold, what it leaves out, the key's fingerprint and every link leaving it, and write nothing.",
			)
			.exactOptional(),
	}),
);

export const backupListSchema = exact<BackupListArgs>()(z.strictObject({}));

export const projectUpgradeSchema = exact<ProjectUpgradeArgs>()(
	z.strictObject({
		project,
		mode: z
			.enum(["dry_run", "apply"])
			.describe(
				"dry_run reads each file's schema_version and says what an upgrade would change, with a diff of each file and a plan_revision, writing nothing; apply writes that plan.",
			),
		plan_revision: z
			.string()
			.min(1)
			.describe(
				"With apply, required: the plan_revision the dry run gave. A plan that changed since is upgrade.stale_plan.",
			)
			.exactOptional(),
	}),
);
export const settingsShowSchema = exact<SettingsShowArgs>()(z.strictObject({}));
export const healthCheckSchema = exact<HealthCheckArgs>()(
	z.strictObject({
		project: text
			.describe(
				"The project to check: its key (ATL), UID or folder path. Default: the project the server's working folder is in, else every registered project.",
			)
			.exactOptional(),
		links: z
			.boolean()
			.describe(
				"Also audit every record link (blocked_by, parent, milestone, comment's issue, ...), which reads every file of the project. Default false.",
			)
			.exactOptional(),
	}),
);

export const backupRestoreSchema = exact<BackupRestoreArgs>()(
	z.strictObject({
		backup: z
			.string()
			.min(1)
			.describe(
				"The backup file to restore, relative to the server's folder or absolute, such as one backup_list names. Read only.",
			),
		folder: z
			.string()
			.min(1)
			.describe(
				"The new folder in the home to restore into: one name, not starting with a dot. Default: the backup's top folder's name.",
			)
			.exactOptional(),
		mode: z
			.enum(["dry_run", "apply", "verify"])
			.describe(
				"dry_run checks the backup and says what a restore would do, with every link that resolved on the source and won't here, writing nothing; apply restores; verify reads the restored project against the backup, writing nothing, and fails with restore.differences (the report in details.report) on a loss.",
			),
	}),
);

export const workflowShowSchema = exact<WorkflowShowArgs>()(z.strictObject({ project }));

export const issueListSchema = exact<IssueListArgs>()(
	z.strictObject({
		project,
		status: z
			.array(status)
			.readonly()
			.describe("Keep only these statuses; leave it out for every issue.")
			.exactOptional(),
		blocked: z
			.boolean()
			.describe(
				"true keeps only blocked issues, false only issues not blocked; leave it out for both.",
			)
			.exactOptional(),
		parent: refs
			.describe(
				"Keep only the children of these issues: readable IDs (ATL-42) or UIDs, or none for top-level issues. data.parent_filters names them.",
			)
			.exactOptional(),
		milestone: refs
			.describe(
				"Keep only the issues filed under these milestones: IDs (m-1) or UIDs, or none for the issues in none. data.milestone_filters names them.",
			)
			.exactOptional(),
		epic: refs
			.describe(
				"Keep only the issues in these epics: IDs (epic-1) or UIDs, or none for the issues in no epic. data.epic_filters names them.",
			)
			.exactOptional(),
		cycle: refs
			.describe(
				"Keep only the issues in these cycles: IDs (cycle-1) or UIDs, current or next, or none for the issues in no cycle. data.cycle_filters names them.",
			)
			.exactOptional(),
		release: refs
			.describe(
				"Keep only the issues planned for these releases: IDs, UIDs or versions, or none for the issues in no release. data.release_filters names them.",
			)
			.exactOptional(),
		label: list
			.describe(
				"Keep only issues with any of these labels, any case. data.label_filter names them.",
			)
			.exactOptional(),
		assignee: list
			.describe("Keep only issues assigned to any of these people or agents, any case.")
			.exactOptional(),
		delegate: list
			.describe(
				"Keep only issues delegated to any of these agent profiles, any case. data.delegate_filter names them.",
			)
			.exactOptional(),
		type: list
			.describe("Keep only issues of any of these type slugs (feature, bug), any case.")
			.exactOptional(),
		priority: list
			.describe("Keep only issues with any of these priorities: urgent, high, medium, low or none.")
			.exactOptional(),
		claimed: z
			.boolean()
			.describe(
				"true keeps only issues with a live claim, false only those without; leave it out for both.",
			)
			.exactOptional(),
		sort: z
			.enum(ISSUE_SORT_KEYS)
			.describe(
				"The order: manual (the project's, the default), priority, created, updated, title or id. Issues without the value go last; ties keep the manual order.",
			)
			.exactOptional(),
		direction: z
			.enum(["asc", "desc"])
			.describe(
				"asc or desc; each sort's first direction when left out (priority, created and updated: desc).",
			)
			.exactOptional(),
		view: text
			.describe(
				"A saved view of the project (view_list): its ID (view-1) or UID. Its query applies first and the other filters narrow it; sort and direction given replace its order. data.view names it.",
			)
			.exactOptional(),
		limit,
		cursor,
	}),
);

export const issueReadySchema = exact<IssueReadyArgs>()(
	z.strictObject({
		project,
		limit: z
			.number()
			.int()
			.min(1)
			.max(READY_PAGE_MAX)
			.describe(`How many issues to return, 1 to ${READY_PAGE_MAX}; default ${READY_PAGE_DEFAULT}.`)
			.exactOptional(),
		cursor: text
			.describe(
				"`next_cursor` from the previous page of the project's ready work; leave it out for the first page.",
			)
			.exactOptional(),
	}),
);

export const issueShowSchema = exact<IssueShowArgs>()(z.strictObject({ project, ref }));

export const issueContextSchema = exact<IssueContextArgs>()(
	z.strictObject({
		project,
		ref,
		budget_bytes: z
			.number()
			.int()
			.describe(
				"The most bytes the pack's content may take, 1024 to 1048576; 49152 (48 KiB, about 12,000 tokens) when left out.",
			)
			.exactOptional(),
		format: z
			.enum(["markdown", "json"])
			.describe(
				"markdown (the default) gives the pack as Markdown in data.markdown and as the text block; json gives the same content as data.sections.",
			)
			.exactOptional(),
	}),
);

export const docListSchema = exact<DocListArgs>()(
	z.strictObject({
		project,
		mount: text
			.describe("Keep only this mount's documents, by its key (as doc_list's mounts name it).")
			.exactOptional(),
		series: text
			.describe(
				"Keep only records of this series: documents whose frontmatter id is <series>-<n>, such as decision or doc.",
			)
			.exactOptional(),
		status: text
			.describe("Keep only records with this frontmatter status, such as proposed or accepted.")
			.exactOptional(),
		archived: z
			.boolean()
			.describe(
				"true lists archived documents too (those with archived_at); left out, they are hidden and counted in archived_left_out.",
			)
			.exactOptional(),
		limit,
		cursor,
	}),
);

export const docShowSchema = exact<DocShowArgs>()(
	z.strictObject({
		project,
		path: text.describe(
			"The document's path relative to the project root, with `/` between folders, exactly as doc_list gives it (docs/guide.md), or its record ID (decision-42).",
		),
	}),
);

export const docLinksSchema = exact<DocLinksArgs>()(
	z.strictObject({
		project,
		problems: z
			.boolean()
			.describe(
				"true (the default): only the broken and ambiguous links; false: every link, the resolved ones with the document they name.",
			)
			.exactOptional(),
		limit,
		cursor,
	}),
);

export const docCreateSchema = exact<DocCreateArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		path: text.describe(
			"Relative to the project root, inside a writable mount: the new document's path (docs/guide.md), or with series the folder the record goes in (decisions).",
		),
		series: text
			.describe(
				"Number a new record of this series (decision, doc): ShipFR takes the next number and writes <path>/<series>-<n>-<slug>.md with frontmatter id, title, date (today) and status.",
			)
			.exactOptional(),
		title: text.describe("A new record's title, one line; required with series.").exactOptional(),
		status: text
			.describe(
				"A new record's status; proposed for a decision when left out (decisions take proposed, accepted, rejected or superseded).",
			)
			.exactOptional(),
		body: z
			.string()
			.describe(
				"The Markdown: a record's text after its frontmatter, else the whole file. At most 1 MiB; empty when left out.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const docUpdateSchema = exact<DocUpdateArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		path: text.describe("The document's path from doc_list, or its record ID (decision-42)."),
		expected_revision: text.describe(
			"The revision you read (from doc_show or doc_list): sha256: and the hex digest, or at least its first 12 digits. The change applies only if the file still has it.",
		),
		body: z
			.string()
			.describe(
				"The new Markdown after the frontmatter (the whole text of a document without one); the frontmatter is kept byte for byte. Left out: the body is not touched.",
			)
			.exactOptional(),
		title: text.nullable().describe("Sets the frontmatter title; null clears it.").exactOptional(),
		status: text
			.nullable()
			.describe(
				"Sets the frontmatter status: one of proposed, accepted, superseded, deprecated for a decision record, any one line for another document (draft, proposed, accepted, deprecated, superseded are usual); null clears it.",
			)
			.exactOptional(),
		date: text
			.nullable()
			.describe("Sets the frontmatter date: a date (2026-12-03) or a timestamp; null clears it.")
			.exactOptional(),
		superseded_by: text
			.nullable()
			.describe(
				"Sets superseded_by to the document that replaces this one: a record ID (decision-43) or a document path from the project root (docs/search-v2.md); null clears it.",
			)
			.exactOptional(),
		type: text
			.nullable()
			.describe(
				"Sets the document's type, a lowercase slug (spec, adr, guide, research, runbook, note are usual); null clears it.",
			)
			.exactOptional(),
		owner: text
			.nullable()
			.describe(
				"Sets who looks after the document, a person or an agent, one line; null clears it.",
			)
			.exactOptional(),
		review: z
			.boolean()
			.describe(
				"true records a review: reviewed_at today (UTC) and reviewed_revision, the SHA-256 of the body as it is now, in one write. Not with body: save the body first. false clears both.",
			)
			.exactOptional(),
		archived: z
			.boolean()
			.describe(
				"true archives the document: archived_at today (UTC), the file staying where it is; an archived document keeps its day. false unarchives it. It stays readable and writable; doc_list hides it unless asked, and search ranks it after active hits.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const docAppendSchema = exact<DocAppendArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		path: text.describe("The document's path from doc_list, or its record ID (decision-42)."),
		expected_revision: text.describe(
			"The revision you read (from doc_show or doc_list): sha256: and the hex digest, or at least its first 12 digits. The text is appended only if the file still has it.",
		),
		heading: text.describe(
			"The heading to append under, by its text: compared trimmed, ignoring case, closing #s dropped and inline markup read as text. '## Notes' also fixes the level.",
		),
		heading_line: z
			.number()
			.int()
			.positive()
			.describe(
				"The heading's line in the file (frontmatter counted), from the candidates of an ambiguous_heading refusal, to pick one of several headings with the same text.",
			)
			.exactOptional(),
		text: z
			.string()
			.describe(
				"The Markdown to append at the end of the heading's section. No heading at the section's level or higher, no code fence left open; blank lines around it are dropped.",
			),
		idempotency_key: idempotencyKey,
	}),
);

export const docRenameSchema = exact<DocRenameArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		from: text.describe("The document's path from doc_list, or its record ID (decision-42)."),
		to: text.describe(
			"Its new path from the project root: a .md or .markdown name inside a writable mount, where no file is yet.",
		),
		plan: text
			.describe(
				"The digest of the plan to apply, from a call without it. Without plan the call only plans and writes nothing.",
			)
			.exactOptional(),
		allow_broken: z
			.boolean()
			.describe(
				"Apply even though the plan's will_break lists links ShipFR can't update (in a read-only mount, or written so they can't be rewritten in place); they keep the old path.",
			)
			.exactOptional(),
	}),
);

const descriptorRevision = text
	.describe(
		"Optional. The project descriptor's revision you read (project_show's revision): sha256: and the hex digest, or at least its first 12 digits. The change applies only if .shipfr/project.md still has it.",
	)
	.exactOptional();

export const docMountSchema = exact<DocMountArgs>()(
	z.strictObject({
		project,
		path: text.describe(
			"What to mount, relative to the project root with / between folders: a folder (docs), the project root (.) or one Markdown file (README.md). It must exist, stay inside the project root, and not be in .shipfr, a hidden folder or node_modules.",
		),
		key: text
			.describe(
				"The mount's key: 2 to 32 lowercase letters, digits and hyphens, starting with a letter. Left out: made from the path's last segment (docs, readme for README.md, root for .).",
			)
			.exactOptional(),
		exclude: list
			.describe(
				"Paths to leave out, relative to the mount: * and ? match within a folder name, ** any folders (drafts, **/*.tmp.md).",
			)
			.exactOptional(),
		landing: text
			.describe("The mount's landing page: a document of the mount, relative to it.")
			.exactOptional(),
		expected_revision: descriptorRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const docUnmountSchema = exact<DocUnmountArgs>()(
	z.strictObject({
		project,
		key: text.describe("The mount's key, as doc_list's mounts or project_show name it."),
		expected_revision: descriptorRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const searchSchema = exact<SearchArgs>()(
	z.strictObject({
		project,
		query: z
			.string()
			.describe(
				`What to find, at most ${SEARCH_QUERY_MAX} characters: words (every one must match; the last also matches the start of a longer word), "a phrase" in double quotes, a readable ID (ATL-42), a UID or a document path. Case and accents are ignored. Nothing else is syntax. Leave it out (or empty) with a filter to list what the filter keeps.`,
			)
			.exactOptional(),
		kind: z
			.array(z.enum(["issue", "document", "comment"]))
			.min(1)
			.readonly()
			.describe("Only these kinds of hit, any of them. Default: every kind.")
			.exactOptional(),
		type: text
			.describe(
				"Only issues of this type (bug, feature, ...), any case; one an issue of the projects searched has.",
			)
			.exactOptional(),
		status: text
			.describe(
				"Only issues in this state, by its slug or label in the project's workflow, or in this category (backlog, unstarted, started, review, done, canceled). An unknown one is refused with the known ones listed.",
			)
			.exactOptional(),
		label: z
			.array(text)
			.readonly()
			.describe("Only issues with every one of these labels, compared ignoring case.")
			.exactOptional(),
		assignee: text.describe("Only issues assigned to this name, any case.").exactOptional(),
		claimed_by: text
			.describe("Only issues whose live claim this actor holds, any case.")
			.exactOptional(),
		all: z
			.boolean()
			.describe(
				"Search every registered project. Default: the project, or every project when the working folder is in none.",
			)
			.exactOptional(),
		archived: z
			.boolean()
			.describe(
				"A search of every project also searches archived ones, which it leaves out by default (archived_left_out counts them).",
			)
			.exactOptional(),
		limit: z
			.number()
			.int()
			.min(1)
			.max(SEARCH_LIMIT_MAX)
			.describe(
				`How many hits to return, 1 to ${SEARCH_LIMIT_MAX}; default ${SEARCH_LIMIT_DEFAULT}.`,
			)
			.exactOptional(),
		cursor,
	}),
);

export const issueCreateSchema = exact<IssueCreateArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		title,
		parent: text
			.describe(
				"Create it as a child of this issue of the project, by readable ID (ATL-42) or UID: its ID is the parent's, a dot and the next number under it (ATL-42.3).",
			)
			.exactOptional(),
		milestone: milestoneRef
			.describe("File it under this milestone of the project, by ID (m-1) or UID, done or not.")
			.exactOptional(),
		epic: epicRef
			.nullable()
			.describe(
				"Put it in this epic of the project, by ID (epic-1) or UID; null for none. Left out, a child gets its parent's epic and a top-level issue none.",
			)
			.exactOptional(),
		cycle: cycleRef
			.nullable()
			.describe(
				"Put it in this cycle; null or left out for none (a child doesn't take its parent's).",
			)
			.exactOptional(),
		release: releaseRef
			.nullable()
			.describe("Plan it for this planned release of the project; null or left out for none.")
			.exactOptional(),
		type: issueType.exactOptional(),
		status: status
			.describe(
				"The status; todo when left out, and the first canceled state for a duplicate (duplicate_of).",
			)
			.exactOptional(),
		priority: priority.exactOptional(),
		assignee: assignee.exactOptional(),
		delegate: delegate.exactOptional(),
		labels: labels.exactOptional(),
		estimate: estimate.exactOptional(),
		due: due.exactOptional(),
		documents: list
			.describe(
				"Documents to link, as paths from doc_list (relative to the project root), each once. Each must be a document now: else not_found.document with details.reason, and no issue is created.",
			)
			.exactOptional(),
		blocked: z
			.boolean()
			.describe(
				"true: it starts blocked, whatever its status. The blocked_ fields go only with it.",
			)
			.exactOptional(),
		blocked_type: text
			.describe(
				"Why it is blocked: prerequisite, decision, environment, external or conflict, as issue_block's type.",
			)
			.exactOptional(),
		blocked_reason: text.describe("The note saying why, as one line.").exactOptional(),
		blocked_owner: text
			.describe("Who acts next, a person or an agent, as one line.")
			.exactOptional(),
		blocked_next_action: text.describe("What unblocks it, as one line.").exactOptional(),
		blocked_by: list
			.describe(
				"Issues it waits on, by readable ID (WEB-7 for another registered project's) or UID, as issue_dep_add adds them.",
			)
			.exactOptional(),
		related: list
			.describe("Issues it is related to, by readable ID or UID, as issue_edit's add_related.")
			.exactOptional(),
		duplicate_of: text
			.describe("The issue it duplicates, by readable ID or UID, in this project or another.")
			.exactOptional(),
		body: body.exactOptional(),
		acceptance_criteria: list
			.describe(
				"Acceptance criteria, each a single line: written under ## Acceptance criteria as AC-1, AC-2 and so on. The project's Definition of Done, if its workflow has one, is added after them as DOD-1 up.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const issueCommentSchema = exact<IssueCommentArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		body: text.describe(
			`The comment, Markdown: at least one character that isn't white space, at most ${COMMENT_BODY_MAX} bytes.`,
		),
		idempotency_key: idempotencyKey,
	}),
);

export const issueCommentsSchema = exact<IssueCommentsArgs>()(
	z.strictObject({
		project,
		ref,
		limit: z
			.number()
			.int()
			.min(1)
			.max(COMMENTS_LIMIT_MAX)
			.describe(
				`How many comments to return, 1 to ${COMMENTS_LIMIT_MAX}; default ${COMMENTS_LIMIT_DEFAULT}.`,
			)
			.exactOptional(),
		cursor,
	}),
);

export const issueLinkSchema = exact<IssueLinkArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		kind: z
			.enum(["branch", "commit", "pull_request"])
			.describe(
				"What the link names: a branch, a commit or a pull request; give the matching field. Leave it out with checkout.",
			)
			.exactOptional(),
		checkout: z
			.boolean()
			.describe(
				"true: read the link from this session's folder's Git checkout instead: its branch, HEAD commit, origin remote and the paths changed since base (at most 500), as a branch link (a commit link on a detached HEAD). Give no kind, branch, commit, url, remote, paths, link, state, merge_commit or removed with it. Refused git_link.no_checkout outside a work tree or without git; warns git_link.dirty with uncommitted changes.",
			)
			.exactOptional(),
		base: text
			.describe(
				"With checkout: the branch, tag or commit the changed paths are compared with (main, origin/main); default origin's HEAD when this clone has it. Nothing is fetched.",
			)
			.exactOptional(),
		link: text
			.describe(
				"A link ID (ATL-42-g1, from issue_links) naming the link to change or remove, instead of kind and its target; give no kind, branch, commit, url, repository or remote with it.",
			)
			.exactOptional(),
		state: z
			.enum(["open", "merged", "closed"])
			.describe(
				"For a pull request: its state, as you tell it; it is shown as told by you. Nothing asks the Git host.",
			)
			.exactOptional(),
		merge_commit: text
			.describe(
				"For a pull request: the commit it was merged as, 7 to 64 hex digits; implies state merged. issue_show then says whether local Git has it in the base branch.",
			)
			.exactOptional(),
		removed: z
			.boolean()
			.describe(
				"true: remove the link (a new record that removes it; history keeps the rest). Give the link, or the kind and target, and at most a note.",
			)
			.exactOptional(),
		branch: text
			.describe(
				"For kind branch: the branch's name as `git branch` shows it (atl-44-share-links). For a pull request: its head branch, optionally. A branch is never proof of a merge.",
			)
			.exactOptional(),
		commit: text.describe("For kind commit: 7 to 64 hex digits.").exactOptional(),
		url: text
			.describe(
				"For kind pull_request: its https URL (https://github.com/acme/atlas/pull/812), with no user or password; the number and remote are read from GitHub, GitLab, Bitbucket and Gitea forms.",
			)
			.exactOptional(),
		repository: text
			.describe("The repository, by its key from project_show's repositories.")
			.exactOptional(),
		remote: text
			.describe(
				"The repository's remote in any form Git takes; stored normalized (github.com/acme/atlas).",
			)
			.exactOptional(),
		paths: list
			.describe(`Changed paths, relative to the repository's root, at most ${GIT_LINK_PATHS_MAX}.`)
			.exactOptional(),
		note: text.describe(`A note in Markdown, at most ${GIT_LINK_NOTE_MAX} bytes.`).exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const issueLinksSchema = exact<IssueLinksArgs>()(z.strictObject({ project, ref }));

export const issueEvidenceSchema = exact<IssueEvidenceArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		criteria: z
			.array(text)
			.readonly()
			.describe(
				`The acceptance criteria it covers, 1 to ${EVIDENCE_CRITERIA_MAX}: AC-1 or 1. One the issue lacks, has removed or has twice is not_found.criterion.`,
			),
		outcome: z.enum(["passed", "failed"]).describe("What the evidence showed."),
		source: text.describe(
			`What produced it, on one line of at most ${EVIDENCE_SOURCE_MAX} bytes: the command run, the check, or the CI run. ShipFR never runs it.`,
		),
		observed: z
			.boolean()
			.describe(
				"Asks for observed. Refused (invalid_input, details.reason self_reported) when this session is the issue's own worker, also after its submit; anyone else's evidence is observed anyway.",
			)
			.exactOptional(),
		artifact: text
			.describe("What it rests on: a path relative to the project root, or an http or https URL.")
			.exactOptional(),
		commit: text.describe("The Git commit it was produced on: 7 to 64 hex digits.").exactOptional(),
		body: text
			.describe(`What was run and what it showed, in Markdown, at most ${EVIDENCE_BODY_MAX} bytes.`)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const issueEditSchema = exact<IssueEditArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		expected_revision: text.describe(
			"The revision you read (from issue_show or issue_list): sha256: and the hex digest, or at least its first 12 digits. The edit applies only if the file still has it.",
		),
		title: title.exactOptional(),
		type: issueType
			.nullable()
			.describe("A type slug, such as feature; null clears it.")
			.exactOptional(),
		parent: text
			.nullable()
			.describe(
				"Move it under this issue of the project, by readable ID or UID; null makes it top-level. Only its parent changes: the ID stays. The issue itself or one of its descendants is invalid_input with details.reason cycle.",
			)
			.exactOptional(),
		milestone: milestoneRef
			.nullable()
			.describe(
				"File it under this milestone of the project, by ID (m-1) or UID, done or not; null takes it out of its milestone. One that doesn't exist is not_found.milestone.",
			)
			.exactOptional(),
		epic: epicRef
			.nullable()
			.describe(
				"Put it in this epic of the project, by ID (epic-1) or UID, in any status; null takes it out of its epic. One that doesn't exist is not_found.epic.",
			)
			.exactOptional(),
		cycle: cycleRef
			.nullable()
			.describe(
				"Put it in this cycle; null takes it out of its cycle. One that doesn't exist, or no current or next one, is not_found.cycle.",
			)
			.exactOptional(),
		release: releaseRef
			.nullable()
			.describe(
				"Plan it for this release, which must be planned (else release.wrong_status); null takes it out. A release that shipped it keeps it.",
			)
			.exactOptional(),
		status: status.exactOptional(),
		priority: priority
			.nullable()
			.describe("urgent, high, medium or low; null clears it.")
			.exactOptional(),
		assignee: assignee.nullable().describe("One person or agent; null clears it.").exactOptional(),
		delegate: delegate.nullable().describe("An agent profile; null clears it.").exactOptional(),
		due: due.nullable().describe("YYYY-MM-DD; null clears it.").exactOptional(),
		labels: labels
			.nullable()
			.describe("The whole new list; [] or null clears it. Not with add_labels or remove_labels.")
			.exactOptional(),
		add_labels: list.describe("Labels to add at the end, in this order.").exactOptional(),
		remove_labels: list.describe("Labels to remove.").exactOptional(),
		documents: list
			.nullable()
			.describe(
				"The whole new list of linked documents, as paths from doc_list; [] or null clears it. Not with add_documents or remove_documents.",
			)
			.exactOptional(),
		add_documents: list
			.describe(
				"Documents to link, as paths from doc_list (relative to the project root). Each must be a document now: else not_found.document with details.reason.",
			)
			.exactOptional(),
		remove_documents: list
			.describe("Links to remove, as stored; a broken link can be removed too.")
			.exactOptional(),
		add_related: list
			.describe(
				"Issues to relate it to, by readable ID (WEB-7 for another registered project's) or UID. The link is written on this issue only and shows on both. One already related, on either side, is in related.already. The issue itself is invalid_input; an archived or unreadable project, or an issue that doesn't exist, is refused.",
			)
			.exactOptional(),
		remove_related: list
			.describe(
				"Related issues to unlink, by readable ID or UID as stored, so a broken entry can go. When the other issue holds the link, it is removed there in a write of its own, in other_sides.",
			)
			.exactOptional(),
		duplicate_of: text
			.nullable()
			.describe(
				"Mark it a duplicate of this issue, by readable ID or UID, in this project or another; null clears it. An open issue moves to the workflow's first canceled state in the same write, with the move's gates and claim (status), unless keep_status. Itself, or an issue whose duplicates lead back here, is dependency.cycle with details.reason duplicate.",
			)
			.exactOptional(),
		keep_status: z
			.boolean()
			.describe("true: mark the duplicate without moving it. Only with duplicate_of.")
			.exactOptional(),
		estimate: estimate.nullable().describe("{ value, unit }; null clears it.").exactOptional(),
		body: body.describe("The whole new body.").exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const issueBulkEditSchema = exact<IssueBulkEditArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		items: z
			.array(
				z
					.strictObject({
						ref,
						project: text
							.describe(
								"The issue's project: key, UID or path. Leave it out for a readable ID whose key names a registered project, or an issue of the project above; send back the project UID a dry run answered.",
							)
							.exactOptional(),
						expected_revision: text
							.describe(
								"The revision issue_list, issue_show or a dry run showed. Required unless dry_run: the item is written only if its file still has it.",
							)
							.exactOptional(),
					})
					.readonly(),
			)
			.readonly()
			.describe(
				`The issues, 1 to limits.bulk_items (${BULK_MAX_ITEMS} by default); more is limit.exceeded and nothing is written.`,
			),
		change: z
			.strictObject({
				status: status.exactOptional(),
				priority: priority
					.nullable()
					.describe("urgent, high, medium or low; null clears it.")
					.exactOptional(),
				assignee: assignee
					.nullable()
					.describe("One person or agent; null clears it.")
					.exactOptional(),
				delegate: delegate.nullable().describe("An agent profile; null clears it.").exactOptional(),
				labels: labels
					.nullable()
					.describe(
						"The whole new list; [] or null clears it. Not with add_labels or remove_labels.",
					)
					.exactOptional(),
				add_labels: list.describe("Labels to add at the end, in this order.").exactOptional(),
				remove_labels: list.describe("Labels to remove.").exactOptional(),
				type: issueType.nullable().describe("A type slug; null clears it.").exactOptional(),
				milestone: milestoneRef
					.nullable()
					.describe("A milestone of each issue's project; null takes it out.")
					.exactOptional(),
				epic: epicRef
					.nullable()
					.describe("An epic of each issue's project; null takes it out.")
					.exactOptional(),
				cycle: cycleRef
					.nullable()
					.describe("A cycle of each issue's project; null takes it out.")
					.exactOptional(),
				release: releaseRef
					.nullable()
					.describe("A planned release of each issue's project; null takes it out.")
					.exactOptional(),
			})
			.readonly()
			.describe("The one change for every issue: at least one field, with issue_edit's values."),
		dry_run: z
			.boolean()
			.describe(
				"true: only show what each edit would do, with each issue's project and revision; write nothing.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

const expectedRevision = text.describe(
	"The revision you read (from issue_show or issue_list): sha256: and the hex digest, or at least its first 12 digits. The change applies only if the file still has it.",
);

export const issueMoveSchema = exact<IssueMoveArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		to: text.describe(
			"The state to move to, by slug or label, any case (workflow_show lists the states, where each may move and what entering it requires).",
		),
		check: z
			.boolean()
			.describe(
				"true: only check the move and write nothing. The answer is the same workflow.transition_refused with the same details.reasons, or ok with move.check true. Not with idempotency_key.",
			)
			.exactOptional(),
		reopen_reason: text
			.describe(
				"Only for a move out of a done state into one that is neither done nor canceled (a reopen): why, one line, recorded in the reopened review written with the move.",
			)
			.exactOptional(),
		expected_revision: expectedRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const issueRankSchema = exact<IssueRankArgs>()(
	z.strictObject({
		project,
		ref,
		to: z
			.enum(["top", "bottom", "before", "after", "none"])
			.describe(
				"Where the issue goes in the project's one order: top, bottom (new issues still arrive after it), before or after the anchor issue, or none to clear its rank so it sorts at its readable number again.",
			),
		anchor: text
			.describe(
				"For before and after only, and needed there: the issue to go next to, by readable ID or UID, found where it is now.",
			)
			.exactOptional(),
		expected_revision: expectedRevision
			.describe(
				"Optional. The moved issue's revision you read (from issue_show or issue_list); the move applies only if its file still has it.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const issueBlockSchema = exact<IssueBlockArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		expected_revision: expectedRevision,
		type: text.describe(
			"Why it is blocked: prerequisite (another issue first), decision (a person must decide), environment (a credential, access or setup), external (someone outside the project) or conflict (conflicting work).",
		),
		reason: text.describe("The note saying why, as one line."),
		next_action: text.describe("What unblocks the issue, as one line."),
		owner: text
			.describe("Who acts next, a person or an agent, as one line; leave it out if unknown.")
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const issueUnblockSchema = exact<IssueUnblockArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		expected_revision: expectedRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const issueDepAddSchema = exact<IssueDepArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: text.describe("The issue that waits: its readable ID (ATL-42, any case) or its UID."),
		on: z
			.array(text)
			.min(1)
			.readonly()
			.describe(
				"The issues it waits on, in the same project: readable IDs or UIDs. One already listed changes nothing (dependencies.already).",
			),
		expected_revision: expectedRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const issueDepRemoveSchema = exact<IssueDepArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: text.describe("The issue that waits: its readable ID (ATL-42, any case) or its UID."),
		on: z
			.array(text)
			.min(1)
			.readonly()
			.describe(
				"The issues it no longer waits on: readable IDs, or UIDs as stored (an entry that matches no issue can be removed by its UID). One not listed changes nothing (dependencies.already).",
			),
		expected_revision: expectedRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const issueCriteriaSchema = exact<IssueCriteriaArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		section: z
			.enum(["acceptance_criteria", "definition_of_done"])
			.describe(
				"acceptance_criteria (items AC-1, AC-2, ...) or definition_of_done (items DOD-1, DOD-2, ...).",
			),
		action: z
			.enum(["add", "check", "uncheck", "remove"])
			.describe(
				"add (new items from texts), check or uncheck (items by ids; checked is self-reported, not evidence), or remove (strikes the items through, keeping their IDs).",
			),
		ids: z
			.array(text)
			.min(1)
			.readonly()
			.describe("check, uncheck, remove: the items' IDs as issue_show gives them (AC-2, DOD-1).")
			.exactOptional(),
		texts: z
			.array(text)
			.min(1)
			.readonly()
			.describe("add: the new items' texts, each one line, in order; they get the next free IDs.")
			.exactOptional(),
		expected_revision: expectedRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const issueSectionSchema = exact<IssueSectionArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		section: text.describe(
			"The section's heading text, any case, such as Notes or Implementation Plan. plan, notes and summary also match Backlog.md's Implementation Plan, Implementation Notes and Final Summary; a missing one is added as ## Plan, ## Notes or ## Summary. Acceptance criteria and Definition of Done are refused: use issue_criteria.",
		),
		mode: z
			.enum(["append", "set"])
			.describe(
				"append adds a dated entry, \"YYYY-MM-DD <your agent profile>: <text>\", after the section's text (a text that starts with a block, such as a code fence or a list, goes under that line); set replaces the section's whole text. A missing section is added at the end of the body either way.",
			),
		text: text.describe(
			"Markdown. Use ### or lower for headings inside it; a level-1 or level-2 heading, or a code fence left open, is invalid_input (details.reason heading_in_text or unclosed_fence; unclosed_fence with details.where issue: the issue's body has a code block that is never closed at details.line, to close first).",
		),
		expected_revision: text
			.describe(
				"The revision you read (from issue_show or issue_list): required for set. An append is made on the file as it is, so it needs none; given, it applies only if the file still has it.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

const leaseMinutes = z
	.number()
	.int()
	.min(1)
	.max(1440)
	.describe("How long the lease lasts from now, in minutes: 1 to 1440; default 60.")
	.exactOptional();

const start = z
	.boolean()
	.describe(
		"true: also open an execution under the claim, a file in .shipfr/executions/ where your progress and handoffs are kept (ADR 0014). Claiming again returns your live execution as it is.",
	)
	.exactOptional();

/** ADR 0030: what runs the attempt a start opens. */
const runner = z
	.strictObject({
		name: text.describe(
			"The runner's name: a lowercase letter, then up to 63 lowercase letters, digits and - (herdr, symphony).",
		),
		instance: text
			.describe(
				`Which instance of the runner (a pane, a worker, a job): one line, at most ${EXECUTION_RUNNER_INSTANCE_MAX} characters.`,
			)
			.exactOptional(),
		controls: z
			.array(z.enum(EXECUTION_CONTROLS as [ExecutionControl, ...ExecutionControl[]]))
			.readonly()
			.describe("The controls the runner acts on: cancel, retry, both, or none.")
			.exactOptional(),
	})
	.describe(
		"With start: what runs this attempt (ADR 0030). Left out: SHIPFR_RUNNER from the server's environment, else this session itself, which acts on cancel.",
	)
	.exactOptional();

/** ADR 0030: a workspace ShipFR can't read, as told. */
const workspace = z
	.strictObject({
		repository: text.describe("A key of the project's repositories.").exactOptional(),
		branch: text.describe("The branch the work is on.").exactOptional(),
		worktree: text
			.describe("The worktree's name (never a path): letters, digits, ., _ and -.")
			.exactOptional(),
		isolation: z
			.enum(EXECUTION_ISOLATIONS as [ExecutionIsolation, ...ExecutionIsolation[]])
			.describe("How the work is kept apart: container, vm or remote are only told.")
			.exactOptional(),
		paths: z
			.array(text)
			.max(EXECUTION_WORKSPACE_PATHS_MAX)
			.readonly()
			.describe("Paths the work changes, relative to the repository's root.")
			.exactOptional(),
	})
	.describe(
		"The workspace as told, for one ShipFR can't read (a container, a remote sandbox); then no checkout is read.",
	)
	.exactOptional();

/** ADR 0030: where the agent works, when it isn't the folder this server started in. */
const folder = text
	.describe(
		"An absolute folder on this machine where you work (your worktree), read for the workspace instead of the server's own folder. Never written to any file.",
	)
	.exactOptional();

/** ADR 0030: the key a runner names an attempt by, for good. */
const dispatchKey = z
	.string()
	.max(DISPATCH_KEY_MAX)
	.regex(DISPATCH_KEY)
	.describe(
		`With start: names the attempt for good in this project, 1 to ${DISPATCH_KEY_MAX} characters of A-Z a-z 0-9 . _ : / -. A start with a key an attempt already has returns that attempt (dispatched: true), ended or not, and starts and claims nothing; another attempt needs another key.`,
	)
	.exactOptional();

/** ADR 0030: the attempt a start retries. */
const retryOf = text
	.describe(
		"With start: the attempt this one retries, by ID (ATL-44-e1), an earlier attempt at the same issue. execution_show lists the chain.",
	)
	.exactOptional();

export const issueClaimSchema = exact<IssueClaimArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		lease_minutes: leaseMinutes,
		start,
		runner,
		workspace,
		folder,
		dispatch_key: dispatchKey,
		retry_of: retryOf,
	}),
);

export const issueRenewSchema = exact<IssueRenewArgs>()(
	z.strictObject({ project, ref, lease_minutes: leaseMinutes }),
);

export const activityListSchema = exact<ActivityListArgs>()(
	z.strictObject({
		project,
		all: z
			.boolean()
			.describe(
				"Every registered project's activity, archived ones included. Default: the project, or every project when the working folder is in none.",
			)
			.exactOptional(),
		actor: text
			.describe(
				"Only changes this person or agent made: their actor name or agent profile, any case.",
			)
			.exactOptional(),
		kind: z
			.array(z.enum(ACTIVITY_KINDS as [ActivityKind, ...ActivityKind[]]))
			.min(1)
			.readonly()
			.describe("Only these kinds of change, any of them. Default: every kind.")
			.exactOptional(),
		limit: z
			.number()
			.int()
			.min(1)
			.max(ACTIVITY_LIST_MAX)
			.describe(
				`How many entries to return, 1 to ${ACTIVITY_LIST_MAX}; default ${ACTIVITY_LIST_DEFAULT}.`,
			)
			.exactOptional(),
		cursor,
	}),
);

export const executionListSchema = exact<ExecutionListArgs>()(
	z.strictObject({
		project,
		issue: text
			.describe("Keep only this issue's executions: its readable ID (ATL-42) or its UID.")
			.exactOptional(),
		agent: text
			.describe("Keep only executions started under this agent profile (agent_list names them).")
			.exactOptional(),
		live: z
			.boolean()
			.describe("true: only running or waiting executions; false: only ended or orphaned ones.")
			.exactOptional(),
		limit: z
			.number()
			.int()
			.min(1)
			.max(EXECUTION_LIST_MAX)
			.describe(
				`How many rows to return, 1 to ${EXECUTION_LIST_MAX}; default ${EXECUTION_LIST_DEFAULT}.`,
			)
			.exactOptional(),
		cursor,
	}),
);

export const executionShowSchema = exact<ExecutionShowArgs>()(
	z.strictObject({
		project,
		ref: text.describe(
			"The execution's ID (ATL-44-e1, any case) or UID; or an issue's readable ID or UID, for its live execution, else its latest.",
		),
		limit: z
			.number()
			.int()
			.min(1)
			.max(EXECUTION_ENTRIES_MAX)
			.describe(
				`How many entries to return, newest first: 1 to ${EXECUTION_ENTRIES_MAX}; default ${EXECUTION_ENTRIES_DEFAULT}.`,
			)
			.exactOptional(),
		cursor,
	}),
);

const executionRef = text.describe(
	"Your live execution: its ID (ATL-44-e1, any case) or UID, or the issue's readable ID or UID. You need the issue's live claim; an execution is opened for it if none is live.",
);
const entryText = (what: string) =>
	text
		.describe(
			`${what} Markdown, without headings of level 1 to 3 (use #### and below) and with every code fence closed.`,
		)
		.exactOptional();
const fact = (what: string) =>
	text.describe(`${what} One line, at most ${EXECUTION_FACT_MAX} characters.`).exactOptional();
const items = (what: string) =>
	z
		.array(text)
		.max(EXECUTION_ITEMS_MAX)
		.readonly()
		.describe(
			`${what} One line each, at most ${EXECUTION_ITEM_MAX} characters, up to ${EXECUTION_ITEMS_MAX} items.`,
		)
		.exactOptional();
const entryKey = text
	.describe(
		"Optional. A new value for each report, such as a UUID. If the answer is lost, send the same call with the same key: the entry is appended at most once.",
	)
	.exactOptional();
/** ADR 0030: read where the work is now and record it with this entry. */
const checkout = z
	.boolean()
	.describe(
		"true: read the checkout (folder, else this server's folder) and record where the work is now, with its changed paths, as a Workspace entry just before this one.",
	)
	.exactOptional();

export const executionProgressSchema = exact<ExecutionProgressArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: executionRef,
		phase: fact("Where the work is: plan, build, test, or your own word."),
		summary: text.describe(
			"What happened since the last report, in Markdown, without headings of level 1 to 3 and with every code fence closed. Required.",
		),
		links: items("Related links: URLs, issue IDs (ATL-46) or paths relative to the project root."),
		blocker: entryText(
			"A question or obstacle you are waiting on; the execution is then waiting until your next entry.",
		),
		checkout,
		workspace,
		folder,
		idempotency_key: entryKey,
	}),
);

export const executionHandoffSchema = exact<ExecutionHandoffArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: executionRef,
		branch: fact("The branch the work is on."),
		revision: fact("The source revision reached, such as a commit."),
		summary: entryText("Why you hand off, or anything else the next session should read first."),
		done: text.describe(
			"What is done, in Markdown (a list is fine), without headings of level 1 to 3. Required.",
		),
		remaining: text.describe(
			"What remains, in Markdown, without headings of level 1 to 3. Required.",
		),
		files: items("Files the work touched, as paths relative to the project root."),
		decisions: entryText("Decisions made, and by whom."),
		checks_run: items("Checks you ran and their results (self-reported)."),
		problems: entryText("Problems found and not fixed."),
		next_step: text.describe(
			"The first thing the next session should do, in Markdown, without headings of level 1 to 3. Required.",
		),
		open_input: entryText(
			"A question a person or the next session must answer; the execution is then waiting.",
		),
		checkout,
		workspace,
		folder,
		idempotency_key: entryKey,
	}),
);

export const issueReleaseSchema = exact<IssueReleaseArgs>()(
	z.strictObject({
		project,
		ref,
		control: text
			.describe(
				"The cancel or retry this release answers (ATL-44-e1-c1), recorded in the attempt's Ended entry (ADR 0030); it must be a control of the attempt you end, not refused or withdrawn.",
			)
			.exactOptional(),
	}),
);

export const executionResumeSchema = exact<ExecutionResumeArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: text.describe(
			"The handle: the execution's ID (ATL-44-e1, any case) or UID, from execution_list (live: true) or issue_show.",
		),
	}),
);

export const issueNextSchema = exact<IssueNextArgs>()(
	z.strictObject({
		project,
		claim: z
			.boolean()
			.describe(
				"true: claim the issue for this session in the same step, so no other agent gets it. Left out: only look.",
			)
			.exactOptional(),
		lease_minutes: z
			.number()
			.int()
			.min(1)
			.max(1440)
			.describe("With claim: how long the lease lasts from now, in minutes: 1 to 1440; default 60.")
			.exactOptional(),
		start: z
			.boolean()
			.describe(
				"With claim: true also opens an execution under the claim (as issue_claim with start), for your progress and handoffs.",
			)
			.exactOptional(),
		runner,
		workspace,
		folder,
		dispatch_key: dispatchKey,
		retry_of: retryOf,
		idempotency_key: text
			.describe(
				"Optional, with claim. A new value for each pick, such as a UUID (1 to 128 letters, digits, . _ : -). If the answer is lost, send the same call with the same key: it returns the same issue and claim, claims nothing more, and warns idempotency.replayed. The same key with other values fails with conflict.idempotency_reused.",
			)
			.exactOptional(),
	}),
);

export const issueSubmitSchema = exact<IssueSubmitArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		summary: text.describe(
			"What was done, for the reviewer, in Markdown, without headings of level 1 to 3 (use #### and below) and with every code fence closed. Required.",
		),
		revision: fact(
			"The changed source revision: the commit (or tag) the work is in. Left out, the result warns execution.no_revision.",
		),
		branch: fact("The branch the change is on."),
		to: text
			.describe(
				"The review state to submit to, by slug or label (workflow_show: a state of the review category). Left out: the first review state the issue may move to.",
			)
			.exactOptional(),
		keep_claim: z
			.boolean()
			.describe(
				"true: keep your claim for review fixes; later work under it opens a new execution. Left out: the claim is released.",
			)
			.exactOptional(),
		check: z
			.boolean()
			.describe(
				"true: only check the submit and write nothing. The answer is the same workflow.transition_refused with the same details.reasons, or ok with check true. Not with idempotency_key.",
			)
			.exactOptional(),
		folder: text
			.describe(
				"An absolute folder on this machine where you worked, read for the attempt's last workspace. Default: the folder this session's start named (issue_claim or issue_next with folder), else this server's own folder, which is recorded only when it is the attempt's repository and worktree. Never written to any file.",
			)
			.exactOptional(),
		expected_revision: expectedRevision,
		idempotency_key: idempotencyKey,
	}),
);

export const milestoneListSchema = exact<MilestoneListArgs>()(
	z.strictObject({ project, limit, cursor }),
);

export const milestoneShowSchema = exact<MilestoneShowArgs>()(
	z.strictObject({ project, ref: milestoneRef }),
);

const milestoneStatus = text.describe(
	"open or done, any case. Done is your call: a milestone may be done with open issues, and ShipFR never closes one by itself.",
);

export const milestoneCreateSchema = exact<MilestoneCreateArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		title,
		status: milestoneStatus.describe("open (the default) or done.").exactOptional(),
		due: due.exactOptional(),
		body: body
			.describe("What the milestone delivers, in Markdown; ShipFR never parses it.")
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const milestoneEditSchema = exact<MilestoneEditArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: milestoneRef,
		expected_revision: text.describe(
			"The revision you read (from milestone_show or milestone_list): sha256: and the hex digest, or at least its first 12 digits. The edit applies only if the file still has it.",
		),
		title: title.exactOptional(),
		status: milestoneStatus.exactOptional(),
		due: due.nullable().describe("YYYY-MM-DD; null clears it.").exactOptional(),
		body: body.describe("The whole new body.").exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const milestoneRankSchema = exact<MilestoneRankArgs>()(
	z.strictObject({
		project,
		ref: milestoneRef,
		to: z
			.enum(["top", "bottom", "before", "after", "none"])
			.describe(
				"Where the milestone goes in the project's order of milestones: top (above done ones too), bottom (new milestones still arrive after it), before or after the anchor milestone, or none to clear its rank so it sorts at the number in its ID again.",
			),
		anchor: text
			.describe(
				"For before and after only, and needed there: the milestone to go next to, by ID (m-1) or UID, found where it is now.",
			)
			.exactOptional(),
		expected_revision: expectedRevision
			.describe(
				"Optional. The moved milestone's revision you read (from milestone_show or milestone_list); the move applies only if its file still has it.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const epicListSchema = exact<EpicListArgs>()(z.strictObject({ project, limit, cursor }));

export const viewListSchema = exact<ViewListArgs>()(z.strictObject({ project, limit, cursor }));

export const epicShowSchema = exact<EpicShowArgs>()(z.strictObject({ project, ref: epicRef }));

const epicStatus = text.describe(
	"open, done or canceled, any case. It is a person's call: ShipFR never closes an epic because its issues are done.",
);

export const epicCreateSchema = exact<EpicCreateArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		title,
		status: epicStatus.describe("open (the default), done or canceled.").exactOptional(),
		due: due.exactOptional(),
		body: body
			.describe("What the epic delivers, in Markdown; ShipFR never parses it.")
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const epicEditSchema = exact<EpicEditArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: epicRef,
		expected_revision: text.describe(
			"The revision you read (from epic_show or epic_list): sha256: and the hex digest, or at least its first 12 digits. The edit applies only if the file still has it.",
		),
		title: title.exactOptional(),
		status: epicStatus.exactOptional(),
		due: due.nullable().describe("YYYY-MM-DD; null clears it.").exactOptional(),
		body: body.describe("The whole new body.").exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const cycleListSchema = exact<CycleListArgs>()(z.strictObject({ project, limit, cursor }));

export const cycleShowSchema = exact<CycleShowArgs>()(z.strictObject({ project, ref: cycleRef }));

const cycleTitle = text.describe(
	'A name for the cycle, one line; without one it shows as "Cycle 12".',
);

export const cycleCreateSchema = exact<CycleCreateArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		starts: due
			.describe("Its first day, YYYY-MM-DD. Left out: the day after the latest cycle ends.")
			.exactOptional(),
		ends: due
			.describe("Its last day, YYYY-MM-DD. Left out: as long as the latest cycle.")
			.exactOptional(),
		title: cycleTitle.exactOptional(),
		body: body.describe("Notes on the cycle, in Markdown; ShipFR never parses it.").exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const cycleEditSchema = exact<CycleEditArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: cycleRef,
		expected_revision: text.describe(
			"The revision you read (from cycle_show or cycle_list): sha256: and the hex digest, or at least its first 12 digits. The edit applies only if the file still has it.",
		),
		title: cycleTitle.nullable().describe("One line; null removes it.").exactOptional(),
		starts: due.describe("Its first day, YYYY-MM-DD.").exactOptional(),
		ends: due.describe("Its last day, YYYY-MM-DD.").exactOptional(),
		body: body.describe("The whole new body.").exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const releaseListSchema = exact<ReleaseListArgs>()(
	z.strictObject({
		project,
		limit,
		cursor,
		format: z
			.enum(["releases", "changelog"])
			.describe(
				"releases (the default): the releases, paged. changelog: the changelog instead, as data.markdown (released and rolled-back releases newest first, each with its notes) and data.releases; not paged.",
			)
			.exactOptional(),
	}),
);

export const releaseShowSchema = exact<ReleaseShowArgs>()(
	z.strictObject({ project, ref: releaseRef }),
);

const version = text.describe(
	"The version, one line, unique in the project, compared as written: 0.12.0.",
);
const tag = text.describe("The Git tag it is released as; recorded, never created.");
const url = text.describe("A URL for it, with its scheme.");

export const releaseCreateSchema = exact<ReleaseCreateArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		version,
		title: title.exactOptional(),
		due: due.exactOptional(),
		tag: tag.exactOptional(),
		url: url.exactOptional(),
		body: body.describe("The release notes, in Markdown.").exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const releaseEditSchema = exact<ReleaseEditArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: releaseRef,
		expected_revision: text.describe(
			"The revision you read (from release_show or release_list). The edit applies only if the file still has it.",
		),
		version: version
			.describe(
				"The new version, only while the release is planned (frozen once it ships: release.wrong_status), unique in the project.",
			)
			.exactOptional(),
		title: title.nullable().exactOptional(),
		due: due.nullable().exactOptional(),
		tag: tag.nullable().exactOptional(),
		url: url.nullable().exactOptional(),
		body: body.describe("The whole new notes.").exactOptional(),
		status: text
			.describe(
				"released ships a planned release; rolled_back rolls back a released one (with reason). Nothing goes back to planned.",
			)
			.exactOptional(),
		commit: text
			.describe("A ship's full commit hash; left out, the bound checkout's HEAD.")
			.exactOptional(),
		repository: text
			.describe("A ship's repository key, when the project has several.")
			.exactOptional(),
		leave_out: z
			.boolean()
			.describe("A ship: first take each open issue out of the release.")
			.exactOptional(),
		move_open_to: releaseRef
			.describe("A ship: first move each open issue to this other planned release.")
			.exactOptional(),
		reason: text.describe("A roll back's reason, one line (required for it).").exactOptional(),
		regenerate_notes: z
			.boolean()
			.describe(
				"Replace the notes (body) with ones regenerated from the issues the release shipped, grouped under Added, Fixed and Changed by type. Only on a released or rolled-back release, and not with body or status. It overwrites what people wrote: do it only when asked.",
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

const requestId = text.describe("The request: its ID (ATL-44-q1, any case) or its UID.");
const requestRevision = text.describe(
	"The request file's revision as you read it (request_show or request_list): sha256: and the hex digest. Another than the file's now is conflict.stale_revision, and nothing is written.",
);
const requestState = z.enum(["pending", "answered", "withdrawn"]);

export const issueAskSchema = exact<IssueAskArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref,
		kind: z
			.enum(["question", "decision"])
			.describe("question: answered in text. decision: answered by choosing one of options."),
		title: text.describe(
			`What you ask, on one line: 1 to ${REQUEST_TITLE_MAX} characters. A person sees it first in the inbox.`,
		),
		body: text
			.describe(
				`Context for whoever answers, Markdown: what you tried, what each choice means. At most ${REQUEST_BODY_MAX} bytes.`,
			)
			.exactOptional(),
		options: z
			.array(
				z.strictObject({
					key: text.describe(
						`A short key, [a-z0-9][a-z0-9-]*, at most ${REQUEST_OPTION_KEY_MAX} characters, unique.`,
					),
					label: text.describe(`One line, at most ${REQUEST_OPTION_LABEL_MAX} characters.`),
					description: text
						.describe(`One line, at most ${REQUEST_OPTION_DESCRIPTION_MAX} characters.`)
						.exactOptional(),
				}),
			)
			.readonly()
			.describe(
				`A decision's options, ${REQUEST_OPTIONS_MIN} to ${REQUEST_OPTIONS_MAX}, in the order a person sees them; leave out for a question.`,
			)
			.exactOptional(),
		answer_by: z
			.enum(["person", "anyone"])
			.describe(
				"person (the default): only a person, in the web or a terminal, can answer. anyone: another agent may answer too. Never you.",
			)
			.exactOptional(),
		to: text
			.describe(
				`Who should answer, as an assignee is written: one line, at most ${REQUEST_TO_MAX} characters.`,
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const requestShowSchema = exact<RequestShowArgs>()(
	z.strictObject({
		project,
		id: requestId,
		wait_seconds: z
			.number()
			.int()
			.min(0)
			.max(REQUEST_WAIT_SECONDS_MAX)
			.describe(
				`Wait up to this many seconds, 0 to ${REQUEST_WAIT_SECONDS_MAX}, for the request to be answered or withdrawn, then answer with it as it is; 0 or left out answers at once. Call again to keep waiting.`,
			)
			.exactOptional(),
	}),
);

export const requestListSchema = exact<RequestListArgs>()(
	z.strictObject({
		project,
		issue: ref
			.describe("Only this issue's requests: its readable ID (ATL-42, any case) or its UID.")
			.exactOptional(),
		state: z
			.array(requestState)
			.readonly()
			.describe("Only requests in these states: pending, answered, withdrawn; all when left out.")
			.exactOptional(),
	}),
);

export const requestAnswerSchema = exact<RequestAnswerArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		id: requestId,
		request_revision: requestRevision,
		option: text
			.describe("A decision's chosen option key; leave out for a question.")
			.exactOptional(),
		body: text
			.describe(
				`A question's answer (required), or a note on a decision: Markdown, at most ${REQUEST_BODY_MAX} bytes.`,
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

const attemptRef = text.describe(
	"The attempt: an execution ID (ATL-44-e1, any case) or UID, or an issue (ATL-44) for its live attempt (a retry: else its latest).",
);
const controlReason = text
	.describe(
		`Why, as Markdown: at most ${CONTROL_BODY_MAX} bytes. Shown to the runner and to people.`,
	)
	.exactOptional();

export const executionCancelSchema = exact<ExecutionCancelArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: attemptRef,
		reason: controlReason,
		idempotency_key: idempotencyKey,
	}),
);

export const executionRetrySchema = exact<ExecutionRetryArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		ref: attemptRef,
		reason: controlReason,
		idempotency_key: idempotencyKey,
	}),
);

export const controlListSchema = exact<ControlListArgs>()(
	z.strictObject({
		project,
		issue: ref
			.describe("Only this issue's controls: its readable ID (ATL-42, any case) or its UID.")
			.exactOptional(),
		execution: text
			.describe("Only this attempt's controls: an execution ID (ATL-44-e1, any case) or UID.")
			.exactOptional(),
		state: z
			.array(z.enum(CONTROL_STATES as unknown as [ControlState, ...ControlState[]]))
			.readonly()
			.describe(
				"Only controls in these states: pending, unsupported, accepted, refused, withdrawn, done, blocked, unverified; all when left out.",
			)
			.exactOptional(),
		runner: text
			.describe(
				"For a harness checking in: your runner's name (herdr), as your attempts name it. Lists only your attempts' controls and answers runner with to_answer, to_start, to_stop, blocked and unverified; without issue or execution, records the check-in once the list succeeds.",
			)
			.exactOptional(),
		instance: text
			.describe(
				`Your runner's instance (a pane, a worker), as your attempts name it: one line, at most ${EXECUTION_RUNNER_INSTANCE_MAX} characters. Needs runner.`,
			)
			.exactOptional(),
		since: text
			.describe(
				"Count to_stop from this ISO 8601 date-time with its zone: the checked_in_at of the last answer you acted on, so an answer lost on a reconnect is given again. Without it, your previous recorded check-in. Needs runner.",
			)
			.exactOptional(),
	}),
);

export const controlAckSchema = exact<ControlAckArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		id: text.describe("The control: its ID (ATL-44-e1-c1, any case) or its UID."),
		outcome: z
			.enum(CONTROL_OUTCOMES as unknown as [ControlOutcome, ...ControlOutcome[]])
			.describe(
				"accepted (you will act on it: a cancel, stop and release with control; a retry, end the attempt and start the next with the control's ID as dispatch_key), refused (with a reason), or withdrawn (your own control, taken back before anyone answers).",
			),
		reason: text
			.describe(`Why, as Markdown: required for refused; at most ${CONTROL_BODY_MAX} bytes.`)
			.exactOptional(),
		runner: text
			.describe(
				`The runner answering, by name (herdr); one line, at most ${CONTROL_RUNNER_MAX} characters.`,
			)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);

export const requestWithdrawSchema = exact<RequestWithdrawArgs>()(
	z.strictObject({
		allow_secret: allowSecret,
		project,
		id: requestId,
		request_revision: requestRevision,
		reason: text
			.describe(`Why it is no longer needed: Markdown, at most ${REQUEST_BODY_MAX} bytes.`)
			.exactOptional(),
		idempotency_key: idempotencyKey,
	}),
);
