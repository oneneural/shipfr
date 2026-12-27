import { CRITERIA_SECTIONS, type CriteriaSection, SECTION_SHORT_NAMES } from "@shipfr/contracts";

/**
 * An issue's body cut into the parts its page shows apart (SHIP-433.2): the description, the acceptance criteria and the
 * Definition of Done, and the plan, notes and summary. Only lines are cut here: `Markdown` parses the body once, whole,
 * and each part draws the blocks that start on its lines (`part`), so a link defined in another part still works and
 * every block shows once.
 *
 * The rule is core's (`readSections` in `packages/markdown/src/sections.ts`, ADR 0017), which the page may not import:
 * `apps/web/test/issue-sections.test.ts` reads every fixture with both.
 */

/** One `##` section: its heading's line and the line after its last, counted from 0. */
export interface BodySection {
	readonly title: string;
	readonly heading: number;
	readonly end: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const SECTION_HEADING = /^## (.*)$/;
const ENDING_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;

/** A body's lines without their line breaks (LF or CRLF); a final line break starts no new line. */
export function linesOf(body: string): string[] {
	if (body === "") return [];
	const lines = body.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
	// The last piece follows no line break, so a CR there is its own text.
	const last = body.slice(body.lastIndexOf("\n") + 1);
	if (last === "") lines.pop();
	else lines[lines.length - 1] = last;
	return lines;
}

/** The marker of the fence open after a line, given the one open before it: null for none. */
export function fenceAfter(fence: string | null, line: string): string | null {
	const marker = FENCE.exec(line)?.[1];
	if (marker === undefined) return fence;
	if (fence === null) return marker;
	const closes =
		marker[0] === fence[0] &&
		marker.length >= fence.length &&
		line.slice(line.indexOf(marker) + marker.length).trim() === "";
	return closes ? null : fence;
}

/** The body's `##` sections, in order: each runs to the next level-1 or level-2 heading outside fenced code. */
export function readSections(lines: readonly string[]): BodySection[] {
	const sections: { title: string; heading: number; end: number }[] = [];
	let open: { title: string; heading: number; end: number } | null = null;
	let fence: string | null = null;
	lines.forEach((line, i) => {
		const inside = fence !== null;
		fence = fenceAfter(fence, line);
		if (inside || fence !== null || !ENDING_HEADING.test(line)) return;
		if (open !== null) open.end = i;
		open = null;
		const titled = SECTION_HEADING.exec(line);
		if (titled === null) return;
		const title = (titled[1] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
		open = { title, heading: i, end: lines.length };
		sections.push(open);
	});
	return sections;
}

/** The parts of a body its page shows apart from the description. */
export type BodyPart = CriteriaSection | "plan" | "notes" | "summary";

/** Lines of a body, counted from 0: `from` to before `to`. */
interface LineRange {
	readonly from: number;
	readonly to: number;
}

/** What a part draws: the blocks that start in `ranges`, without the headings on `without`, which the page draws. */
export interface PartLines {
	readonly ranges: readonly LineRange[];
	readonly without: readonly number[];
}

export interface IssueParts {
	/** Everything no other part has, in the file's order; null when only blank lines are left. */
	readonly description: PartLines | null;
	/** The parts the body has, by name. */
	readonly parts: ReadonlyMap<BodyPart, PartLines>;
	readonly lines: readonly string[];
}

/** The names each part's section goes by, in the order they are tried, in lowercase. */
const NAMES: readonly (readonly [BodyPart, readonly string[]])[] = (
	["plan", "notes", "summary"] as const
).map((part) => [part, (SECTION_SHORT_NAMES[part] ?? []).map((name) => name.toLowerCase())]);

const CRITERIA_TITLE: Readonly<Record<CriteriaSection, string>> = {
	acceptance_criteria: "acceptance criteria",
	definition_of_done: "definition of done",
};

/**
 * Cuts a body. A plan, notes or summary is the section core writes to: the first whose name is tried first. Another
 * section of the same name stays in the description, so nothing is left out. The criteria of every section of their
 * name count, so each such section is in the part, a second one under its own heading.
 */
export function issueParts(body: string): IssueParts {
	const lines = linesOf(body);
	const sections = readSections(lines);
	const parts = new Map<BodyPart, PartLines>();
	const taken = new Set<BodySection>();
	const keyed = sections.map((section) => ({ section, key: section.title.toLowerCase() }));
	for (const name of CRITERIA_SECTIONS) {
		const found = keyed
			.filter(({ key }) => key === CRITERIA_TITLE[name])
			.map((each) => each.section);
		const [first] = found;
		if (first === undefined) continue;
		for (const section of found) taken.add(section);
		parts.set(name, {
			ranges: found.map(({ heading, end }) => ({ from: heading, to: end })),
			without: [first.heading],
		});
	}
	for (const [part, names] of NAMES) {
		for (const name of names) {
			const found = keyed.find(({ key }) => key === name)?.section;
			if (found === undefined) continue;
			taken.add(found);
			parts.set(part, {
				ranges: [{ from: found.heading, to: found.end }],
				without: [found.heading],
			});
			break;
		}
	}
	const ranges: LineRange[] = [];
	let from = 0;
	for (const section of sections) {
		if (!taken.has(section)) continue;
		if (section.heading > from) ranges.push({ from, to: section.heading });
		from = section.end;
	}
	if (lines.length > from) ranges.push({ from, to: lines.length });
	const written = ranges.some((range) =>
		lines.slice(range.from, range.to).some((line) => line.trim() !== ""),
	);
	return { description: written ? { ranges, without: [] } : null, parts, lines };
}

/** What a person edits as the description (SHIP-427), and what the page shows with it. */
export interface DescriptionText {
	/** Its lines joined by LF, without the blank lines around them: what the editor holds and a save sends. */
	readonly text: string;
	/** Its first line that isn't blank, and the line after its last; both 0 when there is none. */
	readonly from: number;
	readonly to: number;
	/** The lines to draw: those before the first part shown apart; null when they are blank. */
	readonly own: PartLines | null;
	/** What stands further down the file and in no part (`## Risks` after the notes): shown, and not edited here. */
	readonly rest: PartLines | null;
}

/** The description of a body that was cut, by core's rule (`readDescription` in `packages/markdown`). */
export function descriptionOf({ description, lines }: IssueParts): DescriptionText {
	const written = ({ from, to }: LineRange): boolean =>
		lines.slice(from, to).some((line) => line.trim() !== "");
	const ranges = (description?.ranges ?? []).filter(written);
	const own = ranges.find((range) => range.from === 0);
	const rest = ranges.filter((range) => range !== own);
	const kept = (some: readonly LineRange[]): PartLines | null =>
		some.length === 0 ? null : { ranges: some, without: [] };
	let { from, to } = own ?? { from: 0, to: 0 };
	while (from < to && lines[from]?.trim() === "") from += 1;
	while (to > from && lines[to - 1]?.trim() === "") to -= 1;
	return {
		text: lines.slice(from, to).join("\n"),
		from,
		to,
		own: kept(own === undefined ? [] : [own]),
		rest: kept(rest),
	};
}

/** A part's own lines, without the headings the page draws. */
export function partText(parts: IssueParts, part: PartLines): string[] {
	return part.ranges.flatMap(({ from, to }) =>
		parts.lines.slice(from, to).filter((_, index) => !part.without.includes(from + index)),
	);
}

/** The records a person writes on the issue page (SHIP-429), in its order. */
export const TEXT_RECORDS = ["plan", "notes", "summary"] as const;
export type TextRecord = (typeof TEXT_RECORDS)[number];

/** A record's text as it is edited: its lines joined by LF, without the blank lines around them; empty for none. */
export function recordText(parts: IssueParts, name: TextRecord): string {
	const part = parts.parts.get(name);
	const lines = part === undefined ? [] : partText(parts, part);
	let from = 0;
	let to = lines.length;
	while (from < to && lines[from]?.trim() === "") from += 1;
	while (to > from && lines[to - 1]?.trim() === "") to -= 1;
	return lines.slice(from, to).join("\n");
}

/** Whether a block that starts on `line` (from 0) is the part's. */
export function startsIn(part: PartLines, line: number): boolean {
	return (
		!part.without.includes(line) && part.ranges.some(({ from, to }) => line >= from && line < to)
	);
}

/**
 * A text as it was typed when that is what the file holds, else as the file has it. The blank lines around a
 * description or a record aren't its own, so a save leaves out the ones typed; the text being written keeps them.
 */
export function asTyped(held: string, typed: string): string {
	const own = typed.replace(/^(?:[^\S\n]*\n)+/, "").replace(/(?:\n[^\S\n]*)+$/, "");
	return (own.trim() === "" ? "" : own) === held ? typed : held;
}
