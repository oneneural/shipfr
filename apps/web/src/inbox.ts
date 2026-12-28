import {
	byInboxTime,
	type ExecutionSummary,
	type InboxExecution,
	type IssueListItem,
	type PlanState,
	type ProjectListItem,
	type RequestList,
	type RequestView,
	requestIsFor,
	resolvedRecently,
	visibleText,
	type WorkflowState,
} from "@shipfr/contracts";
import type { ProjectIssues, UnavailableProject } from "./home.ts";
import { statusCategory, viewStates } from "./statuses.ts";

/**
 * The inbox (SHIP-333.3, ADR 0029 call 9): the requests to people across the projects, pending or resolved lately, and
 * the plans waiting for a person's review. Derived from each project's reads; it stores nothing.
 */

/** Which requests the inbox lists: those waiting, or those answered or withdrawn in the resolved window. */
export type InboxTab = "pending" | "resolved";

/** Whose: every request, or those addressed to one of your names (`me.ts`). */
export type InboxScope = "all" | "mine";

/** A project's requests as read. */
export interface ProjectRequests {
	readonly project: ProjectListItem;
	readonly list: RequestList;
	/** Its live executions' states by execution ID; undefined until read (so an execution isn't called ended early). */
	readonly live: ReadonlyMap<string, "running" | "waiting"> | undefined;
}

export interface RequestRow {
	readonly project: ProjectListItem;
	readonly request: RequestView;
	/** The asker's execution now, for a pending request that names one and once known; null otherwise. */
	readonly execution: InboxExecution | null;
}

/** The requests a tab lists for a scope, latest first. */
export function requestRows(
	reads: readonly ProjectRequests[],
	tab: InboxTab,
	scope: InboxScope,
	me: readonly string[],
	now: number,
): readonly RequestRow[] {
	const rows: RequestRow[] = [];
	for (const { project, list, live } of reads) {
		for (const request of list.requests) {
			if (tab === "pending" ? request.state !== "pending" : !resolvedRecently(request, now))
				continue;
			if (scope === "mine" && !requestIsFor(request, me)) continue;
			const execution = tab === "resolved" ? null : askerExecution(request, live);
			rows.push({ project, request, execution });
		}
	}
	return rows.sort(byInboxTime);
}

/** The live executions' states by ID, from a project's live executions read. */
export function liveStates(
	executions: readonly Pick<ExecutionSummary, "id" | "state">[],
): ReadonlyMap<string, "running" | "waiting"> {
	return new Map(
		executions.flatMap((execution) =>
			execution.state === "running" || execution.state === "waiting"
				? [[execution.id, execution.state] as const]
				: [],
		),
	);
}

/**
 * Where a pending request's asker is: its execution running, waiting or ended. Null for a resolved request, one asked
 * outside an execution, or while the live executions aren't read (so it is never called ended early).
 */
export function askerExecution(
	request: Pick<RequestView, "state" | "execution">,
	live: ReadonlyMap<string, "running" | "waiting"> | undefined,
): InboxExecution | null {
	if (request.state !== "pending" || request.execution === null || live === undefined) return null;
	return live.get(request.execution) ?? "ended";
}

/** How many requests wait across the projects: the sidebar's count. */
export function pendingCount(lists: readonly Pick<ProjectRequests, "list">[]): number {
	let n = 0;
	for (const { list } of lists) for (const r of list.requests) if (r.state === "pending") n += 1;
	return n;
}

/** An issue in a review state, whose plan may wait for a person. */
export interface ReviewCandidate {
	readonly project: ProjectListItem;
	readonly issue: IssueListItem;
	readonly states: readonly WorkflowState[];
}

/**
 * The issues whose plan review the inbox reads (ADR 0029, call 9-A): in a state of the `review` category, with a
 * readable ref. For you: those assigned to one of your names, the person accountable for the issue.
 */
export function reviewCandidates(
	lists: readonly ProjectIssues[],
	scope: InboxScope,
	me: readonly string[],
): readonly ReviewCandidate[] {
	const found: ReviewCandidate[] = [];
	for (const { project, list } of lists) {
		const states = viewStates(list.states);
		for (const issue of list.issues) {
			if (issue.status === null || statusCategory(issue.status, states) !== "review") continue;
			if (issue.id === null && issue.uid === null) continue;
			if (scope === "mine" && !requestIsFor({ to: issue.assignee }, me)) continue;
			found.push({ project, issue, states: list.states });
		}
	}
	return found;
}

/** The plan states that wait for a person's review. */
export function waitsForReview(state: PlanState | undefined): boolean {
	return state === "unreviewed" || state === "stale";
}

/** A request's body as an inbox row previews it: its first lines, without Markdown's blank lines. */
export function preview(body: string | null, lines = 2): string {
	if (body === null) return "";
	return body
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "")
		.slice(0, lines)
		.join(" ");
}

/**
 * Who asked, as a row says it: the actor, and its agent profile when another name. An agent without a profile that
 * asked over MCP says so, since it can ask under the person's own name.
 */
export function askedBy(request: Pick<RequestView, "actor" | "agent" | "via">): string {
	const who = visibleText(request.actor ?? "Someone");
	const agent = request.agent === null ? null : visibleText(request.agent);
	if (agent !== null) return agent === who ? who : `${who} · ${agent}`;
	return request.via?.startsWith("mcp") ? `${who} through MCP` : who;
}

