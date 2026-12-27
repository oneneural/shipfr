import {
	ACTIVITY_KINDS,
	type AckControlInput,
	type ActivityKind,
	type AddAgentInput,
	type AddCommentInput,
	type AddEvidenceInput,
	type AddGitLinkInput,
	type AddProjectInput,
	type AnswerRequestInput,
	type AppendDocInput,
	type ArchiveProjectInput,
	type AskRequestInput,
	type BindRepositoryInput,
	type BulkEditIssuesInput,
	type CancelExecutionInput,
	type CheckHealthInput,
	type CheckImportBundleInput,
	type ClaimIssueInput,
	CONTROL_OUTCOMES,
	CONTROL_STATES,
	type CreateBackupInput,
	type CreateCycleInput,
	type CreateDocInput,
	type CreateEpicInput,
	type CreateIssueInput,
	type CreateMilestoneInput,
	type CreateProjectInput,
	type CreateReleaseInput,
	type DetachCheckoutInput,
	DISPATCH_KEY,
	DISPATCH_KEY_MAX,
	type EditCycleInput,
	type EditEpicInput,
	type EditIssueInput,
	type EditMilestoneInput,
	type EditReleaseInput,
	type EditViewInput,
	EXECUTION_CONTROLS,
	EXECUTION_ISOLATIONS,
	type ExecutionControl,
	type ExecutionIsolation,
	type ExportBundleInput,
	IMPORT_FILE_READERS,
	type ImportBacklogInput,
	type ImportBundleInput,
	type ImportFileInput,
	type IndexStatusInput,
	ISSUE_SORT_KEYS,
	type IssueContextInput,
	type IssueQuery,
	type ListActivityInput,
	type ListCommentsInput,
	type ListControlsInput,
	type ListCyclesInput,
	type ListDocLinksInput,
	type ListDocsInput,
	type ListEpicsInput,
	type ListEvidenceInput,
	type ListExecutionsInput,
	type ListGitLinksInput,
	type ListIssuesInput,
	type ListLiveClaimsInput,
	type ListMilestonesInput,
	type ListReleasesInput,
	type ListRequestsInput,
	type ListReviewsInput,
	type ListViewsInput,
	type MountDocsInput,
	type MoveUnfinishedInput,
	type NextIssueInput,
	type PostHandoffInput,
	type PostProgressInput,
	type ProjectHomeInput,
	type PruneProjectInput,
	type RankIssueInput,
	type RankMilestoneInput,
	type ReadyIssuesInput,
	type RebuildIndexInput,
	type ReleaseChangelogInput,
	type ReleaseClaimInput,
	type ReleaseNotesInput,
	type RelocateProjectInput,
	type RemoveAgentInput,
	type RemoveViewInput,
	type RenameDocInput,
	type ResetClaimsInput,
	type RestoreBackupInput,
	type ResumeExecutionInput,
	type RetryExecutionInput,
	type ReviewPlanInput,
	type RevokeClaimInput,
	type SaveViewInput,
	type Scope,
	type SearchInput,
	type SetHomeInput,
	type SettingsSetInput,
	type ShipfrApi,
	type ShowAgentInput,
	type ShowControlInput,
	type ShowCycleInput,
	type ShowDocInput,
	type ShowEpicInput,
	type ShowExecutionInput,
	type ShowImageInput,
	type ShowIssueInput,
	type ShowMilestoneInput,
	type ShowReleaseInput,
	type ShowRequestInput,
	type ShowViewInput,
	type ShowWorkflowInput,
	type StartExecutionInput,
	type SubmitIssueInput,
	type UnbindRepositoryInput,
	type UnmountDocsInput,
	type UpdateDocInput,
	type UpgradeProjectInput,
	type UseWorkflowInput,
	type ValidateWorkflowInput,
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

/** Returns the schema unchanged, and fails to compile unless its output is exactly `T`: a field added to a contracts input and missed here fails `tsc`. */
function exact<T>() {
	return <S extends z.ZodType>(
		schema: S,
		..._check: Exact<z.output<S>, T> extends true ? [] : [never]
	): S => schema;
}

// Only shapes are checked here; core checks every value, exactly as for the CLI.
const text = z.string();
const list = z.array(text).readonly();
/** ADR 0030: the shared form of a dispatch key, checked again in core. */
const dispatchKey = z.string().max(DISPATCH_KEY_MAX).regex(DISPATCH_KEY);

/** A reference filter (ADR 0031): one text, or a list of them. */
const refs = z.union([text, list]);

// ADR 0033: a write that would add a secret is refused unless it says so.
const allow_secret = z.boolean().exactOptional();

const scope = exact<Scope>()(z.strictObject({ cwd: text, project: text.exactOptional() }));

const addProject = exact<AddProjectInput>()(
	z.strictObject({
		allow_secret,
		cwd: text,
		path: text.exactOptional(),
		init: z.strictObject({ key: text, name: text.exactOptional() }).readonly().exactOptional(),
		actor: text.exactOptional(),
		copy: z.enum(["attach", "fork"]).exactOptional(),
		expected_revision: text.exactOptional(),
		name: text.exactOptional(),
	}),
);

const detachCheckout = exact<DetachCheckoutInput>()(
	z.strictObject({ cwd: text, path: text.exactOptional(), actor: text.exactOptional() }),
);

const createProject = exact<CreateProjectInput>()(
	z.strictObject({
		allow_secret,
		key: text,
		name: text.exactOptional(),
		folder: text.exactOptional(),
		description: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const archiveProject = exact<ArchiveProjectInput>()(
	z.strictObject({ cwd: text, ref: text, actor: text.exactOptional() }),
);

const setHome = exact<SetHomeInput>()(z.strictObject({ cwd: text, path: text }));

const relocateProject = exact<RelocateProjectInput>()(
	z.strictObject({
		cwd: text,
		path: text.exactOptional(),
		actor: text.exactOptional(),
		accept_differences: z.boolean().exactOptional(),
	}),
);

const bindRepository = exact<BindRepositoryInput>()(
	z.strictObject({
		cwd: text,
		path: text.exactOptional(),
		project: text.exactOptional(),
		key: text.exactOptional(),
		path_base: text.exactOptional(),
		remote: text.exactOptional(),
		no_remote: z.boolean().exactOptional(),
		actor: text.exactOptional(),
	}),
);

const unbindRepository = exact<UnbindRepositoryInput>()(
	z.strictObject({
		cwd: text,
		project: text.exactOptional(),
		key: text,
		local: z.boolean().exactOptional(),
		actor: text.exactOptional(),
	}),
);

const listIssues = exact<ListIssuesInput>()(
	z.strictObject({
		scope: scope.readonly(),
		status: list.exactOptional(),
		blocked: z.boolean().exactOptional(),
		parent: refs.exactOptional(),
		milestone: refs.exactOptional(),
		epic: refs.exactOptional(),
		cycle: refs.exactOptional(),
		release: refs.exactOptional(),
		label: list.exactOptional(),
		assignee: list.exactOptional(),
		delegate: list.exactOptional(),
		type: list.exactOptional(),
		priority: list.exactOptional(),
		claimed: z.boolean().exactOptional(),
		sort: z.enum(ISSUE_SORT_KEYS).exactOptional(),
		direction: z.enum(["asc", "desc"]).exactOptional(),
		view: text.exactOptional(),
		limit: z.number().exactOptional(),
		cursor: text.exactOptional(),
	}),
);

/** ADR 0031's issue query, as a saved view holds it: `listIssues`'s filters. */
const issueQuery = exact<IssueQuery>()(
	z
		.strictObject({
			status: list.exactOptional(),
			blocked: z.boolean().exactOptional(),
			claimed: z.boolean().exactOptional(),
			parent: refs.exactOptional(),
			milestone: refs.exactOptional(),
			epic: refs.exactOptional(),
			cycle: refs.exactOptional(),
			release: refs.exactOptional(),
			label: list.exactOptional(),
			priority: list.exactOptional(),
			assignee: list.exactOptional(),
			delegate: list.exactOptional(),
			type: list.exactOptional(),
		})
		.readonly(),
);

const listViews = exact<ListViewsInput>()(z.strictObject({ scope: scope.readonly() }));

const showView = exact<ShowViewInput>()(z.strictObject({ scope: scope.readonly(), ref: text }));

const saveView = exact<SaveViewInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		name: text,
		query: issueQuery.exactOptional(),
		sort: z.enum(ISSUE_SORT_KEYS).exactOptional(),
		direction: z.enum(["asc", "desc"]).exactOptional(),
		layout: z.enum(["list", "board"]).exactOptional(),
		body: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const editView = exact<EditViewInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		name: text.exactOptional(),
		query: issueQuery.nullable().exactOptional(),
		sort: z.enum(ISSUE_SORT_KEYS).nullable().exactOptional(),
		direction: z.enum(["asc", "desc"]).nullable().exactOptional(),
		layout: z.enum(["list", "board"]).nullable().exactOptional(),
		body: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const removeView = exact<RemoveViewInput>()(
	z.strictObject({
		scope: scope.readonly(),
		ref: text,
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const readyIssues = exact<ReadyIssuesInput>()(
	z.strictObject({
		scope: scope.readonly(),
		limit: z.number().exactOptional(),
		cursor: text.exactOptional(),
	}),
);

const projectHome = exact<ProjectHomeInput>()(z.strictObject({ scope: scope.readonly() }));

const showIssue = exact<ShowIssueInput>()(z.strictObject({ scope: scope.readonly(), ref: text }));

const estimate = z.strictObject({ value: z.number(), unit: text }).readonly();

// The holder's token is a secret: checked by core like any value, and never logged (bodies never are).
const holder = z
	.strictObject({
		token: text,
		actor: text,
		via: text,
		agent: text.exactOptional(),
		session: text.exactOptional(),
	})
	.readonly();

// Bounds and the format are core's to check, so every client gets the same answer for a wrong one.
// `share` isn't an input: the service sets it for a page's call (SHIP-419), and a token call has no use for it.
const issueContext = exact<Omit<IssueContextInput, "share">>()(
	z.strictObject({
		scope: scope.readonly(),
		ref: text,
		budget_bytes: z.number().exactOptional(),
		format: z.enum(["markdown", "json"]).exactOptional(),
		holder: holder.exactOptional(),
	}),
);

// `via` isn't an input: the service sets it for a page's edit (SHIP-427).
const editIssue = exact<Omit<EditIssueInput, "via">>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		title: text.exactOptional(),
		type: text.nullable().exactOptional(),
		parent: text.nullable().exactOptional(),
		milestone: text.nullable().exactOptional(),
		epic: text.nullable().exactOptional(),
		cycle: text.nullable().exactOptional(),
		release: text.nullable().exactOptional(),
		status: text.exactOptional(),
		blocked: z.boolean().exactOptional(),
		blocked_type: text.nullable().exactOptional(),
		blocked_reason: text.nullable().exactOptional(),
		blocked_owner: text.nullable().exactOptional(),
		blocked_next_action: text.nullable().exactOptional(),
		priority: text.nullable().exactOptional(),
		assignee: text.nullable().exactOptional(),
		delegate: text.nullable().exactOptional(),
		due: text.nullable().exactOptional(),
		labels: list.nullable().exactOptional(),
		add_labels: list.exactOptional(),
		remove_labels: list.exactOptional(),
		documents: list.nullable().exactOptional(),
		add_documents: list.exactOptional(),
		remove_documents: list.exactOptional(),
		add_blocked_by: list.exactOptional(),
		remove_blocked_by: list.exactOptional(),
		add_related: list.exactOptional(),
		remove_related: list.exactOptional(),
		duplicate_of: text.nullable().exactOptional(),
		keep_status: z.boolean().exactOptional(),
		estimate: estimate.nullable().exactOptional(),
		body: text.exactOptional(),
		criteria: z
			.strictObject({
				section: z.enum(["acceptance_criteria", "definition_of_done"]),
				action: z.enum(["add", "check", "uncheck", "remove"]),
				ids: list.exactOptional(),
				texts: list.exactOptional(),
			})
			.readonly()
			.exactOptional(),
		check: z.boolean().exactOptional(),
		dry_run: z.boolean().exactOptional(),
		// A person's override from the CLI (ADR 0012), with its terminal mark (ADR 0026); MCP's tools never send one.
		override: z
			.strictObject({ reason: text, via: z.enum(["terminal", "cli"]).exactOptional() })
			.readonly()
			.exactOptional(),
		// A reopen's reason and how it was made (ADR 0026); a page's `via` is always `web`.
		reopen: z
			.strictObject({ reason: text.exactOptional(), via: text.exactOptional() })
			.readonly()
			.exactOptional(),
		task_item: z
			.strictObject({ line: z.number(), checked: z.boolean() })
			.readonly()
			.exactOptional(),
		section: z
			.strictObject({ name: text, mode: z.enum(["append", "set"]), text: text })
			.readonly()
			.exactOptional(),
		description: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		holder: holder.exactOptional(),
		actor: text.exactOptional(),
	}),
);

// ADR 0031's bulk edit: the shapes only; core checks the bounds, each value and every item.
const bulkEditIssues = exact<BulkEditIssuesInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		items: z
			.array(
				z
					.strictObject({
						ref: text,
						project: text.exactOptional(),
						expected_revision: text.exactOptional(),
					})
					.readonly(),
			)
			.readonly(),
		change: z
			.strictObject({
				status: text.exactOptional(),
				priority: text.nullable().exactOptional(),
				assignee: text.nullable().exactOptional(),
				delegate: text.nullable().exactOptional(),
				labels: list.nullable().exactOptional(),
				add_labels: list.exactOptional(),
				remove_labels: list.exactOptional(),
				type: text.nullable().exactOptional(),
				milestone: text.nullable().exactOptional(),
				epic: text.nullable().exactOptional(),
				cycle: text.nullable().exactOptional(),
				release: text.nullable().exactOptional(),
			})
			.readonly(),
		dry_run: z.boolean().exactOptional(),
		idempotency_key: text.exactOptional(),
		holder: holder.exactOptional(),
		actor: text.exactOptional(),
		// How a reopen was made (ADR 0026); a page's is always `web`.
		reopen: z.strictObject({ via: text.exactOptional() }).readonly().exactOptional(),
	}),
);

const rankIssue = exact<RankIssueInput>()(
	z.strictObject({
		scope: scope.readonly(),
		ref: text,
		to: z.enum(["top", "bottom", "before", "after", "none"]),
		anchor: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		holder: holder.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const createIssue = exact<CreateIssueInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		title: text,
		parent: text.exactOptional(),
		milestone: text.exactOptional(),
		epic: text.nullable().exactOptional(),
		cycle: text.nullable().exactOptional(),
		release: text.nullable().exactOptional(),
		type: text.exactOptional(),
		status: text.exactOptional(),
		priority: text.exactOptional(),
		assignee: text.exactOptional(),
		delegate: text.exactOptional(),
		labels: list.exactOptional(),
		estimate: estimate.exactOptional(),
		due: text.exactOptional(),
		documents: list.exactOptional(),
		blocked: z.boolean().exactOptional(),
		blocked_type: text.exactOptional(),
		blocked_reason: text.exactOptional(),
		blocked_owner: text.exactOptional(),
		blocked_next_action: text.exactOptional(),
		blocked_by: list.exactOptional(),
		related: list.exactOptional(),
		duplicate_of: text.exactOptional(),
		body: text.exactOptional(),
		description: text.exactOptional(),
		acceptance_criteria: list.exactOptional(),
		idempotency_key: text.exactOptional(),
		dry_run: z.boolean().exactOptional(),
		actor: text.exactOptional(),
	}),
);

// A comment's author is a label, not proof (ADR 0021): no token, so nothing secret. A page leaves it out and the
// service fills it in (SHIP-428); core refuses a token call without one.
const addComment = exact<AddCommentInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		body: text,
		author: z
			.strictObject({
				actor: text,
				via: text,
				agent: text.exactOptional(),
				session: text.exactOptional(),
			})
			.readonly()
			.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

// A review's author and surface (ADR 0026): a page's is set by the service, and a token call's `via` must be the CLI's
// terminal mark, which the dispatch checks before core sees it.
const reviewPlan = exact<ReviewPlanInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		decision: z.enum(["approved", "changes_requested"]),
		plan_revision: text,
		reason: text.exactOptional(),
		author: z
			.strictObject({ actor: text, via: z.enum(["web", "terminal"]) })
			.readonly()
			.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const listReviews = exact<ListReviewsInput>()(
	z.strictObject({ scope: scope.readonly(), ref: text }),
);

// Evidence (ADR 0026): a token call names who records it; a page's author is set by the service. Provenance is never
// taken: core derives it.
const addEvidence = exact<AddEvidenceInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		criteria: z.array(text).readonly(),
		outcome: z.enum(["passed", "failed"]),
		source: text,
		observed: z.boolean().exactOptional(),
		artifact: text.exactOptional(),
		commit: text.exactOptional(),
		body: text.exactOptional(),
		author: z
			.strictObject({
				actor: text,
				via: text,
				agent: text.exactOptional(),
				session: text.exactOptional(),
			})
			.readonly()
			.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const listEvidence = exact<ListEvidenceInput>()(
	z.strictObject({ scope: scope.readonly(), ref: text }),
);

// Requests (ADR 0029): who asks, answers or withdraws, as a comment names it. A page's author is set by the service
// (from SHIP-333.3), and a token call can never claim `via: web`, which the dispatch checks before core sees it.
const requestAuthor = z
	.strictObject({
		actor: text,
		via: text,
		agent: text.exactOptional(),
		session: text.exactOptional(),
	})
	.readonly();

const askRequest = exact<AskRequestInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		kind: z.enum(["question", "decision"]),
		title: text,
		body: text.exactOptional(),
		options: z
			.array(
				z.strictObject({ key: text, label: text, description: text.exactOptional() }).readonly(),
			)
			.readonly()
			.exactOptional(),
		answer_by: z.enum(["person", "anyone"]).exactOptional(),
		to: text.exactOptional(),
		author: requestAuthor,
		idempotency_key: text.exactOptional(),
	}),
);

