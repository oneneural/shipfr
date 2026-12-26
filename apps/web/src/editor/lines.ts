import { EditorSelection, type EditorState, type StateCommand } from "@codemirror/state";
import { type LineText, lineText, lineTextAt, newlineAt, planned } from "./source.ts";

/**
 * The keys that move, copy and delete whole lines or add one (Alt+Up, Shift+Alt+Up, Shift+Mod+K, Mod+Enter). CodeMirror's own put LF where a
 * file has CRLF. Here a line takes its ending with it, and a last line without one gets one only when it has to.
 */

interface Lines {
	readonly first: LineText;
	readonly last: LineText;
	readonly from: number;
	/** Where the text ends, and where the line break after it does. */
	readonly textTo: number;
	readonly to: number;
}

function linesFrom(state: EditorState, first: number, last: number): Lines {
	const from = lineText(state, first);
	const end = lineText(state, last);
	const to = last < state.doc.lines ? state.doc.line(last + 1).from : state.doc.length;
	return { first: from, last: end, from: from.from, textTo: end.to, to };
}

/** The lines the selection is on. One that ends at a line's start leaves that line out. */
function selected(state: EditorState): Lines {
	const { from, to, empty } = state.selection.main;
	const first = state.doc.lineAt(from).number;
	const last = state.doc.lineAt(to);
	return linesFrom(state, first, !empty && to === last.from ? last.number - 1 : last.number);
}

const moveLines =
	(up: boolean): StateCommand =>
	({ state, dispatch }) => {
		const block = selected(state);
		const other = up ? block.first.number - 1 : block.last.number + 1;
		if (other < 1 || other > state.doc.lines) return false;
		const line = linesFrom(state, other, other);
		const [above, below] = up ? [line, block] : [block, line];
		// The last line of a file may have no break: then the one between the two stays between them.
		const between = below.to === below.textTo ? state.sliceDoc(above.textTo, above.to) : "";
		const text = state.sliceDoc(line.from, line.textTo);
		const ending = state.sliceDoc(line.textTo, line.to);
		const changes = up
			? [
					{ from: line.from, to: line.to },
					{ from: block.to, insert: between === "" ? text + ending : between + text },
				]
			: [
					{ from: block.from, insert: text + (between === "" ? ending : between) },
					{ from: between === "" ? line.from : block.textTo, to: line.to },
				];
		const by = up ? line.from - line.to : text.length + (between === "" ? ending : between).length;
		const { anchor, head } = state.selection.main;
		const set = state.changes(changes);
		const place = (pos: number): number => Math.min(set.newLength, pos + by);
		dispatch(
			state.update({
				changes: set,
				selection: EditorSelection.single(place(anchor), place(head)),
				annotations: planned.of(true),
				scrollIntoView: true,
				userEvent: "move.line",
			}),
		);
		return true;
	};

export const moveLinesUp: StateCommand = moveLines(true);
export const moveLinesDown: StateCommand = moveLines(false);

/** Copies the lines; the selection stays in the copy the key points to. */
const copyLines =
	(up: boolean): StateCommand =>
	({ state, dispatch }) => {
		const { from, textTo, to } = selected(state);
		const text = state.sliceDoc(from, textTo);
		const newline = to === textTo ? newlineAt(state, from) : state.sliceDoc(textTo, to);
		const changes = state.changes(
			up ? { from: textTo, insert: newline + text } : { from, insert: text + newline },
		);
		dispatch(
			state.update({
				changes,
				selection: state.selection.map(changes, up ? -1 : 1),
				annotations: planned.of(true),
				scrollIntoView: true,
				userEvent: "input.copyline",
			}),
		);
		return true;
	};

export const copyLinesUp: StateCommand = copyLines(true);
export const copyLinesDown: StateCommand = copyLines(false);

export const deleteLines: StateCommand = ({ state, dispatch }) => {
	const block = selected(state);
	const { doc } = state;
	const lastOne = block.last.number === doc.lines;
	const above = block.first.number > 1 ? lineText(state, block.first.number - 1) : null;
	// The last line goes with the break before it.
	const from = lastOne && above !== null ? above.to : block.from;
	if (from === block.to) return false;
	const changes = state.changes({ from, to: block.to });
	const { head } = state.selection.main;
	const column = head - doc.lineAt(head).from;
	const next = lastOne ? above : lineText(state, block.last.number + 1);
	const at = next === null ? 0 : Math.min(next.to, next.from + column);
	dispatch(
		state.update({
			changes,
			selection: EditorSelection.cursor(changes.mapPos(at)),
			annotations: planned.of(true),
			scrollIntoView: true,
			userEvent: "delete.line",
		}),
	);
	return true;
};

/** A new line under the one the selection ends on, with its indent. CodeMirror's own may delete what is selected. */
export const blankLine: StateCommand = ({ state, dispatch }) => {
	const line = lineTextAt(state, state.selection.main.to);
	const insert = newlineAt(state, line.from) + (/^[ \t]*/.exec(line.text)?.[0] ?? "");
	dispatch(
		state.update({
			changes: { from: line.to, insert },
			selection: EditorSelection.cursor(line.to + insert.length),
			annotations: planned.of(true),
			scrollIntoView: true,
			userEvent: "input",
		}),
	);
	return true;
};
