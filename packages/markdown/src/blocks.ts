// The blocks of a Markdown body, found line by line in time in proportion to its size. The library builds a tree of
// everything first, and its time grows faster than the text for most shapes: nested lists, quotes, many short blocks.
// The rules are CommonMark's as `micromark` reads them, its few departures included, so both see the same blocks; the
// tests compare them over the fixtures and made-up texts.

/** A block whose text is read for emphasis, links and the like: a heading or a paragraph. */
export interface TextBlock {
	readonly kind: "heading" | "paragraph";
	/** A heading's level; 0 for a paragraph. */
	readonly level: number;
	/** How many quotes and list items it is in; 0 at the top level of the body. */
	readonly depth: number;
	/**
	 * Its lines as written, without the marks of the quotes and lists around it, joined by LF; to ask for while the block
	 * is visited. A `#` heading has its marks. One with a line under it is without that line, and starts with the link
	 * definitions right before it, if any.
	 */
	text(): string;
}

interface Quote {
	readonly list: false;
}

interface ListItem {
	readonly list: true;
	/** What an item of the same list starts with: `-`, `*`, `+`, or `.` or `)` after a number. */
	readonly marker: string;
	/** The columns that belong to the item: a line indented by as many is in it. */
	readonly size: number;
	/** The item's first line held nothing after the marker. */
	startsBlank: boolean;
	/** And so did the next: what follows is not in the item. */
	ended: boolean;
}

type Container = Quote | ListItem;

const QUOTE: Quote = { list: false };

/** The block still open after a line. A `fence` and `html` take every line of their containers, whatever is in it. */
type Open =
	| { readonly kind: "paragraph"; readonly lines: number[] }
	| { readonly kind: "indented" }
	| { readonly kind: "fence"; readonly mark: string; readonly length: number }
	/** `end` closes it, on the line it is in; null when a blank line does. */
	| { readonly kind: "html"; readonly end: RegExp | null };

const TAB = 4;

/** A place in one line, in columns: a tab reaches the next multiple of four, and a container may take part of one. */
class Cursor {
	readonly body: string;
	/** The offset in the body, and where the line ends; `last` is after its last character that is no blank. */
	at: number;
	readonly end: number;
	readonly last: number;
	column = 0;
	/** The columns of the tab before `at` that are not taken yet. */
	tab = 0;
	/** Per mark, from where on the line holds only it and blanks: found once, however many places ask. */
	readonly runs = new Map<string, number>();

	constructor(body: string, start: number, end: number) {
		this.body = body;
		this.at = start;
		this.end = end;
		let last = end;
		while (last > start && isBlank(body[last - 1])) last -= 1;
		this.last = last;
	}

	/** Whether nothing but blanks is left. */
	get blank(): boolean {
		return this.at >= this.last;
	}

	/** The next character, a space for a column of a tab; "" at the end of the line. */
	get next(): string {
		if (this.tab > 0) return " ";
		if (this.at >= this.end) return "";
		const char = this.body[this.at] ?? "";
		return char === "\t" ? " " : char;
	}

	/** Takes up to `most` columns of blanks and gives how many it took. */
	blanks(most: number): number {
		let taken = 0;
		while (taken < most && this.next === " ") {
			this.take();
			taken += 1;
		}
		return taken;
	}

	take(): void {
		if (this.tab > 0) this.tab -= 1;
		else {
			if (this.body[this.at] === "\t") this.tab = TAB - (this.column % TAB) - 1;
			this.at += 1;
		}
		this.column += 1;
	}

	save(): readonly [at: number, column: number, tab: number] {
		return [this.at, this.column, this.tab];
	}

	restore([at, column, tab]: readonly [number, number, number]): void {
		this.at = at;
		this.column = column;
		this.tab = tab;
	}

	rest(): string {
		return this.body.slice(this.at, this.end);
	}

	/** Whether the rest of the line is a thematic break of the mark it starts with. */
	isBreak(): boolean {
		const mark = this.body[this.at] ?? "";
		let from = this.runs.get(mark);
		if (from === undefined) {
			from = this.last;
			while (from > this.at && (this.body[from - 1] === mark || isBlank(this.body[from - 1]))) {
				from -= 1;
			}
			this.runs.set(mark, from);
		}
		if (this.at < from) return false;
		let marks = 0;
		for (let at = this.at; at < this.last && marks < 3; at += 1) {
			if (this.body[at] === mark) marks += 1;
		}
		return marks === 3;
	}
}

