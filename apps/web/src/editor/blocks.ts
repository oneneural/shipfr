import { isolateHistory } from "@codemirror/commands";
import {
	type ChangeSpec,
	EditorSelection,
	EditorState,
	type StateCommand,
	type TransactionSpec,
} from "@codemirror/state";
import {
	blank,
	type Dispatch,
	hiddenIn,
	holds,
	type Item,
	indentOf,
	itemAt,
	itemOf,
	LITERAL,
} from "./editing.ts";
import { childrenOf, nodeAt, type SyntaxNode, treeOf } from "./language.ts";
import { draw, textStart } from "./live-view.ts";
import { NO_LOOKUPS } from "./lookups.ts";
import { hasLoneCr, lineText, newlineAt, planned } from "./source.ts";
import { tableAt } from "./tables.ts";

/**
 * Headings, lists, quotes, code blocks, dividers, tables and diagrams. As with the inline marks, a command reads the
 * text it would give before it writes it: each line must be the same words in the same kind of block, but for the lines
 * it was asked to change. Where Markdown would read anything else differently, nothing is written.
 */

type ListKind = "bullet" | "number" | "task";
export type BlockKind = "text" | "h1" | "h2" | "h3" | ListKind;

const TEXT = /^(?:Paragraph|Task|(?:ATX|Setext)Heading[1-6])$/;
const isLeaf = (name: string): boolean =>
	TEXT.test(name) || name === "HorizontalRule" || LITERAL.includes(name);

/** A block with no other block in it, as the lines it takes, or an item with no text. */
interface Unit {
	readonly node: SyntaxNode;
	/** The node's name; "" for an item with no text. */
	readonly name: string;
	/** The item whose first line this is. */
	readonly item: Item | null;
	readonly first: number;
	readonly last: number;
}

/** The blocks on these lines, each whole. */
function unitsOn(state: EditorState, first: number, last: number): Unit[] {
	const { doc } = state;
	const found: Unit[] = [];
	const to = doc.line(last).to;
	treeOf(state, to).iterate({
		from: doc.line(first).from,
		to,
		enter: ({ name, node }) => {
			const own = { first: doc.lineAt(node.from).number, last: doc.lineAt(node.to).number };
			if (own.last < first || own.first > last) return false;
			if (isLeaf(name)) {
				const item = node.parent?.name === "ListItem" ? itemOf(state, node.parent) : null;
				const starts = item?.line.number === own.first && node.prevSibling?.name === "ListMark";
				found.push({
					node,
					name: hiddenIn(state, node)?.name ?? name,
					item: starts ? item : null,
					...own,
				});
				return false;
			}
			if (name !== "ListItem") return;
			const next = childrenOf(node, "ListMark")[0]?.nextSibling;
			if (next == null || doc.lineAt(next.from).number !== own.first)
				found.push({
					node,
					name: "",
					item: itemOf(state, node),
					first: own.first,
					last: own.first,
				});
			return;
		},
	});
	return found;
}

/** Whether these blocks, each whole, have a lone CR in them. */
function loneCrIn(state: EditorState, units: readonly Unit[]): boolean {
	const lines = units.flatMap(({ first, last, item }) => [
		first,
		item === null ? last : state.doc.lineAt(item.node.to).number,
	]);
	const { doc } = state;
	return hasLoneCr(state, doc.line(Math.min(...lines)).from, doc.line(Math.max(...lines)).to);
}

/** The lines the selection is on. One that ends at a line's start leaves that line out. */
function selectedLines(state: EditorState): { first: number; last: number } {
	const { from, to } = state.selection.main;
	const first = state.doc.lineAt(from).number;
	const end = state.doc.lineAt(to);
	return {
		first,
		last: to > from && to === end.from ? Math.max(first, end.number - 1) : end.number,
	};
}

function ancestors(node: SyntaxNode, name: string): number {
	let count = 0;
	for (let each: SyntaxNode | null = node; each; each = each.parent)
		if (each.name === name) count += 1;
	return count;
}

const itemKind = (item: Item): ListKind =>
	item.box !== null ? "task" : item.number !== null ? "number" : "bullet";
const headingOf = (name: string): string | null =>
	/^(?:ATX|Setext)Heading(\d)$/.exec(name)?.[1] ?? null;

/** What a block is to a person: a heading before an item, since `- # a` reads as a heading in a list. */
function kindOf(unit: Unit): string {
	const level = headingOf(unit.name);
	return level !== null ? `h${level}` : unit.item === null ? "text" : itemKind(unit.item);
}

