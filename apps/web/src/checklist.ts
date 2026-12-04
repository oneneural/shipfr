import type { CriteriaList, IssueShow, ShipfrError } from "@shipfr/contracts";
import { unreachableText } from "./edits.ts";

/**
 * A task-list item's first line as core reads it (packages/core/src/task-items.ts): optional block-quote markers, any
 * indent, a bullet or an ordered marker, spaces, then the box and a space or tab. The first group runs up to the `[`.
 */
const TASK_ITEM = /^((?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|[0-9]{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t])/;

/**
 * The issue as it reads once the box on file line `line` says `checked` (SHIP-271.8): the one character in the body,
 * the criterion's checked state and each progress count. What the page shows at once while the write is on its way,
 * and how it is put back on a refusal. Null when that line holds no box.
 */
export function tickedShow(show: IssueShow, line: number, checked: boolean): IssueShow | null {
	const { issue } = show;
	if (issue.body === null || issue.body_line === null) return null;
	const index = line - issue.body_line;
	const lines = issue.body.split("\n");
	const text = index >= 0 ? lines[index] : undefined;
	const match = text === undefined ? null : TASK_ITEM.exec(text);
	if (text === undefined || match === null) return null;
	const column = (match[1] ?? "").length + 1;
	lines[index] = `${text.slice(0, column)}${checked ? "x" : " "}${text.slice(column + 1)}`;
	const criteria =
		issue.criteria === null
			? null
			: {
					...issue.criteria,
					acceptance_criteria: retick(issue.criteria.acceptance_criteria, line, checked),
					definition_of_done: retick(issue.criteria.definition_of_done, line, checked),
				};
	return {
		...show,
		issue: {
			...issue,
			body: lines.join("\n"),
			criteria,
			criteria_progress:
				criteria === null || issue.criteria_progress === null
					? issue.criteria_progress
					: {
							acceptance_criteria: progress(criteria.acceptance_criteria),
							definition_of_done: progress(criteria.definition_of_done),
						},
		},
	};
}

function retick(list: CriteriaList, line: number, checked: boolean): CriteriaList {
	if (!list.items.some((item) => item.line === line)) return list;
	const items = list.items.map((item) => (item.line === line ? { ...item, checked } : item));
	return { ...list, items, ...progress({ ...list, items }) };
}

function progress(list: CriteriaList): { checked: number; total: number } {
	const live = list.items.filter((item) => !item.removed);
	return { checked: live.filter((item) => item.checked).length, total: live.length };
}

/** What became of a box the page tried to set, for the notice above the body. */
export type TickRefusal =
	/** The file changed since the page read it: nothing was written, and the page reads it again. */
	| { readonly kind: "stale"; readonly message: string }
	/** Someone else holds the issue's claim, so its criteria are theirs to tick. */
	| { readonly kind: "claimed"; readonly message: string }
	| { readonly kind: "failed"; readonly message: string };

/** The words for a refused box: `issue` is the issue's ID, `item` the criterion's ID or null for another item. */
export function tickRefusal(error: ShipfrError, issue: string, item: string | null): TickRefusal {
	if (error.code === "conflict.stale_revision") {
		return {
			kind: "stale",
			message: `${issue} changed since this page read it, so the box wasn't changed. It now shows the latest.`,
		};
	}
	if (error.code === "conflict.claim_held") {
		const actor = typeof error.details?.actor === "string" ? error.details.actor : "someone";
		const via = typeof error.details?.via === "string" ? ` (${error.details.via})` : "";
		return {
			kind: "claimed",
			message: `${actor}${via} holds ${issue}'s claim, so only they can tick ${item ?? "its criteria"}.`,
		};
	}
	return { kind: "failed", message: unreachableText(error) ?? error.message };
}