const showRequest = exact<ShowRequestInput>()(
	z.strictObject({ scope: scope.readonly(), id: text }),
);

const listRequests = exact<ListRequestsInput>()(
	z.strictObject({
		scope: scope.readonly(),
		issue: text.exactOptional(),
		state: z
			.array(z.enum(["pending", "answered", "withdrawn"]))
			.readonly()
			.exactOptional(),
	}),
);

const answerRequest = exact<AnswerRequestInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		id: text,
		request_revision: text,
		option: text.exactOptional(),
		body: text.exactOptional(),
		author: requestAuthor.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const withdrawRequest = exact<WithdrawRequestInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		id: text,
		request_revision: text,
		reason: text.exactOptional(),
		author: requestAuthor.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

// Controls (ADR 0030): who asks or acknowledges is named as a request's author; a page leaves it out (the service
// makes it the local user, with `web`).
const cancelExecution = exact<CancelExecutionInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		reason: text.exactOptional(),
		author: requestAuthor.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const retryExecution = exact<RetryExecutionInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		reason: text.exactOptional(),
		author: requestAuthor.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const showControl = exact<ShowControlInput>()(
	z.strictObject({ scope: scope.readonly(), id: text }),
);

const listControls = exact<ListControlsInput>()(
	z.strictObject({
		scope: scope.readonly(),
		issue: text.exactOptional(),
		execution: text.exactOptional(),
		state: z.array(z.enum(CONTROL_STATES)).readonly().exactOptional(),
		runner: text.exactOptional(),
		instance: text.exactOptional(),
		since: text.exactOptional(),
	}),
);

