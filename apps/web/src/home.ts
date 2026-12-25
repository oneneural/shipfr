import {
	type ExecutionSummary,
	type IssueList,
	type IssueListItem,
	PROJECT_HOME_ROWS,
	type Priority,
	type ProjectListItem,
	type ReadyIssue,
	type ReadyList,
	type WorkflowCategory,
	type WorkflowState,
} from "@shipfr/contracts";
import { liveClaim } from "./issues.ts";
import { statusCategory, viewStates } from "./statuses.ts";

/**
 * Home and My work (SHIP-299.4): what needs attention, what is ready next and what changed lately across every project,
 * and the issues assigned to or claimed by the person. Home's come from one read of
 * each project (`projectHome`), My work's from each project's issue list. Plain data, so the rules are tested without a page.
 */

/** How many rows a Home section shows; the rest are counted. As many as `projectHome` gives of each project. */
export const SECTION_ROWS = PROJECT_HOME_ROWS;

/** One project's issues, as its list reads them. */
export interface ProjectIssues {
	readonly project: ProjectListItem;
	readonly list: Pick<IssueList, "issues" | "states">;
}

/** A project ShipFR can't read: its registry state isn't ok, or a read of it failed. */
export interface UnavailableProject {
	readonly project: ProjectListItem;
	/** What is wrong, in words. */
	readonly message: string;
}

/** Why an item needs attention, in Home's order. */
type AttentionKind = "blocked" | "expired" | "review" | "unavailable";

export type AttentionItem =
	| {
			readonly kind: "blocked" | "expired" | "review";
			readonly project: ProjectListItem;
			readonly issue: IssueListItem;
			/** The issue's project's states, to draw its status. */
			readonly states: readonly WorkflowState[];
			/** Why it is here, in words. */
			readonly detail: string;
			/** When it happened, for the row's time: the claim's end, else the file's last change. */
			readonly at: string | null;
	  }
	| {
			readonly kind: "unavailable";
			readonly project: ProjectListItem;
			readonly detail: string;
			readonly at: null;
	  };

const KIND_ORDER: Readonly<Record<AttentionKind, number>> = {
	unavailable: 0,
	blocked: 1,
	expired: 2,
	review: 3,
};

const CLOSED: ReadonlySet<WorkflowCategory> = new Set(["done", "canceled"]);

function categoryOf(
	issue: Pick<IssueListItem, "status">,
	states: readonly WorkflowState[],
): WorkflowCategory | null {
	return issue.status === null ? null : statusCategory(issue.status, viewStates(states));
}

/**
 * Whether a blocked issue waits on a person: its blocker is a decision, or the one who acts next is named and isn't
 * one of the agent profiles (`agents.json`). Compared ignoring case.
 */
export function blockedOnPerson(
	issue: Pick<IssueListItem, "blocked" | "blocked_type" | "blocked_owner">,
	agents: readonly string[],
): boolean {
	if (!issue.blocked) return false;
	if (issue.blocked_type === "decision") return true;
	const owner = issue.blocked_owner?.trim().toLowerCase() ?? "";
	return owner !== "" && !agents.some((agent) => agent.toLowerCase() === owner);
}

/**
 * The issues whose claim's lease ran out with the work unfinished: the newest execution of each issue ended `expired`,
 * the issue is in no done or canceled state, and no one holds it now. A claim taken without an execution leaves no
 * record to read once its lease ends, so it isn't found here.
 */
export function expiredClaims(
	list: Pick<IssueList, "issues" | "states">,
	executions: readonly ExecutionSummary[],
	now: number,
): readonly { readonly issue: IssueListItem; readonly execution: ExecutionSummary }[] {
	const latest = new Map<string, ExecutionSummary>();
	for (const execution of executions) {
		const uid = execution.issue.uid;
		if (uid === null) continue;
		const seen = latest.get(uid);
		if (seen === undefined || startOf(execution) > startOf(seen)) latest.set(uid, execution);
	}
	const found: { issue: IssueListItem; execution: ExecutionSummary }[] = [];
	for (const issue of list.issues) {
		const execution = issue.uid === null ? undefined : latest.get(issue.uid);
		if (execution === undefined || execution.state !== "expired") continue;
		const category = categoryOf(issue, list.states);
		if (category !== null && CLOSED.has(category)) continue;
		if (liveClaim(issue, now) !== null) continue;
		found.push({ issue, execution });
	}
	return found;
}

