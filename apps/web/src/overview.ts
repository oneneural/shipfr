import type {
	IssueList,
	IssueListItem,
	MilestoneSummary,
	WorkflowCategory,
} from "@shipfr/contracts";
import { liveClaim } from "./issues.ts";
import { statusCategory, viewStates } from "./statuses.ts";
import type { ViewParams } from "./view.ts";

/**
 * A project's goals, status and recent progress on its Overview (SHIP-299.5), from reads the web already makes: the
 * project's milestones and its issue list. Plain data, so the rules are tested without a page.
 */

/** How many rows each part of Recent progress shows; the rest are counted. */
const PROGRESS_ROWS = 5;

/**
 * The project's goals: its milestones not marked done, in the list's order (the project's order of milestones). A file whose
 * status can't be read is kept, so a broken milestone never hides.
 */
export function openGoals(milestones: readonly MilestoneSummary[]): readonly MilestoneSummary[] {
	return milestones.filter((milestone) => milestone.status !== "done");
}

/** One status and how many issues are in it. */
interface StatusCount {
	readonly slug: string;
	/** The workflow's label, or the slug for a status the workflow doesn't have. */
	readonly label: string;
	/** Null for a status the workflow doesn't have. */
	readonly category: WorkflowCategory | null;
	readonly count: number;
}

export interface StatusCounts {
	/** Every workflow state in its order, those with no issue included, then any status the workflow doesn't have. */
	readonly states: readonly StatusCount[];
	/** Issues whose status can't be read. */
	readonly unreadable: number;
	readonly blocked: number;
	/** Issues with a live claim by `now`. */
	readonly claimed: number;
	readonly total: number;
}

/** How many of the project's issues are in each state, blocked and claimed (a claim whose lease runs by `now`). */
export function statusCounts(
	list: Pick<IssueList, "issues" | "states">,
	now: number,
): StatusCounts {
	const states = viewStates(list.states);
	const counts = new Map<string, number>();
	let unreadable = 0;
	let blocked = 0;
	let claimed = 0;
	for (const issue of list.issues) {
		if (issue.status === null) unreadable += 1;
		else counts.set(issue.status, (counts.get(issue.status) ?? 0) + 1);
		if (issue.blocked) blocked += 1;
		if (liveClaim(issue, now) !== null) claimed += 1;
	}
	const known = new Set(states.map((state) => state.slug));
	const rows: StatusCount[] = states.map((state) => ({
		slug: state.slug,
		label: state.label,
		category: state.category,
		count: counts.get(state.slug) ?? 0,
	}));
	for (const [slug, count] of counts) {
		if (!known.has(slug)) rows.push({ slug, label: slug, category: null, count });
	}
	return { states: rows, unreadable, blocked, claimed, total: list.issues.length };
}

/** Where each count opens, under `/projects/$ref`: the list filtered to a state or to claims, or the Blocked view. */
export const statusLinks = {
	state: (slug: string) =>
		({ to: "/projects/$ref", search: { state: slug } satisfies ViewParams }) as const,
	blocked: { to: "/projects/$ref/blocked", search: {} satisfies ViewParams },
	claimed: { to: "/projects/$ref", search: { claimed: "yes" } satisfies ViewParams },
} as const;

export interface RecentProgress {
	/** The issues in a done state whose files changed last, newest first: when each was moved to Done, or since. */
	readonly done: readonly IssueListItem[];
	/** Every other issue whose file changed last, newest first. */
	readonly changed: readonly IssueListItem[];
	readonly doneTotal: number;
	readonly changedTotal: number;
}

function timeOf(iso: string | null | undefined): number {
	const at = iso == null ? Number.NaN : Date.parse(iso);
	return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/**
 * The project's recent progress: the issues done last, then its other latest changes, each newest first and at most
 * `rows` of each. The list read carries no time an issue entered Done, so its file's last change (`updated_at`) stands
 * for it; an issue with no time is left out.
 */
export function recentProgress(
	list: Pick<IssueList, "issues" | "states">,
	rows: number = PROGRESS_ROWS,
): RecentProgress {
	const states = viewStates(list.states);
	const done: IssueListItem[] = [];
	const changed: IssueListItem[] = [];
	for (const issue of list.issues) {
		if (timeOf(issue.updated_at) === Number.NEGATIVE_INFINITY) continue;
		const category = issue.status === null ? null : statusCategory(issue.status, states);
		(category === "done" ? done : changed).push(issue);
	}
	const newest = (a: IssueListItem, b: IssueListItem): number =>
		timeOf(b.updated_at) - timeOf(a.updated_at);
	done.sort(newest);
	changed.sort(newest);
	return {
		done: done.slice(0, rows),
		changed: changed.slice(0, rows),
		doneTotal: done.length,
		changedTotal: changed.length,
	};
}
