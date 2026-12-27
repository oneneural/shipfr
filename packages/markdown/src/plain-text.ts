import { atxHeading } from "./text-ends.ts";

/** A heading of a body's plain text: where its text is (`[at, end)` in UTF-16 code units), its level and its text. */
export interface PlainHeading {
	readonly at: number;
	readonly end: number;
	readonly depth: number;
	readonly text: string;
}

/** A Markdown body as text: what search indexes and shows of it (SHIP-311.1). */
export interface PlainText {
	/** Each line of text on its own line, white space in it collapsed to single spaces, table cells split by tabs. */
	readonly text: string;
	/** Every non-empty heading, in order. */
	readonly headings: readonly PlainHeading[];
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const DEFINITION = /^ {0,3}\[[^\]^]+\]:\s*\S/;
const QUOTE = /^\s*(?:>\s?)+/;
const LIST = /^\s*(?:[-+*]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?(?:[ \t]+|$)/;
const DELIMITER_CELL = /^:?-+:?$/;
const ESCAPABLE = /\\([!-/:-@[-`{-~])/g;
/** Escaped punctuation waits as a private-use character, so no rule below takes it for syntax. */
const HELD = 0xf000;
/** And so does each code span of a line, up to `CODE_SLOTS` of them. */
const CODE_HELD = 0xf100;
const CODE_SLOTS = 0x700;
const CODE_HELD_CHARS = /[\uf100-\uf7ff]/g;

const ENTITIES: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	copy: "©",
	mdash: "—",
	ndash: "–",
	hellip: "…",
};

/**
 * A Markdown body's text without its syntax (CommonMark and GFM, read line by line for speed): heading marks and
 * setext underlines, emphasis and strikethrough, links (their text, not their target), images (their alt text), code
 * (its text, not its backticks or fence), list markers and task boxes, quote marks, table pipes and delimiter rows,
 * thematic breaks, HTML tags and comments, link definitions and footnote marks are gone, and escapes and entities read.
 * Every line of text stays a line, so a heading never runs into the paragraph after it; the headings' places are offsets
 * into the text, for naming the section a match is in.
 */
export function plainText(markdown: string): PlainText {
	const source = markdown.split(/\r\n|\r|\n/);
	const lines: string[] = [];
	const headings: PlainHeading[] = [];
	let length = 0;
	const emit = (text: string): number => {
		const at = length + (lines.length === 0 ? 0 : 1);
		lines.push(text);
		length = at + text.length;
		return at;
	};
	const heading = (raw: string, depth: number): void => {
		const text = collapse(inline(raw));
		if (text === "") return;
		const at = emit(text);
		headings.push({ at, end: at + text.length, depth, text });
	};

	let fence: string | null = null;
	// A fence opened inside a quote: its lines carry the quote's marks too.
	let quotedFence = false;
	let comment = false;
	let table = false;
	for (let i = 0; i < source.length; i += 1) {
		let line = source[i] ?? "";
		if (fence !== null) {
			// Code keeps its text; only the closing fence goes.
			if (quotedFence) line = line.replace(QUOTE, "");
			const close = FENCE.exec(line)?.[1] ?? "";
			if (close[0] === fence[0] && close.length >= fence.length) {
				fence = null;
			} else {
				const text = collapse(line);
				if (text !== "") emit(text);
			}
			continue;
		}
		if (comment) {
			const end = line.indexOf("-->");
			if (end < 0) continue;
			comment = false;
			line = line.slice(end + 3);
		}
		const open = line.lastIndexOf("<!--");
		if (open >= 0 && line.indexOf("-->", open) < 0) {
			comment = true;
			line = line.slice(0, open);
		}
		const unquoted = line.replace(QUOTE, "");
		const quoted = unquoted !== line;
		line = unquoted;
		if (line.trim() === "") {
			table = false;
			continue;
		}
		const opened = FENCE.exec(line);
		if (opened?.[1] !== undefined) {
			fence = opened[1];
			quotedFence = quoted;
			continue;
		}
		const atx = atxHeading(line);
		if (atx !== null) {
			heading(atx.text, atx.level);
			continue;
		}
		if (isDelimiterRow(line)) {
			table = true;
			continue;
		}
		if (BREAK.test(line) || DEFINITION.test(line)) continue;
		const next = source[i + 1] ?? "";
		const listed = LIST.test(line);
		if (!listed && !table && SETEXT.test(next) && !SETEXT.test(line)) {
			heading(line, next.trim().startsWith("=") ? 1 : 2);
			i += 1;
			continue;
		}
		if (table || (line.includes("|") && isDelimiterRow(next))) {
			const cells = cellsOf(line).map((cell) => collapse(inline(cell)));
			if (cells.some((cell) => cell !== "")) emit(cells.join("\t"));
			continue;
		}
		const text = collapse(inline(line.replace(LIST, "").replace(/^\[\^[^\]]+\]:\s*/, "")));
		if (text !== "") emit(text);
	}
	return { text: lines.join("\n"), headings };
}

/** Whether a line is a table's delimiter row: cells of dashes with at least one pipe, the outer pipes optional. */
function isDelimiterRow(line: string): boolean {
	if (!line.includes("|") || !line.includes("-")) return false;
	const cells = line.trim().split("|");
	if (cells[0] === "") cells.shift();
	if (cells.at(-1) === "") cells.pop();
	// `-|` alone is text: with one cell, a pipe must open the row.
	if (cells.length === 1 && !line.trimStart().startsWith("|")) return false;
	return cells.length > 0 && cells.every((cell) => DELIMITER_CELL.test(cell.trim()));
}

/** A table row's cells: split on unescaped pipes, the outer ones dropped. */
function cellsOf(row: string): string[] {
	const cells = row.trim().split(/(?<!\\)\|/);
	if (cells[0]?.trim() === "") cells.shift();
	if (cells.at(-1)?.trim() === "") cells.pop();
	return cells.map((cell) => cell.replaceAll("\\|", "|"));
}

/** One line's inline content as text: code spans kept as written, everything else read without its syntax. */
function inline(line: string): string {
	// Code spans wait as private-use characters while the rest is read, so emphasis around one still pairs up.
	const codes: string[] = [];
	const held = withoutCode(line, (code) => {
		if (codes.length >= CODE_SLOTS) return null;
		codes.push(
			code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "" ? code.slice(1, -1) : code,
		);
		return String.fromCharCode(CODE_HELD + codes.length - 1);
	});
	return prose(held).replace(
		CODE_HELD_CHARS,
		(char) => codes[char.charCodeAt(0) - CODE_HELD] ?? char,
	);
}

function prose(text: string): string {
	const held = text.replace(ESCAPABLE, (_, char: string) =>
		String.fromCharCode(HELD + char.charCodeAt(0)),
	);
	let read = withoutComments(held);
	read = unlinked(read, "![", "(", 0);
	read = unlinked(read, "![", "[", 0);
	read = withoutFootnoteMarks(read);
	read = unlinked(read, "[", "(", 0);
	read = unlinked(read, "[", "[", 1);
	return withoutTags(autolinked(read))
		.replace(/(^|[^\p{L}\p{N}*_~])(?:\*{1,3}|_{1,3}|~{1,2})(?=[^\s*_~])/gu, "$1")
		.replace(/(?<=[^\s*_~])(?:\*{1,3}|_{1,3}|~{1,2})(?=$|[^\p{L}\p{N}*_~])/gu, "")
		.replace(/\\$/, "")
		.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (whole, name: string) =>
			entity(whole, name),
		)
		.replace(/[-]/g, (char) => String.fromCharCode(char.charCodeAt(0) - HELD));
}

/**
 * Rewrites a text at each place that starts with `opener`: `read` gives what stands there instead and where to go on,
 * or null to keep it and go on after its first character.
 */
function rewrite(
	text: string,
	opener: string,
	read: (at: number) => { readonly text: string; readonly end: number } | null,
): string {
	let at = text.indexOf(opener);
	if (at === -1) return text;
	let out = "";
	let kept = 0;
	while (at !== -1) {
		const found = read(at);
		if (found !== null) {
			out += text.slice(kept, at) + found.text;
			kept = found.end;
		}
		at = text.indexOf(opener, found?.end ?? at + 1);
	}
	return out + text.slice(kept);
}

/**
 * Finds the next `wanted` at or after a place, remembering the last answer: asked for places in order, it reads the
 * text once, where a search from each opener would read the rest of a long line again each time.
 */
function finder(text: string, wanted: string): (from: number) => number {
	let asked = 0;
	let found = text.indexOf(wanted);
	return (from) => {
		if (from < asked || (found !== -1 && found < from)) found = text.indexOf(wanted, from);
		asked = from;
		return found;
	};
}

/** The line with each code span replaced by what `hold` gives for its code; null keeps the span as written. */
function withoutCode(line: string, hold: (code: string) => string | null): string {
	if (!line.includes("`")) return line;
	// A span is closed by the next run of exactly as many backticks: the runs of each length, in order.
	const runs = new Map<number, { readonly starts: number[]; next: number }>();
	for (const { index, 0: ticks } of line.matchAll(/`+/g)) {
		const same = runs.get(ticks.length);
		if (same === undefined) runs.set(ticks.length, { starts: [index], next: 0 });
		else same.starts.push(index);
	}
	let start = 0;
	return rewrite(line, "`", (at) => {
		// Unclosed, a run is tried again from its next backtick, as a shorter one: its end stays.
		if (at >= start) start = at;
		while (line[start] === "`") start += 1;
		const length = start - at;
		const same = runs.get(length);
		if (same === undefined) return null;
		while ((same.starts[same.next] ?? line.length) < start) same.next += 1;
		const close = same.starts[same.next];
		if (close === undefined) return null;
		const end = close + length;
		return { text: hold(line.slice(start, close)) ?? line.slice(at, end), end };
	});
}

function withoutComments(text: string): string {
	const close = finder(text, "-->");
	return rewrite(text, "<!--", (at) => {
		const end = close(at + 4);
		return end === -1 ? null : { text: "", end: end + 3 };
	});
}

/** The text with each `[text](…)` or `[text][…]` (after `!` for an image) as its text, of at least `least` characters. */
function unlinked(text: string, opener: "[" | "![", after: "(" | "[", least: number): string {
	const label = finder(text, "]");
	const target = finder(text, after === "(" ? ")" : "]");
	return rewrite(text, opener, (at) => {
		const start = at + opener.length;
		const end = label(start);
		if (end === -1 || end < start + least || text[end + 1] !== after) return null;
		const close = target(end + 2);
		return close === -1 ? null : { text: text.slice(start, end), end: close + 1 };
	});
}

function withoutFootnoteMarks(text: string): string {
	const close = finder(text, "]");
	return rewrite(text, "[^", (at) => {
		const end = close(at + 2);
		return end <= at + 2 ? null : { text: "", end: end + 1 };
	});
}

const SCHEME = /(?:https?|mailto|ftp):/iy;

/** The text with each `<address>` or `<name@host>` as the address in it. */
function autolinked(text: string): string {
	if (!text.includes("<")) return text;
	const spaces = spaceFinder(text);
	const closes = finder(text, ">");
	const ats = finder(text, "@");
	const seconds = finder(text, "@");
	return rewrite(text, "<", (at) => {
		const start = at + 1;
		const end = closes(start);
		if (end === -1 || spaces(start) < end) return null;
		SCHEME.lastIndex = start;
		const scheme = SCHEME.exec(text)?.[0].length;
		if (scheme === undefined || start + scheme >= end) {
			const sign = ats(start);
			if (sign <= start || sign + 1 >= end) return null;
			const second = seconds(sign + 1);
			if (second !== -1 && second < end) return null;
		}
		return { text: text.slice(start, end), end: end + 1 };
	});
}

/** Like `finder`, for the next white space; the text's length when there is none. */
function spaceFinder(text: string): (from: number) => number {
	const space = /\s/g;
	let asked = 0;
	let found = -1;
	return (from) => {
		if (from < asked || found < from) {
			space.lastIndex = from;
			found = space.exec(text)?.index ?? text.length;
		}
		asked = from;
		return found;
	};
}

const TAG = /<\/?[A-Za-z][A-Za-z0-9-]*/y;

function withoutTags(text: string): string {
	const close = finder(text, ">");
	return rewrite(text, "<", (at) => {
		TAG.lastIndex = at;
		const name = TAG.exec(text)?.[0].length;
		if (name === undefined) return null;
		const after = at + name;
		const end = /\s/.test(text.charAt(after))
			? close(after)
			: after + (text[after] === "/" ? 1 : 0);
		return end === -1 || text[end] !== ">" ? null : { text: "", end: end + 1 };
	});
}

function entity(whole: string, name: string): string {
	if (name.startsWith("#")) {
		const code =
			name[1] === "x" || name[1] === "X"
				? Number.parseInt(name.slice(2), 16)
				: Number.parseInt(name.slice(1), 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	}
	// Only the table's own names: `&constructor;` stays as written.
	const lower = name.toLowerCase();
	return (Object.hasOwn(ENTITIES, lower) ? ENTITIES[lower] : undefined) ?? whole;
}

function collapse(text: string): string {
	return text.replace(/\s+/gu, " ").trim();
}
