import {
	Annotation,
	type ChangeSpec,
	EditorSelection,
	EditorState,
	Transaction,
} from "@codemirror/state";

/**
 * The file's text as the editor's document: every line ending stays in it. Only LF ends a line, so the CR of a CRLF is
 * the last character of its line, never drawn and never split from its LF. What a host saves is the document's text, so
 * nothing is ever written back from a parsed form.
 */

/** Set on a change a command worked out in full, so the rules below leave it as it is. */
export const planned = Annotation.define<boolean>();

/** The line ending a new line takes at `pos`: its own line's, else that of the line before, else LF. */
export function newlineAt(state: EditorState, pos: number): "\n" | "\r\n" {
	const { doc } = state;
	const line = doc.lineAt(pos);
	const ending =
		line.number < doc.lines ? line : line.number > 1 ? doc.line(line.number - 1) : null;
	return ending?.text.endsWith("\r") ? "\r\n" : "\n";
}

export interface LineText {
	readonly number: number;
	readonly from: number;
	readonly to: number;
	readonly text: string;
}

/** A line's text without the CR of its CRLF, and where that text ends. */
export function lineText(state: EditorState, number: number): LineText {
	const line = state.doc.line(number);
	const cr = number < state.doc.lines && line.text.endsWith("\r");
	return {
		number,
		from: line.from,
		to: cr ? line.to - 1 : line.to,
		text: cr ? line.text.slice(0, -1) : line.text,
	};
}

/**
 * Whether a line in the range has a lone CR in it. Markdown ends a line there and the editor doesn't, so a command
 * would write its marks in the wrong place.
 */
export function hasLoneCr(state: EditorState, from: number, to: number): boolean {
	const { doc } = state;
	return /\r(?!\n|$)/.test(doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to));
}

export function lineTextAt(state: EditorState, pos: number): LineText {
	return lineText(state, state.doc.lineAt(pos).number);
}

function insideCrlf(state: EditorState, pos: number): boolean {
	return pos > 0 && pos < state.doc.length && state.sliceDoc(pos - 1, pos + 1) === "\r\n";
}

/**
 * Keeps CRLF whole in what a person types, pastes, moves and deletes: an inserted line break takes the ending in use
 * there, and no change or cursor ever lands between a CR and its LF.
 */
export const keepLineEndings = EditorState.transactionFilter.of((tr) => {
	if (tr.annotation(planned) || tr.annotation(Transaction.remote)) return tr;
	const start = tr.startState;
	if (!tr.docChanged) {
		if (tr.selection === undefined) return tr;
		const { ranges, mainIndex } = tr.selection;
		if (!ranges.some((r) => insideCrlf(start, r.head) || insideCrlf(start, r.anchor))) return tr;
		const back = (pos: number): number => (insideCrlf(start, pos) ? pos - 1 : pos);
		return [
			tr,
			{
				selection: EditorSelection.create(
					ranges.map((r) => EditorSelection.range(back(r.anchor), back(r.head))),
					mainIndex,
				),
				sequential: true,
			},
		];
	}
	if (!tr.isUserEvent("input") && !tr.isUserEvent("delete") && !tr.isUserEvent("move")) return tr;
	let touched = false;
	const changes: ChangeSpec[] = [];
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
		const before = inserted.toString();
		const from = insideCrlf(start, fromA) ? fromA - 1 : fromA;
		// Deleting a CR alone takes its LF; any other change that ends inside a CRLF ends before it.
		const alone = from === fromA && before === "";
		const to = insideCrlf(start, toA) ? toA + (alone ? 1 : -1) : toA;
		const insert = before.includes("\n")
			? before.replace(/\r?\n/g, newlineAt(start, fromA))
			: before;
		if (from !== fromA || to !== toA || insert !== before) touched = true;
		changes.push({ from, to, insert });
	});
	if (!touched) return tr;
	const set = start.changes(changes);
	let head = 0;
	set.iterChanges((_fromA, _toA, _fromB, toB) => {
		head = toB;
	});
	const userEvent = tr.annotation(Transaction.userEvent);
	return {
		changes: set,
		selection: EditorSelection.cursor(head),
		scrollIntoView: true,
		...(userEvent === undefined ? {} : { userEvent }),
	};
});
