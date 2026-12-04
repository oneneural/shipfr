import type { IssueStatus, IssueSummary, WorkflowState } from "@shipfr/contracts";
import { allowedMoves } from "./edits.ts";
import { filterIssues, groupIssues, type IssueFilter, type IssueGroup } from "./issues.ts";
import { cookieValue } from "./lib/cookies.ts";
import { PRESET_STATES } from "./statuses.ts";

/** How a project's issues show: grouped rows (the default) or a board of status columns (SHIP-289.4, wireframe 02). */
export type IssuesLayout = "list" | "board";

/** The cookie that keeps the choice, per browser, for every project and every service port (`lib/cookies.ts`). */
export const LAYOUT_COOKIE = "shipfr_issues_layout";

/** The board when the cookie says exactly `board`, otherwise the list. */
export function layoutFromCookie(cookies: string): IssuesLayout {
	return cookieValue(cookies, LAYOUT_COOKIE) === "board" ? "board" : "list";
}

/**
 * The board's columns: every state of the workflow in its order, empty ones too since a card may be dropped there (a
 * status filter narrows them to its states), then any other status and "No status" when they hold cards. Cards keep
 * the order they came in, the project's manual order, and the filter's blocked choice.
 */
export function boardColumns<T extends Pick<IssueSummary, "status" | "blocked">>(
	issues: readonly T[],
	states: readonly WorkflowState[] = PRESET_STATES,
	filter: IssueFilter,
): IssueGroup<T>[] {
	const kept = filterIssues(issues, filter);
	const shown =
		filter.states.length === 0
			? states
			: states.filter((state) => filter.states.includes(state.slug));
	const byStatus = new Map(groupIssues(kept, states).map((group) => [group.status, group]));
	const columns: IssueGroup<T>[] = shown.map(
		(state) => byStatus.get(state.slug) ?? { status: state.slug, label: state.label, issues: [] },
	);
	const known = new Set(states.map((state) => state.slug));
	for (const [status, group] of byStatus) {
		if (status === null || !known.has(status)) columns.push(group);
	}
	return columns;
}

/**
 * Whether a card in `from` may be dropped on the column of `to`: a state of the workflow that `from`'s `next` allows
 * (ADR 0020, the status menu's moves), never its own column or one the workflow lacks. The gates are the write's.
 */
export function acceptsDrop(
	states: readonly WorkflowState[],
	from: IssueStatus | null,
	to: IssueStatus | null,
): boolean {
	if (to === null || to === from) return false;
	return allowedMoves(states, from).some((state) => state.slug === to);
}

/**
 * Where Alt and ← or → moves a card in `current`: the nearest column that way (`columns`, the board's statuses in
 * order) whose state the workflow allows. Null when there is none.
 */
export function statusStep(
	states: readonly WorkflowState[],
	columns: readonly (IssueStatus | null)[],
	current: IssueStatus | null,
	direction: "previous" | "next",
): IssueStatus | null {
	const at = columns.indexOf(current);
	if (at < 0) return null;
	const step = direction === "next" ? 1 : -1;
	for (let index = at + step; index >= 0 && index < columns.length; index += step) {
		const status = columns[index] ?? null;
		if (acceptsDrop(states, current, status)) return status;
	}
	return null;
}

/**
 * Where a key moves focus on the board, from the card `current` names (`columns`: each column's card refs): ↑ ↓ (J K)
 * one card in its column, Home and End to its ends; ← → (H L) to the nearest card in place in the next column that
 * has any. Stays at an edge; starts at the first card when none is focused. Null for any other key or an empty board.
 */
export function boardStep(
	columns: readonly (readonly string[])[],
	current: string | null,
	key: string,
): string | null {
	const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];
	const letter = { j: "ArrowDown", k: "ArrowUp", h: "ArrowLeft", l: "ArrowRight" } as const;
	const move = keys.includes(key)
		? key
		: (letter[key.toLowerCase() as keyof typeof letter] as string | undefined);
	if (move === undefined) return null;
	const column = columns.findIndex((cards) => current !== null && cards.includes(current));
	const cards = columns[column];
	if (cards === undefined || current === null)
		return columns.find((each) => each.length > 0)?.[0] ?? null;
	const index = cards.indexOf(current);
	switch (move) {
		case "ArrowUp":
			return cards[Math.max(index - 1, 0)] ?? current;
		case "ArrowDown":
			return cards[Math.min(index + 1, cards.length - 1)] ?? current;
		case "Home":
			return cards[0] ?? current;
		case "End":
			return cards.at(-1) ?? current;
	}
	const step = move === "ArrowRight" ? 1 : -1;
	for (let at = column + step; at >= 0 && at < columns.length; at += step) {
		const next = columns[at];
		if (next !== undefined && next.length > 0)
			return next[Math.min(index, next.length - 1)] ?? current;
	}
	return current;
}

/** What the page announces after a card moves to another column. */
export function movedToText(issue: string, status: string): string {
	return `${issue} moved to ${status}.`;
}