const ackControl = exact<AckControlInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		id: text,
		outcome: z.enum(CONTROL_OUTCOMES),
		reason: text.exactOptional(),
		runner: text.exactOptional(),
		author: requestAuthor.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const listComments = exact<ListCommentsInput>()(
	z.strictObject({
		scope: scope.readonly(),
		ref: text,
		limit: z.number().exactOptional(),
		offset: z.number().exactOptional(),
	}),
);

// A Git link's author is a label too (ADR 0028); every value is checked again in core.
const addGitLink = exact<AddGitLinkInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		kind: z.enum(["branch", "commit", "pull_request"]).exactOptional(),
		checkout: z.boolean().exactOptional(),
		base: text.exactOptional(),
		link: text.exactOptional(),
		state: z.enum(["open", "merged", "closed"]).exactOptional(),
		merge_commit: text.exactOptional(),
		removed: z.boolean().exactOptional(),
		branch: text.exactOptional(),
		commit: text.exactOptional(),
		url: text.exactOptional(),
		repository: text.exactOptional(),
		remote: text.exactOptional(),
		paths: list.exactOptional(),
		note: text.exactOptional(),
		author: z
			.strictObject({
				actor: text,
				via: text,
				agent: text.exactOptional(),
				session: text.exactOptional(),
			})
			.readonly(),
		idempotency_key: text.exactOptional(),
	}),
);