function isBlank(char: string | undefined): boolean {
	return char === " " || char === "\t";
}

/**
 * Calls `visit` with each heading and paragraph of the body, in order, until it returns true. A paragraph comes once
 * the line after it is read, and with it the link definitions at its start.
 */
export function visitText(body: string, visit: (block: TextBlock) => boolean): void {
	const containers: Container[] = [];
	/** Where the quotes are among them: a blank line ends the first one it meets and stays in every list item. */
	const quotes: number[] = [];
	let open: Open | null = null;

	const leave = (depth: number): void => {
		containers.length = depth;
		while ((quotes.at(-1) ?? -1) >= depth) quotes.pop();
	};
	const paragraph = (lines: readonly number[], depth: number): TextBlock => ({
		kind: "paragraph",
		level: 0,
		depth,
		text: () => joined(body, lines),
	});

	// The library leaves out a byte order mark at the start.
	const breaks = /[\r\n]/g;
	for (let start = body.startsWith("\uFEFF") ? 1 : 0; start < body.length; ) {
		breaks.lastIndex = start;
		const end = breaks.exec(body)?.index ?? body.length;
		const line = new Cursor(body, start, end);
		start = body[end] === "\r" && body[end + 1] === "\n" ? end + 2 : end + 1;

		// 1. The containers this line is still in.
		const before = containers.length;
		let kept = 0;
		let newItem = false;
		while (kept < containers.length) {
			if (line.blank) {
				kept = firstFrom(quotes, kept) ?? containers.length;
				const last = containers.at(-1);
				if (kept === containers.length && last?.list === true) last.ended ||= last.startsBlank;
				break;
			}
			const container = containers[kept] as Container;
			if (!container.list) {
				if (!takeQuote(line)) break;
				kept += 1;
				continue;
			}
			const { ended } = container;
			container.ended = false;
			container.startsBlank = false;
			if (!ended) {
				const from = line.save();
				if (line.blanks(container.size) === container.size) {
					kept += 1;
					continue;
				}
				line.restore(from);
			}
			const item = takeItem(line, false, container.marker);
			if (item === null) break;
			// The next item of the list: what was open in the one before is not any more.
			if (open?.kind === "paragraph" && visit(paragraph(open.lines, before))) return;
			open = null;
			leave(kept);
			containers.push(item);
			kept += 1;
			newItem = true;
			break;
		}

		// 2. The containers that start on it. A fence or HTML block its line is still in takes the line as it is.
		let lazy = false;
		if (!(open !== null && kept === containers.length && isWhole(open))) {
			// What a paragraph is not ended by stays true for each container that starts on the line, as the library has it.
			const interrupts = open !== null && kept === containers.length;
			let started = newItem;
			for (;;) {
				const container = takeContainer(line, interrupts);
				if (container === null) break;
				if (!started) {
					if (open?.kind === "paragraph" && visit(paragraph(open.lines, before))) return;
					open = null;
					leave(kept);
					started = true;
				}
				if (!container.list) quotes.push(containers.length);
				containers.push(container);
			}
			lazy = !started && kept < containers.length;
		}

		// 3. The block it goes on with, or ends.
		let ended: number[] | null = null;
		if (open !== null) {
			if (open.kind === "paragraph") {
				if (!line.blank && goesOn(line, lazy)) {
					open.lines.push(line.at, line.end);
					continue;
				}
				ended = open.lines;
				open = null;
			} else if (!lazy) {
				const takes = takesLine(open, line);
				if (takes !== "none") {
					if (takes === "last") open = null;
					continue;
				}
				open = null;
			} else {
				open = null;
			}
		}
		if (lazy && !(ended !== null && waits(line))) leave(kept);
		const depth = containers.length;
		if (line.blank) {
			if (ended !== null && visit(paragraph(ended, before))) return;
			continue;
		}

		// 4. The block that starts on it.
		if (ended !== null) {
			const level = lazy ? 0 : underline(line);
			if (level > 0 && !isOnlyDefinitions(body, ended)) {
				const lines = ended;
				const heading = { kind: "heading", level, depth, text: () => joined(body, lines) } as const;
				if (visit(heading)) return;
				continue;
			}
			if (visit(paragraph(ended, before))) return;
		}
		if (line.blanks(TAB - 1) === TAB - 1 && line.next === " ") {
			// On a line outside the containers of the one before, the library has the code end with the line.
			if (!lazy) open = { kind: "indented" };
			continue;
		}
		const level = atxLevel(line);
		if (level > 0) {
			if (visit({ kind: "heading", level, depth, text: () => line.rest() })) return;
			continue;
		}
		if ("*-_".includes(line.next) && line.isBreak()) continue;
		open = fenceAt(line) ?? htmlAt(line, false);
		if (open === null) open = { kind: "paragraph", lines: [line.at, line.end] };
		else if (open.kind === "html" && open.end?.test(line.rest()) === true) open = null;
	}
	if (open?.kind === "paragraph") visit(paragraph(open.lines, containers.length));
}

