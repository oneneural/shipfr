import {
	defineLanguageFacet,
	ensureSyntaxTree,
	Language,
	LanguageSupport,
	syntaxTree,
} from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import {
	Autolink,
	type BlockContext,
	type Element,
	type LeafBlock,
	type LeafBlockParser,
	type Line,
	type MarkdownConfig,
	parser,
	Strikethrough,
	TaskList,
} from "@lezer/markdown";

/**
 * How the editor reads Markdown: `@lezer/markdown` with GFM, a frontmatter block and wiki links. Not
 * `@codemirror/lang-markdown`, which brings HTML, CSS and JavaScript grammars. The tree only says what to draw and what
 * a key means there: nothing is ever written from it.
 */

type Tree = ReturnType<typeof syntaxTree>;
export type SyntaxNode = Tree["topNode"];

const FENCE = /^(---|\.\.\.)\s*$/;

/** A frontmatter block at the very start (`---` to the next `---` or `...` line): metadata, not Markdown. */
const frontmatter: MarkdownConfig = {
	defineNodes: [{ name: "Frontmatter", block: true }],
	parseBlock: [
		{
			name: "Frontmatter",
			before: "HorizontalRule",
			parse(cx, line) {
				if (cx.lineStart !== 0 || !/^---\s*$/.test(line.text)) return false;
				let end = line.text.length;
				while (cx.nextLine()) {
					end = cx.lineStart + line.text.length;
					if (FENCE.test(line.text)) {
						cx.nextLine();
						break;
					}
				}
				cx.addElement(cx.elt("Frontmatter", 0, end));
				return true;
			},
		},
	],
};

/** `[[target]]` and `[[target|label]]` (ADR 0027), by the rule of `@shipfr/markdown/wiki-links`. */
const wikiLinks: MarkdownConfig = {
	defineNodes: [{ name: "WikiLink" }],
	parseInline: [
		{
			name: "WikiLink",
			before: "Link",
			parse(cx, next, pos) {
				if (next !== 91 || cx.char(pos + 1) !== 91) return -1;
				const text = cx.slice(pos, Math.min(cx.end, pos + 1004));
				const found = /^\[\[[^[\]\r\n]+\]\]/.exec(text);
				if (found === null) return -1;
				return cx.addElement(cx.elt("WikiLink", pos, pos + found[0].length));
			},
		},
	],
};

// Tables. The library's own parser misses a table whose dash row ends in `|` and then a space or the CR of a CRLF, which
// is valid. This is its method with both allowed. A table holds its cells, each with its text's own elements; what is
// between them (pipes, padding, the dash row) has no node, and `readRow` says where it is.

