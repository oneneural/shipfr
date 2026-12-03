import type { Scope } from "./api.ts";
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
	/** The revision of the file's bytes, to pass to an edit as `expected_revision`. */
	readonly revision: string;
	/** How many entries `blocked_by` holds; every one is done, or the issue wouldn't be ready. */
	readonly prerequisites: number;
}

/**
 * Why an issue isn't ready, counted once under its first reason in this order (ADR 0013, call 5): its file is
 * invalid; its state isn't in the `unstarted` category; it is blocked; it waits on a prerequisite that isn't done;
 * someone holds a live claim on it.
 */
export type ReadyExclusion = "invalid" | "state" | "blocked" | "waiting" | "claimed";

export const READY_EXCLUSIONS: readonly ReadyExclusion[] = [
	"invalid",
	"state",
	"blocked",
	"waiting",
	"claimed",
];

/** A project's ready work: one page of it, how many issues are ready in all, and what was left out and why. */
export interface ReadyList {
	readonly project: ProjectRef;
	/** By priority (urgent first, none last), then readable number, then UID. */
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
