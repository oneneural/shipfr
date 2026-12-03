import { type BodyLineEdit, bodyLines } from "./body-lines.ts";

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
		const opener = FENCE.exec(line)?.[1];
		if (fence !== null) {
			if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length) {
				if (line.slice(line.indexOf(opener) + opener.length).trim() === "") fence = null;
			}
			return;
		}
		if (opener !== undefined) {
			fence = opener;
			return;
		}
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

/** A heading's text as compared: closing `#`s and surrounding spaces removed, in lowercase. */
export function sectionKey(name: string): string {
	return titleOf(name).toLowerCase();
}

function titleOf(text: string): string {
	return text.replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
}

/**
 * What in a section's new text would move where sections start or end, so it can't go into one: a level-1 or level-2
 * heading outside fenced code (`heading_in_text`), or a fence it leaves open (`unclosed_fence`), with its 1-based line
 * in the text. Null when there is none.
 */
export function sectionTextProblem(
	lines: readonly string[],
): { readonly reason: "heading_in_text" | "unclosed_fence"; readonly line: number } | null {
	let fence: { mark: string; line: number } | null = null;
	for (const [i, line] of lines.entries()) {
		const opener = FENCE.exec(line)?.[1];
		if (fence !== null) {
			if (
				opener !== undefined &&
				opener[0] === fence.mark[0] &&
				opener.length >= fence.mark.length
			) {
				if (line.slice(line.indexOf(opener) + opener.length).trim() === "") fence = null;
			}
			continue;
		}
		if (opener !== undefined) {
			fence = { mark: opener, line: i + 1 };
			continue;
		}
		if (ENDING_HEADING.test(line)) return { reason: "heading_in_text", line: i + 1 };
	}
	return fence === null ? null : { reason: "unclosed_fence", line: fence.line };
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
 * - Set: every line after the heading is replaced by one blank line and the text, and one blank line when a heading
 *   follows. The heading line is kept as it is.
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
