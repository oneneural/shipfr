/**
 * The body changes of the Backlog.md import (ADR 0017, "The Backlog.md import"), as pure text functions: the marker
 * lines are removed, criteria items `#n` become `AC-n` (or `DOD-n`), and a heading inside a marked section moves down
 * one level, or two in a section that holds a level-1 heading (SHIP-290). Everything else stays byte for byte, line
 * breaks included.
 */

/** A heading inside a marked section that can't move down as far as its section does, left as it was. */
export interface UnmovableHeading {
	/** The 1-based line in the body given. */
	readonly line: number;
	readonly level: number;
	/** How many levels its section moves down: 2 in a section that holds a level-1 heading, 1 otherwise. */
	readonly down: 1 | 2;
	readonly text: string;
}

export interface BacklogBody {
	/** The body after the changes. */
	readonly body: string;
	/** How many marker lines were removed. */
	readonly markers: number;
	/** How many criteria items had their `#n` turned into `AC-n` or `DOD-n`. */
	readonly criteria: number;
	/** How many headings moved down. */
	readonly demoted: number;
	/**
	 * The sections, by marker name (`PLAN`), whose headings moved down two levels because one of them held a level-1
	 * heading; in order of first appearance. The check gives the list back to `restoreBacklogBody`.
	 */
	readonly downTwo: readonly string[];
	/** Headings the demotion can't reverse; the import refuses a record that has one (`import.heading_unmovable`). */
	readonly unmovable: readonly UnmovableHeading[];
}

export interface BacklogBodyOptions {
	/** Move headings inside marked sections down (tasks: yes; decisions keep theirs). */
	readonly demote: boolean;
}

export interface RestoreBacklogBodyOptions extends BacklogBodyOptions {
	/** The sections whose headings moved down two levels (`BacklogBody.downTwo`); the others moved down one. */
	readonly downTwo?: readonly string[];
}

