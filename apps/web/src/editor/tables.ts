import type { EditorState, Text } from "@codemirror/state";
import { type CellSpan, nodeAt, readRow, treeOf } from "./language.ts";
import { lineTextAt } from "./source.ts";

/**
 * A table as its lines and cells, read from the text. The tree says where a table is and what is in its cells' text;
 * this says where its pipes and its padding are. Each table is read once for a text, however many ask.
 */

export interface Cell extends CellSpan {
	/** A cell the row is short of, after its last pipe: typing there writes it. */
	readonly missing?: true;
}

export interface Row {
	readonly line: number;
	/** Where the row starts, after its quote marks and indent, and where its line's text ends. */
	readonly from: number;
	readonly to: number;
	readonly cells: readonly Cell[];
	readonly open: boolean;
	readonly closed: boolean;
}

type Align = "left" | "center" | "right";

export interface Table {
	/** Where its first row starts, and where its last ends. */
	readonly from: number;
	readonly to: number;
	/** Its header, its dashes and its other rows, in the order of their lines. */
	readonly rows: readonly Row[];
	readonly columns: number;
	readonly aligns: readonly Align[];
	/** How many characters the widest cell of each column shows, the cells a reader never sees included. */
	readonly widths: readonly number[];
}

/** The dash row is a table's second line. */
export const DASHES = 1;

/** Past this many characters a cell's words go on to another line. */
const WIDEST = 40;

/** About how many characters wide a cell's text is drawn, its links without their addresses. */
function shownWidth(text: string): number {
	const plain = text.includes("](") ? text.replace(/\]\([^)]*\)/g, "") : text;
	if (plain.length >= WIDEST) return WIDEST;
	let width = plain.length;
	for (let at = 0; at < plain.length; at++) if (plain.charCodeAt(at) >= 0x2e80) width += 1;
	return Math.min(WIDEST, width);
}

function read(state: EditorState, from: number, to: number): Table {
	const { doc } = state;
	const first = doc.lineAt(from).number;
	const last = doc.lineAt(to).number;
	const rows: Row[] = [];
	const widths: number[] = [];
	let columns = 0;
	let line = first;
	let lineFrom = doc.line(first).from;
	for (const text of doc.iterLines(first, last + 1)) {
		const cr = line < doc.lines && text.endsWith("\r");
		const end = cr ? text.length - 1 : text.length;
		const start = line === first ? from - lineFrom : (/^[\s>]*/.exec(text)?.[0].length ?? 0);
		const { cells, open, closed } = readRow(text.slice(start, end));
		const own: Cell[] = cells.map((cell) => ({
			start: lineFrom + start + cell.start,
			end: lineFrom + start + cell.end,
			from: lineFrom + start + cell.from,
			to: lineFrom + start + cell.to,
		}));
		if (line === first) columns = own.length;
		else if (line > first + DASHES && closed && own.length < columns) {
			const at = Math.max(own.at(-1)?.end ?? 0, lineFrom + start) + 1;
			const stop = lineFrom + end;
			const place = at + (stop - at > 0 ? 1 : 0);
			own.push({ start: at, end: stop, from: place, to: place, missing: true });
		}
		if (line !== first + DASHES)
			own.forEach((cell, column) => {
				const width = widths[column] ?? 0;
				if (width < WIDEST)
					widths[column] = Math.max(
						width,
						shownWidth(text.slice(cell.from - lineFrom, cell.to - lineFrom)),
					);
			});
		rows.push({ line, from: lineFrom + start, to: lineFrom + end, cells: own, open, closed });
		lineFrom += text.length + 1;
		line += 1;
	}
	const dashes = rows[DASHES];
	const aligns = (dashes?.cells ?? []).map((cell): Align => {
		const text = state.sliceDoc(cell.from, cell.to);
		return text.endsWith(":") ? (text.startsWith(":") ? "center" : "right") : "left";
	});
	return { from, to: rows.at(-1)?.to ?? to, rows, columns, aligns, widths };
}

const known = new WeakMap<Text, Map<string, Table>>();

