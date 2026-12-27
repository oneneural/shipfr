import type { Outcome } from "@shipfr/contracts";
import {
	applyBodyLines,
	type BodyLineEdit,
	bodyLines,
	coveringBlock,
	type Description,
	openFenceIn,
	readDescription,
} from "@shipfr/markdown";
import { diffLines } from "./line-diff.ts";
import { failure, success } from "./outcome.ts";
import type { SectionTarget } from "./sections.ts";

/** Why a description replaces only at a revision, in `revisionRequired`'s words. */
export const DESCRIPTION_REPLACES = "Setting the description replaces text you must have read";

/** Checks a new description before anything is read for writing: text without NUL; `""` empties it. */
export function parseDescription(given: unknown): Outcome<string> {
	if (typeof given !== "string" || given.includes("\0")) {
		return failure("invalid_input", "The description must be text without NUL characters.", {
			details: { field: "description" },
		});
	}
	return success(given);
}

/** The line edits a new description makes, and the body after them (its new lines as `applyBodyLines` ends them here). */
export interface PlannedDescription {
	readonly lines: readonly BodyLineEdit[];
	readonly body: string;
}

/**
 * Plans a new description (SHIP-427): the lines that differ from the ones the file has, and no other byte. The blank
 * lines around the description aren't its own, so they stay, also when it is emptied, and those around the text given
 * are dropped. Where there was none, the text goes after the body's first blank line, with one before a heading that
 * would follow it directly.
 *
 * Read again from the new body, the description must be the text given. So a heading that starts one of the sections
 * read apart, and a code block or an HTML block left open, are refused: each would take over text that isn't the
 * description's. A description that already runs into an open code block is the rest of the file (`readDescription`),
 * and its new text is written as given, so the block can be closed.
 */
export function planDescription(
	body: string,
	text: string,
	target: SectionTarget,
): Outcome<PlannedDescription> {
	const before = readDescription(body);
	const given = text.split(/\r?\n/);
	const blank = (line: string | undefined): boolean => (line ?? "").trim() === "";
	let first = 0;
	let last = given.length;
	while (first < last && blank(given[first])) first += 1;
	while (last > first && blank(given[last - 1])) last -= 1;
	const next = given.slice(first, last);
	const wasOpen = openFenceIn(before.text) !== null;
	if (!wasOpen) {
		const open = openFenceIn(next.join("\n"));
		if (open !== null) {
			return refused(
				"unclosed_fence",
				first + open.line,
				`The code block that starts on line ${first + open.line} of the text is never closed, so it would take in the rest of the issue. Nothing was written.`,
				`End it with a line of only ${open.mark}.`,
			);
		}
		const html = openBlock(next.join("\n"));
		if (html !== null && openBlock(before.text) === null) {
			return refused(
				"unclosed_html",
				first + html + 1,
				`The HTML that starts on line ${first + html + 1} of the text is never closed, so it would hide the rest of the issue. Nothing was written.`,
				"Close it, such as a comment with -->.",
			);
		}
	}
	const lines = editsOf(before, next);
	if (lines.length === 0) return success({ lines, body });
	const applied = applyBodyLines(body, lines, "\n");
	if (!applied.ok) {
		return failure(
			"invalid_input",
			"The text holds a carriage return that isn't part of a line ending, which ShipFR doesn't write into a changed line. Nothing was written.",
			{
				hint: "Remove it, or change that line in an editor.",
				details: { field: "description", reason: "carriage_return" },
			},
		);
	}
	const after = readDescription(applied.body);
	if (!wasOpen && after.text !== next.join("\n")) {
		const line = after.limit - startOf(before) + first + 1;
		return after.section === null
			? failure(
					"edit.refused",
					`${target.shown} (${target.file}) can't have its description written by changing only its lines, so nothing was written.`,
					{ hint: "Edit it in an editor.", details: { file: target.file } },
				)
			: refused(
					"section_heading",
					line,
					`Line ${line} of the text, ## ${after.section}, would start the issue's own ${after.section} section, so what follows it would leave the description. Nothing was written.`,
					"Use ### for a heading of that name, or another name.",
				);
	}
	return success({ lines, body: applied.body });
}

function refused(
	reason: "section_heading" | "unclosed_fence" | "unclosed_html",
	line: number,
	message: string,
	hint: string,
): Outcome<never> {
	return failure("invalid_input", message, {
		hint,
		details: { field: "description", reason, line },
	});
}

/** The line (from 0) of a block the text leaves open, which would take in a heading put after it; null for none. */
function openBlock(text: string): number | null {
	if (text === "") return null;
	return coveringBlock(`${text}\n\n## Next\n`, bodyLines(text).length + 1);
}

/** The body's line the new text's first line goes on. */
function startOf(before: Description): number {
	return before.text === "" ? Math.min(before.limit, 1) : before.from;
}

function editsOf(before: Description, next: readonly string[]): BodyLineEdit[] {
	const now = before.text === "" ? [] : before.text.split("\n");
	const start = startOf(before);
	if (now.length === 0) {
		if (next.length === 0) return [];
		// A heading right after the text gets the blank line between them; blank lines already there stay.
		const heading = before.section !== null && before.limit === start;
		return [{ kind: "insert", before: start, lines: [...next, ...(heading ? [""] : [])] }];
	}
	let head = 0;
	while (head < now.length && head < next.length && now[head] === next[head]) head += 1;
	let tail = 0;
	const room = Math.min(now.length, next.length) - head;
	while (tail < room && now[now.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
	const edits: BodyLineEdit[] = [];
	let at = start + head;
	let removed: string[] = [];
	let added: string[] = [];
	const flush = (): void => {
		const from = at - removed.length;
		if (removed.length === added.length) {
			for (const [i, line] of added.entries()) {
				edits.push(spliceOf(from + i, removed[i] ?? "", line));
			}
		} else if (removed.length === 0) edits.push({ kind: "insert", before: at, lines: added });
		else edits.push({ kind: "replace", from, to: at, lines: added });
		removed = [];
		added = [];
	};
	const middle = diffLines(
		now.slice(head, now.length - tail),
		next.slice(head, next.length - tail),
	);
	for (const { op, text } of middle) {
		if (op === " ") {
			flush();
			at += 1;
		} else if (op === "-") {
			removed.push(text);
			at += 1;
		} else added.push(text);
	}
	flush();
	return edits;
}

/** One line changed where it differs, so a character ShipFR never writes (a lone CR) stays where it was. */
function spliceOf(line: number, was: string, now: string): BodyLineEdit {
	const room = Math.min(was.length, now.length);
	let head = 0;
	while (head < room && was[head] === now[head]) head += 1;
	let tail = 0;
	while (tail < room - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) {
		tail += 1;
	}
	return {
		kind: "splice",
		line,
		start: head,
		end: was.length - tail,
		text: now.slice(head, now.length - tail),
	};
}