const DASHES = /^\|?(?:\s*:?-+:?\s*\|)+(?:\s*:?-+:?)?\s*$/;
const PIPE = /(?:^|[^\\])(?:\\\\)*\|/;
/** What can start an inline element. The words of a cell with none of it are only words, which most are. */
const INLINE = /[\\`*_~[\]<>!&@]|www\.|https?:|mailto:|xmpp:/i;

/** A cell's place in a row: between its pipes, and its text without the space around it. Both alike when it is empty. */
export interface CellSpan {
	readonly start: number;
	readonly end: number;
	readonly from: number;
	readonly to: number;
}

export interface RowSpan {
	readonly cells: readonly CellSpan[];
	/** Whether the row starts, and ends, with a pipe. */
	readonly open: boolean;
	readonly closed: boolean;
}

const isBlank = (code: number): boolean => code === 32 || (code >= 9 && code <= 13);

/** Reads a table's row. A pipe after a backslash is text, and one at either end of the row only closes it. */
export function readRow(row: string): RowSpan {
	const cells: CellSpan[] = [];
	let start = 0;
	let from = -1;
	let to = 0;
	let open = false;
	let pipes = 0;
	const cell = (end: number): void => {
		// An empty cell's text goes after one space of its padding.
		const at = start + (end - start > 1 ? 1 : 0);
		cells.push(from < 0 ? { start, end, from: at, to: at } : { start, end, from, to });
	};
	for (let at = 0; at < row.length; at++) {
		const code = row.charCodeAt(at);
		if (code === 124) {
			if (pipes === 0 && from < 0) open = true;
			else cell(at);
			pipes += 1;
			start = at + 1;
			from = -1;
		} else if (!isBlank(code)) {
			if (from < 0) from = at;
			if (code === 92 && at + 1 < row.length && !isBlank(row.charCodeAt(at + 1))) at += 1;
			to = at + 1;
		}
	}
	if (from >= 0) cell(row.length);
	return { cells, open, closed: pipes > (open ? 1 : 0) && from < 0 };
}

/** Whether two lines are a table's first: a header, and dashes for as many cells. */
const starts = (header: string, dashes: string): boolean =>
	DASHES.test(dashes) && cellsIn(header) === cellsIn(dashes);

const cellsIn = (row: string): number => readRow(row).cells.length;

/**
 * The trees of cells, by their text. The library reads a whole table again on each key in it; with its cells kept, a key
 * in a table of 500 rows costs little more than one in a short table.
 */
const cellTrees = new Map<string, Tree>();
const KEPT_CELLS = 5_000;

function cellTree(cx: BlockContext, text: string): Tree {
	const known = cellTrees.get(text);
	if (known !== undefined) return known;
	const cell = cx.elt("TableCell", 0, text.length, cx.parser.parseInline(text, 0));
	const tree = (cell as Element & { toTree(nodes: unknown): Tree }).toTree(cx.parser.nodeSet);
	if (cellTrees.size >= KEPT_CELLS) cellTrees.clear();
	cellTrees.set(text, tree);
	return tree;
}

class TableReader implements LeafBlockParser {
	/** Null before the second line, then whether that line is the table's dashes. */
	table: boolean | null = null;

	nextLine(cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
		if (this.table === null) {
			const text = line.text.slice(line.pos);
			this.table = depthOf(line) >= cx.depth && starts(leaf.content, text);
		}
		return false;
	}

	finish(cx: BlockContext, leaf: LeafBlock): boolean {
		if (this.table !== true) return false;
		const cells: Element[] = [];
		let start = leaf.start;
		leaf.content.split("\n").forEach((row, at) => {
			if (at !== 1)
				for (const { from, to } of readRow(row).cells) {
					if (from === to) continue;
					const text = row.slice(from, to);
					cells.push(
						INLINE.test(text)
							? cx.elt(cellTree(cx, text), start + from)
							: cx.elt("TableCell", start + from, start + to),
					);
				}
			start += row.length + 1;
		});
		cx.addLeafElement(leaf, cx.elt("Table", leaf.start, leaf.start + leaf.content.length, cells));
		return true;
	}
}

const tables: MarkdownConfig = {
	defineNodes: [{ name: "Table", block: true }, { name: "TableCell" }],
	parseBlock: [
		{
			name: "Table",
			leaf: (_cx, leaf) => (PIPE.test(leaf.content) ? new TableReader() : null),
			endLeaf(cx, line, leaf) {
				const reader = leaf.parsers.find((each) => each instanceof TableReader);
				// A line outside the quote or list is no row of its table, and of its paragraph only more text.
				if (depthOf(line) < cx.depth) return reader?.table === true;
				if (reader?.table === true) return false;
				const text = line.text.slice(line.basePos);
				if (!PIPE.test(text) || (reader?.table === null && starts(leaf.content, text)))
					return false;
				const next = within(line.text.slice(0, line.basePos), cx.peekLine());
				return next !== null && starts(text, next);
			},
			before: "SetextHeading",
		},
	],
};

/** A line without what starts the one before it, its quote marks and its list's indent; null where it lacks them. */
function within(before: string, line: string): string | null {
	const quotes = before.split(">").length - 1;
	const lead = new RegExp(`^(?: {0,3}>){${quotes}}`).exec(line)?.[0];
	if (lead === undefined) return null;
	const own = /^[ \t]*/.exec(line.slice(lead.length))?.[0] ?? "";
	const wanted = before.slice(before.lastIndexOf(">") + 1);
	// A quote mark's one space may be missing.
	return widthOf(own) >= widthOf(wanted) - (quotes > 0 ? 1 : 0)
		? line.slice(lead.length + own.length)
		: null;
}
const widthOf = (space: string): number => space.replaceAll("\t", "    ").length;

/** The library's own count of the lists and quotes a line goes on with. */
const depthOf = (line: Line): number => (line as Line & { readonly depth: number }).depth;

const TAG = /^<(?!(?:script|pre|style|textarea)(?:\s|>|$)|[!?])/i;

/**
 * A block of HTML that a blank line ends. The library's own parser takes only spaces and tabs for a blank line: not the
 * CR of a CRLF, nor the marks of a quote, and then all the text after the block is HTML too.
 */
const html: MarkdownConfig = {
	parseBlock: [
		{
			name: "HTMLToBlank",
			before: "HTMLBlock",
			parse(cx, line) {
				if (line.next !== 60 || !TAG.test(line.text.slice(line.pos))) return false;
				const first = parser.parse(line.text.slice(line.pos).trimEnd()).topNode.firstChild;
				if (first?.name !== "HTMLBlock") return false;
				const from = cx.lineStart + line.pos;
				const marks: Element[] = [];
				while (cx.nextLine()) {
					if (depthOf(line) < cx.depth) break;
					if (line.text.slice(line.basePos).trim() === "") break;
					marks.push(...line.markers);
				}
				cx.addElement(cx.elt("HTMLBlock", from, cx.prevLineEnd(), marks));
				return true;
			},
		},
	],
};

export const markdown = new LanguageSupport(
	new Language(
		defineLanguageFacet(),
		parser.configure([tables, html, TaskList, Strikethrough, Autolink, frontmatter, wikiLinks]),
		[],
		"markdown",
	),
);

/** The tree up to `to` when it parses in time, else what there is: a long document is parsed on as it is idle. */
export function treeOf(state: EditorState, to = state.doc.length): Tree {
	return ensureSyntaxTree(state, to, 100) ?? syntaxTree(state);
}

/** The nearest node of one of these names that holds `pos`, looking at both sides of it. */
export function nodeAt(
	state: EditorState,
	pos: number,
	names: readonly string[],
): SyntaxNode | null {
	const tree = treeOf(state);
	for (const side of [-1, 1] as const) {
		for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
			if (names.includes(node.name)) return node;
		}
	}
	return null;
}

export function childrenOf(node: SyntaxNode, name?: string): SyntaxNode[] {
	const found: SyntaxNode[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (name === undefined || child.name === name) found.push(child);
	}
	return found;
}