/** The table of a tree's node. */
export function tableOf(state: EditorState, { from, to }: { from: number; to: number }): Table {
	let own = known.get(state.doc);
	if (own === undefined) {
		own = new Map();
		known.set(state.doc, own);
	}
	const key = `${from} ${to}`;
	const table = own.get(key) ?? read(state, from, to);
	own.set(key, table);
	return table;
}

/** The table one of whose lines holds `pos`. */
export function tableAt(state: EditorState, pos: number): Table | null {
	const line = lineTextAt(state, pos);
	if (line.text === "") return null;
	const node = nodeAt(state, line.to, ["Table"]);
	return node === null ? null : tableOf(state, node);
}

/** The tables with a line from one line to another. */
export function tablesOn(state: EditorState, first: number, last: number): Table[] {
	const { doc } = state;
	const from = doc.line(Math.max(1, first)).from;
	const to = doc.line(Math.min(doc.lines, last)).to;
	const found: Table[] = [];
	treeOf(state, to).iterate({
		from,
		to,
		enter: ({ name, node }) => {
			if (name === "Table") found.push(tableOf(state, node));
			return name !== "Table" && name !== "Paragraph";
		},
	});
	return found;
}

export const lastLine = (table: Table): number => table.rows.at(-1)?.line ?? 0;
export const rowOn = (table: Table, line: number): Row | null =>
	table.rows[line - (table.rows[0]?.line ?? 0)] ?? null;

export interface Place {
	readonly table: Table;
	/** The row's index in the table: 0 is the header, 1 the dashes. */
	readonly row: number;
	readonly column: number;
	readonly cell: Cell;
}

/** The cell of a row that holds `pos`, or the nearest one to it. */
export function cellOn(row: Row, pos: number): { column: number; cell: Cell } | null {
	let best: { column: number; cell: Cell } | null = null;
	let least = Number.POSITIVE_INFINITY;
	row.cells.forEach((cell, column) => {
		const away = pos < cell.start ? cell.start - pos : pos > cell.end ? pos - cell.end : 0;
		if (away < least) {
			least = away;
			best = { column, cell };
		}
	});
	return best;
}

/** The cell at a place, or the nearest on its line. Null outside a table and on its dashes. */
export function placeAt(state: EditorState, pos: number): Place | null {
	const table = tableAt(state, pos);
	if (table === null) return null;
	const row = state.doc.lineAt(pos).number - (table.rows[0]?.line ?? 0);
	const own = table.rows[row];
	if (own === undefined || row === DASHES) return null;
	const found = cellOn(own, pos);
	return found === null ? null : { table, row, ...found };
}

/**
 * A cell's text as it is drawn with the cursor at `head`. A space typed at either end of it is the text's own while the
 * cursor is after it, and padding again once the cursor is elsewhere.
 */
export function shownIn(cell: Cell, head: number): { readonly from: number; readonly to: number } {
	if (head < cell.start || head > cell.end) return cell;
	return cell.from === cell.to
		? { from: Math.min(cell.from, head), to: Math.max(cell.from, head) }
		: { from: Math.min(cell.from, head), to: Math.max(cell.to, head) };
}

/** A cell's words, for one who hears them: without the marks and the addresses. */
const wordsOf = (state: EditorState, cell: Cell): string =>
	state
		.sliceDoc(cell.from, cell.to)
		.replace(/\]\([^)]*\)/g, "]")
		.replace(/\\([!-/:-@[-`{-~])|[*_~`[\]]/g, "$1");

/** Where a cell is, as it is said when the cursor comes to it: its column's name, its row, and whether it is empty. */
export function sayPlace(state: EditorState, { table, row, column, cell }: Place): string {
	const header = table.rows[0]?.cells[column];
	const name = (header === undefined ? "" : wordsOf(state, header)) || `Column ${column + 1}`;
	const empty = cell.from === cell.to ? ", empty" : "";
	return row === 0
		? `${name}, header, column ${column + 1} of ${table.columns}`
		: `${name}, row ${row - DASHES} of ${table.rows.length - 1 - DASHES}${empty}`;
}

/** What starts each of a table's other lines: quote marks and indent. */
export function prefixOf(state: EditorState, row: Row): string {
	return state.sliceDoc(state.doc.line(row.line).from, row.from).replace(/[^\s>]/g, " ");
}