/** Whether a line on its own is a paragraph: no other block, in no quote or list, and no link definition. */
export function isParagraph(line: string): boolean {
	let text = false;
	visitText(line, (block) => {
		text = block.kind === "paragraph" && block.depth === 0 && definitionsAt(block.text()).end === 0;
		return true;
	});
	return text;
}

/** The first number of a sorted list that is at least `least`. */
function firstFrom(sorted: readonly number[], least: number): number | undefined {
	let low = 0;
	let high = sorted.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if ((sorted[middle] ?? 0) < least) low = middle + 1;
		else high = middle;
	}
	return sorted[low];
}

function joined(body: string, lines: readonly number[]): string {
	const texts: string[] = [];
	for (let i = 0; i < lines.length; i += 2) texts.push(body.slice(lines[i], lines[i + 1]));
	return texts.join("\n");
}

function takeQuote(line: Cursor): boolean {
	const from = line.save();
	line.blanks(TAB - 1);
	if (line.next !== ">") {
		line.restore(from);
		return false;
	}
	line.take();
	line.blanks(1);
	return true;
}

function takeContainer(line: Cursor, interrupts: boolean): Container | null {
	return takeQuote(line) ? QUOTE : takeItem(line, interrupts, null);
}

/**
 * The list item that starts here, of the list with `marker` or of a new one (null). One that would end a paragraph
 * must have text, and `1` as its number.
 */
function takeItem(line: Cursor, interrupts: boolean, marker: string | null): ListItem | null {
	const from = line.save();
	const item = itemAt(line, interrupts, marker);
	if (item === null) line.restore(from);
	return item;
}

function itemAt(line: Cursor, interrupts: boolean, marker: string | null): ListItem | null {
	if (line.blank) return null;
	const { column } = line;
	line.blanks(TAB - 1);
	let mark = line.next;
	if ("-+*".includes(mark)) {
		if (mark !== "+" && line.isBreak()) return null;
	} else {
		let digits = 0;
		while (digits < 9 && line.next >= "0" && line.next <= "9") {
			line.take();
			digits += 1;
		}
		if (digits === 0 || (interrupts && (digits > 1 || mark !== "1"))) return null;
		mark = line.next;
		if (mark !== "." && mark !== ")") return null;
	}
	if (marker !== null && mark !== marker) return null;
	line.take();
	const list = { list: true, marker: mark, ended: false } as const;
	if (line.blank) {
		if (interrupts) return null;
		return { ...list, size: line.column - column + 1, startsBlank: true };
	}
	const text = line.save();
	const gap = line.blanks(TAB + 1);
	if (gap === 0) return null;
	if (gap > TAB) {
		// Indented code: one column is the item's, the rest the code's.
		line.restore(text);
		line.take();
	}
	return { ...list, size: line.column - column, startsBlank: false };
}

function isWhole({ kind }: Open): boolean {
	return kind === "fence" || kind === "html";
}

/** Whether the line is one more of the open paragraph. */
function goesOn(line: Cursor, lazy: boolean): boolean {
	const from = line.save();
	if (line.blanks(TAB) === TAB) {
		line.restore(from);
		return true;
	}
	const ends =
		atxLevel(line) > 0 ||
		(!lazy && underline(line) > 0) ||
		("*-_".includes(line.next) && line.isBreak()) ||
		fenceAt(line) !== null ||
		htmlAt(line, !lazy) !== null;
	line.restore(from);
	return !ends;
}

/**
 * Whether a tag of no block's name ends a paragraph on a line outside its containers. The library settles it only with
 * the next line, so until then that line counts as inside: one that is in them goes on with the HTML.
 */
function waits(line: Cursor): boolean {
	const from = line.save();
	line.blanks(TAB - 1);
	const tag = htmlAt(line, true) === null && htmlAt(line, false) !== null;
	line.restore(from);
	return tag;
}

