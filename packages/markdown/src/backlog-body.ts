/**
 * The body changes of the Backlog.md import (ADR 0017, "The Backlog.md import"), as pure text functions: the marker
 * lines are removed, criteria items `#n` become `AC-n` (or `DOD-n`), and a heading inside a marked section moves down
 * one level. Everything else stays byte for byte, line breaks included.
 */

/** A heading inside a marked section that the demotion can't reverse (level 1 or level 6), left as it was. */
export interface UnmovableHeading {
	/** The 1-based line in the body given. */
	readonly line: number;
	readonly level: 1 | 6;
	readonly text: string;
}

export interface BacklogBody {
	/** The body after the changes. */
	readonly body: string;
	/** How many marker lines were removed. */
	readonly markers: number;
	/** How many criteria items had their `#n` turned into `AC-n` or `DOD-n`. */
	readonly criteria: number;
	/** How many headings moved down one level. */
	readonly demoted: number;
	/** Headings the demotion can't reverse; the import refuses a record that has one (`import.heading_unmovable`). */
	readonly unmovable: readonly UnmovableHeading[];
}

export interface BacklogBodyOptions {
	/** Move headings inside marked sections down one level (tasks: yes; decisions keep theirs). */
	readonly demote: boolean;
}

const MARKER = /^<!-- (?:SECTION:([A-Z][A-Z0-9_]*)|(AC)|(DOD)):(BEGIN|END) -->[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^( {0,3})(#{1,6})(?=[ \t]|$)/;
const CRITERION = /^([-*+] \[[ xX]\] )#([1-9][0-9]*)(?= |$)/;

/**
 * Applies the import's body changes to a Backlog.md body. A marker line is a line that is only
 * `<!-- SECTION:<NAME>:BEGIN -->` or `:END -->`, or the `AC` or `DOD` form; it is removed with its line break. Between
 * a section's markers, outside fenced code, an ATX heading of level 2 to 5 gets one more `#`; a level-1 or level-6
 * heading is reported and left. Between `AC` markers an item `- [x] #1 text` becomes `- [x] AC-1 text`; between `DOD`
 * markers, `DOD-1`. A marker ends any fenced code still open, as markers delimit Backlog.md's sections.
 */
export function backlogBody(body: string, options: BacklogBodyOptions): BacklogBody {
	const lines = splitLines(body);
	const out: string[] = [];
	const unmovable: UnmovableHeading[] = [];
	let markers = 0;
	let criteria = 0;
	let demoted = 0;
	let section: "section" | "AC" | "DOD" | null = null;
	let fence: string | null = null;

	lines.forEach(({ text, end }, index) => {
		const marker = MARKER.exec(text);
		if (marker !== null) {
			markers += 1;
			fence = null;
			if (marker[4] === "END") section = null;
			else section = marker[1] !== undefined ? "section" : marker[2] !== undefined ? "AC" : "DOD";
			return;
		}
		if (section === null) {
			out.push(text + end);
			return;
		}
		const opener = FENCE.exec(text)?.[1];
		if (fence !== null) {
			if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length) {
				if (text.slice(text.indexOf(opener) + opener.length).trim() === "") fence = null;
			}
			out.push(text + end);
			return;
		}
		if (opener !== undefined) {
			fence = opener;
			out.push(text + end);
			return;
		}
		if (section === "AC" || section === "DOD") {
			const item = CRITERION.exec(text);
			if (item !== null) {
				criteria += 1;
				out.push(`${item[1]}${section}-${item[2]}${text.slice(item[0].length)}${end}`);
				return;
			}
		}
		const heading = options.demote ? HEADING.exec(text) : null;
		if (heading !== null) {
			const level = (heading[2] as string).length;
			if (level === 1 || level === 6) {
				unmovable.push({ line: index + 1, level, text });
				out.push(text + end);
				return;
			}
			demoted += 1;
			out.push(`${heading[1]}#${text.slice(heading[1]?.length ?? 0)}${end}`);
			return;
		}
		out.push(text + end);
	});
	return { body: out.join(""), markers, criteria, demoted, unmovable };
}

/** The lines of a text, each with the line break that ends it (`\n`, `\r\n` or none for the last). */
function splitLines(text: string): { text: string; end: string }[] {
	const lines: { text: string; end: string }[] = [];
	let start = 0;
	while (start < text.length) {
		const newline = text.indexOf("\n", start);
		if (newline === -1) {
			lines.push({ text: text.slice(start), end: "" });
			break;
		}
		const crlf = newline > start && text[newline - 1] === "\r";
		lines.push({
			text: text.slice(start, crlf ? newline - 1 : newline),
			end: crlf ? "\r\n" : "\n",
		});
		start = newline + 1;
	}
	return lines;
}