/** The kind every selected block has, or null when they differ or can't have one. */
export function blockKind(state: EditorState): string | null {
	const { first, last } = selectedLines(state);
	const units = unitsOn(state, first, last);
	if (units.some(({ name }) => name !== "" && !TEXT.test(name))) return null;
	const kinds = new Set(units.map(kindOf));
	return kinds.size > 1 ? null : ([...kinds][0] ?? "text");
}

export function inQuote(state: EditorState): boolean {
	const { first, last } = selectedLines(state);
	const units = unitsOn(state, first, last);
	return units.length > 0 && units.every(({ node }) => ancestors(node, "Blockquote") > 0);
}

// The check -----------------------------------------------------------------------------------------------------------

/** A line as a reader sees it. */
interface Row {
	readonly line: number;
	readonly kind: string;
	readonly text: string;
	readonly quotes: number;
	readonly depth: number;
}

/** The lines with text from one line to another. */
function rowsOf(state: EditorState, first: number, last: number): Row[] {
	const { doc } = state;
	const span = { from: doc.line(first).from, to: doc.line(last).to };
	const { prefixes } = draw(state, span, "none", NO_LOOKUPS);
	const found: Row[] = [];
	for (const unit of unitsOn(state, first, last)) {
		const heading = headingOf(unit.name);
		const plain = heading !== null ? `h${heading}` : TEXT.test(unit.name) ? "text" : unit.name;
		const marks = heading === null ? [] : childrenOf(unit.node, "HeaderMark");
		const quotes = ancestors(unit.node, "Blockquote");
		const depth = ancestors(unit.node, "ListItem");
		for (let number = Math.max(first, unit.first); number <= Math.min(last, unit.last); number++) {
			const line = lineText(state, number);
			// The underline of a heading is a mark, and so are the `#` that may close one.
			if (unit.name.startsWith("Setext") && number === unit.last) continue;
			const closing = marks.length > 1 ? (marks.at(-1)?.from ?? line.to) : line.to;
			const text = state.sliceDoc(prefixes.get(line.from) ?? line.from, closing).trim();
			const own = number === unit.first && unit.item !== null ? itemKind(unit.item) : null;
			const kind =
				own === null ? plain : plain === "text" || plain === "" ? own : `${own} ${plain}`;
			found.push({ line: number, kind, text: text.replace(/\\$/, ""), quotes, depth });
		}
	}
	return found;
}

interface Expected {
	/** The kind a line must have after the change, by its number before it. */
	readonly kinds: ReadonlyMap<number, string>;
	/** Lines whose place in lists may change: those of what was changed. */
	readonly first: number;
	readonly last: number;
	/** How many more quotes those lines are in; their lists stay as they are then. */
	readonly quotes?: number;
	/** The name of a block that is new: its lines have no line before. */
	readonly added?: string;
	/** The line of an empty item the new block goes in. */
	readonly filled?: number;
}

/** Whether a change leaves every line's words as they were, and every kind but those asked for. */
function isAsked(
	state: EditorState,
	next: EditorState,
	map: (pos: number, assoc: number) => number,
	{ kinds, first, last, quotes = 0, added, filled }: Expected,
): boolean {
	const { doc } = state;
	const from = Math.max(1, first - 3);
	const to = Math.min(doc.lines, last + 3);
	const before = rowsOf(state, from, to).filter(({ line }) => line !== filled);
	const after = rowsOf(
		next,
		next.doc.lineAt(map(doc.line(from).from, -1)).number,
		next.doc.lineAt(map(doc.line(to).to, 1)).number,
	);
	const inside = (row: Row): boolean => row.line >= first && row.line <= last;
	if (added !== undefined) {
		const start = after.findIndex(
			(row, at) => row.kind !== before[at]?.kind || row.text !== before[at]?.text,
		);
		const size = after.length - before.length;
		if (size < 1 || start < 0) return false;
		const made = after.splice(start, size);
		if (made.some((row) => row.kind.split(" ").at(-1) !== added)) return false;
	}
	return (
		before.length === after.length &&
		before.every((row, at) => {
			const now = after[at];
			return (
				now !== undefined &&
				now.text === row.text &&
				now.kind === (kinds.get(row.line) ?? row.kind) &&
				now.quotes === row.quotes + (inside(row) ? quotes : 0) &&
				((inside(row) && quotes === 0) || now.depth === row.depth)
			);
		})
	);
}