const listGitLinks = exact<ListGitLinksInput>()(
	z.strictObject({ scope: scope.readonly(), ref: text }),
);

const listMilestones = exact<ListMilestonesInput>()(z.strictObject({ scope: scope.readonly() }));

const showMilestone = exact<ShowMilestoneInput>()(
	z.strictObject({ scope: scope.readonly(), ref: text }),
);

const createMilestone = exact<CreateMilestoneInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		title: text,
		status: text.exactOptional(),
		due: text.exactOptional(),
		body: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const editMilestone = exact<EditMilestoneInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		title: text.exactOptional(),
		status: text.exactOptional(),
		due: text.nullable().exactOptional(),
		body: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const rankMilestone = exact<RankMilestoneInput>()(
	z.strictObject({
		scope: scope.readonly(),
		ref: text,
		to: z.enum(["top", "bottom", "before", "after", "none"]),
		anchor: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const listEpics = exact<ListEpicsInput>()(z.strictObject({ scope: scope.readonly() }));

const showEpic = exact<ShowEpicInput>()(z.strictObject({ scope: scope.readonly(), ref: text }));

const createEpic = exact<CreateEpicInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		title: text,
		status: text.exactOptional(),
		due: text.exactOptional(),
		body: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const editEpic = exact<EditEpicInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		title: text.exactOptional(),
		status: text.exactOptional(),
		due: text.nullable().exactOptional(),
		body: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const listCycles = exact<ListCyclesInput>()(z.strictObject({ scope: scope.readonly() }));

const showCycle = exact<ShowCycleInput>()(z.strictObject({ scope: scope.readonly(), ref: text }));

const createCycle = exact<CreateCycleInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		starts: text.exactOptional(),
		ends: text.exactOptional(),
		title: text.exactOptional(),
		body: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const editCycle = exact<EditCycleInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		title: text.nullable().exactOptional(),
		starts: text.exactOptional(),
		ends: text.exactOptional(),
		body: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const moveUnfinished = exact<MoveUnfinishedInput>()(
	z.strictObject({
		scope: scope.readonly(),
		ref: text,
		to: text.exactOptional(),
		dry_run: z.boolean().exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const listReleases = exact<ListReleasesInput>()(z.strictObject({ scope: scope.readonly() }));

const showRelease = exact<ShowReleaseInput>()(
	z.strictObject({ scope: scope.readonly(), ref: text }),
);

const createRelease = exact<CreateReleaseInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		version: text,
		title: text.exactOptional(),
		due: text.exactOptional(),
		tag: text.exactOptional(),
		url: text.exactOptional(),
		body: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const editRelease = exact<EditReleaseInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		version: text.exactOptional(),
		title: text.nullable().exactOptional(),
		due: text.nullable().exactOptional(),
		tag: text.nullable().exactOptional(),
		url: text.nullable().exactOptional(),
		body: text.exactOptional(),
		status: text.exactOptional(),
		commit: text.exactOptional(),
		repository: text.exactOptional(),
		leave_out: z.boolean().exactOptional(),
		move_open_to: text.exactOptional(),
		reason: text.exactOptional(),
		regenerate_notes: z.boolean().exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const releaseNotes = exact<ReleaseNotesInput>()(
	z.strictObject({ scope: scope.readonly(), ref: text }),
);

const releaseChangelog = exact<ReleaseChangelogInput>()(
	z.strictObject({ scope: scope.readonly() }),
);

// ADR 0030: what runs an attempt, and a workspace as told; core checks every value.
const runner = z.strictObject({
	name: text,
	instance: text.exactOptional(),
	controls: z
		.array(z.enum(EXECUTION_CONTROLS as [ExecutionControl, ...ExecutionControl[]]))
		.readonly()
		.exactOptional(),
});

const workspace = z.strictObject({
	repository: text.exactOptional(),
	branch: text.exactOptional(),
	worktree: text.exactOptional(),
	isolation: z
		.enum(EXECUTION_ISOLATIONS as [ExecutionIsolation, ...ExecutionIsolation[]])
		.exactOptional(),
	paths: list.exactOptional(),
});

const claimIssue = exact<ClaimIssueInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		holder,
		lease_minutes: z.number().exactOptional(),
		start: z.boolean().exactOptional(),
		runner: runner.exactOptional(),
		workspace: workspace.exactOptional(),
		folder: text.exactOptional(),
		dispatch_key: dispatchKey.exactOptional(),
		retry_of: text.exactOptional(),
	}),
);

const nextIssue = exact<NextIssueInput>()(
	z.strictObject({
		scope: scope.readonly(),
		claim: z.boolean().exactOptional(),
		holder: holder.exactOptional(),
		lease_minutes: z.number().exactOptional(),
		start: z.boolean().exactOptional(),
		runner: runner.exactOptional(),
		workspace: workspace.exactOptional(),
		folder: text.exactOptional(),
		dispatch_key: dispatchKey.exactOptional(),
		retry_of: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		agent: text.exactOptional(),
	}),
);

const releaseClaim = exact<ReleaseClaimInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		holder,
		control: text.exactOptional(),
	}),
);