/**
 * Who answered, as a resolved row says it. An answer by the asker's own name that counts came from a person's surface
 * (ADR 0029): an agent asked under the person's name, and the row says that the person answered.
 */
export function answeredBy(request: Pick<RequestView, "actor" | "resolution">): string {
	const { resolution } = request;
	const who = resolution?.actor ?? "Someone";
	return resolution?.counts &&
		resolution.outcome === "answered" &&
		resolution.actor !== null &&
		resolution.actor === request.actor
		? `${who}, a person,`
		: who;
}

/** The asker's execution as a row says it. */
export const EXECUTION_LABEL: Readonly<Record<InboxExecution, string>> = {
	running: "Agent working",
	waiting: "Agent waiting",
	ended: "Execution ended",
};

/** How an answer came, as a resolved row says it. */
export function viaLabel(via: string | null): string {
	if (via === null) return "";
	if (via === "web") return "in the web";
	if (via === "terminal") return "in a terminal";
	if (via === "cli") return "with the CLI";
	if (via.startsWith("mcp")) return "through MCP";
	if (via.startsWith("elicitation")) return "inline in an agent's client";
	return `via ${via}`;
}

/** What a card says of a request whose file changed after its answer or withdrawal: its own words are today's. */
export function changedSince(request: Pick<RequestView, "state">): string {
	return request.state === "withdrawn"
		? "The request changed since it was withdrawn: its title and text are what the file says today."
		: "The request changed since it was answered: its title and text are what the file says today, not what the answer was given to.";
}

/** `/inbox?tab=resolved&for=me`: the tab and the scope, from the URL; the defaults (pending, every request) are left out. */
export interface InboxParams {
	readonly tab?: "resolved";
	readonly for?: "me";
}

export function inboxParams(raw: Record<string, unknown>): InboxParams {
	return {
		...(raw.tab === "resolved" ? { tab: "resolved" as const } : {}),
		...(raw.for === "me" ? { for: "me" as const } : {}),
	};
}

/** What a refused answer or withdrawal says, and whether someone else's resolution won the race. */
export interface RequestProblem {
	readonly text: string;
	/** The service's next step, shown under the text (SHIP-357.12); null when the page's own words say it. */
	readonly hint: string | null;
	/**
	 * True when another resolution counts, so the request is no longer pending and the card gives way to a notice.
	 * False for every other refusal, an ignored resolution file included: the request is still pending.
	 */
	readonly lost: boolean;
}

/**
 * The words for a refused answer or withdrawal (ADR 0029). A stale revision asks for a fresh read. A `request.resolved`
 * whose winner counts names who answered or withdrew it first; one whose resolution file doesn't count (it can't be
 * vouched for, so the request is still pending) gives core's message and hint, which say to remove the file by hand.
 * Any other refusal gives the service's message and its next step.
 */
export function requestProblem(error: {
	readonly code: string;
	readonly message: string;
	readonly hint?: string | undefined;
	readonly details?: Readonly<Record<string, unknown>> | undefined;
}): RequestProblem {
	const { code, message, hint, details } = error;
	if (code === "conflict.stale_revision") {
		return {
			text: "The request changed since this page showed it, so nothing was written. Read it as it is now, then answer.",
			hint: null,
			lost: false,
		};
	}
	if (code === "request.resolved") {
		// The details name the resolution that won: who, and whether it counts.
		const resolution = details?.resolution as
			| { actor?: unknown; counts?: unknown }
			| null
			| undefined;
		if (resolution?.counts === false) {
			return { text: message, hint: hint ?? null, lost: false };
		}
		const who = typeof resolution?.actor === "string" ? resolution.actor : "Someone";
		const verb = details?.state === "withdrawn" ? "withdrew" : "answered";
		return { text: `${who} ${verb} it first, so yours wasn't recorded.`, hint: null, lost: true };
	}
	return { text: message, hint: hint ?? null, lost: false };
}

/**
 * What the inbox can't list, and why, so its warnings say only what is true. A project whose descriptor ShipFR can't
 * read, or whose requests failed to read, leaves out its requests. A readable project whose issues failed to read still
 * lists its requests (a separate read), but not its plans waiting for review, which come from its issues.
 */
export function inboxGaps(
	/** The workspace's unavailable projects: unreadable ones, and readable ones whose issues failed to read. */
	unavailable: readonly UnavailableProject[],
	/** Readable projects whose requests failed to read. */
	failed: readonly UnavailableProject[],
): {
	readonly requests: readonly UnavailableProject[];
	readonly reviews: readonly UnavailableProject[];
} {
	const readable = (gap: UnavailableProject) =>
		gap.project.state === "ok" || gap.project.state === "read_only";
	const requests = [
		...unavailable.filter((gap) => !readable(gap)),
		...failed.filter(
			(gap) => !unavailable.some((each) => !readable(each) && each.project.uid === gap.project.uid),
		),
	];
	const reviews = unavailable.filter(
		(gap) => readable(gap) && !requests.some((each) => each.project.uid === gap.project.uid),
	);
	return { requests, reviews };
}
