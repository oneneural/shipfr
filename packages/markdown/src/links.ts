import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as textOf } from "mdast-util-to-string";
import { definitionsAt, type TextBlock, visitText } from "./blocks.ts";
import { inlineLinks } from "./inline.ts";
import { labelKey, namesIn, readAddress } from "./link-syntax.ts";
import { type WikiParts, wikiParts } from "./wiki-links.ts";

/**
 * A link written in a Markdown body (ADR 0027): an inline link (`[text](address)`, `[text](<address> "title")`), a
 * reference definition (`[label]: address`) or, when asked for, an inline image (`![alt](address)`). Positions are in
 * the body as given, so they place the link in the file once the frontmatter before the body is counted.
 */
export interface BodyLink {
	readonly kind: "inline" | "definition" | "image";
	/**
	 * The address as CommonMark reads it: angle brackets and backslash escapes removed and character references
	 * decoded, percent escapes kept (`a%20b.md` stays so).
	 */
	readonly url: string;
	/** Where the whole link or definition is: `[start, end)` in UTF-16 code units of the body. */
	readonly start: number;
	readonly end: number;
	/** Its first line in the body, from 1. */
	readonly line: number;
}

/** Nothing can be a link without one of these: a body without them is never parsed. */
const MAY_LINK = /\]\(|\]:/;

/** A link as it is found: its place, its line, and what is written in it. */
interface FoundLink {
	readonly kind: BodyLink["kind"] | "wiki";
	/** As `InlineLink` has them. */
	readonly written: string;
	readonly auto: boolean;
	readonly start: number;
	readonly end: number;
	readonly line: number;
}

/**
 * Every link of a body, in order. Its blocks are found line by line and each heading's and paragraph's text is read
 * once, so the time is in proportion to the body: the Markdown library's tree takes minutes for some of the largest.
 */
function linksOf(body: string, wiki: boolean): FoundLink[] {
	const blocks: { block: TextBlock; text: string; from: number; before: number }[] = [];
	const definitions: FoundLink[] = [];
	const defined = new Set<string>();
	// A definition anywhere in the body makes a link of a label anywhere else, so all of them come first.
	visitText(body, (block) => {
		// The library reads a NUL as U+FFFD.
		const text = block.text().replaceAll("\0", "\uFFFD");
		const { definitions: own, end } = definitionsAt(text);
		if (text.includes(wiki ? "[[" : "](", end) || (!wiki && text.includes("<", end))) {
			blocks.push({ block, text, from: end, before: definitions.length + own.length });
		}
		if (own.length === 0) return false;
		const placed = placer(block);
		for (const { label, address, start, end } of own) {
			defined.add(labelKey(label));
			definitions.push({
				kind: "definition",
				written: address,
				auto: false,
				...placed(start, end),
			});
		}
		return false;
	});
	const links: FoundLink[] = [];
	let given = 0;
	for (const { block, text, from, before } of blocks) {
		while (given < before) links.push(definitions[given++] as FoundLink);
		const placed = placer(block);
		for (const { kind, written, auto, start, end } of inlineLinks(text, from, defined, wiki)) {
			links.push({ kind, written, auto, ...placed(start, end) });
		}
	}
	while (given < definitions.length) links.push(definitions[given++] as FoundLink);
	return links;
}

/** Where a part of a block's text is in the body, and its first line. */
function placer({
	line,
	lines,
}: TextBlock): (start: number, end: number) => Pick<BodyLink, "start" | "end" | "line"> {
	/** Where each line starts in the text, where a line break is one character. */
	const starts: number[] = [];
	for (let i = 0, at = 0; i < lines.length; i += 2) {
		starts.push(at);
		at += (lines[i + 1] ?? 0) - (lines[i] ?? 0) + 1;
	}
	const lineOf = (at: number): number => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if ((starts[middle] ?? 0) <= at) low = middle;
			else high = middle - 1;
		}
		return low;
	};
	const placeOf = (at: number, index: number): number =>
		(lines[2 * index] ?? 0) + at - (starts[index] ?? 0);
	return (start, end) => {
		const first = lineOf(start);
		return {
			start: placeOf(start, first),
			// By its last character: the place after it may be the next line's.
			end: placeOf(end - 1, lineOf(end - 1)) + 1,
			line: line + first,
		};
	};
}

/** The character of each named reference in the addresses, by the library's table: each name is looked up once. */
function namedReferences(links: readonly FoundLink[]): Map<string, string> {
	const names = new Set<string>();
	for (const { written, auto } of links) {
		if (!auto) for (const name of namesIn(written)) names.add(name);
	}
	const characters = new Map<string, string>();
	const all = [...names];
	for (let at = 0; at < all.length; at += NAMES_AT_ONCE) {
		const some = all.slice(at, at + NAMES_AT_ONCE);
		// No reference stands for the character between them.
		const read = textOf(fromMarkdown(some.map((name) => `&${name};`).join("\u0001"))).split(
			"\u0001",
		);
		for (const [index, name] of some.entries()) characters.set(name, read[index] ?? `&${name};`);
	}
	return characters;
}

const NAMES_AT_ONCE = 200;

/**
 * Every inline link and reference definition of a Markdown body, in order (CommonMark, as the Markdown library reads
 * it). Code spans, fenced and indented code and HTML hold no links. Images are not links, so they are given only with
 * `images` (a moved document's own addresses, ADR 0027). An autolink (`<https://…>`) always has a scheme, so it is
 * given only when the body has a link of another form. Reads only.
 */
export function readLinks(body: string, options: { readonly images?: boolean } = {}): BodyLink[] {
	if (!MAY_LINK.test(body)) return [];
	const found = linksOf(body, false);
	const named = namedReferences(found);
	const links: BodyLink[] = [];
	for (const { kind, written, auto, start, end, line } of found) {
		if (kind === "wiki" || (kind === "image" && options.images !== true)) continue;
		const url = auto ? written : readAddress(written, (name) => named.get(name));
		links.push({ kind, url, start, end, line });
	}
	return links;
}

/** A wiki link written in a Markdown body (ADR 0027): its parts, and where it is, as `BodyLink` gives them. */
export interface BodyWikiLink extends WikiParts {
	readonly start: number;
	readonly end: number;
	readonly line: number;
}

/**
 * Every wiki link of a Markdown body, in order (`wiki-links.ts`): never in code spans, fenced or indented code, raw
 * HTML, an image or a link's text; `\[[` is an escape. Reads only.
 */
export function readWikiLinks(body: string): BodyWikiLink[] {
	if (!body.includes("[[")) return [];
	const links: BodyWikiLink[] = [];
	for (const { kind, written, start, end, line } of linksOf(body, true)) {
		const parts = kind === "wiki" ? wikiParts(written) : null;
		if (parts !== null) links.push({ ...parts, start, end, line });
	}
	return links;
}
