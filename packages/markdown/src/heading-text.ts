import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as textOf } from "mdast-util-to-string";
import { definitionsAt, type TextBlock, visitText } from "./blocks.ts";
import { labelKey } from "./link-syntax.ts";
import { plainText } from "./plain-text.ts";
import { atxHeading } from "./text-ends.ts";

// A heading's text as the Markdown library reads it. Only the heading goes to the library: its time for a whole body
// grows faster than the body.

/** A longer heading is read by `plainText`, whose time stays in proportion. */
const PARSED_MAX = 1000;
/** A `#` heading of nothing but its marks. */
const NO_TEXT = /^#{1,6}[ \t]*(?:#+[ \t]*)?$/;
/** Without one of these a line is its own text. */
const MARKUP = /[\r\n\\`*_[\]<&!]/;

/** How many headings the library reads at once: one by one costs three times as much, and very many grow slower. */
const AT_ONCE = 50;

/** The headings `readHeadings` and a document's title come from: at the top level, so in no quote or list. */
export function isTopHeading(block: TextBlock): boolean {
	return block.kind === "heading" && block.depth === 0;
}

/**
 * Reads the texts of some top-level headings of a body as plain text: inline markup read as its text, trimmed. A line
 * break in one is as the body has it. With `quick` only `plainText` reads what has markup.
 */
export type HeadingReader = (headings: readonly TextBlock[], quick?: boolean) => string[];

export function headingReader(body: string): HeadingReader {
	let defined: ReadonlyMap<string, string> | undefined;
	return (headings, quick = false) =>
		textsOf(body, headings, quick, () => {
			defined ??= definitionsOf(body);
			return defined;
		});
}

function textsOf(
	body: string,
	headings: readonly TextBlock[],
	quick: boolean,
	definitionsIn: () => ReadonlyMap<string, string>,
): string[] {
	const texts: string[] = [];
	/** What the library reads, each once, with the headings it is the text of. */
	const sources = new Map<string, { readonly written: string; readonly of: number[] }>();
	for (const [index, block] of headings.entries()) {
		const text = block.text();
		const underlined = !/^#{1,6}(?:[ \t]|$)/.test(text);
		// At the top level a line has no marks before it, so the body has the text as it is, line breaks included.
		// The library reads a NUL as U+FFFD.
		const whole = body.slice(block.lines[0], block.lines.at(-1)).replaceAll("\0", "\uFFFD");
		const written = underlined ? whole.slice(ownStart(whole, text)) : whole;
		if (!underlined && NO_TEXT.test(whole)) texts.push("");
		else if (!MARKUP.test(written)) {
			texts.push((underlined ? written : (atxHeading(written)?.text ?? "")).trim());
		} else if (quick || written.length > PARSED_MAX) {
			const line = `${underlined ? "# " : ""}${written.replace(/\s+/g, " ")}`;
			texts.push(plainText(line).headings[0]?.text ?? "");
		} else {
			texts.push("");
			// After a definition its first line is text whatever it starts with, as it was in the body.
			const source = underlined ? `[\uE000]: _ "_"\n${written}\n===` : written;
			const same = sources.get(source);
			if (same === undefined) sources.set(source, { written, of: [index] });
			else same.of.push(index);
		}
	}
	const parsed = [...sources];
	for (let at = 0; at < parsed.length; at += AT_ONCE) {
		const some = parsed.slice(at, at + AT_ONCE);
		const labels = new Set(some.flatMap(([, { written }]) => labelsIn(written, definitionsIn)));
		const definitions = [...labels].map((label) => `[${label}]: _`);
		const text = [...some.map(([source]) => source), "", ...definitions].join("\n");
		const read = fromMarkdown(text).children.filter((node) => node.type === "heading");
		for (const [i, [, { of }]] of some.entries()) {
			const node = read[i];
			for (const index of of) texts[index] = node === undefined ? "" : textOf(node).trim();
		}
	}
	return texts;
}

/** Where a heading with a line under it starts in the body's lines, after the link definitions before it. */
function ownStart(whole: string, text: string): number {
	const lines = text.slice(0, definitionsAt(text).end).split("\n").length - 1;
	const breaks = /\r\n|\r|\n/g;
	for (let line = 0; line < lines; line += 1) breaks.exec(whole);
	return breaks.lastIndex;
}

/** The labels of the body's link definitions, by the form labels are compared in. */
function definitionsOf(body: string): Map<string, string> {
	const labels = new Map<string, string>();
	if (!body.includes("]:")) return labels;
	visitText(body, (block) => {
		for (const { label } of definitionsAt(block.text()).definitions) {
			labels.set(labelKey(label), label);
		}
		return false;
	});
	return labels;
}

/** The labels a heading names that the body defines: `[text]` is a link only when `text` is one. */
function labelsIn(written: string, definitionsIn: () => ReadonlyMap<string, string>): string[] {
	if (!written.includes("]")) return [];
	const defined = definitionsIn();
	const named = new Set<string>();
	for (const [, label = ""] of written.matchAll(/\[((?:[^[\]\\]|\\[\s\S])*)\]/g)) {
		const known = defined.get(labelKey(label));
		if (known !== undefined) named.add(known);
	}
	return [...named];
}
