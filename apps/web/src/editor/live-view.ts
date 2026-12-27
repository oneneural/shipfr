import { syntaxTree } from "@codemirror/language";
import {
	EditorSelection,
	EditorState,
	Facet,
	type Range,
	RangeSet,
	RangeValue,
	type SelectionRange,
} from "@codemirror/state";
import {
	BlockWrapper,
	Decoration,
	type DecorationSet,
	EditorView,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";
import { wikiParts } from "@shipfr/markdown/wiki-links";
import { childrenOf, type SyntaxNode, treeOf } from "./language.ts";
import { type CodeSpan, type Lookups, lookups, NO_LOOKUPS } from "./lookups.ts";
import { type LineText, lineText, lineTextAt, planned } from "./source.ts";
import { cellOn, DASHES, placeAt, rowOn, shownIn, type Table, tableAt, tableOf } from "./tables.ts";
import {
	BetweenWidget,
	BulletWidget,
	CheckboxWidget,
	DiagramFailedWidget,
	DiagramWidget,
	EmptyCellWidget,
	FenceWidget,
	ImageWidget,
	NumberWidget,
	RuleWidget,
	StatusWidget,
} from "./widgets.ts";

/**
 * The live view: the document stays the file's text, and this works out from its Markdown tree what to hide, what to
 * draw in its place and how each line looks. It only ever reads the document, and only the lines asked for, so a key
 * costs the same in a long document as in a short one.
 */

/** Checks or unchecks the item on the line at `pos`. Given by the editor, so drawing knows no command. */
export const toggler = Facet.define<
	(view: EditorView, pos: number) => void,
	(view: EditorView, pos: number) => void
>({ combine: (values) => values[0] ?? (() => {}) });

export interface Span {
	readonly from: number;
	readonly to: number;
}

export interface Drawing {
	readonly decorations: readonly Range<Decoration>[];
	/** What the cursor passes over in one step. */
	readonly atomic: readonly Range<RangeValue>[];
	readonly wrappers: readonly Range<BlockWrapper>[];
	/** A table's cells, each an element around the marks in it. */
	readonly cells: readonly Range<Decoration>[];
	/** Text that isn't drawn. */
	readonly hidden: readonly Span[];
	/** Where a line's own text starts, by the line's start: after its hidden indent, quote, list and heading marks. */
	readonly prefixes: ReadonlyMap<number, number>;
	/** Line starts of the blank lines drawn as the space between two blocks. */
	readonly gaps: ReadonlySet<number>;
}

class Atomic extends RangeValue {}
const ATOMIC = new Atomic();

const HIDE = Decoration.replace({});
/** The pipes and the padding between two cells. */
const BETWEEN = Decoration.replace({ widget: new BetweenWidget() });
const MARK = Decoration.mark({ class: "lv-mark" });
const RAW = Decoration.mark({ class: "lv-raw-inline" });

const HEADING = /^(?:ATX|Setext)Heading([1-6])$/;

interface Styled {
	readonly mark: string;
	readonly decoration: Decoration;
}
const styled = (mark: string, tagName: string, className: string): Styled => ({
	mark,
	decoration: Decoration.mark({ tagName, class: className }),
});
const STYLED: ReadonlyMap<string, Styled> = new Map([
	["Emphasis", styled("EmphasisMark", "em", "lv-em")],
	["StrongEmphasis", styled("EmphasisMark", "strong", "lv-strong")],
	["Strikethrough", styled("StrikethroughMark", "del", "lv-del")],
	["InlineCode", styled("CodeMark", "code", "lv-code-inline")],
]);

/** Blocks shown as they are in the file, with their class. */
const SOURCE: ReadonlyMap<string, string> = new Map([
	["CodeBlock", "lv-indented"],
	["Frontmatter", "lv-front"],
	["HTMLBlock", "lv-raw"],
	["CommentBlock", "lv-raw"],
	["ProcessingInstructionBlock", "lv-raw"],
	["LinkReference", "lv-raw"],
]);

/** The longest code block that is coloured: past it, colouring on each key would be felt. */
const COLOURED = 20_000;

type Lead =
	| { readonly kind: "bullet"; readonly depth: number }
	| { readonly kind: "number"; readonly text: string }
	| { readonly kind: "task"; readonly checked: boolean; readonly label: string };

interface Line extends LineText {
	/** How much of the line's start its blocks have read, as a position and as a column. */
	pos: number;
	column: number;
	indent: number;
	lead: Lead | null;
	/** It is shown as source, so a blank one is a line like the others. */
	source: boolean;
	readonly quotes: number[];
	readonly classes: Set<string>;
	/** Styles of its own, before those of its indent. */
	style: string;
	readonly attributes: Record<string, string>;
}

/** What the inside of a line's marks says: a checkbox's name has no `**` in it. */
function plainText(state: EditorState, node: SyntaxNode): string {
	let text = "";
	let from = node.from;
	for (const child of childrenOf(node)) {
		text += state.sliceDoc(from, child.from);
		if (!/Mark(?:er)?$/.test(child.name) && !(child.name === "URL" && node.name === "Link"))
			text += plainText(state, child);
		from = child.to;
	}
	return text + state.sliceDoc(from, node.to);
}

/**
 * Whose marks show: none while the person is elsewhere, those the cursor touches while they write, and those of the
 * match they are at while they find, the marks at a line's start too.
 */
export type Reveal = "none" | "touched" | "found";

/** Whether the person is finding in the text: the find bar holds the focus then, and its match shows its marks. */
export const finding = Facet.define<boolean, boolean>({
	combine: (values) => values.some((each) => each),
});

/** Whether the person is in a part of the editor beside the text (its toolbar, a field): the marks stay as they were. */
export const beside = Facet.define<boolean, boolean>({
	combine: (values) => values.some((each) => each),
});

/** Draws the lines from `from` to `to`. Without the host's lookups (`NO_LOOKUPS`) it says only what is hidden. */
export function draw(
	state: EditorState,
	{ from, to }: Span,
	reveal: Reveal,
	look: Lookups = state.facet(lookups),
): Drawing {
	const focused = reveal !== "none";
	const toggle = state.facet(toggler);
	const { doc, selection } = state;
	const firstLine = doc.lineAt(from).number;
	const lastLine = doc.lineAt(to).number;
	const start = doc.line(firstLine).from;
	const end = doc.line(lastLine).to;
	const out: Range<Decoration>[] = [];
	const atomic: Range<RangeValue>[] = [];
	const wrappers: Range<BlockWrapper>[] = [];
	const cells: Range<Decoration>[] = [];
	const hidden: Span[] = [];
	const prefixes = new Map<number, number>();
	const gaps = new Set<number>();
	const lines = new Map<number, Line>();

	const lineAt = (number: number): Line => {
		const known = lines.get(number);
		if (known !== undefined) return known;
		const text = lineText(state, number);
		const line: Line = {
			...text,
			pos: text.from,
			column: 0,
			indent: 0,
			lead: null,
			source: false,
			quotes: [],
			classes: new Set(),
			style: "",
			attributes: {},
		};
		lines.set(number, line);
		return line;
	};
	/** A block's lines among those asked for. */
	const linesOf = (node: SyntaxNode): Line[] => {
		const found: Line[] = [];
		const last = Math.min(lastLine, doc.lineAt(node.to).number);
		for (let n = Math.max(firstLine, doc.lineAt(node.from).number); n <= last; n++)
			found.push(lineAt(n));
		return found;
	};
	const apart = (span: Span): boolean => span.to < start || span.from > end;
	/** Whether the cursor is on the line. */
	const active = (line: Span): boolean =>
		focused && selection.main.head >= line.from && selection.main.head <= line.to;
	/** Whether the cursor, or the whole selection, touches this range: then its marks show. */
	const touched = (from: number, to: number): boolean =>
		focused && selection.ranges.some((r) => r.from >= from && r.to <= to);
	const add = (from: number, to: number, value: Decoration): void => {
		if (to > from) out.push(value.range(from, to));
	};
	const hide = (from: number, to: number, value = HIDE): void => {
		if (to <= from) return;
		out.push(value.range(from, to));
		hidden.push({ from, to });
	};
	const markOrHide = (from: number, to: number, show: boolean): void =>
		show ? add(from, to, MARK) : hide(from, to);

	const read = (line: Line): void => {
		line.column += line.text[line.pos - line.from] === "\t" ? 4 - (line.column % 4) : 1;
		line.pos += 1;
	};
	const readTo = (line: Line, pos: number): void => {
		while (line.pos < pos) read(line);
	};
	/** Reads spaces and tabs at the line's start up to a column. */
	const readIndent = (line: Line, column: number): void => {
		while (
			line.pos < line.to &&
			line.column < column &&
			/[ \t]/.test(line.text[line.pos - line.from] ?? "")
		)
			read(line);
	};
	const rest = (line: Line): string => line.text.slice(line.pos - line.from);

	const link = (from: number, to: number, className = "lv-link", title?: string): void =>
		add(
			from,
			to,
			Decoration.mark({
				class: className,
				attributes: { role: "link", ...(title === undefined ? {} : { title }) },
			}),
		);

	const wikiLink = ({ from, to }: SyntaxNode): void => {
		const inside = doc.sliceString(from + 2, to - 2);
		const parts = wikiParts(inside);
		if (parts === null) return;
		const bar = inside.indexOf("|");
		const shown = parts.label === null ? (bar < 0 ? inside : inside.slice(0, bar)) : parts.label;
		const at = from + 2 + (parts.label === null ? 0 : inside.indexOf(shown, bar + 1));
		const show = touched(from, to);
		markOrHide(from, at, show);
		markOrHide(at + shown.length, to, show);
		// A link to a section of this same document has no other document to find.
		const answer = parts.target === "" ? null : look.wiki(parts.target);
		if (answer !== null && "missing" in answer) {
			add(
				at,
				at + shown.length,
				Decoration.mark({ class: "lv-broken", attributes: { title: answer.missing } }),
			);
		} else link(at, at + shown.length, "lv-link", answer?.title);
	};

	const inline = (block: SyntaxNode): void => {
		/** Where no ID is a reference: code, links and raw HTML. */
		const taken: Span[] = [];
		const visit = (parent: SyntaxNode): void => {
			for (const child of childrenOf(parent)) if (!apart(child)) one(child);
		};
		const one = (node: SyntaxNode): void => {
			const { from, to, name } = node;
			const style = STYLED.get(name);
			if (style !== undefined) {
				const marks = childrenOf(node, style.mark);
				const first = marks[0];
				const last = marks.at(-1);
				if (first === undefined || last === undefined || first === last) return;
				const show = touched(from, to);
				markOrHide(first.from, first.to, show);
				markOrHide(last.from, last.to, show);
				add(first.to, last.from, style.decoration);
				if (name === "InlineCode") {
					taken.push(node);
					// In a table a pipe in code has a backslash too, which is no part of the code.
					if (block.name === "TableCell")
						for (const found of doc.sliceString(from, to).matchAll(/\\\|/g))
							markOrHide(from + found.index, from + found.index + 1, show);
				} else visit(node);
				return;
			}
			switch (name) {
				case "Link": {
					const [open, close] = childrenOf(node, "LinkMark");
					// `[text]` and `[text][name]` are links only when the name is defined somewhere: they show as they are.
					if (open === undefined || close === undefined || childrenOf(node, "URL").length === 0)
						return;
					taken.push(node);
					if (close.from <= open.to) return;
					const show = touched(from, to);
					markOrHide(open.from, open.to, show);
					markOrHide(close.from, to, show);
					link(open.to, close.from);
					visit(node);
					return;
				}
				case "Image": {
					taken.push(node);
					const [open, close] = childrenOf(node, "LinkMark");
					const url = childrenOf(node, "URL")[0];
					if (open === undefined || close === undefined || url === undefined) return;
					const address = doc.sliceString(url.from, url.to).replace(/^<|>$/g, "");
					const widget = new ImageWidget(
						doc.sliceString(open.to, close.from),
						address,
						look.image(address),
					);
					if (touched(from, to)) {
						add(from, to, MARK);
						out.push(Decoration.widget({ widget, side: 1 }).range(to));
					} else hide(from, to, Decoration.replace({ widget }));
					return;
				}
				case "Autolink": {
					taken.push(node);
					const show = touched(from, to);
					markOrHide(from, from + 1, show);
					markOrHide(to - 1, to, show);
					link(from + 1, to - 1);
					return;
				}
				case "URL":
					if (node.parent?.name === "Link") return;
					taken.push(node);
					link(from, to);
					return;
				case "WikiLink":
					taken.push(node);
					wikiLink(node);
					return;
				case "Escape":
					markOrHide(from, from + 1, touched(from, to));
					return;
				case "HardBreak":
					if (doc.sliceString(from, from + 1) === "\\")
						markOrHide(from, from + 1, touched(from, from + 1));
					return;
				case "HTMLTag":
				case "Comment":
				case "ProcessingInstruction":
					taken.push(node);
					add(from, to, RAW);
					return;
				default:
					visit(node);
			}
		};
		visit(block);
		const from = Math.max(block.from, start);
		for (const found of look.references(doc.sliceString(from, Math.min(block.to, end)))) {
			const span = { from: from + found.from, to: from + found.to };
			if (taken.some((each) => span.from < each.to && span.to > each.from)) continue;
			link(span.from, span.to, "lv-reference", found.title);
			if (found.status !== null)
				out.push(
					Decoration.widget({ widget: new StatusWidget(found.status), side: 1 }).range(span.to),
				);
		}
	};

	/** An element around a block's lines, so a screen reader knows a list item's list and a quote's lines as one. */
	const wrap = (node: SyntaxNode, role: "list" | "blockquote", rank: number): void => {
		wrappers.push(
			BlockWrapper.create({ tagName: "div", attributes: { role }, rank }).range(
				doc.lineAt(node.from).from,
				Math.max(node.to, node.from + 1),
			),
		);
	};

	const source = (node: SyntaxNode, className: string): void => {
		const first = doc.lineAt(node.from).number;
		const last = doc.lineAt(node.to).number;
		for (const line of linesOf(node)) {
			line.source = true;
			line.classes.add("lv-source").add(className);
			if (line.number === first) line.classes.add("lv-first");
			if (line.number === last) line.classes.add("lv-last");
			line.attributes.spellcheck = "false";
		}
	};

	/**
	 * Draws a table's rows as a grid over their own lines. A cell is its text with one space of the padding after it, so
	 * there is a character of its own after the cursor at its end, and what is typed or composed there stays in it.
	 */
	const table = (node: SyntaxNode): void => {
		const own = tableOf(state, node);
		const { main } = selection;
		wrappers.push(
			BlockWrapper.create({
				tagName: "div",
				attributes: {
					role: "table",
					class: "lv-table",
					"aria-rowcount": String(own.rows.length - 1),
					"aria-colcount": String(own.columns),
				},
				rank: 5,
			}).range(doc.lineAt(own.from).from, own.to),
		);
		const { template, least } = gridOf(own);
		for (const line of linesOf(node)) {
			const row = rowOn(own, line.number);
			if (row === null) continue;
			const index = line.number - (own.rows[0]?.line ?? 0);
			const crossed =
				reveal === "found" &&
				main.from < row.to &&
				main.to > row.from &&
				!row.cells.some((cell) => main.from >= cell.from && main.to <= cell.to);
			// The dashes show while they are being written, and a row in full when what is found goes over a pipe.
			if (crossed || (index === DASHES && active(line))) {
				line.source = true;
				line.classes.add("lv-source").add("lv-row-source");
				line.attributes.spellcheck = "false";
				readTo(line, row.from);
				continue;
			}
			line.source = true;
			readTo(line, row.from);
			if (index === DASHES) {
				line.classes.add("lv-dashes");
				line.attributes["aria-hidden"] = "true";
				if (row.to > row.from) out.push(BETWEEN.range(row.from, row.to));
				atomic.push(ATOMIC.range(line.pos, row.to));
				continue;
			}
			const header = index === 0;
			line.classes.add("lv-tr");
			if (header) line.classes.add("lv-th");
			line.attributes.role = "row";
			line.attributes["aria-rowindex"] = String(header ? 1 : index);
			delete line.attributes["aria-level"];
			line.style = `grid-template-columns:${template};min-width:${least + line.indent * 24}px;`;
			let from = row.from;
			const between = (until: number): void => {
				if (until <= from) return;
				out.push(BETWEEN.range(from, until));
				atomic.push(ATOMIC.range(from, until));
			};
			row.cells.forEach((cell, column) => {
				const role = header ? "columnheader" : "cell";
				const place = `grid-column:${column + 1}`;
				const shown = focused ? shownIn(cell, main.head) : cell;
				const align = own.aligns[column] ?? "left";
				const drawn = (from: number, to: number, more = ""): void => {
					const mark = Decoration.mark({
						inclusive: true,
						class: `lv-td${align === "left" ? "" : ` lv-${align}`}${column < own.columns ? "" : " lv-extra"}${more}`,
						attributes: {
							role,
							style: place,
							...(column < own.columns ? {} : { title: "Not shown to a reader" }),
						},
					});
					cells.push(mark.range(from, to));
				};
				if (focused && main.empty && main.head === cell.from && cell.from === cell.end) {
					// An empty cell with no space in it has no text to write in: an input method would compose in the cell before it.
					// With the cursor there it holds the pipe beside it, unseen.
					const pipe = cell.missing === true ? cell.from - 1 : cell.from;
					between(pipe);
					drawn(pipe, pipe + 1, " lv-pipe");
					from = pipe + 1;
					return;
				}
				between(shown.from);
				const room = /[ \t]/.test(doc.sliceString(shown.to, Math.min(shown.to + 1, cell.end)));
				const until = shown.to + (room ? 1 : 0);
				if (until === shown.from) {
					const widget = new EmptyCellWidget(role, place);
					out.push(Decoration.widget({ widget, side: 1 }).range(until));
				} else {
					drawn(shown.from, until);
				}
				from = until;
			});
			between(row.to);
		}
		for (let cell = node.childAfter(start); cell !== null; cell = cell.nextSibling) {
			if (cell.from > end) break;
			if (cell.name === "TableCell") inline(cell);
		}
	};

	/** The text of a code block between its fences, a line at a time, and where each line of it is. */
	const codeText = (
		first: number,
		until: number,
		indent: number,
	): { text: string; rows: { at: number; from: number; length: number }[] } => {
		const rows: { at: number; from: number; length: number }[] = [];
		let text = "";
		for (let number = first; number <= until; number++) {
			const line = { ...lineAt(number) };
			readIndent(line, indent);
			const own = rest(line);
			rows.push({ at: text.length, from: line.pos, length: own.length });
			text += `${own}\n`;
		}
		return { text, rows };
	};

	/** Draws a Mermaid block as its diagram while no end of the selection is in it. False when its source shows. */
	const diagram = (first: Line, last: Line, indent: number): boolean => {
		const { main } = selection;
		const within = (pos: number): boolean => pos >= first.from && pos <= last.to;
		if (focused && (within(main.anchor) || within(main.head))) return false;
		const answer = look.diagram(codeText(first.number + 1, last.number - 1, indent).text);
		if (answer === null) return false;
		if ("failed" in answer) {
			if (last.number <= lastLine)
				out.push(
					Decoration.widget({ widget: new DiagramFailedWidget(answer), side: 1 }).range(last.to),
				);
			return false;
		}
		for (let n = Math.max(firstLine, first.number); n <= Math.min(lastLine, last.number); n++) {
			const line = lineAt(n);
			line.classes.clear();
			line.classes.add(line === first ? "lv-drawn" : "lv-collapsed");
			if (line === first)
				hide(line.pos, line.to, Decoration.replace({ widget: new DiagramWidget(answer.svg) }));
			else hide(line.pos, line.to);
		}
		return true;
	};

	const code = (node: SyntaxNode): void => {
		const [open, ...others] = childrenOf(node, "CodeMark");
		if (open === undefined) return;
		const close = others.at(-1);
		const info = childrenOf(node, "CodeInfo")[0];
		const language = info === undefined ? "" : doc.sliceString(info.from, info.to).trim();
		source(node, "lv-code");
		const first = lineAt(doc.lineAt(node.from).number);
		const last = close === undefined ? null : lineAt(doc.lineAt(close.from).number);
		readTo(first, open.from);
		const indent = first.column;
		for (const line of linesOf(node)) if (line !== first) readIndent(line, indent);
		const until = last === null ? doc.lineAt(node.to).number : last.number - 1;
		const drawn = /^mermaid(?:\s|$)/i.test(language) && last !== null && until > first.number;
		if (drawn && diagram(first, last, indent)) return;
		if (first.number >= firstLine) {
			if (active(first)) add(first.pos, first.to, MARK);
			else hide(first.pos, first.to, Decoration.replace({ widget: new FenceWidget(language) }));
		}
		if (last !== null && last !== first && last.number <= lastLine) {
			if (active(last)) add(last.pos, last.to, MARK);
			else {
				last.classes.add("lv-fence-end");
				hide(last.pos, last.to);
			}
		}
		if (language === "" || node.to - node.from > COLOURED) return;
		// The whole block is coloured, since a comment or a string may start above the lines drawn.
		const { text, rows: starts } = codeText(first.number + 1, until, indent);
		let row = 0;
		for (const span of coloured(look.highlight, language, text)) {
			for (let at = span.from; at < span.to; ) {
				while ((starts[row + 1]?.at ?? Number.POSITIVE_INFINITY) <= at) row += 1;
				const line = starts[row];
				if (line === undefined) break;
				const stop = Math.min(span.to, line.at + line.length);
				const place = { from: line.from + at - line.at, to: line.from + stop - line.at };
				if (!apart(place)) add(place.from, place.to, Decoration.mark({ class: span.className }));
				// Past the line's break, which is no text of the page.
				at = stop < span.to ? line.at + line.length + 1 : stop;
			}
		}
	};

	const item = (node: SyntaxNode, depth: number, number: string | null, inList: boolean): void => {
		const [mark] = childrenOf(node, "ListMark");
		if (mark === undefined) return;
		const first = lineAt(doc.lineAt(mark.from).number);
		const before = first.pos;
		readTo(first, mark.to);
		const column = first.column;
		const after = rest(first);
		// A mark with nothing after it, not even a space, is still being typed: it shows as it is.
		const typing = after === "";
		if (after.trim() === "") readTo(first, Math.min(first.to, first.pos + 1));
		else {
			const spaces = /^[ \t]*/.exec(after)?.[0].length ?? 0;
			const wide = { ...first };
			readTo(wide, first.pos + spaces);
			// Five columns or more after the mark is one space, then an indented code block.
			readTo(first, wide.column - column > 4 ? first.pos + 1 : wide.pos);
		}
		const content = Math.max(first.column, column + 1);
		const task = childrenOf(node, "Task")[0];
		const marker = task === undefined ? undefined : childrenOf(task, "TaskMarker")[0];
		if (typing) first.pos = before;
		else if (task !== undefined && marker !== undefined) {
			readTo(first, Math.min(first.to, marker.to + 1));
			first.lead = {
				kind: "task",
				checked: /x/i.test(doc.sliceString(marker.from, marker.to)),
				label: plainText(state, task).trim(),
			};
		} else
			first.lead = number === null ? { kind: "bullet", depth } : { kind: "number", text: number };
		first.attributes.role = "listitem";
		first.attributes["aria-level"] = String(depth);
		for (const line of linesOf(node)) {
			if (!typing || line !== first) line.indent += 1;
			if (line !== first && rest(line).trim() !== "") readIndent(line, content);
		}
		for (const child of childrenOf(node)) block(child, depth, inList);
	};

	const heading = (node: SyntaxNode, level: string): void => {
		for (const line of linesOf(node)) {
			line.classes.add("lv-heading").add(`lv-h${level}`);
			line.attributes.role = "heading";
			line.attributes["aria-level"] = level;
		}
		const marks = childrenOf(node, "HeaderMark");
		const [mark] = marks;
		if (mark !== undefined && node.name.startsWith("ATX")) {
			const line = lineAt(doc.lineAt(mark.from).number);
			const text = doc.sliceString(mark.to, line.to);
			// `##` with nothing after it is still being typed.
			if (text === "") add(mark.from, mark.to, MARK);
			else readTo(line, mark.to + text.length - text.trimStart().length);
			const closing = marks[1];
			if (closing !== undefined) markOrHide(closing.from, closing.to, active(line));
		} else if (mark !== undefined) {
			const line = lineAt(doc.lineAt(mark.from).number);
			line.classes.clear();
			line.classes.add("lv-underline");
			delete line.attributes.role;
			delete line.attributes["aria-level"];
			add(mark.from, mark.to, MARK);
		}
		inline(node);
	};

	const block = (node: SyntaxNode, depth: number, inList: boolean): void => {
		if (apart(node)) return;
		const level = HEADING.exec(node.name)?.[1];
		if (level !== undefined) {
			heading(node, level);
			return;
		}
		const shownAs = SOURCE.get(node.name);
		if (shownAs !== undefined) {
			source(node, shownAs);
			return;
		}
		switch (node.name) {
			case "Paragraph":
			case "Task":
				inline(node);
				return;
			case "BulletList":
			case "OrderedList": {
				if (!inList) wrap(node, "list", 10);
				const ordered = node.name === "OrderedList";
				let count: number | null = null;
				for (const each of childrenOf(node, "ListItem")) {
					let number: string | null = null;
					if (ordered) {
						const mark = childrenOf(each, "ListMark")[0];
						const text = mark === undefined ? "1." : doc.sliceString(mark.from, mark.to);
						count = count === null ? Number.parseInt(text, 10) : count + 1;
						number = `${count}${text.at(-1) ?? "."}`;
					}
					if (!apart(each)) item(each, depth + 1, number, true);
				}
				return;
			}
			case "Blockquote":
				if (!inList && node.parent?.name !== "Blockquote") wrap(node, "blockquote", 20);
				for (const line of linesOf(node)) {
					readTo(line, line.pos + (/^ {0,3}>[ \t]?/.exec(rest(line))?.[0].length ?? 0));
					line.quotes.push(line.indent);
					line.indent += 0.75;
					line.classes.add("lv-quote");
				}
				for (const child of childrenOf(node))
					if (child.name !== "QuoteMark") block(child, depth, inList);
				return;
			case "FencedCode":
				code(node);
				return;
			case "Table":
				table(node);
				return;
			case "HorizontalRule": {
				const line = lineAt(doc.lineAt(node.from).number);
				readTo(line, node.from);
				if (active(line)) add(line.pos, line.to, MARK);
				else hide(line.pos, line.to, Decoration.replace({ widget: new RuleWidget() }));
				return;
			}
		}
	};

	const top = treeOf(state, end).topNode;
	for (let node = top.childAfter(start); node; node = node.nextSibling) {
		if (node.from > end) break;
		block(node, 0, false);
	}

	for (let number = firstLine; number <= lastLine; number++) {
		const line = lineAt(number);
		const plain = !line.source && line.lead === null && !line.classes.has("lv-heading");
		if (plain && rest(line).trim() === "" && number > 1 && !active(line)) {
			const above = lineText(state, number - 1).text;
			if (/[^\s>]/.test(above)) {
				line.classes.add("lv-gap");
				gaps.add(line.from);
			}
		}
		const { main } = selection;
		if (reveal === "found" && main.from < line.pos && main.to > line.from && line.pos > line.from) {
			add(line.from, line.pos, MARK);
			line.lead = null;
		} else if (line.pos > line.from) {
			const { lead } = line;
			prefixes.set(line.from, line.pos);
			atomic.push(ATOMIC.range(line.from, line.pos));
			const widget =
				lead === null
					? null
					: lead.kind === "bullet"
						? new BulletWidget(lead.depth)
						: lead.kind === "number"
							? new NumberWidget(lead.text)
							: new CheckboxWidget(lead.checked, lead.label, toggle);
			hide(line.from, line.pos, widget === null ? HIDE : Decoration.replace({ widget }));
		}
		// The CR of a CRLF is part of the line's break: neither drawn nor a place for the cursor.
		if (line.to < doc.line(number).to) {
			hide(line.to, line.to + 1);
			atomic.push(ATOMIC.range(line.to, line.to + 1));
		}
		let { style } = line;
		if (line.indent > 0) style += `padding-left:${line.indent * 24}px;`;
		if (line.lead !== null) style += "text-indent:-24px;";
		if (line.quotes.length > 0) {
			style += `background-image:${line.quotes.map(() => "var(--lv-quote-bar)").join(",")};`;
			style += `background-position:${line.quotes.map((at) => `${at * 24}px 0`).join(",")};`;
		}
		if (line.classes.size > 0 || style !== "" || Object.keys(line.attributes).length > 0) {
			out.push(
				Decoration.line({
					class: [...line.classes].join(" "),
					attributes: { ...line.attributes, ...(style === "" ? {} : { style }) },
				}).range(line.from),
			);
		}
	}
	return { decorations: out, atomic, wrappers, cells, hidden, prefixes, gaps };
}

function gridOf({ widths }: Table): { template: string; least: number } {
	const least = widths.map((width) => Math.max(48, Math.min(width, 20) * 7 + 24));
	return {
		template: widths
			.map((width, at) => `minmax(${least[at] ?? 48}px,${Math.max(width, 4) + 3}fr)`)
			.join(" "),
		least: least.reduce((sum, each) => sum + each, 0),
	};
}

/** The colours of the blocks drawn last: a key outside a block, or a move of the cursor, doesn't colour it again. */
const colours = new Map<string, readonly CodeSpan[]>();

function coloured(
	highlight: (language: string, code: string) => readonly CodeSpan[],
	language: string,
	text: string,
): readonly CodeSpan[] {
	const key = `${language}\n${text}`;
	const known = colours.get(key);
	if (known !== undefined) return known;
	const made = highlight(language, text);
	if (made.length > 0) {
		if (colours.size >= 32) colours.delete(colours.keys().next().value ?? "");
		colours.set(key, made);
	}
	return made;
}

export const liveView = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet = Decoration.none;
		atomic: RangeSet<RangeValue> = RangeSet.empty;
		wrappers: RangeSet<BlockWrapper> = RangeSet.empty;
		cells: DecorationSet = Decoration.none;

		constructor(view: EditorView) {
			this.read(view);
		}

		update(update: ViewUpdate): void {
			const { state, startState } = update;
			if (
				update.docChanged ||
				update.selectionSet ||
				update.viewportChanged ||
				update.focusChanged ||
				state.facet(lookups) !== startState.facet(lookups) ||
				state.facet(finding) !== startState.facet(finding) ||
				state.facet(beside) !== startState.facet(beside) ||
				syntaxTree(state) !== syntaxTree(startState)
			)
				this.read(update.view);
		}

		read(view: EditorView): void {
			const writing = view.hasFocus || view.state.facet(beside);
			const reveal = view.state.facet(finding) ? "found" : writing ? "touched" : "none";
			const drawn = draw(view.state, view.viewport, reveal);
			this.decorations = Decoration.set([...drawn.decorations], true);
			this.atomic = RangeSet.of([...drawn.atomic], true);
			this.wrappers = BlockWrapper.set([...drawn.wrappers], true);
			this.cells = Decoration.set([...drawn.cells], true);
		}
	},
	{
		decorations: (plugin) => plugin.decorations,
		provide: (plugin) => [
			EditorView.blockWrappers.of((view) => view.plugin(plugin)?.wrappers ?? RangeSet.empty),
			EditorView.outerDecorations.of((view) => view.plugin(plugin)?.cells ?? Decoration.none),
			EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? RangeSet.empty),
		],
	},
);

