import {
	type ChangeSpec,
	EditorSelection,
	EditorState,
	type StateCommand,
	type Transaction,
} from "@codemirror/state";
import { childrenOf, nodeAt, type SyntaxNode } from "./language.ts";
import { inCell, textStart } from "./live-view.ts";
import { type LineText, lineText, lineTextAt, newlineAt, planned } from "./source.ts";
import { tableAt } from "./tables.ts";

/**
 * What Enter, Shift+Enter, Tab, Backspace, Delete and a checkbox change. Each command works out the exact characters
 * to insert and delete and marks its change `planned`, so nothing else moves. Only the item being edited is ever
 * written: no list is renumbered (the numbers are drawn as Markdown counts them) and no mark is written in another
 * style.
 */

export type Dispatch = (tr: Transaction) => void;

interface Edit {
	readonly changes: ChangeSpec;
	/** The cursor's place in the new text. */
	readonly at: number;
	readonly event?: string;
}

function apply(
	state: EditorState,
	dispatch: Dispatch,
	{ changes, at, event = "input.structure" }: Edit,
): true {
	dispatch(
		state.update({
			changes,
			selection: EditorSelection.cursor(at),
			annotations: planned.of(true),
			userEvent: event,
			scrollIntoView: true,
		}),
	);
	return true;
}

function moveTo(state: EditorState, dispatch: Dispatch, at: number): true {
	dispatch(
		state.update({
			selection: EditorSelection.cursor(inCell(state, at, true)),
			annotations: planned.of(true),
			userEvent: "select",
			scrollIntoView: true,
		}),
	);
	return true;
}

/** Blocks whose text is not Markdown, or is shown as source: a new line there is only a new line. */
export const LITERAL: readonly string[] = [
	"FencedCode",
	"CodeBlock",
	"Frontmatter",
	"Table",
	"HTMLBlock",
	"CommentBlock",
	"ProcessingInstructionBlock",
	"LinkReference",
];
/** Blocks a paragraph can't be joined to without breaking them. */
const APART = [...LITERAL, "HorizontalRule"];

const DELIMITERS = /^[ \t>]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*\r?$/;
const NOTE = /^\[\^[^\]\s]+\]:[ \t]*/;

/**
 * What a paragraph is to the reading view where this parser sees only text: a table right under other text, or a
 * footnote. `text` to `end` are its own words: a footnote's after its label, a table's paragraph up to its header.
 */
export function hiddenIn(
	state: EditorState,
	node: SyntaxNode,
): { readonly name: "Table" | "Footnote"; readonly text: number; readonly end: number } | null {
	if (node.name !== "Paragraph") return null;
	const source = state.sliceDoc(node.from, node.to);
	const note = NOTE.exec(source);
	if (note !== null) return { name: "Footnote", text: node.from + note[0].length, end: node.to };
	const lines = source.split("\n");
	const rule = lines.findIndex(
		(line, at) => at > 0 && line.includes("|") && line.includes("-") && DELIMITERS.test(line),
	);
	if (rule < 0) return null;
	const header = node.from + lines.slice(0, rule - 1).join("\n").length;
	// An element that goes on into the table is no element to the reading view.
	const over = childrenOf(node).some(({ from, to }) => from < header && to > header);
	return { name: "Table", text: node.from, end: rule < 2 || over ? node.from : header };
}

export const blank = (line: LineText): boolean => line.text.trim() === "";
/** Whether a line has text, quote marks left aside. */
export const holds = (line: LineText): boolean => /[^\s>]/.test(line.text);
export const indentOf = (text: string): string => /^[\s>]*/.exec(text)?.[0] ?? "";
/** The quote marks a line starts with (`> > `), as written. */
export const quoteOf = (text: string): string => /^(?: {0,3}>[ \t]?)+/.exec(text)?.[0] ?? "";

// List items ---------------------------------------------------------------------------------------------------------

const LIST_MARK = /^(?:([-*+])|(\d{1,9})([.)]))([ \t]+|$)(\[[ xX]\](?:[ \t]|$))?/;

export interface Item {
	readonly node: SyntaxNode;
	readonly line: LineText;
	/** Where its list mark starts, and its text after the mark and a checkbox. */
	readonly markFrom: number;
	readonly textFrom: number;
	readonly box: { readonly from: number; readonly checked: boolean } | null;
	readonly number: { readonly text: string; readonly after: string } | null;
	readonly mark: string;
	/** The space between the mark and what follows it. */
	readonly space: string;
	/** The item this one is nested in. */
	readonly parent: SyntaxNode | null;
}