function commit(
	state: EditorState,
	dispatch: Dispatch,
	changes: readonly ChangeSpec[],
	expected: Expected,
	at?: number,
): boolean {
	const set = state.changes(changes);
	if (set.empty) return false;
	const { main } = state.selection;
	const tr = state.update({
		changes: set,
		selection:
			at === undefined
				? EditorSelection.single(set.mapPos(main.anchor, 1), set.mapPos(main.head, 1))
				: EditorSelection.cursor(at),
		annotations: [planned.of(true), isolateHistory.of("full")],
		userEvent: "input.format",
		scrollIntoView: true,
	});
	if (!isAsked(state, tr.state, (pos, assoc) => set.mapPos(pos, assoc), expected)) return false;
	dispatch(tr);
	return true;
}

// Headings and lists -------------------------------------------------------------------------------------------------

/** A list mark: `- `, `3. `, with its box for a checklist. */
interface Mark {
	readonly kind: ListKind;
	readonly symbol: string;
}
const written = ({ kind, symbol }: Mark): string => `${symbol} ${kind === "task" ? "[ ] " : ""}`;
const markOfItem = (item: Item): Mark => ({ kind: itemKind(item), symbol: item.mark });

/** The item of the nearest line with text above or below, when it stands at this indent: the list a new item joins. */
function neighbour(state: EditorState, line: number, column: number, up: boolean): Mark | null {
	for (let near = line + (up ? -1 : 1); near >= 1 && near <= state.doc.lines; near += up ? -1 : 1) {
		const text = lineText(state, near);
		if (!holds(text)) continue;
		let item = itemAt(state, up ? text.to : text.from + indentOf(text.text).length);
		while (item !== null && item.markFrom - item.line.from > column)
			item = item.parent === null ? null : itemOf(state, item.parent);
		return item !== null && item.markFrom - item.line.from === column ? markOfItem(item) : null;
	}
	return null;
}

/** The mark a new item takes: the next number, or the bullet, of the list it stands beside. */
function markFor(kind: ListKind, above: Mark | null, below: Mark | null): Mark {
	const number = above === null ? null : /^(\d+)([.)])$/.exec(above.symbol);
	if (kind === "number")
		return {
			kind,
			symbol: number === null ? "1." : `${Number(number[1]) + 1}${number[2]}`,
		};
	const near = [above, below].find((each) => each !== null && /^[-*+]$/.test(each.symbol));
	return { kind, symbol: near?.symbol ?? "-" };
}

/** A blank line in the quotes a line is in, one in a list item included, whose indent comes before its marks. */
const blankIn = (text: string): string => /^[\s>]*>/.exec(text)?.[0] ?? "";