const lineAlone = (state: EditorState, pos: number): Drawing =>
	draw(state, { from: pos, to: pos }, "none", NO_LOOKUPS);

/** Where a line's own text starts: after its hidden marks. */
export function textStart(state: EditorState, pos: number): number {
	const { from } = state.doc.lineAt(pos);
	return lineAlone(state, pos).prefixes.get(from) ?? from;
}

/** Whether the line at `pos` is drawn as the space between two blocks while the cursor is elsewhere. */
export function isGap(state: EditorState, pos: number): boolean {
	return lineAlone(state, pos).gaps.has(state.doc.lineAt(pos).from);
}

/** The place before or after a cell at whose edge the cursor is: the next cell, or the line beside the table. */
function besideCell(state: EditorState, head: number, back: boolean): number {
	const place = placeAt(state, head);
	if (place === null) return head;
	const { table, row, column } = place;
	const { doc } = state;
	const own = table.rows[row]?.cells[column + (back ? -1 : 1)];
	if (own !== undefined) return back ? own.to : own.from;
	const near = row + (back ? -1 : 1);
	const next = table.rows[near === DASHES ? near + (back ? -1 : 1) : near];
	const cell = back ? next?.cells.at(-1) : next?.cells[0];
	if (cell !== undefined) return back ? cell.to : cell.from;
	const line = (back ? table.rows[0] : table.rows.at(-1))?.line ?? 0;
	if (back) return line > 1 ? lineText(state, line - 1).to : head;
	return line < doc.lines ? textStart(state, doc.line(line + 1).from) : head;
}

