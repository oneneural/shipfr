import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as plainOf } from "mdast-util-to-string";

/**
 * A heading written in a Markdown body (ADR 0027, append under a heading): an ATX heading (`## Install`) or a setext one
 * (a line underlined with `=` or `-`), at the top level of the body. Positions are in the body as given, so they place
 * the heading in the file once the frontmatter before the body is counted.
 */
export interface BodyHeading {
	/** 1 to 6; a setext heading underlined with `=` is 1, with `-` is 2. */
	readonly level: number;
	/** Its text as plain text: inline markup read as its text, closing `#`s dropped, trimmed. */
	readonly text: string;
	/** Where the heading is: `[start, end)` in UTF-16 code units of the body, its underline included. */
	readonly start: number;
	readonly end: number;
	/** Its first line in the body, from 1, and its last (a setext heading's underline). */
	readonly line: number;
	readonly endLine: number;
}

/** As much of an mdast node as these readers use. */
interface BlockNode {
	readonly type: string;
	readonly depth?: number | undefined;
	readonly position?:
		| {
				readonly start: { readonly line: number; readonly offset?: number | undefined };
				readonly end: { readonly line: number; readonly offset?: number | undefined };
		  }
		| undefined;
}

/** Nothing can be a heading without one of these: a body without them is never parsed. */
const MAY_HEAD = /#|^ {0,3}(?:=+|-+)[ \t]*$/m;
const MAY_FENCE = /^ {0,3}(?:`{3,}|~{3,})/m;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/**
 * Every heading at the top level of a Markdown body, in order (CommonMark, as `parseDocument` reads bodies). Headings
 * inside code, HTML, quotes or lists are not the body's sections, so they are left out. Reads only.
 */
export function readHeadings(body: string): BodyHeading[] {
	if (!MAY_HEAD.test(body)) return [];
	const headings: BodyHeading[] = [];
	for (const node of fromMarkdown(body).children) {
		const position = (node as BlockNode).position;
		if (node.type !== "heading" || position === undefined) continue;
		const { start, end } = position;
		if (start.offset === undefined || end.offset === undefined) continue;
		headings.push({
			level: node.depth,
			text: plainOf(node).trim(),
			start: start.offset,
			end: end.offset,
			line: start.line,
			endLine: end.line,
		});
	}
	return headings;
}

/**
 * The first line of a fenced code block at the top level of a Markdown body that is never closed, so runs to the end
 * of the body and would take in anything written after it; null when there is none. A fence in a quote or a list
 * closes where its container ends, so it is not one. Reads only.
 */
export function openFence(body: string): number | null {
	if (!MAY_FENCE.test(body)) return null;
	for (const node of fromMarkdown(body).children) {
		const position = (node as BlockNode).position;
		if (node.type !== "code" || position === undefined) continue;
		const { start, end } = position;
		if (start.offset === undefined || end.offset === undefined) continue;
		const lines = body.slice(start.offset, end.offset).split(/\r?\n/);
		const opening = FENCE_OPEN.exec(lines[0] ?? "")?.[1];
		// Indented code has no fence to leave open.
		if (opening === undefined) continue;
		const closing =
			lines.length > 1 ? FENCE_CLOSE.exec(lines[lines.length - 1] ?? "")?.[1] : undefined;
		const closed =
			closing !== undefined && closing[0] === opening[0] && closing.length >= opening.length;
		if (!closed) return start.line;
	}
	return null;
}

/**
 * A task-list item at the top level of a Markdown body (`- [ ] Ship it`, `- [x] Done`), as the Markdown import splits a
 * file by task (ADR 0034). Positions are in the body as given.
 */
export interface TaskItem {
	readonly checked: boolean;
	/** The item's first line after its `[ ]` or `[x]`, trailing spaces trimmed. */
	readonly text: string;
	/** The item's lines after the first, each without the indentation that nests it under the item; blank lines and the line break at the end left out. */
	readonly nested: string;
	/** Where the item is: `[start, end)` in UTF-16 code units of the body, from the start of its first line. */
	readonly start: number;
	readonly end: number;
	/** Its first line in the body, from 1, and its last. */
	readonly line: number;
	readonly endLine: number;
}

/** A task item's first line: up to three spaces, a bullet or a number, then `[ ]` or `[x]`. */
const TASK_LINE = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\](?=[ \t]|$)[ \t]*/;

/**
 * Every task-list item of a list at the top level of a Markdown body, in order (CommonMark lists, as `readHeadings`
 * reads headings). An item of a nested list, or in a quote or code, is not one; neither is a list item without `[ ]` or
 * `[x]`. Reads only.
 */
export function readTaskItems(body: string): TaskItem[] {
	if (!/\[[ xX]\]/.test(body)) return [];
	const items: TaskItem[] = [];
	for (const node of fromMarkdown(body).children) {
		if (node.type !== "list") continue;
		for (const item of node.children) {
			const position = (item as BlockNode).position;
			if (position === undefined) continue;
			const { start, end } = position;
			if (start.offset === undefined || end.offset === undefined) continue;
			const lineStart = Math.max(
				body.lastIndexOf("\n", start.offset - 1),
				body.lastIndexOf("\r", start.offset - 1),
			);
			const from = lineStart + 1;
			const lines = linesOf(body.slice(from, end.offset));
			const first = lines[0];
			if (first === undefined) continue;
			const task = TASK_LINE.exec(first.text);
			if (task === null) continue;
			const indent = (task[1] ?? "").length + (task[2] ?? "").length + widthOf(task[3] ?? "");
			const nested = lines.slice(1).map((l) => ({ ...l, text: unindent(l.text, indent) }));
			while (nested.length > 0 && (nested.at(-1)?.text ?? "").trim() === "") nested.pop();
			items.push({
				checked: task[4] !== " ",
				text: first.text.slice(task[0].length).trimEnd(),
				nested: nested
					.map((l, i) => (i === nested.length - 1 ? l.text : l.text + l.ending))
					.join(""),
				start: from,
				end: end.offset,
				line: start.line,
				endLine: end.line,
			});
		}
	}
	return items;
}

/** A text's lines, each with its line ending (none for the last when the text doesn't end with one). */
function linesOf(text: string): { text: string; ending: string }[] {
	const out: { text: string; ending: string }[] = [];
	const pattern = /([^\r\n]*)(\r\n|\r|\n|$)/g;
	for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
		if (match[0] === "") break;
		out.push({ text: match[1] ?? "", ending: match[2] ?? "" });
	}
	return out;
}

/** How many columns leading whitespace takes: a tab to the next multiple of four. */
function widthOf(space: string): number {
	let width = 0;
	for (const char of space) width = char === "\t" ? width + 4 - (width % 4) : width + 1;
	return width;
}

/** A line without up to `columns` columns of leading whitespace (a tab that overshoots is taken whole). */
function unindent(line: string, columns: number): string {
	let width = 0;
	let i = 0;
	while (i < line.length && width < columns) {
		const char = line[i];
		if (char === " ") width++;
		else if (char === "\t") width += 4 - (width % 4);
		else break;
		i++;
	}
	return line.slice(i);
}