const MARKER = /^<!-- (?:SECTION:([A-Z][A-Z0-9_]*)|(AC)|(DOD)):(BEGIN|END) -->[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^( {0,3})(#{1,6})(?=[ \t]|$)/;
const CRITERION = /^([-*+] \[[ xX]\] )#([1-9][0-9]*)(?= |$)/;

/** Where a line of a Backlog.md body is: in which marked section, and whether it is fenced code. */
interface Placed {
	readonly text: string;
	readonly end: string;
	readonly marker: boolean;
	/** The marked section it is in: `section` with its marker name, or the `AC` or `DOD` list. */
	readonly section: { readonly kind: "section" | "AC" | "DOD"; readonly name: string } | null;
	/** A fence line or a line inside fenced code. */
	readonly code: boolean;
}

/**
 * Places each line. A marker line opens or closes a section and ends any fenced code still open, as markers delimit
 * Backlog.md's sections; fenced code is only tracked inside a section.
 */
function place(lines: readonly { text: string; end: string }[]): Placed[] {
	let section: Placed["section"] = null;
	let fence: string | null = null;
	return lines.map(({ text, end }) => {
		const marker = MARKER.exec(text);
		if (marker !== null) {
			fence = null;
			section =
				marker[4] === "END"
					? null
					: marker[1] !== undefined
						? { kind: "section", name: marker[1] }
						: { kind: marker[2] !== undefined ? "AC" : "DOD", name: marker[2] ?? "DOD" };
			return { text, end, marker: true, section: null, code: false };
		}
		if (section === null) return { text, end, marker: false, section: null, code: false };
		const opener = FENCE.exec(text)?.[1];
		if (fence !== null) {
			if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length) {
				if (text.slice(text.indexOf(opener) + opener.length).trim() === "") fence = null;
			}
			return { text, end, marker: false, section, code: true };
		}
		if (opener !== undefined) {
			fence = opener;
			return { text, end, marker: false, section, code: true };
		}
		return { text, end, marker: false, section, code: false };
	});
}

/**
 * Applies the import's body changes to a Backlog.md body. A marker line is a line that is only
 * `<!-- SECTION:<NAME>:BEGIN -->` or `:END -->`, or the `AC` or `DOD` form; it is removed with its line break. Between
 * a section's markers, outside fenced code, an ATX heading gets one more `#`, or two more in every section of a name
 * whose sections hold a level-1 heading, so `##` stays the only heading that ends a section and the levels under it
 * keep their order. A heading that would go past level 6 is reported and left. Between `AC` markers an item
 * `- [x] #1 text` becomes `- [x] AC-1 text`; between `DOD` markers, `DOD-1`.
 */
export function backlogBody(body: string, options: BacklogBodyOptions): BacklogBody {
	const placed = place(splitLines(body));
	const out: string[] = [];
	const unmovable: UnmovableHeading[] = [];
	let markers = 0;
	let criteria = 0;
	let demoted = 0;
	const downTwo: string[] = [];
	if (options.demote) {
		for (const { text, section, code } of placed) {
			if (section === null || code || downTwo.includes(section.name)) continue;
			if (HEADING.exec(text)?.[2]?.length === 1) downTwo.push(section.name);
		}
	}

	placed.forEach(({ text, end, marker, section, code }, index) => {
		if (marker) {
			markers += 1;
			return;
		}
		if (section === null || code) {
			out.push(text + end);
			return;
		}
		if (section.kind !== "section") {
			const item = CRITERION.exec(text);
			if (item !== null) {
				criteria += 1;
				out.push(`${item[1]}${section.kind}-${item[2]}${text.slice(item[0].length)}${end}`);
				return;
			}
		}
		const heading = options.demote ? HEADING.exec(text) : null;
		if (heading !== null) {
			const level = (heading[2] as string).length;
			const down = downTwo.includes(section.name) ? 2 : 1;
			if (level + down > 6) {
				unmovable.push({ line: index + 1, level, down, text });
				out.push(text + end);
				return;
			}
			demoted += 1;
			const indent = heading[1] ?? "";
			out.push(`${indent}${"#".repeat(down)}${text.slice(indent.length)}${end}`);
			return;
		}
		out.push(text + end);
	});
	return { body: out.join(""), markers, criteria, demoted, downTwo, unmovable };
}

/** A marker line of a Backlog.md body: its 0-based line number in the body, and its text with its line break. */
export interface BacklogMarker {
	readonly index: number;
	readonly line: string;
}

/** The marker lines `backlogBody` removes from a body, where they were. */
export function backlogMarkers(body: string): BacklogMarker[] {
	return splitLines(body).flatMap(({ text, end }, index) =>
		MARKER.test(text) ? [{ index, line: text + end }] : [],
	);
}

const RESTORED_CRITERION = /^([-*+] \[[ xX]\] )(AC|DOD)-([1-9][0-9]*)(?= |$)/;

/**
 * The reverse of `backlogBody`, for the import's check (ADR 0017, `--verify`): puts the marker lines back at the
 * places `markers` gives (what the import drops, taken from the source), then, between a section's markers and outside
 * fenced code, turns `AC-n` (`DOD-n`) back into `#n` and moves a heading of level 3 to 6 up one level, or two in the
 * sections `downTwo` names. Everything else stays byte for byte, so the result equals the source body exactly when the
 * import kept every other byte.
 */
export function restoreBacklogBody(
	body: string,
	markers: readonly BacklogMarker[],
	options: RestoreBacklogBodyOptions,
): string {
	const imported = splitLines(body).map(({ text, end }) => text + end);
	const lines: string[] = [];
	let next = 0;
	for (const marker of [...markers].sort((a, b) => a.index - b.index)) {
		while (lines.length < marker.index && next < imported.length) {
			lines.push(imported[next] as string);
			next += 1;
		}
		lines.push(marker.line);
	}
	lines.push(...imported.slice(next));

	const downTwo = options.downTwo ?? [];
	const out: string[] = [];
	for (const { text, end, marker, section, code } of place(splitLines(lines.join("")))) {
		if (marker || section === null || code) {
			out.push(text + end);
			continue;
		}
		if (section.kind !== "section") {
			const item = RESTORED_CRITERION.exec(text);
			if (item !== null && item[2] === section.kind) {
				out.push(`${item[1]}#${item[3]}${text.slice(item[0].length)}${end}`);
				continue;
			}
		}
		const heading = options.demote ? HEADING.exec(text) : null;
		const level = (heading?.[2] as string | undefined)?.length ?? 0;
		if (heading !== null && level >= 3) {
			const indent = heading[1] ?? "";
			const up = downTwo.includes(section.name) ? 2 : 1;
			out.push(`${indent}${text.slice(indent.length + up)}${end}`);
			continue;
		}
		out.push(text + end);
	}
	return out.join("");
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
