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
// is valid. This is its method with both allowed. A table is one node here, since the editor shows it as source.

const DASHES = /^\|?(?:\s*:?-+:?\s*\|)+(?:\s*:?-+:?)?\s*$/;
const PIPE = /(?:^|[^\\])(?:\\\\)*\|/;

/** How many cells a row has: a pipe after a backslash is text, and one at either end of the row only closes it. */
function cellsIn(row: string): number {
	const cells = row.trim().match(/(?:\\.|[^|\\])+|\|/gs) ?? [];
	let count = 0;
	let open = false;
	cells.forEach((each, at) => {
		if (each !== "|") {
			count += 1;
			open = true;
		} else {
			if (!open && at > 0) count += 1;
			open = false;
		}
	});
	return count;
}

class TableReader implements LeafBlockParser {
	/** Null before the second line, then whether that line is the table's dashes. */
	private table: boolean | null = null;

	nextLine(_cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
		if (this.table === null) {
			const text = line.text.slice(line.pos);
			this.table = DASHES.test(text) && cellsIn(leaf.content) === cellsIn(text);
		}
		return false;
	}

	finish(cx: BlockContext, leaf: LeafBlock): boolean {
		if (this.table !== true) return false;
		cx.addLeafElement(leaf, cx.elt("Table", leaf.start, leaf.start + leaf.content.length));
		return true;
	}
}

const tables: MarkdownConfig = {
	defineNodes: [{ name: "Table", block: true }],
	parseBlock: [
		{
			name: "Table",
			leaf: (_cx, leaf) => (PIPE.test(leaf.content) ? new TableReader() : null),
			endLeaf(cx, line, leaf) {
				if (leaf.parsers.some((each) => each instanceof TableReader)) return false;
				const text = line.text.slice(line.basePos);
				if (!PIPE.test(text)) return false;
				const next = cx.peekLine();
				return DASHES.test(next) && cellsIn(text) === cellsIn(next);
			},
			before: "SetextHeading",
		},
	],
};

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
					// The library's own count of the lists and quotes this line goes on with.
					if ((line as Line & { readonly depth: number }).depth < cx.depth) break;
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