const revokeClaim = exact<RevokeClaimInput>()(
	z.strictObject({ scope: scope.readonly(), ref: text, actor: text }),
);

const resetClaims = exact<ResetClaimsInput>()(
	z.strictObject({ scope: scope.readonly(), actor: text }),
);

const listLiveClaims = exact<ListLiveClaimsInput>()(
	z.strictObject({ scope: scope.readonly().exactOptional() }),
);

const listDocs = exact<ListDocsInput>()(
	z.strictObject({
		scope: scope.readonly(),
		mount: text.exactOptional(),
		series: text.exactOptional(),
		status: text.exactOptional(),
		archived: z.boolean().exactOptional(),
		limit: z.number().exactOptional(),
		cursor: text.exactOptional(),
	}),
);

const showDoc = exact<ShowDocInput>()(z.strictObject({ scope: scope.readonly(), path: text }));

const listDocLinks = exact<ListDocLinksInput>()(
	z.strictObject({
		scope: scope.readonly(),
		problems: z.boolean().exactOptional(),
		limit: z.number().exactOptional(),
		cursor: text.exactOptional(),
	}),
);

const showImage = exact<ShowImageInput>()(
	z.strictObject({ scope: scope.readonly(), src: z.string(), document: text.exactOptional() }),
);

const createDoc = exact<CreateDocInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		path: text,
		series: text.exactOptional(),
		title: text.exactOptional(),
		status: text.exactOptional(),
		body: z.string().exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