/** Edits of whole lines, in the order they must be written. */
class Edits {
	readonly state: EditorState;
	private readonly apartAt = new Set<number>();
	private readonly made: { from: number; to?: number; insert?: string }[] = [];
	constructor(state: EditorState) {
		this.state = state;
	}
	put(from: number, insert: string, to = from): void {
		this.made.push({ from, to, insert });
	}
	cut(from: number, to: number): void {
		if (to > from) this.made.push({ from, to });
	}
	/** Sets a line apart from the one above by a blank line, when both hold text. */
	apart(number: number): void {
		const { state } = this;
		if (number < 2 || number > state.doc.lines) return;
		if (holds(lineText(state, number)) && holds(lineText(state, number - 1)))
			this.apartAt.add(number);
	}
	/** Takes the backslash of a line break from a line's end: it would be a character of a heading. */
	unbreak(number: number): void {
		const line = lineText(this.state, number);
		if (/(?:^|[^\\])(?:\\\\)*\\$/.test(line.text)) this.cut(line.to - 1, line.to);
	}
	all(): ChangeSpec[] {
		const { state } = this;
		const apart = [...this.apartAt].map((number) => {
			const { from, text } = lineText(state, number);
			return { from, insert: blankIn(text) + newlineAt(state, from) };
		});
		const seen = new Set<string>();
		const made = this.made.filter((each) => {
			const key = `${each.from} ${each.to} ${each.insert ?? ""}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
		return [...apart, ...made];
	}
}

/** Where a block's text or its first mark starts on a line, past indents and quote marks. */
const startOn = (state: EditorState, number: number): number => {
	const line = lineText(state, number);
	return line.from + indentOf(line.text).length;
};

/** Where a block starts on its first line, its own marks included. */
function blockStart(state: EditorState, unit: Unit): number {
	if (unit.item !== null) return unit.item.markFrom;
	// The indent of indented code is its mark.
	return unit.name === "CodeBlock"
		? Math.max(state.doc.line(unit.first).from, unit.node.from - 4)
		: unit.node.from;
}

/** Takes a heading's marks away: the text is a paragraph then. */
function unmarkHeading(edits: Edits, unit: Unit): void {
	const { state } = edits;
	const [open, close] = childrenOf(unit.node, "HeaderMark");
	if (open === undefined) return;
	if (unit.name.startsWith("Setext")) {
		edits.cut(lineText(state, unit.last - 1).to, lineText(state, unit.last).to);
		return;
	}
	const line = lineText(state, unit.first);
	const after = state.sliceDoc(open.to, line.to);
	edits.cut(open.from, open.to + after.length - after.trimStart().length);
	if (close !== undefined) {
		const before = state.sliceDoc(open.to, close.from);
		edits.cut(close.from - (before.length - before.trimEnd().length), close.to);
	}
}

function toHeading(
	edits: Edits,
	unit: Unit,
	level: number,
	first: number,
	last: number,
): number[] | null {
	const { state } = edits;
	const hashes = "#".repeat(level);
	const [mark] = childrenOf(unit.node, "HeaderMark");
	if (mark !== undefined && unit.name.startsWith("ATX")) {
		edits.put(mark.from, hashes, mark.to);
		return [unit.first];
	}
	if (mark !== undefined) {
		// An underlined heading of several lines has no other form.
		if (unit.last - unit.first > 1 || unit.item !== null) return null;
		if (level > 2) {
			unmarkHeading(edits, unit);
			edits.put(startOn(state, unit.first), `${hashes} `);
		} else edits.put(mark.from, (level === 1 ? "=" : "-").repeat(mark.to - mark.from), mark.to);
		return [unit.first];
	}
	// A heading is one line, so each selected line of a paragraph is one.
	const lines: number[] = [];
	const [top, bottom] = [Math.max(first, unit.first), Math.min(last, unit.last)];
	for (
		let number = Math.max(top, unit.first + 1);
		number <= Math.min(bottom + 1, unit.last);
		number++
	) {
		// Bold text or a link that goes on over the end of a line would be cut in two.
		const { to } = lineText(state, number - 1);
		const over = childrenOf(unit.node).some(
			(node) =>
				node.name !== "HardBreak" && node.name !== "Escape" && node.from < to && node.to > to + 1,
		);
		if (over) return null;
	}
	for (let number = top; number <= bottom; number++) {
		if (number > unit.first) edits.unbreak(number - 1);
		if (number < unit.last) edits.unbreak(number);
		if (number === unit.first && unit.item !== null)
			edits.put(unit.item.markFrom, `${hashes} `, unit.item.textFrom);
		else edits.put(startOn(state, number), `${hashes} `);
		lines.push(number);
	}
	return lines;
}

function toItem(edits: Edits, unit: Unit, mark: Mark, lastOfItem: number): void {
	const { state } = edits;
	const { item } = unit;
	const heading = headingOf(unit.name) !== null;
	if (heading) unmarkHeading(edits, unit);
	const width = mark.symbol.length + 1;
	if (item === null) {
		edits.put(startOn(state, unit.first), written(mark));
		const last = unit.name.startsWith("Setext") ? unit.last - 1 : unit.last;
		// Its other lines go under its text, or one such as `2. b` would start a list.
		for (let number = unit.first + 1; number <= last; number++)
			edits.put(startOn(state, number), " ".repeat(width));
		if (heading) edits.apart(unit.last + 1);
		return;
	}
	const old = markOfItem(item);
	if (old.kind === mark.kind) return;
	if (old.symbol === mark.symbol && item.textFrom > item.markFrom + old.symbol.length) {
		if (item.box === null) edits.put(item.textFrom, "[ ] ");
		else edits.cut(item.box.from, item.textFrom);
		return;
	}
	edits.put(item.markFrom, written(mark), item.textFrom);
	const own = item.markFrom - item.line.from;
	const before = item.mark.length + item.space.length;
	const under: { readonly from: number; readonly space: string }[] = [];
	for (let number = unit.first + 1; number <= lastOfItem; number++) {
		const line = lineText(state, number);
		const space = /^[ \t]*/.exec(line.text.slice(own))?.[0] ?? "";
		if (!blank(line) && space.length >= before && !space.includes("\t"))
			under.push({ from: line.from + own, space });
	}
	// A wider mark leaves what is nested in the item too far left to be in it.
	if (under.some(({ space }) => space.length < width))
		for (const { from } of under) edits.put(from, " ".repeat(width - before));
}

/** The kind that stands in for one on a line whose item holds a heading. */
const within = (unit: Unit, kind: string): string =>
	unit.item !== null && headingOf(unit.name) !== null
		? kind === "text"
			? itemKind(unit.item)
			: /^h\d$/.test(kind)
				? `${itemKind(unit.item)} ${kind}`
				: kind
		: kind;

/** Whether an item with no text would let go of what is nested in it: Markdown ends an empty item at a blank line. */
function losesNested(state: EditorState, { item }: Unit, target: string): boolean {
	if (item === null || state.sliceDoc(item.textFrom, item.line.to).trim() !== "") return false;
	const { number } = item.line;
	if (state.doc.lineAt(item.node.to).number === number) return false;
	const list = target === "bullet" || target === "number" || target === "task";
	return !list || !holds(lineText(state, number + 1));
}

/**
 * Makes the selected blocks headings, items or plain text: only their marks change, with the blank lines and indents
 * that keep every other line what it was. When all of them are of this kind already, `toggle` makes them text again.
 */
export const setBlock =
	(kind: BlockKind, toggle = true): StateCommand =>
	({ state, dispatch }) => {
		const { first, last } = selectedLines(state);
		const units = unitsOn(state, first, last);
		if (units.length === 0) return startBlock(state, dispatch, kind);
		if (units.some(({ name }) => name !== "" && !TEXT.test(name))) return false;
		if (loneCrIn(state, units)) return false;
		const all = units.every((unit) => kindOf(unit) === kind);
		if (all && !toggle) return true;
		const target = all ? "text" : kind;
		if (units.some((unit) => losesNested(state, unit, target))) return false;
		const edits = new Edits(state);
		const kinds = new Map<number, string>();
		let above: { readonly column: number; readonly mark: Mark } | null = null;
		let end = last;
		for (const unit of units) {
			const lastOfItem =
				unit.item === null ? unit.last : state.doc.lineAt(unit.item.node.to).number;
			end = Math.max(end, lastOfItem);
			for (let number = unit.first; number <= unit.last; number++)
				if (headingOf(unit.name) !== null && number > unit.first) kinds.set(number, "text");
			const level = /^h(\d)$/.exec(target)?.[1];
			if (level !== undefined) {
				const lines = toHeading(edits, unit, Number(level), first, last);
				if (lines === null) return false;
				for (const number of lines) kinds.set(number, within(unit, target));
				continue;
			}
			if (kindOf(unit) === "text" && target === "text") continue;
			kinds.set(unit.first, within(unit, target));
			if (target === "text") {
				if (headingOf(unit.name) !== null) unmarkHeading(edits, unit);
				else if (unit.item !== null) edits.cut(unit.item.markFrom, unit.item.textFrom);
				if (unit.item !== null && headingOf(unit.name) !== null) continue;
				edits.apart(unit.first);
				edits.apart(lastOfItem + 1);
				continue;
			}
			const list = target as ListKind;
			const column =
				(unit.item?.markFrom ?? startOn(state, unit.first)) - state.doc.line(unit.first).from;
			const near: Mark | null =
				above?.column === column ? above.mark : neighbour(state, unit.first, column, true);
			const mark: Mark =
				unit.item !== null && itemKind(unit.item) === list
					? markOfItem(unit.item)
					: unit.item !== null && list !== "number" && unit.item.number === null
						? { kind: list, symbol: unit.item.mark }
						: markFor(list, near, neighbour(state, lastOfItem, column, false));
			above = { column, mark };
			toItem(edits, unit, mark, lastOfItem);
		}
		const start = Math.min(first, units[0]?.first ?? first);
		return commit(state, dispatch, edits.all(), { kinds, first: start, last: end });
	};

/** The mark of a new block on a blank line, set apart from text right above and below it. */
function startBlock(state: EditorState, dispatch: Dispatch, kind: BlockKind | "quote"): boolean {
	const line = lineText(state, state.doc.lineAt(state.selection.main.head).number);
	const list = kind === "bullet" || kind === "number" || kind === "task";
	let up = line.number - 1;
	while (up > 0 && !holds(lineText(state, up))) up -= 1;
	// The reading view takes an empty item after indented code for text.
	if (list && up > 0 && unitsOn(state, up, up).some(({ name }) => name === "CodeBlock"))
		return false;
	const column = line.text.length;
	const mark = list
		? written(
				markFor(
					kind,
					neighbour(state, line.number, column, true),
					neighbour(state, line.number, column, false),
				),
			)
		: kind === "quote"
			? "> "
			: kind === "text"
				? ""
				: `${"#".repeat(Number(kind.slice(1)))} `;
	if (mark === "") return false;
	const newline = newlineAt(state, line.from);
	const bare = blankIn(line.text);
	const space = line.text.endsWith(">") ? " " : "";
	const beside = (number: number): boolean =>
		!/^h/.test(kind) &&
		number >= 1 &&
		number <= state.doc.lines &&
		holds(lineText(state, number)) &&
		unitsOn(state, number, number).some(({ name }) =>
			/^(?:Paragraph|Task|Table|SetextHeading\d)$/.test(name),
		);
	const before = beside(line.number - 1) ? bare + newline : "";
	const after = beside(line.number + 1) ? newline + bare : "";
	const changes = [
		{ from: line.from, insert: before },
		{ from: line.to, insert: space + mark + after },
	];
	const at = line.to + before.length + space.length + mark.length;
	const set = state.changes(changes);
	const next = state.update({ changes: set }).state;
	const [made] = unitsOn(next, next.doc.lineAt(at).number, next.doc.lineAt(at).number);
	if (kind === "quote" ? nodeAt(next, at, ["Blockquote"]) === null : made === undefined)
		return false;
	if (made !== undefined && kind !== "quote" && kindOf(made) !== kind) return false;
	const around = { kinds: new Map<number, string>(), first: line.number, last: line.number };
	return commit(
		state,
		dispatch,
		changes,
		kind === "quote" ? around : { ...around, added: kind },
		at,
	);
}

// Quotes -------------------------------------------------------------------------------------------------------------

/** Puts the selected blocks in a quote, each whole, or takes them out of the one they are in. */
export const setQuote =
	(toggle = true): StateCommand =>
	({ state, dispatch }) => {
		const { doc } = state;
		const selected = selectedLines(state);
		const units = unitsOn(state, selected.first, selected.last);
		if (units.length === 0) return startBlock(state, dispatch, "quote");
		if (units.some(({ name }) => name === "Frontmatter") || loneCrIn(state, units)) return false;
		const out = inQuote(state);
		if (out && !toggle) return true;
		const extents = units.map((unit) => {
			const from = doc.line(unit.first).from;
			const end = unit.item === null ? unit.last : doc.lineAt(unit.item.node.to).number;
			return { ...unit, last: end, column: blockStart(state, unit) - from };
		});
		const first = Math.min(...extents.map((each) => each.first));
		const last = Math.max(...extents.map((each) => each.last));
		const expected = { kinds: new Map<number, string>(), first, last, quotes: out ? -1 : 1 };
		const changes: ChangeSpec[] = [];
		if (out) {
			const level = Math.min(...units.map(({ node }) => ancestors(node, "Blockquote")));
			const seen = new Map<number, number>();
			const span = { from: doc.line(first).from, to: doc.line(last).to };
			treeOf(state, span.to).iterate({
				...span,
				enter: ({ name, from, to }) => {
					if (name !== "QuoteMark" || from < span.from) return;
					const { number } = doc.lineAt(from);
					const count = (seen.get(number) ?? 0) + 1;
					seen.set(number, count);
					if (count === level)
						changes.push({ from, to: state.sliceDoc(to, to + 1) === " " ? to + 1 : to });
				},
			});
			return commit(state, dispatch, changes, expected);
		}
		// A link's address under the text would take the line after it into the quote.
		if (
			units.at(-1)?.name === "LinkReference" &&
			last < doc.lines &&
			holds(lineText(state, last + 1))
		)
			return false;
		const column = Math.min(...extents.map((each) => each.column));
		const lead = doc
			.line(first)
			.text.slice(0, column)
			.replace(/[^\s>]/g, " ");
		for (let number = first; number <= last; number++) {
			const line = lineText(state, number);
			const own = Math.min(column, number === first ? column : indentOf(line.text).length);
			const rest = line.text.slice(own);
			changes.push({
				from: line.from + own,
				insert: rest.trim() === "" ? `${lead.slice(own)}>` : "> ",
			});
		}
		return commit(state, dispatch, changes, expected);
	};

// Blocks of their own ------------------------------------------------------------------------------------------------

export type NewBlock = "code" | "diagram" | "rule" | "table";

const NEW: Readonly<
	Record<NewBlock, { node: string; lines: readonly string[]; line: number; at: number }>
> = {
	code: { node: "FencedCode", lines: ["```", "", "```"], line: 1, at: 0 },
	diagram: { node: "FencedCode", lines: ["```mermaid", "", "```"], line: 1, at: 0 },
	rule: { node: "HorizontalRule", lines: ["---", "", ""], line: 2, at: 0 },
	table: {
		node: "Table",
		lines: ["|  |  |  |", "| --- | --- | --- |", "|  |  |  |", "|  |  |  |"],
		line: 0,
		at: 2,
	},
};

/** A new block at the cursor: on its line when that is empty, else after the block it is in, which stays whole. */
export const insertBlock =
	(kind: NewBlock): StateCommand =>
	({ state, dispatch }) => {
		const { head } = state.selection.main;
		const line = lineText(state, state.doc.lineAt(head).number);
		const newline = newlineAt(state, line.from);
		const [unit] = unitsOn(state, line.number, line.number);
		if (unit !== undefined && unit.name !== "" && !TEXT.test(unit.name)) return false;
		const { node, lines, line: row, at } = NEW[kind];
		const item = unit?.item ?? null;
		const empty = unit === undefined || (unit.name === "" && item !== null && item.box === null);
		// What each of its lines starts with: the quote marks and the indent of where it stands.
		const lead =
			unit === undefined
				? line.text
				: lineText(state, unit.first)
						.text.slice(
							0,
							item === null
								? startOn(state, unit.first) - state.doc.line(unit.first).from
								: item.markFrom - item.line.from + item.mark.length + item.space.length,
						)
						.replace(/[^\s>]/g, " ");
		const bare = lead.trimEnd();
		const own = lines.map((text, number) => {
			// `- ---` is a rule itself, not one in an item.
			const shown = kind === "rule" && number === 0 && item !== null && empty ? "***" : text;
			return (number === 0 && empty ? "" : shown === "" && kind !== "rule" ? lead : lead) + shown;
		});
		let from = empty ? line.to : lineText(state, unit.last).to;
		let before = "";
		if (!empty) before = kind === "code" && item !== null ? newline : newline + bare + newline;
		else if (item !== null) from = item.textFrom;
		else if (line.number > 1 && holds(lineText(state, line.number - 1)) && kind !== "code")
			before = bare === "" ? newline : `${newline}${lead}`;
		if (
			empty &&
			item !== null &&
			item.space !== "" &&
			item.textFrom === item.markFrom + item.mark.length
		)
			before = " ";
		const last = empty ? line.number : unit.last;
		const next = last < state.doc.lines ? lineText(state, last + 1) : null;
		const after =
			next !== null &&
			holds(next) &&
			// A table right under a new one would be more of its rows.
			(itemAt(state, startOn(state, next.number)) === null || tableAt(state, next.from) !== null)
				? newline + bare
				: "";
		const text = own.join(newline);
		const cursor =
			from +
			before.length +
			own.slice(0, row).reduce((sum, each) => sum + each.length + newline.length, 0) +
			(own[row]?.length ?? 0) -
			(lines[row]?.length ?? 0) +
			at;
		return commit(
			state,
			dispatch,
			[{ from, insert: before + text + after }],
			{
				kinds: new Map(),
				first: line.number,
				last,
				added: node,
				...(empty && item !== null ? { filled: line.number } : {}),
			},
			cursor,
		);
	};

/** Makes the selected blocks a code block, their lines as they are, or starts one on an empty line. */
export const codeBlock: StateCommand = ({ state, dispatch }) => {
	const { first, last } = selectedLines(state);
	const units = unitsOn(state, first, last);
	const [head] = units;
	if (head === undefined || (units.length === 1 && head.name === ""))
		return insertBlock("code")({ state, dispatch });
	if (units.some(({ name }) => name === "Frontmatter" || name === "FencedCode")) return false;
	if (loneCrIn(state, units)) return false;
	const one = units.length === 1 && head.item !== null;
	const top = lineText(state, head.first);
	// An item goes in with what is nested in it.
	const ends = units.map(({ item, last: end }) =>
		one || item === null ? end : state.doc.lineAt(item.node.to).number,
	);
	const bottom = lineText(state, Math.max(...ends));
	// What is code names no address and no footnote: the words that point to it elsewhere would lose it.
	const names = unitsOn(state, head.first, bottom.number).map(({ name }) => name);
	if (names.includes("LinkReference") || names.includes("Footnote")) return false;
	const open = one ? (head.item?.textFrom ?? top.from) : blockStart(state, head);
	const lead = state.sliceDoc(top.from, open).replace(/[^\s>]/g, " ");
	const runs = state.sliceDoc(top.from, bottom.to).match(/`{3,}/g) ?? [];
	const fence = "`".repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
	const newline = newlineAt(state, top.from);
	const changes = state.changes([
		{ from: open, insert: fence + newline + lead },
		{ from: bottom.to, insert: newline + lead + fence },
	]);
	const { main } = state.selection;
	const inside = (pos: number): number => changes.mapPos(pos, pos >= bottom.to ? -1 : 1);
	const tr = state.update({
		changes,
		selection: EditorSelection.single(inside(main.anchor), inside(main.head)),
		annotations: [planned.of(true), isolateHistory.of("full")],
		userEvent: "input.format",
		scrollIntoView: true,
	});
	const made = nodeAt(tr.state, changes.mapPos(open, 1), ["FencedCode"]);
	const start = changes.mapPos(open, -1);
	const lineOf = (pos: number): number => tr.state.doc.lineAt(pos).number;
	if (made === null || made.from !== start) return false;
	if (lineOf(made.to) !== lineOf(changes.mapPos(bottom.to, 1))) return false;
	// What is around it is what it was.
	const around = (each: EditorState, from: number, to: number): string => {
		const upTo = Math.max(1, from - 3);
		const rows = [
			...(from > 1 ? rowsOf(each, upTo, from - 1) : []),
			...(to < each.doc.lines ? rowsOf(each, to + 1, Math.min(each.doc.lines, to + 3)) : []),
		];
		return JSON.stringify(rows.map(({ kind, text, quotes }) => [kind, text, quotes]));
	};
	if (
		around(state, top.number, bottom.number) !==
		around(tr.state, lineOf(made.from), lineOf(made.to))
	)
		return false;
	dispatch(tr);
	return true;
};

/** Out of a code block: to the text after it, or to a new paragraph where nothing follows. */
export const leaveCode: StateCommand = ({ state, dispatch }) => {
	const code = nodeAt(state, state.selection.main.head, ["FencedCode"]);
	if (code === null || childrenOf(code, "CodeMark").length < 2) return false;
	const { doc } = state;
	const last = lineText(state, doc.lineAt(code.to).number);
	const go = (spec: TransactionSpec): true => {
		dispatch(state.update({ annotations: planned.of(true), scrollIntoView: true, ...spec }));
		return true;
	};
	for (let number = last.number + 1; number <= doc.lines; number++) {
		const line = lineText(state, number);
		if (!holds(line)) continue;
		return go({
			selection: EditorSelection.cursor(textStart(state, line.from)),
			userEvent: "select",
		});
	}
	// Two breaks, less what the file already has there.
	const newline = newlineAt(state, code.to);
	const insert = newline.repeat(Math.max(0, 2 - (doc.lines - last.number)));
	return go({
		changes: { from: doc.length, insert },
		selection: EditorSelection.cursor(
			insert === "" ? doc.line(last.number + 2).from : doc.length + insert.length,
		),
		userEvent: "input",
	});
};

// Typed --------------------------------------------------------------------------------------------------------------

/** The change of a command that first takes away what was typed to ask for it, as one change; null when it does nothing. */
export function inPlaceOf(
	state: EditorState,
	from: number,
	to: number,
	command: StateCommand,
): TransactionSpec | null {
	const cut = state.update({
		changes: { from, to },
		selection: { anchor: from },
		annotations: planned.of(true),
	});
	let made = { changes: cut.changes, selection: cut.state.selection };
	const taken = command({
		state: cut.state,
		dispatch: (tr) => {
			made = { changes: cut.changes.compose(tr.changes), selection: tr.state.selection };
		},
	});
	if (!taken) return null;
	return {
		...made,
		annotations: [planned.of(true), isolateHistory.of("full")],
		userEvent: "input.format",
		scrollIntoView: true,
	};
}

const TYPED_BOX = /^((?:[-*+][ \t]+)?)\[( ?)\]$/;

/** `[]` and a space start a checklist item, and `|--` a table. All else a person types is Markdown already. */
export const typedBlocks = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged || tr.annotation(planned)) return tr;
	if (!tr.isUserEvent("input.type") || tr.isUserEvent("input.type.compose")) return tr;
	const { startState: state } = tr;
	const { main } = state.selection;
	let typed = "";
	let count = 0;
	tr.changes.iterChanges((from, to, _fromB, _toB, text) => {
		count += 1;
		if (main.empty && from === main.head && to === main.head) typed = text.toString();
	});
	if (count !== 1 || (typed !== " " && typed !== "-")) return tr;
	if (nodeAt(state, main.head, LITERAL) !== null) return tr;
	const line = lineText(state, state.doc.lineAt(main.head).number);
	const lead = indentOf(line.text).length;
	const before = line.text.slice(lead, main.head - line.from);
	const start = line.from + lead;
	const box = typed === " " ? TYPED_BOX.exec(before) : null;
	if (box !== null && !(box[1] !== "" && box[2] === " ")) {
		const insert = `${box[1] === "" ? "- " : box[1]}[ ] `;
		return {
			changes: { from: start, to: main.head, insert },
			selection: EditorSelection.cursor(start + insert.length),
			annotations: [planned.of(true), isolateHistory.of("full")],
			userEvent: "input.type",
			scrollIntoView: true,
		};
	}
	if (typed === "-" && before === "|-" && main.head === line.to)
		return inPlaceOf(state, start, main.head, insertBlock("table")) ?? tr;
	return tr;
});