/** The nearest place to `pos` in a table where text can be: in a cell. `pos` itself outside a table. */
export function inCell(state: EditorState, pos: number, back: boolean): number {
	const table = tableAt(state, pos);
	if (table === null) return pos;
	const number = state.doc.lineAt(pos).number;
	let row = rowOn(table, number);
	if (row === table.rows[DASHES]) row = table.rows[back ? 0 : DASHES + 1] ?? table.rows[0] ?? null;
	const cell = row === null ? null : cellOn(row, pos)?.cell;
	return cell == null ? pos : Math.min(cell.to, Math.max(cell.from, pos));
}

/**
 * A cursor between a cell's text and the pipe that touches it (`|a|`) belongs to the text: on the pipe's side Chrome
 * writes what is typed into the next cell. It only looks at the characters, so that a key doesn't read a table twice.
 */
export const stayInCell = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged && tr.selection === undefined) return tr;
	const { main, ranges } = tr.newSelection;
	if (!main.empty || main.assoc < 0 || ranges.length > 1) return tr;
	const line = tr.newDoc.lineAt(main.head);
	const [before, after] = [line.text[main.head - line.from - 1], line.text[main.head - line.from]];
	const last = after === undefined || after === "\r";
	if (before === undefined || /\s/.test(before) || (before === "|" && !last)) return tr;
	if (after !== "|" && !(last && line.text.includes("|"))) return tr;
	const { head, goalColumn, bidiLevel } = main;
	const cursor = EditorSelection.cursor(head, -1, bidiLevel ?? undefined, goalColumn);
	return [tr, { selection: EditorSelection.create([cursor]), sequential: true }];
});