// The revision read is required: a write to a document is always guarded (ADR 0017).
const updateDoc = exact<UpdateDocInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		path: text,
		expected_revision: text,
		body: z.string().exactOptional(),
		source: z.string().exactOptional(),
		title: text.nullable().exactOptional(),
		status: text.nullable().exactOptional(),
		date: text.nullable().exactOptional(),
		superseded_by: text.nullable().exactOptional(),
		type: text.nullable().exactOptional(),
		owner: text.nullable().exactOptional(),
		review: z.boolean().exactOptional(),
		archived: z.boolean().exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

// The revision read is required here too (ADR 0027), and the heading's line is a line number.
const appendDoc = exact<AppendDocInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		path: text,
		expected_revision: text,
		heading: text,
		heading_line: z.number().int().positive().exactOptional(),
		text: z.string(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

// A rename applies only the plan whose digest it names, when it names one (ADR 0027).
const renameDoc = exact<RenameDocInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		from: text,
		to: text,
		plan: text.exactOptional(),
		dry_run: z.boolean().exactOptional(),
		allow_broken: z.boolean().exactOptional(),
		actor: text.exactOptional(),
	}),
);

const mountDocs = exact<MountDocsInput>()(
	z.strictObject({
		scope: scope.readonly(),
		path: text,
		key: text.exactOptional(),
		exclude: list.exactOptional(),
		landing: text.exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const unmountDocs = exact<UnmountDocsInput>()(
	z.strictObject({
		scope: scope.readonly(),
		key: text,
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const search = exact<SearchInput>()(
	z.strictObject({
		scope: scope.readonly(),
		query: z.string(),
		kind: z
			.array(z.enum(["issue", "document", "comment"]))
			.readonly()
			.exactOptional(),
		type: text.exactOptional(),
		status: text.exactOptional(),
		label: list.exactOptional(),
		assignee: text.exactOptional(),
		claimed_by: text.exactOptional(),
		facets: z.boolean().exactOptional(),
		all: z.boolean().exactOptional(),
		archived: z.boolean().exactOptional(),
		limit: z.number().exactOptional(),
		offset: z.number().exactOptional(),
	}),
);

const indexStatus = exact<IndexStatusInput>()(z.strictObject({ scope: scope.readonly() }));

const checkHealth = exact<CheckHealthInput>()(
	z.strictObject({
		scope: scope.readonly(),
		all: z.boolean().exactOptional(),
		links: z.boolean().exactOptional(),
	}),
);

const rebuildIndex = exact<RebuildIndexInput>()(z.strictObject({ scope: scope.readonly() }));

const showWorkflow = exact<ShowWorkflowInput>()(z.strictObject({ scope: scope.readonly() }));

const validateWorkflow = exact<ValidateWorkflowInput>()(
	z.strictObject({ scope: scope.readonly(), workflow: text.exactOptional() }),
);

const useWorkflow = exact<UseWorkflowInput>()(
	z.strictObject({
		scope: scope.readonly(),
		workflow: text,
		map: z.record(text, text).readonly().exactOptional(),
		expected_revision: text.exactOptional(),
		idempotency_key: text.exactOptional(),
		holder: holder.exactOptional(),
		actor: text.exactOptional(),
	}),
);

const addAgent = exact<AddAgentInput>()(
	z.strictObject({ name: text, client: text.exactOptional(), notes: text.exactOptional() }),
);

const showAgent = exact<ShowAgentInput>()(z.strictObject({ name: text }));

const removeAgent = exact<RemoveAgentInput>()(z.strictObject({ name: text }));

const startExecution = exact<StartExecutionInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		holder,
		lease_minutes: z.number().exactOptional(),
		runner: runner.exactOptional(),
		workspace: workspace.exactOptional(),
		folder: text.exactOptional(),
		dispatch_key: dispatchKey.exactOptional(),
		retry_of: text.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const listExecutions = exact<ListExecutionsInput>()(
	z.strictObject({
		scope: scope.readonly(),
		issue: text.exactOptional(),
		agent: text.exactOptional(),
		live: z.boolean().exactOptional(),
		limit: z.number().exactOptional(),
		cursor: text.exactOptional(),
	}),
);

const listActivity = exact<ListActivityInput>()(
	z.strictObject({
		scope: scope.readonly(),
		all: z.boolean().exactOptional(),
		actor: text.exactOptional(),
		kind: z
			.array(z.enum(ACTIVITY_KINDS as [ActivityKind, ...ActivityKind[]]))
			.readonly()
			.exactOptional(),
		limit: z.number().exactOptional(),
		cursor: text.exactOptional(),
	}),
);

const showExecution = exact<ShowExecutionInput>()(
	z.strictObject({
		scope: scope.readonly(),
		ref: text,
		limit: z.number().exactOptional(),
		cursor: text.exactOptional(),
	}),
);

const resumeExecution = exact<ResumeExecutionInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		holder,
	}),
);

const postProgress = exact<PostProgressInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		holder,
		phase: text.exactOptional(),
		summary: text.exactOptional(),
		links: list.exactOptional(),
		blocker: text.exactOptional(),
		body: text.exactOptional(),
		checkout: z.boolean().exactOptional(),
		workspace: workspace.exactOptional(),
		folder: text.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const postHandoff = exact<PostHandoffInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		holder,
		branch: text.exactOptional(),
		revision: text.exactOptional(),
		summary: text.exactOptional(),
		done: text.exactOptional(),
		remaining: text.exactOptional(),
		files: list.exactOptional(),
		decisions: text.exactOptional(),
		checks_run: list.exactOptional(),
		problems: text.exactOptional(),
		next_step: text.exactOptional(),
		open_input: text.exactOptional(),
		body: text.exactOptional(),
		checkout: z.boolean().exactOptional(),
		workspace: workspace.exactOptional(),
		folder: text.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

const submitIssue = exact<SubmitIssueInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		ref: text,
		holder,
		summary: text.exactOptional(),
		body: text.exactOptional(),
		revision: text.exactOptional(),
		branch: text.exactOptional(),
		to: text.exactOptional(),
		keep_claim: z.boolean().exactOptional(),
		check: z.boolean().exactOptional(),
		expected_revision: text.exactOptional(),
		folder: text.exactOptional(),
		idempotency_key: text.exactOptional(),
	}),
);

