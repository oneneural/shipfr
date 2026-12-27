import { isolateHistory } from "@codemirror/commands";
import {
	type ChangeSpec,
	EditorSelection,
	type EditorState,
	MapMode,
	type StateCommand,
	StateEffect,
	StateField,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { refused } from "./beside.ts";
import { type Dispatch, holds } from "./editing.ts";
import { textStart } from "./live-view.ts";
import { lineText, newlineAt, planned } from "./source.ts";
import {
	type Cell,
	DASHES,
	lastLine,
	type Place,
	placeAt,
	prefixOf,
	type Row,
	sayPlace,
	type Table,
	tableAt,
	tablesOn,
} from "./tables.ts";

/**
 * Enter and Tab in a table, and its rows and columns. A row or column is written or taken away in one place of each row
 * it is in: no other cell, no padding and no other dash changes, so a table is never lined up again.
 */

const go = (state: EditorState, dispatch: Dispatch, at: number): true => {
	dispatch(
		state.update({
			selection: EditorSelection.cursor(at),
			annotations: planned.of(true),
			userEvent: "select",
			scrollIntoView: true,
		}),
	);
	return true;
};

/**
 * Writes a change of whole rows or columns, as one step to undo, when the table it gives has the rows and columns it
 * should. `at` is the cursor's place in the new text.
 */
function write(
	state: EditorState,
	dispatch: Dispatch,
	table: Table,
	changes: readonly ChangeSpec[],
	{
		at,
		rows = 0,
		columns = 0,
		made,
	}: {
		at: (table: Table) => number;
		rows?: number;
		columns?: number;
		/** The row a key made, for Enter to take back. */
		made?: number | undefined;
	},
	event = "input.table",
): boolean {
	const set = state.changes(changes);
	const next = state.update({ changes: set, annotations: planned.of(true) }).state;
	const now = tableAt(next, set.mapPos(table.rows[DASHES]?.to ?? table.from, -1));
	if (now === null || now.columns !== table.columns + columns) return false;
	if (now.rows.length !== table.rows.length + rows) return false;
	const head = at(now);
	const place = placeAt(next, head);
	dispatch(
		state.update({
			changes: set,
			selection: EditorSelection.cursor(head),
			effects: [
				...(place === null ? [] : [EditorView.announce.of(sayPlace(next, place))]),
				...(made === undefined ? [] : [setMade.of(now.rows[made]?.from ?? 0)]),
			],
			annotations: [planned.of(true), isolateHistory.of("full")],
			userEvent: event,
			scrollIntoView: true,
		}),
	);
	return true;
}

/** The end of a cell's text in a table, or of the row's last cell when it has fewer. */
const inTable =
	(row: number, column: number) =>
	(table: Table): number => {
		const own = table.rows[row];
		return (own?.cells[column] ?? own?.cells.at(-1))?.to ?? table.from;
	};

/** The cursor's cell. Null outside a table, and where the selection goes over a table's edge. */
function here(state: EditorState): Place | null {
	const { anchor, head } = state.selection.main;
	const place = placeAt(state, head);
	return place !== null && place.table === tableAt(state, anchor) ? place : null;
}
const isPadded = (state: EditorState, row: Row): boolean =>
	row.cells.length === 0 ||
	row.cells.some(({ start }) => /[ \t]/.test(state.sliceDoc(start, start + 1)));

/**
 * The row Enter or Tab made last, by its place, until the cursor leaves the table: Enter in it while it is still empty
 * takes it back. An empty row that was in the file is the person's.
 */
const setMade = StateEffect.define<number>();
export const madeRow = StateField.define<number | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) if (effect.is(setMade)) return effect.value;
		if (value === null || (!tr.docChanged && tr.selection === undefined)) return value;
		const at = tr.changes.mapPos(value, 1, MapMode.TrackDel);
		if (at === null) return null;
		const { head } = tr.state.selection.main;
		return tableAt(tr.state, at) !== null && tableAt(tr.state, at) === tableAt(tr.state, head)
			? at
			: null;
	},
});

// Rows ---------------------------------------------------------------------------------------------------------------

/** An empty row beside one of a table's. It always has its outer pipes: without them Markdown reads no empty row. */
function newRow(state: EditorState, table: Table, like: Row): string {
	const cell = isPadded(state, like) ? "  |" : " |";
	return `${prefixOf(state, like)}|${cell.repeat(table.columns)}`;
}