export function itemOf(state: EditorState, node: SyntaxNode): Item | null {
	const mark = childrenOf(node, "ListMark")[0];
	if (mark === undefined) return null;
	const line = lineTextAt(state, mark.from);
	const found = LIST_MARK.exec(line.text.slice(mark.from - line.from));
	if (found === null) return null;
	const [all, bullet, digits, after = ".", space = "", box] = found;
	const textFrom = mark.from + all.length;
	return {
		node,
		line,
		markFrom: mark.from,
		textFrom,
		box: box === undefined ? null : { from: textFrom - box.length, checked: /x/i.test(box) },
		number: digits === undefined ? null : { text: digits, after },
		mark: bullet ?? `${digits}${after}`,
		// Five spaces or more are one space and an indented code block.
		space: space === "" || (space.length > 4 && !space.includes("\t")) ? " " : space,
		parent: node.parent?.parent?.name === "ListItem" ? node.parent.parent : null,
	};
}

/** The innermost list item at a place. An empty one's node may stop before the cursor, so its mark is asked too. */
export function itemAt(state: EditorState, pos: number): Item | null {
	const line = lineTextAt(state, pos);
	for (const at of [pos, line.to, line.from + indentOf(line.text).length]) {
		const node = nodeAt(state, at, ["ListItem"]);
		if (node !== null) return itemOf(state, node);
	}
	return null;
}

/** The nested list an item ends with, when a numbered item written after it would join it. */
function joins(state: EditorState, node: SyntaxNode | null, after: string): boolean {
	const list = node?.lastChild;
	if (list?.name !== "OrderedList") return false;
	const mark = childrenOf(list, "ListItem")[0]?.firstChild;
	return mark != null && state.sliceDoc(mark.from, mark.to).endsWith(after);
}

/** The items Tab moves: the one at the selection's start, and those after it in the same list up to its end. */
function moved(
	state: EditorState,
): { first: Item; last: SyntaxNode; from: number; to: number } | null {
	const { from, to } = state.selection.main;
	const first = itemAt(state, from);
	if (first === null) return null;
	let last: SyntaxNode | null = to === from ? first.node : (itemAt(state, to)?.node ?? null);
	const list = first.node.parent?.from;
	while (last !== null && last.parent?.from !== list) last = last.parent?.parent ?? null;
	if (last === null || last.name !== "ListItem" || last.from < first.node.from) last = first.node;
	return {
		first,
		last,
		from: first.line.number,
		to: state.doc.lineAt(last.to).number,
	};
}

/** Changes that keep the selection on the text it was on. */
function keepSelection(state: EditorState, dispatch: Dispatch, changes: ChangeSpec[]): true {
	const { main } = state.selection;
	const set = state.changes(changes);
	dispatch(
		state.update({
			changes: set,
			selection: EditorSelection.single(set.mapPos(main.anchor, 1), set.mapPos(main.head, 1)),
			annotations: planned.of(true),
			userEvent: "input.structure",
			scrollIntoView: true,
		}),
	);
	return true;
}

/**
 * Moves an item, with what is nested in it, one level in: under the item before it. A numbered item that starts a list
 * there becomes 1, since Markdown reads any other number under a line of text as more of that text.
 */
export const indentItem: StateCommand = ({ state, dispatch }) => {
	const block = moved(state);
	if (block === null) return false;
	const { first } = block;
	const previous = first.node.prevSibling;
	const above = previous?.name === "ListItem" ? itemOf(state, previous) : null;
	// The first item has nothing to go under. The key is taken, so Tab in a list never leaves the editor by surprise.
	if (above === null) return true;
	const own = state.sliceDoc(first.line.from, first.markFrom);
	const near = state.sliceDoc(previous?.from ?? 0, block.last.to);
	const tabs = own.includes("\t") || /\n[ >]*\t/.test(near);
	// As deep as the text of the item above, in tabs where this list is indented with tabs.
	const depth = above.markFrom - above.line.from + above.mark.length + above.space.length;
	const insert = tabs ? "\t" : " ".repeat(Math.max(1, depth - own.length));
	const changes: ChangeSpec[] = [];
	for (let number = block.from; number <= block.to; number++) {
		const line = lineText(state, number);
		if (blank(line)) continue;
		// A line that goes on from the one above may stand further left than the item: spaces go before its text.
		changes.push({ from: line.from + Math.min(own.length, indentOf(line.text).length), insert });
	}
	if (
		first.number !== null &&
		first.number.text !== "1" &&
		!joins(state, previous, first.number.after)
	) {
		changes.push({
			from: first.markFrom,
			to: first.markFrom + first.number.text.length,
			insert: "1",
		});
	}
	return keepSelection(state, dispatch, changes);
};