/**
 * Keeps the cursor out of a line's hidden start. Moving left from a line's first character goes to the line above, as
 * it does where nothing is hidden. A selection of whole lines keeps their marks, so what is copied or cut is the source.
 * In a table the cursor is always in a cell: a move that ends on a pipe goes on to the next one.
 */
export const keepOutOfHidden = EditorState.transactionFilter.of((tr) => {
	if (tr.docChanged || tr.selection === undefined || tr.annotation(planned)) return tr;
	const state = tr.startState;
	const { doc } = state;
	const old = state.selection.main.head;
	const pointer = tr.isUserEvent("select.pointer");
	const tables = nearTables(state, tr.selection.ranges);
	const cursor = (pos: number): number => {
		if (tables && tableAt(state, pos) !== null) {
			const at = inCell(state, pos, pos < old);
			// A click there, or an arrow at the cell's edge.
			return at === old && pos !== old && !pointer ? besideCell(state, old, pos < old) : at;
		}
		const begin = textStart(state, pos);
		if (pos >= begin) return pos;
		const line = doc.lineAt(pos);
		return old === begin && pos < old && line.number > 1
			? lineText(state, line.number - 1).to
			: begin;
	};
	const { ranges, mainIndex } = tr.selection;
	const next = ranges.map((range) => {
		if (range.empty) {
			const at = cursor(range.head);
			return at === range.head
				? range
				: EditorSelection.cursor(at, range.assoc, range.bidiLevel ?? undefined, range.goalColumn);
		}
		let { from, to } = range;
		if (from === 0 && to === doc.length) return range;
		const first = doc.lineAt(from);
		const cell = tables ? placeAt(state, from) : null;
		if (pointer && from === first.from && to === first.to + 1 && cell !== null) {
			// Three clicks in a table select the cell: the first of them put the cursor in it.
			const own = placeAt(state, old);
			({ from, to } = own?.row === cell.row && own.table === cell.table ? own.cell : cell.cell);
		} else if (pointer && from === first.from && to === first.to + 1) {
			// Three clicks select a line: its text, not its marks or its break.
			from = textStart(state, from);
			to = Math.max(from, lineTextAt(state, from).to);
		} else {
			const begin = textStart(state, from);
			const last = doc.lineAt(to);
			const whole = from <= first.from || from < begin;
			if (from < begin) from = first.number === last.number ? Math.min(begin, to) : first.from;
			const finish = textStart(state, to);
			if (to < finish) to = whole && first.number !== last.number ? last.from : finish;
		}
		if (tables) [from, to] = inCells(state, range, from, to);
		if (from === range.from && to === range.to) return range;
		const [anchor, head] = range.anchor <= range.head ? [from, to] : [to, from];
		return EditorSelection.range(anchor, head, range.goalColumn);
	});
	if (next.every((range, at) => range === ranges[at])) return tr;
	return [tr, { selection: EditorSelection.create(next, mainIndex), sequential: true }];
});

/** Whether any end of a selection is in a table. */
const nearTables = (state: EditorState, ranges: readonly SelectionRange[]): boolean =>
	ranges.some(({ from, to }) => tableAt(state, from) !== null || tableAt(state, to) !== null);

/**
 * A selection's ends in cells. One that covers a table from a line above to a line below has none in it. When the end
 * that moves is held back at a cell's edge, it goes on to the next cell.
 */
function inCells(
	state: EditorState,
	range: SelectionRange,
	from: number,
	to: number,
): [number, number] {
	const { head: old, empty } = state.selection.main;
	const start = inCell(state, from, false);
	const end = inCell(state, to, true);
	const back = range.head < range.anchor;
	const held = back ? start === old && from < old : end === old && to > old;
	const anchored = empty ? old : state.selection.main.anchor;
	if (held && range.anchor === anchored) {
		const next = besideCell(state, old, back);
		if (back) return next < end ? [next, end] : [start, end];
		return next > start ? [start, next] : [start, end];
	}
	return [Math.min(start, end), Math.max(start, end)];
}
