import { isParagraph } from "./blocks.ts";
import { type BodyLineEdit, bodyLines } from "./body-lines.ts";
import { lineEdits } from "./line-edits.ts";
import { withoutClosingHashes } from "./text-ends.ts";

/** One `##` section of a body (ADR 0017): its heading's line and the line after its last, counted from 0. */
export interface BodySection {
	/** The heading's text, closing `#`s and surrounding spaces removed, as written. */
	readonly title: string;
	readonly heading: number;
	/** The next level-1 or level-2 heading's line outside fenced code, or the body's line count. */
	readonly end: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const SECTION_HEADING = /^## (.*)$/;
const ENDING_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;

/**
 * The body's `##` sections, in order (ADR 0017, by ADR 0012's rule for criteria sections): a section starts at a line,
 * outside fenced code, that starts with `## `, and runs to the next level-1 or level-2 heading outside fenced code, or
 * to the end of the body.
 */
export function readSections(body: string): BodySection[] {
	const lines = bodyLines(body).map((line) => body.slice(line.start, line.end));
	const sections: { title: string; heading: number; end: number }[] = [];
	let open: { title: string; heading: number; end: number } | null = null;
	let fence: string | null = null;
	lines.forEach((line, i) => {
		const inside = fence !== null;
		fence = fenceAfter(fence, line);
		if (inside || fence !== null) return;
		if (!ENDING_HEADING.test(line)) return;
		if (open !== null) open.end = i;
		open = null;
		const titled = SECTION_HEADING.exec(line);
		if (titled === null) return;
		open = { title: titleOf(titled[1] ?? ""), heading: i, end: lines.length };
		sections.push(open);
	});
	return sections;
}

/** The marker of the fence open after a line, given the one open before it: null for none. */
function fenceAfter(fence: string | null, line: string): string | null {
	const marker = FENCE.exec(line)?.[1];
	if (marker === undefined) return fence;
	if (fence === null) return marker;
	const closes =
		marker[0] === fence[0] &&
		marker.length >= fence.length &&
		line.slice(line.indexOf(marker) + marker.length).trim() === "";
	return closes ? null : fence;
}

/** A fence that is never closed: its 1-based line and its marker, such as three backticks. */
export interface OpenFence {
	readonly line: number;
	readonly mark: string;
}

/**
 * The fence a body opens and never closes, by the rule that bounds its sections (`readSections`): every line after it
 * is code, so no section starts or ends there. Null when every fence closes.
 */
export function openFenceIn(body: string): OpenFence | null {
	return openFenceOf(bodyLines(body).map((line) => body.slice(line.start, line.end)));
}

function openFenceOf(lines: readonly string[]): OpenFence | null {
	let fence: string | null = null;
	let line = 0;
	lines.forEach((text, i) => {
		const before = fence;
		fence = fenceAfter(fence, text);
		if (before === null && fence !== null) line = i + 1;
	});
	return fence === null ? null : { line, mark: fence };
}

/** A heading's text as compared: closing `#`s and surrounding spaces removed, in lowercase. */
export function sectionKey(name: string): string {
	return titleOf(name).toLowerCase();
}

function titleOf(text: string): string {
	return withoutClosingHashes(text).trim();
}

/**
 * What in a section's new text would move where sections start or end, so it can't go into one: a level-1 or level-2
 * heading outside fenced code (`heading_in_text`), or a fence it leaves open (`unclosed_fence`), with its 1-based line
 * in the text. Null when there is none.
 */
export function sectionTextProblem(
	lines: readonly string[],
): { readonly reason: "heading_in_text" | "unclosed_fence"; readonly line: number } | null {
	let fence: string | null = null;
	for (const [i, line] of lines.entries()) {
		const inside = fence !== null;
		fence = fenceAfter(fence, line);
		if (inside || fence !== null) continue;
		if (ENDING_HEADING.test(line)) return { reason: "heading_in_text", line: i + 1 };
	}
	const open = openFenceOf(lines);
	return open === null ? null : { reason: "unclosed_fence", line: open.line };
}

/** A footnote's definition (GFM), which CommonMark alone reads as text. */
const FOOTNOTE = /^ {0,3}\[\^[^\]\s]+\]:/;

/**
 * Whether a text's first line starts a block that needs the start of its line: a fence, a heading, a list, a quote, a
 * thematic break, indented code, an HTML block, a link or footnote definition, or a table. Words put before it on that
 * line would take the block away, and a fence's closing line would then open one. False for a paragraph.
 */