/**
 * Moves an item one level out, to its parent's own indent; at the first level it does nothing. The items after it in
 * its list become its own. When the next one is numbered other than 1, a blank line at the moved item's end keeps it a
 * list, since its number isn't ours to change.
 */
export const outdentItem: StateCommand = ({ state, dispatch }) => {
	const block = moved(state);
	if (block === null) return false;
	const { first, last } = block;
	const parent = first.parent === null ? null : itemOf(state, first.parent);
	if (parent === null) return true;
	const own = first.markFrom - first.line.from;
	const target =
		parent.line.number === first.line.number ? own : parent.markFrom - parent.line.from;
	const cut = own - target;
	// An item on its parent's own line (`- - a`) has no indent to lose.
	if (cut <= 0) return true;
	const changes: ChangeSpec[] = [];
	for (let number = block.from; number <= block.to; number++) {
		const line = lineText(state, number);
		const space = /^[ \t]*/.exec(line.text.slice(target))?.[0].length ?? 0;
		const size = Math.min(cut, space);
		if (size > 0) changes.push({ from: line.from + target, to: line.from + target + size });
	}
	const { number } = first;
	if (number !== null && number.text !== "1" && parent.number?.after !== number.after) {
		changes.push({ from: first.markFrom, to: first.markFrom + number.text.length, insert: "1" });
	}
	const next = last.nextSibling === null ? null : itemOf(state, last.nextSibling);
	if (
		next?.number != null &&
		next.number.text !== "1" &&
		next.line.number === block.to + 1 &&
		!joins(state, last, next.number.after)
	) {
		const end = lineText(state, block.to);
		changes.push({
			from: end.to,
			insert: newlineAt(state, end.from) + quoteOf(end.text).trimEnd(),
		});
	}
	return keepSelection(state, dispatch, changes);
};

/** Checks or unchecks the item on the line at `pos`: one character. False where there is no box. */
export function toggleTaskAt(state: EditorState, dispatch: Dispatch, pos: number): boolean {
	const line = lineTextAt(state, pos);
	const item = itemAt(state, line.to);
	return item?.box == null ? false : check(state, dispatch, [item], !item.box.checked);
}

function check(
	state: EditorState,
	dispatch: Dispatch,
	items: readonly Item[],
	checked: boolean,
): true {
	const changes = items.flatMap(({ box }) =>
		box === null || box.checked === checked
			? []
			: { from: box.from + 1, to: box.from + 2, insert: checked ? "x" : " " },
	);
	dispatch(state.update({ changes, annotations: planned.of(true), userEvent: "input.check" }));
	return true;
}

/** Checks or unchecks the item the cursor is on, and gives every checklist item under it the same state. */
export const toggleTaskTree: StateCommand = ({ state, dispatch }) => {
	const item = itemAt(state, lineTextAt(state, state.selection.main.head).to);
	if (item?.box == null) return false;
	const items: Item[] = [];
	const visit = (node: SyntaxNode): void => {
		const own = node.name === "ListItem" ? itemOf(state, node) : null;
		if (own !== null) items.push(own);
		for (const child of childrenOf(node)) visit(child);
	};
	visit(item.node);
	return check(state, dispatch, items, !item.box.checked);
};

/** Tab and Shift+Tab: a list item's level. Anywhere else they leave the editor, so the keyboard is never caught. */
export const tab =
	(back: boolean): StateCommand =>
	(target) =>
		(back ? outdentItem : indentItem)(target);

// Enter --------------------------------------------------------------------------------------------------------------

/**
 * The blank lines that make a line its own paragraph where it stands: one before when the line above holds text, which
 * it would else go on from, and one after when `next` does. `quote` is the quote marks they need.
 */
function apart(
	state: EditorState,
	line: LineText,
	last: number,
	quote: string,
): { before: string; after: string } {
	const newline = newlineAt(state, line.from);
	const bare = quote.trimEnd();
	const above = line.number > 1 ? lineText(state, line.number - 1) : null;
	const below = last < state.doc.lines ? lineText(state, last + 1) : null;
	return {
		before: above !== null && holds(above) ? bare + newline : "",
		after: below !== null && holds(below) ? newline + bare : "",
	};
}

