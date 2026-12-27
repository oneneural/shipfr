import { CRITERIA_SECTION_LABEL, SECTION_SHORT_NAMES } from "@shipfr/contracts";
import { fromMarkdown } from "mdast-util-from-markdown";
import { bodyLines } from "./body-lines.ts";
import { type BodySection, readSections, sectionKey } from "./sections.ts";

/**
 * An issue's description (SHIP-427): the lines of its body before the first section that has a place of its own, which
 * are every Acceptance criteria and Definition of Done, and the one plan, notes and summary a section write finds
 * (`planSection`). A heading of any other name belongs to the description. Lines are counted from 0.
 */
export interface Description {
	/** Its lines joined by LF, without the blank lines before and after it; `""` when there is none. */
	readonly text: string;
	/** Its first line that isn't blank, and the line after its last; both 0 when there is none. */
	readonly from: number;
	readonly to: number;
	/** The first such section's heading line, or the body's line count: blank lines may stand before it. */
	readonly limit: number;
	/** That section's title as written; null when the body has none. */
	readonly section: string | null;
}

const CRITERIA_KEYS = new Set(Object.values(CRITERIA_SECTION_LABEL).map(sectionKey));

/** The first section of the body that has a place of its own. */
function firstOwnSection(body: string): BodySection | null {
	const sections = readSections(body).map((section) => ({
		section,
		key: sectionKey(section.title),
	}));
	const own = sections.filter(({ key }) => CRITERIA_KEYS.has(key)).map((each) => each.section);
	for (const names of Object.values(SECTION_SHORT_NAMES)) {
		for (const name of names) {
			const found = sections.find(({ key }) => key === sectionKey(name))?.section;
			if (found === undefined) continue;
			own.push(found);
			break;
		}
	}
	return own.reduce<BodySection | null>(
		(first, each) => (first === null || each.heading < first.heading ? each : first),
		null,
	);
}

/** Reads a body's description. */
export function readDescription(body: string): Description {
	const lines = bodyLines(body).map((line) => body.slice(line.start, line.end));
	const own = firstOwnSection(body);
	const limit = own?.heading ?? lines.length;
	const blank = (at: number): boolean => (lines[at] ?? "").trim() === "";
	let from = 0;
	let to = limit;
	while (from < to && blank(from)) from += 1;
	while (to > from && blank(to - 1)) to -= 1;
	if (from === to) from = to = 0;
	return { text: lines.slice(from, to).join("\n"), from, to, limit, section: own?.title ?? null };
}

/**
 * The first line of the top-level block that starts before `line` and runs over it, by the parser that draws a body: an
 * HTML comment never closed takes in every heading after it, which `readSections` doesn't see. Null when none does.
 */
export function coveringBlock(body: string, line: number): number | null {
	for (const { position } of fromMarkdown(body).children) {
		if (position === undefined || position.start.line > line) continue;
		if (position.end.line > line) return position.start.line - 1;
	}
	return null;
}