function addRowAt(
	state: EditorState,
	dispatch: Dispatch,
	{ table, row, column }: Place,
	above: boolean,
	to: number | null = null,
): boolean {
	const own = table.rows[row];
	if (own === undefined || (above && row === 0)) return false;
	const text = newRow(state, table, own);
	// Under the header is under its dashes.
	const place = above ? row : Math.max(row, DASHES) + 1;
	const after = table.rows[place - 1] ?? own;
	return write(
		state,
		dispatch,
		table,
		[{ from: after.to, insert: newlineAt(state, after.from) + text }],
		{ rows: 1, at: inTable(place, to ?? column), made: to === null ? undefined : place },
	);
}

const addRow =
	(above: boolean): StateCommand =>
	({ state, dispatch }) => {
		const place = here(state);
		return place !== null && addRowAt(state, dispatch, place, above);
	};
export const addRowAbove: StateCommand = addRow(true);
export const addRowBelow: StateCommand = addRow(false);

/** The rows the selection is on, when all of them are rows that can go. */
function selectedRows(state: EditorState): { place: Place; first: number; last: number } | null {
	const { from, to } = state.selection.main;
	const place = placeAt(state, from);
	const end = placeAt(state, to);
	if (place === null || end === null || place.table !== end.table || place.row < DASHES)
		return null;
	return { place, first: place.row, last: end.row };
}

/** Deletes the selected rows. The header stays: Markdown has no table without one. */
export const deleteRows: StateCommand = ({ state, dispatch }) => {
	const rows = selectedRows(state);
	if (rows === null) return false;
	const { place, first, last } = rows;
	const { table, column } = place;
	const above = table.rows[first - 1];
	const end = table.rows[last];
	if (above === undefined || end === undefined) return false;
	const left = table.rows.length - 1 - last;
	return write(
		state,
		dispatch,
		table,
		[{ from: above.to, to: end.to }],
		{
			rows: first - last - 1,
			at: inTable(left > 0 ? first : first - 1 === DASHES ? 0 : first - 1, column),
		},
		"delete.table",
	);
};

// Columns ------------------------------------------------------------------------------------------------------------

/** The change that writes a new cell in a row, before the cell at `column` or after its last one. */
function newCell(state: EditorState, table: Table, row: Row, column: number): ChangeSpec | null {
	const own = row.cells.filter((cell) => cell.missing !== true);
	const dashes = row === table.rows[DASHES];
	const padded = isPadded(state, row);
	const text = dashes ? (padded ? " --- " : "---") : padded ? "  " : " ";
	const next = own[column];
	if (next !== undefined) {
		if (column > 0 || row.open) return { from: next.start, insert: `${text}|` };
		return { from: row.from, insert: `|${text}|${padded ? " " : ""}` };
	}
	const last = own.at(-1);
	// A row that is short of cells has the new one already, as one more it is short of.
	if (last === undefined || own.length < table.columns) return null;
	if (row.closed) return { from: last.end + 1, insert: `${text}|` };
	return { from: row.to, insert: `${padded ? " " : ""}|${text}${dashes ? "" : "|"}`.trimEnd() };
}

const addColumn =
	(after: boolean): StateCommand =>
	({ state, dispatch }) => {
		const place = here(state);
		if (place === null || place.column >= place.table.columns) return false;
		const { table, row } = place;
		const column = place.column + (after ? 1 : 0);
		const changes = table.rows.flatMap((each) => newCell(state, table, each, column) ?? []);
		return write(state, dispatch, table, changes, { columns: 1, at: inTable(row, column) });
	};
export const addColumnBefore: StateCommand = addColumn(false);
export const addColumnAfter: StateCommand = addColumn(true);

/** The changes that take a row's cell away, with one of its pipes and the outer pipes the rest then needs. */
function cutCell(table: Table, row: Row, column: number): ChangeSpec[] {
	const own = row.cells.filter((cell) => cell.missing !== true);
	const cell = own[column];
	const alone = table.columns === 2;
	const rest = own.filter((each) => each !== cell);
	const empty = (each: Cell | undefined): boolean => each === undefined || each.from === each.to;
	const open = !row.open && (alone || empty(rest[0]));
	const closed = !row.closed && (alone || empty(rest.at(-1)));
	const changes: ChangeSpec[] = [];
	if (open)
		changes.push({ from: row.from, insert: column === 0 && cell !== undefined ? "|" : "| " });
	if (cell !== undefined) {
		const before = own[column - 1];
		const next = own[column + 1];
		if (next !== undefined && !row.open && column === 0 && !open)
			changes.push({ from: row.from, to: next.from });
		else if (next !== undefined || row.closed) changes.push({ from: cell.start, to: cell.end + 1 });
		else if (before !== undefined) changes.push({ from: before.to, to: row.to });
		else changes.push({ from: cell.from, to: cell.to });
	}
	if (closed) changes.push({ from: row.to, insert: " |" });
	return changes;
}