/** What an open block other than a paragraph does with a line of its containers: takes it, as its last one, or not. */
function takesLine(
	open: Exclude<Open, { kind: "paragraph" }>,
	line: Cursor,
): "more" | "last" | "none" {
	if (open.kind === "html") {
		if (open.end === null) return line.blank ? "last" : "more";
		return open.end.test(line.rest()) ? "last" : "more";
	}
	const from = line.save();
	if (open.kind === "indented") {
		if (line.blank || line.blanks(TAB) === TAB) return "more";
		line.restore(from);
		return "none";
	}
	line.blanks(TAB - 1);
	const { mark, length } = open;
	let at = line.at;
	if (line.next === mark) while (at < line.end && line.body[at] === mark) at += 1;
	return at - line.at >= length && at >= line.last ? "last" : "more";
}

/** The level of the `#` heading the line is from here on, or 0. */
function atxLevel(line: Cursor): number {
	if (line.next !== "#") return 0;
	let at = line.at;
	while (at < line.end && line.body[at] === "#") at += 1;
	const level = at - line.at;
	return level <= 6 && (at === line.end || isBlank(line.body[at])) ? level : 0;
}

/** The level a line gives the paragraph above it: 1 for `=`s, 2 for `-`s, 0 for any other line. */
function underline(line: Cursor): number {
	const from = line.save();
	line.blanks(TAB - 1);
	const mark = line.next;
	let at = line.at;
	line.restore(from);
	if (mark !== "=" && mark !== "-") return 0;
	while (at < line.last && line.body[at] === mark) at += 1;
	if (at < line.last) return 0;
	return mark === "=" ? 1 : 2;
}

function fenceAt(line: Cursor): Extract<Open, { kind: "fence" }> | null {
	const mark = line.next;
	if (mark !== "`" && mark !== "~") return null;
	let at = line.at;
	while (at < line.end && line.body[at] === mark) at += 1;
	const length = at - line.at;
	if (length < 3) return null;
	// Backticks after them make it code in a line of text.
	if (mark === "`" && line.body.slice(at, line.end).includes("`")) return null;
	return { kind: "fence", mark, length };
}

const RAW = /^<(?:pre|script|style|textarea)(?:[ \t>]|$)/i;
/** The tags that start a block whatever comes after their name (CommonMark, HTML blocks, start condition 6). */
const BLOCK_TAGS = new Set(
	(
		"address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt " +
		"fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li " +
		"link main menu menuitem nav noframes ol optgroup option p param search section summary table tbody td tfoot th " +
		"thead title tr track ul"
	).split(" "),
);
const BLOCK_TAG = /^<\/?([a-z][a-z0-9-]*)(?:[ \t>]|\/>|$)/i;

/** Whether a line is one whole tag, whatever its name, with nothing but blanks after it (start condition 7). */
function isWholeTag(line: string): boolean {
	const name = /^<(\/?)[a-z][a-z0-9-]*(?=[ \t/>]|$)/i.exec(line);
	if (name === null) return false;
	let at = name[0].length;
	const skip = (characters: RegExp): void => {
		characters.lastIndex = at;
		at += characters.exec(line)?.[0].length ?? 0;
	};
	const ends = (): boolean => /^>[ \t]*$/.test(line.slice(at));
	skip(BLANKS);
	if (name[1] === "/") return ends();
	while (/[a-z:_]/i.test(line.charAt(at))) {
		skip(ATTRIBUTE_NAME);
		skip(BLANKS);
		while (line[at] === "=") {
			at += 1;
			skip(BLANKS);
			const quote = line.charAt(at);
			if (quote === "" || "<=>`".includes(quote)) return false;
			if (quote === '"' || quote === "'") {
				const close = line.indexOf(quote, at + 1);
				if (close === -1) return false;
				at = close + 1;
				if (!/[ \t/>]/.test(line.charAt(at))) return false;
				skip(BLANKS);
				break;
			}
			// After a value without quotes the library takes another `=` too.
			skip(BARE_VALUE);
			skip(BLANKS);
		}
	}
	if (line[at] === "/") at += 1;
	return ends();
}