// The Backlog.md import (ADR 0017): its dry run, the import itself (with the dry run's source revision) and its check.
const importBacklog = exact<ImportBacklogInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		folder: text,
		mode: z.enum(["dry_run", "apply", "verify"]),
		source_revision: text.exactOptional(),
		plan_revision: text.exactOptional(),
		completed: z.boolean().exactOptional(),
		actor: text.exactOptional(),
	}),
);

// `import check` (ADR 0019): the bundle to read, relative to the scope's folder.
const checkImportBundle = exact<CheckImportBundleInput>()(
	z.strictObject({
		scope: scope.readonly(),
		bundle: text,
	}),
);

// `export bundle` (SHIP-315.1): the project to export.
const exportBundle = exact<ExportBundleInput>()(
	z.strictObject({
		scope: scope.readonly(),
	}),
);

// `backup create` (ADR 0032): the project, whether the key goes in, and a dry run. No path: the service writes only
// into the data folder's `backups/`.
const createBackup = exact<CreateBackupInput>()(
	z.strictObject({
		scope: scope.readonly(),
		review_key: z.boolean().exactOptional(),
		dry_run: z.boolean().exactOptional(),
	}),
);

// `backup restore` (ADR 0032): the backup the caller names (relative to scope's cwd, read only), a folder name in the
// home and the mode. No path to write: the service restores only into a new folder in the home, and never trusts a key.
// `verify` reads the restored project against the backup and writes nothing (SHIP-345.5).
const restoreBackup = exact<RestoreBackupInput>()(
	z.strictObject({
		scope: scope.readonly(),
		backup: text,
		folder: text.exactOptional(),
		mode: z.enum(["dry_run", "apply", "verify"]),
		actor: text.exactOptional(),
	}),
);