/** Deletes the cursor's column. The only one stays: the table can go instead. */
export const deleteColumn: StateCommand = ({ state, dispatch }) => {
	const place = here(state);
	if (place === null || place.table.columns < 2) return false;
	const { table, row, column } = place;
	const real = column < table.columns;
	const changes = table.rows.flatMap((each) => cutCell(table, each, column));
	return write(
		state,
		dispatch,
		table,
		changes,
		{ columns: real ? -1 : 0, at: inTable(row, column < table.columns - 1 ? column : column - 1) },
		"delete.table",
	);
};

export const deleteTable: StateCommand = ({ state, dispatch }) => {
	const table = here(state)?.table;
	if (table === undefined) return false;
	dispatch(
		state.update({
			changes: { from: table.from, to: table.to },
			selection: EditorSelection.cursor(table.from),
			annotations: [planned.of(true), isolateHistory.of("full")],
			userEvent: "delete.table",
			scrollIntoView: true,
		}),
	);
	return true;
};

// Keys ---------------------------------------------------------------------------------------------------------------

/**
 * Tab and Shift+Tab: the next and the previous cell. After the last one, a new row. False outside a table
 * and before its first cell, so the keyboard can always leave.
 */
export const nextCell =
	(back: boolean): StateCommand =>
	({ state, dispatch }) => {
		const place = here(state);
		if (place === null) return false;
		const { table, row, column } = place;
		const own = table.rows[row]?.cells[column + (back ? -1 : 1)];
		if (own !== undefined) return go(state, dispatch, own.to);
		const near = row + (back ? -1 : 1);
		const next = table.rows[near === DASHES ? near + (back ? -1 : 1) : near];
		const cell = back ? next?.cells.at(-1) : next?.cells[0];
		if (cell !== undefined) return go(state, dispatch, cell.to);
		return !back && addRowAt(state, dispatch, place, false, 0);
	};

const overTable = (state: EditorState, from: number, to: number): boolean =>
	from < to &&
	tablesOn(state, state.doc.lineAt(from).number, state.doc.lineAt(to).number).length > 0;

/** Shift+Enter in a table: a row is one line of the file, and Markdown has no other way to say it. */
export const breakCell: StateCommand = ({ state, dispatch }) => {
	const { from, to } = state.selection.main;
	if (tableAt(state, from) === null && tableAt(state, to) === null && !overTable(state, from, to))
		return false;
	dispatch(state.update({ effects: refused.of("A cell is one line: it can't hold a line break") }));
	return true;
};

/** Out of an empty last row, into a paragraph of its own under the table. The row goes when a key just `made` it. */
function leaveRow(state: EditorState, dispatch: Dispatch, row: Row, made: boolean): true {
	const newline = newlineAt(state, row.from);
	const { from } = state.doc.line(row.line);
	const quote = state.sliceDoc(from, row.from);
	const next = row.line < state.doc.lines ? lineText(state, row.line + 1) : null;
	const start = made ? from : row.to;
	const insert = (made ? "" : newline) + quote.trimEnd() + newline + quote;
	const after = next !== null && holds(next) ? newline + quote.trimEnd() : "";
	dispatch(
		state.update({
			changes: { from: start, to: row.to, insert: insert + after },
			selection: EditorSelection.cursor(start + insert.length),
			annotations: [planned.of(true), isolateHistory.of("full")],
			userEvent: made ? "delete.table" : "input",
			scrollIntoView: true,
		}),
	);
	return true;
}

/**
 * Enter: the cell below, a new row under the last one, and out of an empty last row, which goes if Enter or Tab made it. A row is one line of the file, so
 * Enter can't break the text of a cell. False outside a table.
 */