const BLANKS = /[ \t]*/y;
const ATTRIBUTE_NAME = /[a-z0-9:_.-]*/iy;
const BARE_VALUE = /[^ \t"'/<=>`]*/y;

/** The HTML block that starts here. A tag of no block's name can't end a paragraph. */
function htmlAt(line: Cursor, endsParagraph: boolean): Extract<Open, { kind: "html" }> | null {
	if (line.next !== "<") return null;
	const text = line.rest();
	const until = (end: RegExp | null) => ({ kind: "html", end }) as const;
	if (text.startsWith("<!--")) return until(/-->/);
	if (text.startsWith("<?")) return until(/\?>/);
	if (/^<![a-z]/i.test(text)) return until(/>/);
	// The library takes the `]`s two by two, so an odd number of them doesn't end it.
	if (text.startsWith("<![CDATA[")) return until(/(?:^|[^\]])(?:\]\])+>/);
	if (RAW.test(text)) return until(/<\/(?:pre|script|style|textarea)>/i);
	const name = BLOCK_TAG.exec(text)?.[1]?.toLowerCase();
	if (name !== undefined && BLOCK_TAGS.has(name)) return until(null);
	return !endsParagraph && isWholeTag(text) ? until(null) : null;
}

/** The labels of the link definitions a paragraph starts with, as written, and where the line after them starts. */
export function definitionsAt(text: string): {
	readonly labels: readonly string[];
	readonly end: number;
} {
	const labels: string[] = [];
	let at = 0;
	let end = 0;
	while (text[at] === "[") {
		const found = definition(text, at);
		if (found === null) break;
		labels.push(found.label);
		end = Math.min(found.end + 1, text.length);
		at = skipBlanks(text, end);
	}
	return { labels, end };
}

function isOnlyDefinitions(body: string, lines: readonly number[]): boolean {
	if (body[lines[0] ?? 0] !== "[") return false;
	const text = joined(body, lines);
	return definitionsAt(text).end === text.length;
}

/** A label holds at most 999 characters, no bracket without a backslash, and something other than blanks. */
const LABEL = /\[((?:[^[\]\\]|\\[[\]\\]|\\(?![[\]\\]))*)\]:/y;

function definition(text: string, start: number): { label: string; end: number } | null {
	LABEL.lastIndex = start;
	const [whole, label = ""] = LABEL.exec(text) ?? [];
	if (whole === undefined || label.length > 999 || /^[ \t\n]*$/.test(label)) return null;
	const target = destination(text, skipSpace(text, start + whole.length));
	if (target === null) return null;
	const titled = title(text, target);
	const end = titled ?? skipBlanks(text, target);
	return end === text.length || text[end] === "\n" ? { label, end } : null;
}

function skipBlanks(text: string, from: number): number {
	let at = from;
	while (isBlank(text[at])) at += 1;
	return at;
}

function skipSpace(text: string, from: number): number {
	let at = from;
	while (isBlank(text[at]) || text[at] === "\n") at += 1;
	return at;
}

/** Where the address that starts here ends, or null when none does. */
function destination(text: string, start: number): number | null {
	if (text[start] === "<") {
		for (let at = start + 1; at < text.length; at += 1) {
			const char = text[at];
			if (char === ">") return at + 1;
			if (char === "<" || char === "\n") return null;
			if (char === "\\" && "<>\\".includes(text[at + 1] ?? " ")) at += 1;
		}
		return null;
	}
	let depth = 0;
	let at = start;
	for (; at < text.length; at += 1) {
		const char = text.charAt(at);
		if (depth === 0 && (char === ")" || isBlank(char) || char === "\n")) break;
		if (char <= " " || char === "\u007f") return null;
		if (char === "(") depth += 1;
		else if (char === ")") depth -= 1;
		else if (char === "\\" && "()\\".includes(text[at + 1] ?? " ")) at += 1;
	}
	return at === start || depth > 0 ? null : at;
}

/** Where the title after an address ends, with the blanks after it, when one ends at the end of a line; else null. */
function title(text: string, target: number): number | null {
	const start = skipSpace(text, target);
	const opener = text.charAt(start);
	if (start === target || opener === "" || !"\"'(".includes(opener)) return null;
	const closer = opener === "(" ? ")" : opener;
	for (let at = start + 1; at < text.length; at += 1) {
		const char = text[at];
		if (char === closer) {
			const end = skipBlanks(text, at + 1);
			return end === text.length || text[end] === "\n" ? end : null;
		}
		if (char === "\\" && (text[at + 1] === closer || text[at + 1] === "\\")) at += 1;
	}
	return null;
}