function startOf(execution: ExecutionSummary): number {
	const at = execution.started_at === null ? Number.NaN : Date.parse(execution.started_at);
	return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

function timeOf(iso: string | null | undefined): number {
	const at = iso == null ? Number.NaN : Date.parse(iso);
	return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/**
 * Everything that needs attention, across projects: projects ShipFR can't read first, then issues blocked on a person,
 * claims whose lease ran out, and issues in review; each kind newest first, an issue once, under its first kind.
 */
export function needsAttention(input: {
	readonly lists: readonly ProjectIssues[];
	/** Each project's ended executions, by project UID. */
	readonly executions: ReadonlyMap<string, readonly ExecutionSummary[]>;
	readonly unavailable: readonly UnavailableProject[];
	readonly agents: readonly string[];
	readonly now: number;
}): readonly AttentionItem[] {
	const items: AttentionItem[] = input.unavailable.map(({ project, message }) => ({
		kind: "unavailable",
		project,
		detail: message,
		at: null,
	}));
	for (const { project, list } of input.lists) {
		const taken = new Set<IssueListItem>();
		const states = list.states;
		for (const issue of list.issues) {
			if (!blockedOnPerson(issue, input.agents)) continue;
			taken.add(issue);
			items.push({
				kind: "blocked",
				project,
				issue,
				states,
				detail: blockedDetail(issue),
				at: issue.updated_at,
			});
		}
		for (const { issue, execution } of expiredClaims(
			list,
			input.executions.get(project.uid) ?? [],
			input.now,
		)) {
			if (taken.has(issue)) continue;
			taken.add(issue);
			const who = execution.actor ?? execution.agent ?? "Its holder";
			items.push({
				kind: "expired",
				project,
				issue,
				states,
				detail: `${who}'s claim ran out with the work unfinished`,
				at: execution.ended_at,
			});
		}
		for (const issue of list.issues) {
			if (taken.has(issue) || categoryOf(issue, states) !== "review") continue;
			const holder = liveClaim(issue, input.now);
			items.push({
				kind: "review",
				project,
				issue,
				states,
				detail: holder === null ? "In review" : `In review, claimed by ${holder.actor}`,
				at: issue.updated_at,
			});
		}
	}
	return items.sort(
		(a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || timeOf(b.at) - timeOf(a.at),
	);
}

function blockedDetail(
	issue: Pick<IssueListItem, "blocked_owner" | "blocked_reason" | "blocked_next_action">,
): string {
	const on =
		issue.blocked_owner === null ? "Blocked on a decision" : `Waits on ${issue.blocked_owner}`;
	const next = issue.blocked_next_action ?? issue.blocked_reason;
	return next === null ? on : `${on}: ${next}`;
}

/** The order of priorities in ready work: urgent first, none last (ADR 0013). */
const PRIORITY_ORDER: Readonly<Record<Priority, number>> = {
	urgent: 0,
	high: 1,
	medium: 2,
	low: 3,
};

function priorityRank(priority: Priority | null): number {
	return priority === null ? 4 : PRIORITY_ORDER[priority];
}

/** One project's ready work as read. */
export interface ProjectReady {
	readonly project: ProjectListItem;
	readonly list: Pick<ReadyList, "issues" | "ready" | "states">;
}

export interface ReadyRow {
	readonly project: ProjectListItem;
	readonly issue: ReadyIssue;
	readonly states: readonly WorkflowState[];
}

/**
 * The next ready work across projects: every project's ready rows by priority, then the projects' order, then each
 * project's own order; and how many issues are ready in all.
 */
export function nextReady(lists: readonly ProjectReady[]): {
	readonly rows: readonly ReadyRow[];
	readonly total: number;
} {
	const rows: (ReadyRow & { readonly at: number; readonly index: number })[] = [];
	let total = 0;
	lists.forEach(({ project, list }, at) => {
		total += list.ready;
		list.issues.forEach((issue, index) => {
			rows.push({ project, issue, states: list.states, at, index });
		});
	});
	rows.sort(
		(a, b) =>
			priorityRank(a.issue.priority) - priorityRank(b.issue.priority) ||
			a.at - b.at ||
			a.index - b.index,
	);
	return { rows: rows.map(({ project, issue, states }) => ({ project, issue, states })), total };
}

export interface IssueRow {
	readonly project: ProjectListItem;
	readonly issue: IssueListItem;
	readonly states: readonly WorkflowState[];
}

/** The issues whose files changed last, across projects, newest first; one with no time is left out. */
export function recentChanges(lists: readonly ProjectIssues[]): readonly IssueRow[] {
	const rows: IssueRow[] = [];
	for (const { project, list } of lists) {
		for (const issue of list.issues) {
			if (timeOf(issue.updated_at) === Number.NEGATIVE_INFINITY) continue;
			rows.push({ project, issue, states: list.states });
		}
	}
	return rows.sort((a, b) => timeOf(b.issue.updated_at) - timeOf(a.issue.updated_at));
}

/** My work's groups, by the state's category, in the order work goes; canceled issues aren't shown. */
export type WorkGroup = "started" | "review" | "unstarted" | "backlog" | "done" | "none";

const WORK_GROUPS: readonly WorkGroup[] = [
	"started",
	"review",
	"unstarted",
	"backlog",
	"done",
	"none",
];

export const WORK_GROUP_LABEL: Readonly<Record<WorkGroup, string>> = {
	started: "In progress",
	review: "In review",
	unstarted: "To do",
	backlog: "Backlog",
	done: "Done",
	none: "No status",
};

/** Whether a name is one of the person's names, ignoring case and surrounding spaces. */
function isMine(name: string | null | undefined, names: readonly string[]): boolean {
	const wanted = name?.trim().toLowerCase() ?? "";
	return wanted !== "" && names.some((each) => each.trim().toLowerCase() === wanted);
}

/** Why an issue is the person's: assigned to them, claimed by them (a live claim), or both. */
type Mine = "assigned" | "claimed" | "both";

export interface WorkRow extends IssueRow {
	readonly mine: Mine;
}

export interface WorkGroupRows {
	readonly group: WorkGroup;
	readonly rows: readonly WorkRow[];
}

/**
 * Every issue across projects assigned to one of the person's names or claimed by one (a live claim), grouped by its
 * state's category in work order (none for a status no state has), each group by priority, then the last change (done
 * by the last change alone).
 * Canceled issues are left out. Groups with no issue are left out.
 */
export function myWork(
	lists: readonly ProjectIssues[],
	names: readonly string[],
	now: number,
): readonly WorkGroupRows[] {
	if (names.length === 0) return [];
	const groups = new Map<WorkGroup, WorkRow[]>();
	for (const { project, list } of lists) {
		for (const issue of list.issues) {
			const assigned = isMine(issue.assignee, names);
			const claimed = isMine(liveClaim(issue, now)?.actor, names);
			if (!assigned && !claimed) continue;
			const category = categoryOf(issue, list.states);
			if (category === "canceled") continue;
			const group: WorkGroup = category ?? "none";
			const mine: Mine = assigned && claimed ? "both" : assigned ? "assigned" : "claimed";
			const rows = groups.get(group) ?? [];
			rows.push({ project, issue, states: list.states, mine });
			groups.set(group, rows);
		}
	}
	return WORK_GROUPS.flatMap((group) => {
		const rows = groups.get(group);
		if (rows === undefined) return [];
		// Done work by its last change; the rest by priority, then the last change.
		rows.sort(
			(a, b) =>
				(group === "done" ? 0 : priorityRank(a.issue.priority) - priorityRank(b.issue.priority)) ||
				timeOf(b.issue.updated_at) - timeOf(a.issue.updated_at),
		);
		return [{ group, rows }];
	});
}

/**
 * When the soonest live claim among these lists ends, as a time; null when none runs. Home reads ended executions
 * again then, so a lease that runs out shows without a reload.
 */
export function soonestExpiry(lists: readonly ProjectIssues[], now: number): number | null {
	let soonest: number | null = null;
	for (const { list } of lists) {
		for (const issue of list.issues) {
			const claim = liveClaim(issue, now);
			if (claim === null) continue;
			const at = Date.parse(claim.expires_at);
			if (soonest === null || at < soonest) soonest = at;
		}
	}
	return soonest;
}

/** How often a page's clock moves on, for relative times and leases. */
const TICK_MS = 60_000;

/** How long the clock waits at `now` before it moves: to just after the soonest lease's end, and a minute at most. */
export function untilTick(soonest: number | null, now: number): number {
	return soonest === null ? TICK_MS : Math.min(TICK_MS, Math.max(0, soonest - now) + 50);
}

/**
 * Whether that lease has ended when the clock moves at `now`. The minute's own tick can be the one that passes the end,
 * and from then on `soonestExpiry` no longer gives it, so every tick asks.
 */
export function leaseEnded(soonest: number | null, now: number): boolean {
	return soonest !== null && soonest <= now;
}
