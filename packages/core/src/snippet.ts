import { SEARCH_SNIPPET_CHARS } from "@shipfr/contracts";
import type { IndexHeading, MarkedText } from "./ports.ts";

/** About how many characters a snippet shows, before its ellipses. */
export const SNIPPET_CHARS = SEARCH_SNIPPET_CHARS;

/** How much of the text before the first match a snippet tries to show. */
const LEAD_CHARS = 40;

/** A hit's snippet: plain text on one line, its matched words as `[start, end)` ranges, and the heading it is under. */
export interface Snippet {
	readonly text: string;
	readonly highlights: readonly (readonly [number, number])[];
	/** The nearest heading above the matches (or the matched heading); null above every heading or for the title's. */
	readonly heading: string | null;
}

type Range = readonly [number, number];

/**
 * The snippet around the matches in a plain body (SHIP-311.1): about `SNIPPET_CHARS` characters where most matched
 * words fall (the earliest such place on a tie), kept inside the section they are in so it never runs across a
 * heading, cut at words, with white space collapsed and an ellipsis on each side that was cut. Null when no match is in
 * the body.
 */
export function snippetAround(
	body: MarkedText,
	headings: readonly IndexHeading[],
	title: string | null,
): Snippet | null {
	const { text } = body;
	const ranges = body.highlights
		.map(([start, end]): Range => [Math.max(0, start), Math.min(text.length, end)])
		.filter(([start, end]) => end > start)
		.sort((a, b) => a[0] - b[0]);
	const first = ranges[0];
	if (first === undefined) return null;

	// The place with the most matches in one window of the same section, the earliest on a tie. The matches are in order,
	// so the heading above one and the first match past its window only move forward: each is looked at once.
	let best = first;
	let section = { start: 0, end: text.length, heading: null as string | null };
	let most = 0;
	let heading = -1;
	let past = 0;
	for (const [i, range] of ranges.entries()) {
		while ((headings[heading + 1]?.at ?? Number.POSITIVE_INFINITY) <= range[0]) heading += 1;
		const own = sectionAfter(text, headings, heading, range[0]);
		past = Math.max(past, i);
		for (let other = ranges[past]; other !== undefined; other = ranges[past]) {
			if (other[1] - range[0] > SNIPPET_CHARS - LEAD_CHARS || other[0] >= own.end) break;
			past += 1;
		}
		if (i === 0 || past - i > most) {
			most = past - i;
			best = range;
			section = own;
		}
	}

	let start = wordStart(
		text,
		Math.max(section.start, best[0] - LEAD_CHARS),
		section.start,
		best[0],
	);
	let end = Math.min(section.end, start + SNIPPET_CHARS);
	if (end === section.end) {
		// The section ends inside the window: use the room before the match instead.
		start = wordStart(text, Math.max(section.start, end - SNIPPET_CHARS), section.start, best[0]);
	} else {
		end = Math.max(wordEnd(text, end, best[1]), best[1]);
	}
	const shown = ranges
		.map(([from, to]): Range => [Math.max(from, start), Math.min(to, end)])
		.filter(([from, to]) => to > from);
	const cut = oneLine(text, start, end, shown);
	const before = start > section.start ? "…" : "";
	const after = end < section.end ? "…" : "";
	return {
		text: `${before}${cut.text}${after}`,
		highlights: cut.highlights.map(
			([from, to]): Range => [from + before.length, to + before.length],
		),
		heading: section.heading === null || section.heading === title ? null : section.heading,
	};
}

/**
 * The start of a plain body as a snippet: for a hit with no match in its body (an exact ID or path). A first heading
 * that is the title is left out, since the hit shows the title already.
 */
export function snippetHead(
	head: string,
	headings: readonly IndexHeading[],
	title: string | null,
): Snippet {
	const lead = headings[0];
	const from = lead !== undefined && lead.at === 0 && lead.text === title ? lead.end : 0;
	const line = oneLine(head, from, head.length, []).text;
	if (line.length <= SNIPPET_CHARS) return { text: line, highlights: [], heading: null };
	const at = line.lastIndexOf(" ", SNIPPET_CHARS);
	return {
		text: `${line.slice(0, at > SNIPPET_CHARS / 2 ? at : SNIPPET_CHARS)}…`,
		highlights: [],
		heading: null,
	};
}

/**
 * The section a position is in, `index` being the nearest heading above it (-1 for none): from the end of that heading to
 * the next one, or from the heading itself when the position is in its text.
 */
function sectionAfter(
	text: string,
	headings: readonly IndexHeading[],
	index: number,
	at: number,
): { start: number; end: number; heading: string | null } {
	const heading = headings[index];
	const end = headings[index + 1]?.at ?? text.length;
	if (heading === undefined) return { start: 0, end, heading: null };
	return { start: at < heading.end ? heading.at : heading.end, end, heading: heading.text };
}

const SPACE = /\s/u;

/** `at`, moved forward to the start of a word when it falls inside one, but never past `limit` nor before `floor`. */
function wordStart(text: string, at: number, floor: number, limit: number): number {
	if (at <= floor) return floor;
	if (SPACE.test(text[at - 1] ?? " ")) return at;
	for (let i = at; i < limit; i += 1) if (SPACE.test(text[i] ?? "")) return i + 1;
	return limit;
}

/** `at`, moved back to the end of a word when it falls inside one, but never before `floor`. */
function wordEnd(text: string, at: number, floor: number): number {
	if (SPACE.test(text[at] ?? " ")) return at;
	for (let i = at; i > floor; i -= 1) if (SPACE.test(text[i - 1] ?? "")) return i - 1;
	return at;
}

/** `text[start, end)` on one line, white space collapsed and trimmed, with `ranges` moved to match. */
function oneLine(
	text: string,
	start: number,
	end: number,
	ranges: readonly Range[],
): { text: string; highlights: Range[] } {
	let out = "";
	let space = false;
	// Where each kept character of the source lands in `out`; -1 for white space.
	const at = new Array<number>(end - start).fill(-1);
	for (let i = start; i < end; i += 1) {
		const char = text[i] ?? "";
		if (SPACE.test(char)) {
			space = out.length > 0;
			continue;
		}
		if (space) out += " ";
		space = false;
		at[i - start] = out.length;
		out += char;
	}
	const highlights: Range[] = [];
	for (const [from, to] of ranges) {
		let first = -1;
		let last = -1;
		for (let i = from; i < to; i += 1) {
			const landed = at[i - start] ?? -1;
			if (landed < 0) continue;
			if (first < 0) first = landed;
			last = landed;
		}
		if (first >= 0) highlights.push([first, last + 1]);
	}
	return { text: out, highlights };
}