/** Enter: a new item, a new paragraph, or out of an empty item or quote. */
export const enter: StateCommand = ({ state, dispatch }) => {
	const { from, to } = state.selection.main;
	const newline = newlineAt(state, from);
	const line = lineTextAt(state, from);
	const write = (insert: string): true =>
		apply(state, dispatch, {
			changes: { from, to, insert },
			at: from + insert.length,
			event: "input",
		});

	const literal = nodeAt(state, from, LITERAL);
	if (literal !== null && (from > literal.from || literal.name !== "FencedCode")) {
		const marks = childrenOf(literal, "CodeMark");
		const [open] = marks;
		const close = marks.length > 1 ? marks.at(-1) : undefined;
		// After a closing fence a new paragraph starts, as after any block.
		if (close !== undefined && from >= close.to) return write(newline + newline);
		const onFirst = line.number === state.doc.lineAt(literal.from).number;
		const indent = onFirst
			? state.sliceDoc(line.from, literal.from).replace(/[^\s>]/g, " ")
			: indentOf(line.text).slice(0, from - line.from);
		if (open !== undefined && close === undefined && onFirst && from === line.to) {
			// A fence that is never closed takes the rest of the file, so Enter closes it.
			const fence = state.sliceDoc(open.from, open.to);
			return apply(state, dispatch, {
				changes: { from, to, insert: `${newline}${indent}${newline}${indent}${fence}` },
				at: from + newline.length + indent.length,
				event: "input",
			});
		}
		return write(newline + indent);
	}

	const item = itemAt(state, from);
	if (item !== null && from >= textStart(state, item.markFrom)) {
		const { line: first } = item;
		const start = state.sliceDoc(first.from, item.markFrom);
		if (
			from === to &&
			first.number === line.number &&
			line.text.slice(item.textFrom - line.from).trim() === ""
		) {
			// Enter in an empty item goes out of it: a level out, and from the first level into a paragraph of its own.
			if (item.parent !== null) return outdentItem({ state, dispatch });
			const quote = quoteOf(line.text);
			const { before, after } = apart(state, line, line.number, quote);
			return apply(state, dispatch, {
				changes: { from: line.from, to: line.to, insert: before + quote + after },
				at: line.from + before.length + quote.length,
				event: "delete.structure",
			});
		}
		const mark =
			item.number === null ? item.mark : `${Number(item.number.text) + 1}${item.number.after}`;
		const indent = start.replace(/[^\s>]/g, " ");
		return write(`${newline}${indent}${mark}${item.space}${item.box === null ? "" : "[ ] "}`);
	}

	const quote = quoteOf(line.text);
	if (quote !== "" && from >= line.from + quote.length) {
		const bare = quote.trimEnd();
		if (from === to && line.text.slice(quote.length).trim() === "") {
			// Enter on an empty quoted line ends the quote: its mark goes, and the empty quoted line before it too.
			const above = line.number > 1 ? lineText(state, line.number - 1) : null;
			const both = above !== null && above.text.trimEnd() === bare;
			const start = both ? above.from : line.from;
			const insert = both || (above !== null && holds(above)) ? newline : "";
			return apply(state, dispatch, {
				changes: { from: start, to: line.to, insert },
				at: start + insert.length,
				event: "delete.structure",
			});
		}
		return write(`${newline}${bare}${newline}${quote}`);
	}
	return write(blank(line) ? newline : newline + newline);
};

/** Shift+Enter: a line break inside the paragraph, as CommonMark writes one that can be seen. */
export const lineBreak: StateCommand = ({ state, dispatch }) => {
	const { from, to } = state.selection.main;
	const line = lineTextAt(state, from);
	const newline = newlineAt(state, from);
	const literal = nodeAt(state, from, LITERAL) !== null;
	const item = literal ? null : itemAt(state, from);
	const indent = literal
		? quoteOf(line.text)
		: item === null
			? quoteOf(line.text)
			: state.sliceDoc(item.line.from, item.box?.from ?? item.textFrom).replace(/[^\s>]/g, " ");
	// A heading is one line, and a backslash with no text before it is only a backslash.
	const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line.text.slice(quoteOf(line.text).length));
	const empty = line.text.slice(textStart(state, from) - line.from, from - line.from).trim() === "";
	const insert = `${literal || heading || empty ? "" : "\\"}${newline}${indent}`;
	return apply(state, dispatch, {
		changes: { from, to, insert },
		at: from + insert.length,
		event: "input",
	});
};

// Backspace and Delete -----------------------------------------------------------------------------------------------

