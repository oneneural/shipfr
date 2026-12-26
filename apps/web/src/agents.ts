import type {
	ClaimView,
	ExecutionSummary,
	IssueListItem,
	ProjectListItem,
	WorkflowState,
} from "@shipfr/contracts";
import { blockedOnPerson, type ProjectIssues } from "./home.ts";
import { liveClaim } from "./issues.ts";

/**
 * The agents view's rules (SHIP-314.1), as plain data so they are tested without a page: who works on what from the
 * projects' live claims and live executions, how long since each was last heard from, whether it waits on a person,
 * and the handoffs and submits that ended lately. A heartbeat proves only that the agent called: the view shows its
 * age, never "working" from it.
 */

/** After this long with no word, a running agent is called quiet. */
export const QUIET_MS = 10 * 60_000;

/** Whether an agent last heard from at `heartbeat` is quiet; one never heard from is. */
export function isQuiet(heartbeat: string | null, now: number): boolean {
	return heartbeat === null || now - Date.parse(heartbeat) >= QUIET_MS;
}

/** How many ended handoffs and submits the view lists. */
const RECENT_ROWS = 10;

/** One live claim, with the execution under it when there is one. */
export interface AgentRow {
	readonly key: string;
	readonly project: ProjectListItem;
	readonly states: readonly WorkflowState[];
	readonly issue: IssueListItem;
	readonly claim: ClaimView;
	/** The live execution on the issue, by the claim's holder; null for a claim taken without one. */
	readonly execution: ExecutionSummary | null;
	/** When it was last heard from: the execution's last update, else the claim's last renewal. */
	readonly heartbeat: string;
	/** Waiting on a person: its execution waits on an answer, or the issue is blocked on a person. */
	readonly waiting: boolean;
	/** What it waits on, when it says. */
	readonly question: string | null;
	/** Running with no word for `QUIET_MS` or more. */
	readonly quiet: boolean;
}

/**
 * Every live claim across `lists`, joined with the live execution on its issue. Rows that wait on a person come first,
 * then by holder, then by the lease's end.
 */
export function agentRows(
	lists: readonly ProjectIssues[],
	live: ReadonlyMap<string, readonly ExecutionSummary[]>,
	agents: readonly string[],
	now: number,
): readonly AgentRow[] {
	const rows: AgentRow[] = [];
	for (const { project, list } of lists) {
		const byIssue = new Map<string, ExecutionSummary>();
		for (const execution of live.get(project.uid) ?? []) {
			if (execution.state !== "running" && execution.state !== "waiting") continue;
			if (execution.issue.uid !== null) byIssue.set(execution.issue.uid, execution);
		}
		for (const issue of list.issues) {
			const claim = liveClaim(issue, now);
			if (claim === null) continue;
			const found = issue.uid === null ? undefined : byIssue.get(issue.uid);
			const execution = found !== undefined && found.actor === claim.actor ? found : null;
			const heartbeat = later(execution?.last_update ?? null, claim.renewed_at);
			const blocked = blockedOnPerson(issue, agents);
			const waiting = execution?.state === "waiting" || blocked;
			rows.push({
				key: `${project.uid} ${issue.uid ?? issue.file}`,
				project,
				states: list.states,
				issue,
				claim,
				execution,
				heartbeat,
				waiting,
				question: execution?.blocker ?? (blocked ? issue.blocked_reason : null),
				quiet: !waiting && isQuiet(heartbeat, now),
			});
		}
	}
	return rows.sort(
		(a, b) =>
			Number(b.waiting) - Number(a.waiting) ||
			a.claim.actor.localeCompare(b.claim.actor) ||
			Date.parse(a.claim.expires_at) - Date.parse(b.claim.expires_at),
	);
}

/** An ended handoff or submit, with its project. */
export interface RecentRow {
	readonly key: string;
	readonly project: ProjectListItem;
	readonly execution: ExecutionSummary;
	/** `submitted` for a submit; `handoff` for an execution whose last word was a handoff. */
	readonly kind: "submitted" | "handoff";
	/** When it ended, else its last update. */
	readonly at: string | null;
}

/** The newest ended executions that submitted or handed off, newest first, at most `RECENT_ROWS`. */
export function recentRows(
	projects: readonly ProjectListItem[],
	ended: ReadonlyMap<string, readonly ExecutionSummary[]>,
): readonly RecentRow[] {
	const rows: RecentRow[] = [];
	for (const project of projects) {
		for (const execution of ended.get(project.uid) ?? []) {
			if (execution.state === "running" || execution.state === "waiting") continue;
			const kind =
				execution.state === "submitted"
					? "submitted"
					: execution.latest?.kind === "handoff"
						? "handoff"
						: null;
			if (kind === null) continue;
			rows.push({
				key: `${project.uid} ${execution.uid ?? execution.file}`,
				project,
				execution,
				kind,
				at: execution.ended_at ?? execution.last_update,
			});
		}
	}
	return rows
		.sort((a, b) => (b.at === null ? 0 : Date.parse(b.at)) - (a.at === null ? 0 : Date.parse(a.at)))
		.slice(0, RECENT_ROWS);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago a heartbeat was, to the second while it is recent: `12 s ago`, `4 m ago`, `2 h ago`, `3 d ago`. */
export function heartbeatAgo(iso: string, now: number): string {
	const ago = Math.max(0, now - Date.parse(iso));
	if (ago < MINUTE) return `${Math.floor(ago / 1000)} s ago`;
	if (ago < HOUR) return `${Math.floor(ago / MINUTE)} m ago`;
	if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
	return `${Math.floor(ago / DAY)} d ago`;
}

/** How long a quiet agent has said nothing, for its state: `No word for 14 m`. */
export function quietFor(iso: string, now: number): string {
	return `No word for ${heartbeatAgo(iso, now).replace(/ ago$/, "")}`;
}

function later(a: string | null, b: string): string {
	if (a === null) return b;
	return Date.parse(a) >= Date.parse(b) ? a : b;
}