export const enterCell: StateCommand = ({ state, dispatch }) => {
	const { main } = state.selection;
	const { from, to, head } = main;
	const table = tableAt(state, head);
	const other = tableAt(state, from === head ? to : from);
	if (table === null || table !== other) {
		if (table === null && other === null && !overTable(state, from, to)) return false;
		// Over a table's edge no line can be broken: what is selected goes, as far as the table lets it.
		dispatch(state.update({ changes: { from, to }, userEvent: "delete.selection" }));
		return true;
	}
	const place = placeAt(state, head);
	// On the dashes, which a person has just written: the first cell under them.
	if (place === null) {
		const [header] = table.rows;
		const cell = table.rows[0]?.cells[0];
		if (header === undefined || cell === undefined) return false;
		const first = table.rows[DASHES + 1]?.cells[0];
		if (first !== undefined) return go(state, dispatch, first.to);
		return addRowAt(state, dispatch, { table, row: 0, column: 0, cell }, false, 0);
	}
	const { row, column } = place;
	const below = table.rows[row === 0 ? DASHES + 1 : row + 1];
	if (below !== undefined) {
		const cell = below.cells[column] ?? below.cells.at(-1);
		return cell === undefined ? true : go(state, dispatch, cell.to);
	}
	const own = table.rows[row];
	if (own !== undefined && row > DASHES && own.cells.every((cell) => cell.from === cell.to))
		return leaveRow(state, dispatch, own, state.field(madeRow, false) === own.from);
	return addRowAt(state, dispatch, place, false, column);
};

// Whole lines --------------------------------------------------------------------------------------------------------

type LineChange = "move" | "copy" | "delete";

/**
 * The keys that move, copy and delete lines, where a table is near: its rows may change places, be copied and go, and
 * whatever would make it another table, or text beside it a row, isn't done, and says so.
 */
export const wholeLines =
	(kind: LineChange, command: StateCommand): StateCommand =>
	(target) => {
		const { state } = target;
		const { doc } = state;
		const { from, to } = state.selection.main;
		const first = doc.lineAt(from).number;
		const end = doc.lineAt(to);
		const last = to > from && to === end.from ? end.number - 1 : end.number;
		const near = tablesOn(state, first - 2, last + 2);
		if (near.length === 0) return command(target);
		let taken = false;
		let kept = true;
		const isIn = (line: number): boolean => line >= first && line <= last;
		const bodyOf = (of: EditorState, table: Table): string[] =>
			table.rows.map((row) => of.sliceDoc(row.from, row.to));
		const done = command({
			state,
			dispatch: (tr) => {
				taken = true;
				const next = tr.state;
				const wanted = near.flatMap((table) => {
					const lines = bodyOf(state, table);
					const start = table.rows[0]?.line ?? 0;
					const own = lines.filter((_, at) => isIn(start + at));
					if (own.length === lines.length)
						return kind === "delete" ? [] : [lines, ...(kind === "copy" ? [lines] : [])];
					const rest = lines.filter((_, at) => !isIn(start + at));
					return [kind === "move" ? lines : kind === "copy" ? [...lines, ...own] : rest];
				});
				const change = tr.changes.desc;
				const top = next.doc.lineAt(
					change.mapPos(doc.line(Math.max(1, first - 2)).from, -1),
				).number;
				const low = next.doc.lineAt(
					change.mapPos(doc.line(Math.min(doc.lines, lastOf(near, last) + 1)).to, 1),
				).number;
				const now = tablesOn(next, top - 1, low).map((table) => bodyOf(next, table));
				const sorted = (lines: readonly string[]): string =>
					[...lines.slice(0, DASHES + 1), ...lines.slice(DASHES + 1).sort()].join("\n");
				kept = wanted.map(sorted).join("\n\n") === now.map(sorted).join("\n\n");
				if (kept) target.dispatch(tr);
			},
		});
		if (!taken) return done;
		if (!kept) target.dispatch(state.update({ effects: refused.of("That would break the table") }));
		return true;
	};
const lastOf = (tables: readonly Table[], line: number): number =>
	Math.max(line, ...tables.map(lastLine));

/** Out of a table: to the text after it, or to a new paragraph where nothing follows. */
export const leaveTable: StateCommand = ({ state, dispatch }) => {
	const table = tableAt(state, state.selection.main.to);
	if (table === null) return false;
	const { doc } = state;
	const last = lastLine(table);
	for (let number = last + 1; number <= doc.lines; number++)
		if (holds(lineText(state, number)))
			return go(state, dispatch, textStart(state, doc.line(number).from));
	// Two breaks, less what the file already has there.
	const insert = newlineAt(state, table.to).repeat(Math.max(0, 2 - (doc.lines - last)));
	if (insert === "") return go(state, dispatch, doc.line(last + 2).from);
	dispatch(
		state.update({
			changes: { from: doc.length, insert },
			selection: EditorSelection.cursor(doc.length + insert.length),
			annotations: planned.of(true),
			userEvent: "input",
			scrollIntoView: true,
		}),
	);
	return true;
};