/** Backspace where a line's text starts: takes the line's mark away, or joins the line to the block above. */
export const backspace: StateCommand = ({ state, dispatch }) => {
	const { main } = state.selection;
	const pos = main.head;
	// In a table the rule that keeps it whole decides what a deletion takes.
	if (!main.empty || pos !== textStart(state, pos) || tableAt(state, pos) !== null) return false;
	const line = lineTextAt(state, pos);
	const cut = (from: number, to: number, insert = ""): true =>
		apply(state, dispatch, {
			changes: { from, to, insert },
			at: from + insert.length,
			event: "delete.structure",
		});

	if (pos > line.from) {
		const heading = /#{1,6}[ \t]+$/.exec(line.text.slice(0, pos - line.from));
		if (heading !== null) return cut(pos - heading[0].length, pos);
		const item = itemAt(state, pos);
		if (item !== null && item.line.number === line.number) {
			if (item.parent !== null) {
				return item.parent.from < line.from
					? outdentItem({ state, dispatch })
					: cut(item.markFrom, pos);
			}
			// The text becomes a paragraph of its own: without the blank line it would still be the item above's.
			const quote = quoteOf(line.text);
			const last = state.doc.lineAt(item.node.to).number;
			const { before, after } = apart(state, line, last, quote);
			const changes: ChangeSpec[] = [{ from: line.from, to: pos, insert: before + quote }];
			if (after !== "") changes.push({ from: lineText(state, last).to, insert: after });
			return apply(state, dispatch, {
				changes,
				at: line.from + before.length + quote.length,
				event: "delete.structure",
			});
		}
		const quote = quoteOf(line.text);
		if (quote !== "" && line.from + quote.length === pos) {
			const last = / {0,3}>[ \t]?$/.exec(quote)?.[0].length ?? quote.length;
			const outer = quote.slice(0, quote.length - last);
			const { before } = apart(state, line, line.number, outer);
			return cut(line.from, pos, before + outer);
		}
	}
	if (line.number === 1) return false;
	const above = lineText(state, line.number - 1);
	const literal = nodeAt(state, pos, LITERAL);
	if (literal !== null) {
		// The first line of code never joins its fence, which would make it the block's language.
		if (literal.name === "FencedCode" && above.from <= literal.from && above.to > literal.from)
			return true;
		return pos > line.from ? cut(above.to, pos) : false;
	}
	const before = line.number > 2 ? lineText(state, line.number - 2) : null;
	const gap = blank(above) && before !== null && !blank(before);
	if (!gap) {
		if (blank(above)) return cut(above.to, pos);
		// Text right under a rule, a fence or a table would break it: the cursor goes there instead.
		return nodeAt(state, above.to, APART) !== null
			? moveTo(state, dispatch, above.to)
			: cut(above.to, pos);
	}
	// The space between two blocks is one blank line in the file: one Backspace takes it, with the join.
	const next = nodeAt(state, before.to, APART);
	if (next === null) return cut(before.to, pos);
	if (next.name === "Table" || next.name.endsWith("Block"))
		return moveTo(state, dispatch, before.to);
	return cut(above.from, line.from);
};

/** Delete at a line's end: joins the next block's text to it, without the marks nobody sees there. */
export const deleteForward: StateCommand = ({ state, dispatch }) => {
	const { main } = state.selection;
	const line = lineTextAt(state, main.head);
	if (!main.empty || main.head !== line.to || blank(line) || line.number === state.doc.lines)
		return false;
	if (nodeAt(state, line.to, APART) !== null) return false;
	let next = lineText(state, line.number + 1);
	if (blank(next)) {
		if (next.number === state.doc.lines) return false;
		next = lineText(state, next.number + 1);
		if (blank(next)) return false;
	}
	// A code block or a rule can't join the text: the blank line before it is all that can go.
	if (nodeAt(state, next.from + indentOf(next.text).length, APART) !== null)
		return next.number === line.number + 1;
	const to = textStart(state, next.from);
	return apply(state, dispatch, {
		changes: { from: line.to, to },
		at: line.to,
		event: "delete.structure",
	});
};

/**
 * Keeps a deletion that starts in a line's hidden start from taking marks nobody saw: deleting to the start of a line
 * stops at its text.
 */
export const guardPrefixes = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged || tr.annotation(planned) || !tr.isUserEvent("delete")) return tr;
	const state = tr.startState;
	const { main } = state.selection;
	if (!main.empty) return tr;
	let guarded: { from: number; to: number } | null = null;
	let count = 0;
	tr.changes.iterChanges((from, to) => {
		count += 1;
		const line = state.doc.lineAt(from);
		const start = textStart(state, from);
		if (from < start && to >= start && to <= line.to && main.head >= start)
			guarded = { from: start, to };
	});
	if (guarded === null || count !== 1) return tr;
	return { changes: guarded, userEvent: "delete" };
});
