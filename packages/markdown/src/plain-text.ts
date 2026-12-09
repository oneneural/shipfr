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
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const DEFINITION = /^ {0,3}\[[^\]^]+\]:\s*\S/;
const QUOTE = /^\s*(?:>\s?)+/;
const LIST = /^\s*(?:[-+*]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?(?:[ \t]+|$)/;
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$|^\s*\|\s*:?-+:?\s*\|?\s*$/;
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
		const atx = ATX.exec(line);
		if (atx !== null) {
			heading(atx[2] ?? "", atx[1]?.length ?? 1);
			continue;
		}
		if (DELIMITER_ROW.test(line) && line.includes("|")) {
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
		if (table || (line.includes("|") && DELIMITER_ROW.test(next) && next.includes("|"))) {
			const cells = cellsOf(line).map((cell) => collapse(inline(cell)));
			if (cells.some((cell) => cell !== "")) emit(cells.join("\t"));
			continue;
		}
		const text = collapse(inline(line.replace(LIST, "").replace(/^\[\^[^\]]+\]:\s*/, "")));
		if (text !== "") emit(text);
	}
	return { text: lines.join("\n"), headings };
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
	const held = line.replace(
		/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g,
		(whole, _ticks, code: string) => {
			if (codes.length >= CODE_SLOTS) return whole;
			codes.push(
				code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "" ? code.slice(1, -1) : code,
			);
			return String.fromCharCode(CODE_HELD + codes.length - 1);
		},
	);
	return prose(held).replace(
		CODE_HELD_CHARS,
		(char) => codes[char.charCodeAt(0) - CODE_HELD] ?? char,
	);
}

function prose(text: string): string {
	const held = text.replace(ESCAPABLE, (_, char: string) =>
		String.fromCharCode(HELD + char.charCodeAt(0)),
	);
	return held
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/!\[([^\]]*)\]\[[^\]]*\]/g, "$1")
		.replace(/\[\^[^\]]+\]/g, "")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
		.replace(/<((?:https?|mailto|ftp):[^\s>]+|[^\s>@]+@[^\s>@]+)>/gi, "$1")
		.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?\/?>/g, "")
		.replace(/(^|[^\p{L}\p{N}*_~])(?:\*{1,3}|_{1,3}|~{1,2})(?=[^\s*_~])/gu, "$1")
		.replace(/(?<=[^\s*_~])(?:\*{1,3}|_{1,3}|~{1,2})(?=$|[^\p{L}\p{N}*_~])/gu, "")
		.replace(/\\$/, "")
		.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (whole, name: string) =>
			entity(whole, name),
		)
		.replace(/[-]/g, (char) => String.fromCharCode(char.charCodeAt(0) - HELD));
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
