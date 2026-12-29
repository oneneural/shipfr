import type { Outcome, TaskItemInput } from "@shipfr/contracts";
import { CRITERIA_SECTION_LABEL } from "@shipfr/contracts";
import type { BodyLineEdit } from "@shipfr/markdown";
import type { ReadCriteria } from "./criteria.ts";
import { failure, success } from "./outcome.ts";

/** A task item asked for by its file line, its form checked. */
export interface TaskItemAsk {
	readonly line: number;
	readonly checked: boolean;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/**
 * A GFM task-list item's first line: optional block-quote markers, any indent, a bullet (`-`, `*`, `+`) or an ordered
 * marker (`1.`, `1)`), spaces, then the box and a space or tab. The first group runs up to the `[`. The blanks after a
 * quote marker are read in one place only: with two, the time doubles with each marker.
 */
const TASK_ITEM = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|[0-9]{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t])/;

/** Checks a task item's form: a positive whole line number and a boolean. */
export function parseTaskItemAsk(given: TaskItemInput): Outcome<TaskItemAsk> {
	if (typeof given !== "object" || given === null) {
		return failure("invalid_input", "`task_item` must give a line and whether to check it.", {
			details: { field: "task_item" },
		});
	}
	const { line, checked } = given;
	if (typeof line !== "number" || !Number.isInteger(line) || line < 1) {
		return failure(
			"invalid_input",
			`${JSON.stringify(line)} is not a line: give the item's line in the file, from 1.`,
			{ details: { field: "task_item.line", value: line } },
		);
	}
	if (typeof checked !== "boolean") {
		return failure("invalid_input", "`task_item.checked` must be true or false.", {
			details: { field: "task_item.checked", value: checked },
		});
	}
	return success({ line, checked });
}

/** What setting one box does: the one-character splice, or nothing when the box already says so. */
export interface TaskItemPlan {
	readonly lines: readonly BodyLineEdit[];
}

/**
 * Plans setting the box of the task item on a file line (SHIP-271.8), against the body as read under the lock.
 * `bodyLine` is the file line the body starts on. The line must be a task item outside fenced code; a removed
 * acceptance criterion or Definition of Done item (struck through) can't be checked, as a criteria command can't
 * (ADR 0012). The edit is the one character between the brackets, as for a criteria check.
 */
export function planTaskItem(
	read: ReadCriteria,
	bodyLine: number,
	ask: TaskItemAsk,
	shown: string,
): Outcome<TaskItemPlan> {
	const index = ask.line - bodyLine;
	const text = index >= 0 ? read.lines[index] : undefined;
	const match = text === undefined || inFence(read.lines, index) ? null : TASK_ITEM.exec(text);
	if (match === null) {
		return failure(
			"invalid_input",
			`Line ${ask.line} of ${shown} is not a task-list item (such as \`- [ ] text\`), so it has no box to set. Nothing was written.`,
			{
				hint: `\`shipfr issue show ${shown}\` shows the body as it is now.`,
				details: { field: "task_item.line", value: ask.line },
			},
		);
	}
	const criterion = read.items.find((item) => item.line === index);
	if (criterion?.removed) {
		const name = criterion.id ?? `The item on line ${ask.line}`;
		return failure(
			"not_found.criterion",
			`${shown}'s ${name} under ${CRITERIA_SECTION_LABEL[criterion.section]} was removed (struck through), so it can't be changed. Nothing was written.`,
			{
				hint: "Add the item again if it is needed: it gets a new ID.",
				details: { id: criterion.id ?? "", section: criterion.section, reason: "removed" },
			},
		);
	}
	const column = (match[1] ?? "").length + 1;
	const checked = match[2] !== " ";
	if (checked === ask.checked) return success({ lines: [] });
	return success({
		lines: [
			{
				kind: "splice",
				line: index,
				start: column,
				end: column + 1,
				text: ask.checked ? "x" : " ",
			},
		],
	});
}

/** Whether a body line is inside fenced code (or is a fence line itself), as `readCriteria` tells them apart. */
function inFence(lines: readonly string[], index: number): boolean {
	let fence: string | null = null;
	for (let i = 0; i <= index; i += 1) {
		const line = lines[i] ?? "";
		const opener = FENCE.exec(line)?.[1];
		if (fence !== null) {
			if (i === index) return true;
			if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length) {
				if (line.slice(line.indexOf(opener) + opener.length).trim() === "") fence = null;
			}
			continue;
		}
		if (opener !== undefined) {
			if (i === index) return true;
			fence = opener;
		}
	}
	return false;
}
