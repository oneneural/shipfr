import type { Scope } from "./api.ts";
import type { ClaimHolder, ClaimView } from "./claim.ts";
import type {
	ExecutionChange,
	ExecutionRunnerInput,
	ExecutionWorkspaceInput,
} from "./execution.ts";
import type { CriteriaProgress, IssueStatus, Priority, ProjectRef } from "./issue.ts";
import type { WorkflowState } from "./workflow.ts";

/** How many ready issues a page gives when it isn't told, and the most it gives at once (ADR 0013). */
export const READY_PAGE_DEFAULT = 20;
export const READY_PAGE_MAX = 100;

/** Asks for a project's ready work (ADR 0013): the issues free to take, in their order, one page at a time. */
export interface ReadyIssuesInput {
	readonly scope: Scope;
	/** How many issues to return, 1 to `READY_PAGE_MAX`; `READY_PAGE_DEFAULT` when left out. */
	readonly limit?: number;
	/** `next_cursor` from the previous page of the same project's ready work; the start when left out. */
	readonly cursor?: string;
}

/**
 * One ready issue, bounded: no body, no diagnostics (a ready issue is valid). `issue show` expands one by its ID.
 * Every value is the file's, so `uid`, `id`, `title` and `status` are never null here.
 */
export interface ReadyIssue {
	readonly uid: string;
	readonly id: string;
	readonly title: string;
	/** The state's slug, in the `unstarted` category. */
	readonly status: IssueStatus;
	/** How the workflow names that state, such as `To Do` or `Ready`. */
	readonly status_label: string;
	readonly priority: Priority | null;
	readonly labels: readonly string[];
	readonly criteria_progress: CriteriaProgress | null;
	/** Its stored rank (ADR 0018), or null when it sorts at its readable number. Absent from a service older than v0.11. */
	readonly rank?: string | null;
	/** The revision of the file's bytes, to pass to an edit as `expected_revision`. */
	readonly revision: string;
	/** How many entries `blocked_by` holds; every one is done, or the issue wouldn't be ready. */
	readonly prerequisites: number;
}

/**
 * Why an issue isn't ready, counted once under its first reason in this order (ADR 0013, call 5): its file is
 * invalid; its state isn't in the `unstarted` category; it is blocked; it waits on a prerequisite that isn't done;
 * one of its sub-issues isn't done (SHIP-286; absent from a service older than v0.11); someone holds a live claim on
 * it.
 */
export type ReadyExclusion = "invalid" | "state" | "blocked" | "waiting" | "sub_issues" | "claimed";

export const READY_EXCLUSIONS: readonly ReadyExclusion[] = [
	"invalid",
	"state",
	"blocked",
	"waiting",
	"sub_issues",
	"claimed",
];

/** A project's ready work: one page of it, how many issues are ready in all, and what was left out and why. */
export interface ReadyList {
	readonly project: ProjectRef;
	/** By priority (urgent first, none last), then the manual order (ADR 0018: rank, else the readable number), then readable number and UID. */
	readonly issues: readonly ReadyIssue[];
	/** How many issues of the whole project are ready, on every page. */
	readonly ready: number;
	/** The issues of the whole project left out, each counted once under its first reason. */
	readonly excluded: Readonly<Record<ReadyExclusion, number>>;
	/** The cursor for the next page, or null on the last. A keyset cursor: a claim between pages shifts nothing. */
	readonly next_cursor: string | null;
	/** The project's workflow states, in workflow order. */
	readonly states: readonly WorkflowState[];
}

/**
 * Takes the next ready issue (ADR 0013, `issue next`): the first row of the project's ready work. With `claim`, the
 * pick and the claim are one step under the project lock, so two callers never get the same issue.
 */
export interface NextIssueInput {
	readonly scope: Scope;
	/** Claim the issue for `holder` in the same step; the status never changes. Read-only when left out. */
	readonly claim?: boolean;
	/** Who claims it (as for `issue claim`); required with `claim`. Not part of the idempotency comparison. */
	readonly holder?: ClaimHolder;
	/** How long the lease lasts from now, with `claim`: 1 to 1440 minutes; 60 when left out. */
	readonly lease_minutes?: number;
	/**
	 * With `claim`, a key that makes the call safe to send again (as for writes): a second call with the same key and
	 * input returns the first call's issue and claim and claims nothing more; with other input it fails with
	 * `conflict.idempotency_reused`.
	 */
	readonly idempotency_key?: string;
	/** With `claim`, also open an execution under the claim (ADR 0014), as `execution start` does. */
	readonly start?: boolean;
	/**
	 * The asking session's agent profile (ADR 0029, call 8): an issue delegated to another profile is skipped, as
	 * `delegated`. Without one nothing is skipped for its delegate. With `claim`, `holder.agent` is used when this is absent.
	 */
	readonly agent?: string;
	/** With `start`: the attempt's runner (ADR 0030). */
	readonly runner?: ExecutionRunnerInput;
	/** With `start`: the workspace as told, instead of the checkout read in the caller's folder (ADR 0030). */
	readonly workspace?: ExecutionWorkspaceInput;
	/** With `start`: the folder to read the checkout in, instead of the caller's (ADR 0030). */
	readonly folder?: string;
	/** With `start`: names the attempt for good; a start with a key an attempt has returns it (ADR 0030). */
	readonly dispatch_key?: string;
	/** With `start`: the attempt this one retries, by ID, an execution of the same issue (ADR 0030). */
	readonly retry_of?: string;
}

/** The next ready issue: its row as `issue ready` gives it, and the claim taken on it (null without `claim`). */
export interface NextIssue {
	readonly project: ProjectRef;
	/**
	 * The issue picked; for an attempt a dispatch key already names (ADR 0030), its issue as it is now, ready or not,
	 * or null when its file can't be read now (gone, invalid or two files with its UID): the attempt names it.
	 */
	readonly issue: ReadyIssue | null;
	/** The caller's claim, from the same step; null when it only looked. */
	readonly claim: ClaimView | null;
	/** The execution opened under the claim, with `start`; absent otherwise. */
	readonly execution?: ExecutionChange;
}