// `project upgrade` (ADR 0032): the project, the mode and, for apply, the dry run's plan revision. Not a browser route.
const upgradeProject = exact<UpgradeProjectInput>()(
	z.strictObject({
		scope: scope.readonly(),
		mode: z.enum(["dry_run", "apply"]),
		plan_revision: text.exactOptional(),
		actor: text.exactOptional(),
	}),
);

// `import bundle` (ADR 0019): its --init, dry run, import (with both revisions the dry run printed) and check.
const importBundle = exact<ImportBundleInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		bundle: text,
		mode: z.enum(["init", "dry_run", "apply", "verify"]),
		name: text.exactOptional(),
		source_revision: text.exactOptional(),
		config_revision: text.exactOptional(),
		plan_revision: text.exactOptional(),
	}),
);

const importFile = exact<ImportFileInput>()(
	z.strictObject({
		allow_secret,
		scope: scope.readonly(),
		reader: z.enum(IMPORT_FILE_READERS),
		file: text,
		mode: z.enum(["init", "dry_run", "apply", "verify"]),
		name: text.exactOptional(),
		source_revision: text.exactOptional(),
		config_revision: text.exactOptional(),
		plan_revision: text.exactOptional(),
	}),
);

const setSettings = exact<SettingsSetInput>()(
	z.strictObject({
		name: text,
		value: z.union([z.number(), text, z.array(text).readonly(), z.null()]),
	}),
);

// `shipfr prune` (ADR 0033): a dry run, or the files and digests it listed. Token only: not a browser route.
const pruneProject = exact<PruneProjectInput>()(
	z.strictObject({
		scope: scope.readonly(),
		dry_run: z.boolean().exactOptional(),
		evidence: z.boolean().exactOptional(),
		executions: z.boolean().exactOptional(),
		older_than_days: z.number().int().exactOptional(),
		expected: z
			.array(z.strictObject({ path: text, sha256: text }).readonly())
			.max(100_000)
			.readonly()
			.exactOptional(),
		actor: text.exactOptional(),
	}),
);

/** Methods that take no input get `{}` as their body. */
const none = z.strictObject({});

/** The body each route accepts, by `ShipfrApi` method. */
export const INPUT_SCHEMAS: Readonly<Record<keyof ShipfrApi, z.ZodType>> = {
	addProject,
	relocateProject,
	detachCheckout,
	archiveProject,
	unarchiveProject: archiveProject,
	unregisterProject: archiveProject,
	bindRepository,
	unbindRepository,
	createProject,
	home: none,
	setHome,
	listProjects: none,
	showProject: scope,
	workspace: none,
	listIssues,
	readyIssues,
	projectHome,
	nextIssue,
	showIssue,
	issueContext,
	editIssue,
	bulkEditIssues,
	createIssue,
	addComment,
	listComments,
	addGitLink,
	listGitLinks,
	reviewPlan,
	listReviews,
	addEvidence,
	listEvidence,
	askRequest,
	showRequest,
	listRequests,
	answerRequest,
	withdrawRequest,
	cancelExecution,
	retryExecution,
	showControl,
	listControls,
	ackControl,
	listMilestones,
	showMilestone,
	createMilestone,
	editMilestone,
	rankMilestone,
	listEpics,
	showEpic,
	createEpic,
	editEpic,
	listViews,
	showView,
	saveView,
	editView,
	removeView,
	listCycles,
	showCycle,
	createCycle,
	editCycle,
	moveUnfinished,
	listReleases,
	showRelease,
	createRelease,
	editRelease,
	releaseNotes,
	releaseChangelog,
	claimIssue,
	renewClaim: claimIssue,
	releaseClaim,
	revokeClaim,
	resetClaims,
	listLiveClaims,
	listDocs,
	showDoc,
	listDocLinks,
	showImage,
	createDoc,
	updateDoc,
	appendDoc,
	renameDoc,
	mountDocs,
	unmountDocs,
	search,
	indexStatus,
	rebuildIndex,
	showWorkflow,
	useWorkflow,
	validateWorkflow,
	listAgents: none,
	addAgent,
	showAgent,
	removeAgent,
	startExecution,
	listExecutions,
	showExecution,
	listActivity,
	resumeExecution,
	postProgress,
	postHandoff,
	submitIssue,
	rankIssue,
	importBacklog,
	checkImportBundle,
	importBundle,
	exportBundle,
	createBackup,
	listBackups: none,
	collectDiagnostics: none,
	checkHealth,
	restoreBackup,
	upgradeProject,
	importFile,
	showSettings: none,
	setSettings,
	pruneProject,
};