export function startsWithBlock(lines: readonly string[]): boolean {
	const [first = "", second = ""] = lines;
	if (/[^ \t]/.test(first) && !isParagraph(first)) return true;
	return FOOTNOTE.test(first) || isTableHead(first, second);
}

/** Whether two lines are a table's header and its delimiter row (GFM): as many cells in both. */
function isTableHead(header: string, delimiter: string): boolean {
	// Dashes alone under a line make it a heading, not a table.
	if (!/[|:]/.test(delimiter)) return false;
	const cells = cellsOf(delimiter);
	return cells.every((cell) => /^:?-+:?$/.test(cell)) && cells.length === cellsOf(header).length;
}

/** A table row's cells: split at each `|` that isn't escaped, the outer ones left out. */
function cellsOf(row: string): string[] {
	const cells = row
		.trim()
		.split(/(?<!\\)\|/)
		.map((cell) => cell.trim());
	if (cells.length > 1 && cells[0] === "") cells.shift();
	if (cells.length > 1 && cells.at(-1) === "") cells.pop();
	return cells;
}

export interface SectionWrite {
	/** Append an entry after the section's text, or set the section's whole text. */
	readonly mode: "append" | "set";
	/** The section's names in the order they are tried, each compared as `sectionKey` gives it. */
	readonly names: readonly string[];
	/** The heading's text when the section is missing: the line written is `## ` and it. */
	readonly heading: string;
	/** The entry or the new text, as lines without line breaks; at least one. */
	readonly lines: readonly string[];
}

export interface PlannedSection {
	/** The section written to; null when it was missing and is added. */
	readonly found: BodySection | null;
	/** The line edits, as `applyBodyLines` and the writer take them. */
	readonly edits: readonly BodyLineEdit[];
}

/**
 * Plans a write to one section of a body (ADR 0017), as line edits that change no other byte. The first section whose
 * key is one of the names, tried in order, is used.
 *
 * - Append: after the section's last line that is not blank (the heading when it has none), one blank line and the
 *   entry; when a heading follows right after, one blank line before it.
 * - Set: only the lines of its text that differ (`lineEdits`); the heading and the blank lines around the text stay as
 *   they are. A section without text gets one blank line, the text, and one blank line when a heading follows.
 * - Either, when the section is missing: after the body's last line that is not blank, one blank line, `## <heading>`,
 *   one blank line and the entry or text. An empty or blank body gets the heading on its first line.
 */
export function planSection(body: string, write: SectionWrite): PlannedSection {
	const lines = bodyLines(body).map((line) => body.slice(line.start, line.end));
	const sections = readSections(body);
	const keys = write.names.map(sectionKey);
	let found: BodySection | null = null;
	for (const key of keys) {
		found = sections.find((section) => sectionKey(section.title) === key) ?? null;
		if (found !== null) break;
	}
	const blank = (i: number): boolean => (lines[i] ?? "").trim() === "";
	if (found === null) {
		let last = lines.length - 1;
		while (last >= 0 && blank(last)) last -= 1;
		const added = [...(last < 0 ? [] : [""]), `## ${write.heading}`, "", ...write.lines];
		return { found, edits: [{ kind: "insert", before: last + 1, lines: added }] };
	}
	const headingFollows = found.end < lines.length;
	if (write.mode === "set") {
		let first = found.heading + 1;
		let end = found.end;
		while (first < end && blank(first)) first += 1;
		while (end > first && blank(end - 1)) end -= 1;
		const next = withoutOuterBlanks(write.lines);
		// The blank lines around a text aren't its own, so they stay as they are.
		if (first < end && next.length > 0) {
			return { found, edits: lineEdits(lines.slice(first, end), next, first) };
		}
		const added = ["", ...write.lines, ...(headingFollows ? [""] : [])];
		const from = found.heading + 1;
		const edit: BodyLineEdit =
			from < found.end
				? { kind: "replace", from, to: found.end, lines: added }
				: { kind: "insert", before: from, lines: added };
		return { found, edits: [edit] };
	}
	let last = found.end - 1;
	while (last > found.heading && blank(last)) last -= 1;
	const before = last + 1;
	const added = ["", ...write.lines, ...(before === found.end && headingFollows ? [""] : [])];
	return { found, edits: [{ kind: "insert", before, lines: added }] };
}

function withoutOuterBlanks(lines: readonly string[]): readonly string[] {
	let first = 0;
	let end = lines.length;
	while (first < end && lines[first]?.trim() === "") first += 1;
	while (end > first && lines[end - 1]?.trim() === "") end -= 1;
	return lines.slice(first, end);
}
