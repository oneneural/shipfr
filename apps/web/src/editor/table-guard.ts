import {
	type ChangeSet,
	EditorSelection,
	EditorState,
	Transaction,
	type TransactionSpec,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { refused } from "./beside.ts";
import { holds, quoteOf } from "./editing.ts";
import { readRow } from "./language.ts";
import { inCell, textStart } from "./live-view.ts";
import { lineText, newlineAt, planned } from "./source.ts";
import {
	type Cell,
	cellOn,
	DASHES,
	lastLine,
	prefixOf,
	type Row,
	rowOn,
	type Table,
	tablesOn,
} from "./tables.ts";

/**
 * Keeps a table whole, whatever is typed, pasted, cut or deleted in it or over its edge: a change goes into cells, takes
 * whole rows or takes the table, and never a pipe. The text it would give is read again, and unless every table near it
 * is still there with the rows and cells it should have, nothing is written.
 */

export interface Edit {
	readonly from: number;
	readonly to: number;
	readonly insert: string;
}

/** What an edit becomes, and what the tables near it must be then. */
interface Plan {
	readonly edits: readonly Edit[];
	/** Where the cursor goes: a place before the change, and how far into what is put there. */
	readonly cursor?: { readonly from: number; readonly add: number };
	/** How many rows each table gains or loses. */
	readonly rows?: ReadonlyMap<Table, number>;
	/** The table that goes, or whose dashes are being written. */
	readonly free?: ReadonlySet<Table>;
	/** A change beside a table, which a blank line can keep apart from it. */
	readonly beside?: boolean;
}

const NOTHING = "nothing";
/** An edit that isn't made, and why, as the line under the text says it. */
interface Refusal {
	readonly why: string;
}
const REFUSED: Refusal = { why: "That would break the table" };

/** Whether the text up to a place ends in a backslash that takes the next character with it. */
const escapes = (before: string): boolean => (/\\*$/.exec(before)?.[0].length ?? 0) % 2 === 1;

/**
 * Text as a cell can hold it: on one line, and with a backslash before each pipe, in code too. `before` and `after` are
 * the cell's own text around it, with the pipe that ends the cell. A backslash never comes right before a pipe, which it
 * would take: a space goes between them. Two backslashes would show as two in code.
 */
function cellText(text: string, before: string, after: string): string {
	const line = text.replace(/^[\r\n]+|[\r\n]+$/g, "").replace(/[ \t]*[\r\n][\s]*/g, " ");
	let open = escapes(before);
	let made = "";
	for (const char of line) {
		if (char === "|" && !open) made += "\\";
		made += char;
		open = char === "\\" && !open;
	}
	return open && /^\\*\|/.test(after) ? `${made} ` : made;
}

const firstLine = (table: Table): number => table.rows[0]?.line ?? 0;
const tableOn = (tables: readonly Table[], line: number): Table | null =>
	tables.find((table) => line >= firstLine(table) && line <= lastLine(table)) ?? null;

/** A change of a cell's text. An escaped pipe is one character: neither half is left without the other. */
function editCell(state: EditorState, row: Row, cell: Cell, edit: Edit): Edit {
	let { from, to } = edit;
	const pair = (pos: number): boolean =>
		pos > cell.start &&
		state.sliceDoc(pos, pos + 1) === "|" &&
		pos < cell.end &&
		escapes(state.sliceDoc(cell.start, pos));
	if (from === to && pair(from)) from = to = from + 1;
	else {
		if (pair(from)) from -= 1;
		if (pair(to)) to += 1;
	}
	const before = state.sliceDoc(cell.start, from);
	const text = cellText(edit.insert, before, state.sliceDoc(to, cell.end + 1));
	if (cell.missing !== true || text.trim() === "") return { from, to, insert: text };
	// The cell the row was short of gets its own closing pipe, spaced as the row's others are.
	const padded = row.cells.some(
		(each) => each !== cell && state.sliceDoc(each.start, each.start + 1) === " ",
	);
	if (!padded) return { from, to, insert: `${text}${escapes(before + text) ? " " : ""}|` };
	return { from, to, insert: `${/\s$/.test(before) ? "" : " "}${text} |` };
}

/** How much of what is written in a cell was typed: not the pipe that closes it, nor the space that keeps a backslash off one. */
const typedLength = (text: string): number =>
	text.replace(/ ?(?<!\\)\|$/, "").replace(/(?<=(?:^|[^\\])(?:\\\\)*\\) $/, "").length;

/** What a selection over several cells, or over a table's edge, takes: text of cells, whole rows or the table. */
function across(state: EditorState, edit: Edit, near: readonly Table[]): Plan | Refusal {
	const { doc } = state;
	const { insert } = edit;
	const start = doc.lineAt(edit.from).number;
	// A table that is covered goes with its outer pipes, and is no table to either end then.
	const covered = near.filter((table) => isWhole(table, edit.from, edit.to));
	const from = tableOn(covered, start)?.from ?? edit.from;
	const to = tableOn(covered, doc.lineAt(edit.to).number)?.to ?? edit.to;
	const others = near.filter((table) => !covered.includes(table));
	const own = tableOn(others, start);
	const end = tableOn(others, doc.lineAt(to).number);
	const touched = near.filter((table) => from <= table.to && to >= doc.line(firstLine(table)).from);
	const partly = touched.filter((table) => !covered.includes(table));
	if (own?.rows[DASHES]?.line === start) return REFUSED;

	const edits: Edit[] = [];
	const rows = new Map<Table, number>();
	let cursor = { from, add: insert.length };
	/** What is selected beside the tables goes too, but for the blank lines that keep the rest apart from them. */
	const outside = (left: number, right: number, after: boolean, before: boolean): void => {
		let first = left;
		let last = right;
		if (after) {
			let line = doc.lineAt(left).number + 1;
			while (line <= doc.lines && doc.line(line).from < right && !holds(lineText(state, line)))
				line += 1;
			if (line > doc.lines || doc.line(line).from >= right) return;
			first = textStart(state, doc.line(line).from);
		}
		if (before) {
			let line = doc.lineAt(right).number - 1;
			while (line >= 1 && doc.line(line).to > first && !holds(lineText(state, line))) line -= 1;
			last = line < 1 ? first : lineText(state, line).to;
		}
		if (last > first) edits.push({ from: first, to: last, insert: "" });
	};
	let at = from;
	partly.forEach((table, index) => {
		outside(at, doc.line(firstLine(table)).from, index > 0, true);
		at = table.to;
		table.rows.forEach((row, number) => {
			if (number === DASHES || row.to < from || row.from > to) return;
			const [first] = row.cells;
			const last = row.cells.at(-1);
			const all = from <= (first?.from ?? row.from) && to >= (last?.to ?? row.to);
			const holdsText = insert !== "" && row.line === start;
			if (all && own !== end && number > DASHES && !holdsText) {
				rows.set(table, (rows.get(table) ?? 0) - 1);
				edits.push({ from: lineText(state, row.line - 1).to, to: row.to, insert: "" });
				return;
			}
			for (const cell of row.cells) {
				const own = { from: Math.max(cell.from, from), to: Math.min(cell.to, to) };
				if (own.to > own.from) edits.push(editCell(state, row, cell, { ...own, insert: "" }));
			}
		});
	});
	const last = partly.at(-1);
	const free = new Set(covered);
	if (last === undefined) return { edits: [{ from, to, insert }], cursor, free, beside: true };
	if (to > last.to) outside(at, to, true, false);

	if (insert !== "") {
		if (own === null) {
			const same = edits.findIndex((each) => each.from === from);
			const taken = edits[same];
			if (taken === undefined) edits.push({ from, to: from, insert });
			else edits[same] = { ...taken, insert };
		} else {
			const row = rowOn(own, start);
			const cell = row === null ? null : cellOn(row, from)?.cell;
			if (row === null || cell == null) return REFUSED;
			const place = Math.min(cell.to, Math.max(cell.from, from));
			const same = edits.findIndex((each) => each.from >= cell.start && each.to <= cell.end);
			const taken = edits[same] ?? { from: place, to: place };
			const made = editCell(state, row, cell, { from: taken.from, to: taken.to, insert });
			if (same < 0) edits.push(made);
			else edits[same] = made;
			cursor = { from: made.from, add: insert === "" ? 0 : typedLength(made.insert) };
		}
	}
	return { edits, cursor, rows, free, beside: own === null || end === null };
}

/** Whether a range covers all of a table's text. */
const isWhole = (table: Table, from: number, to: number): boolean =>
	from <= (table.rows[0]?.cells[0]?.from ?? table.from) &&
	to >= (table.rows.at(-1)?.cells.at(-1)?.to ?? table.to);

/**
 * The rows of a table in a text that is pasted, each as its cells' source, without its dashes; null for any other text.
 * One line is a row when it has both its outer pipes: `a | b` may as well be a shell command.
 */
function rowsIn(text: string): readonly (readonly string[])[] | null {
	const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
	const rows = lines.map((line) => {
		const source = line.replace(/^[\s>]*/, "");
		return { source, ...readRow(source) };
	});
	const isRow = ({ cells, open, closed }: (typeof rows)[number]): boolean =>
		lines.length > 1 ? cells.length > 1 || (open && closed) : cells.length > 0 && open && closed;
	if (rows.length === 0 || !rows.every(isRow)) return null;
	const body = rows.filter(
		({ source }, at) => at !== DASHES || !/^[\s|:-]*-[\s|:-]*$/.test(source),
	);
	return body.map(({ source, cells }) => cells.map((cell) => source.slice(cell.from, cell.to)));
}

/** Rows pasted into a table are rows of it, under the cursor's; a whole line pasted goes over it, where it was cut. */
function pasteRows(
	state: EditorState,
	{ from, to }: Edit,
	table: Table,
	rows: readonly (readonly string[])[],
): Plan | Refusal {
	if (from !== to) return { why: "Rows go into a table with nothing selected in it" };
	if (rows.some((cells) => cells.slice(table.columns).some((cell) => cell !== "")))
		return { why: "These rows have more columns than the table" };
	const row = rowOn(table, state.doc.lineAt(from).number);
	const at = row === null ? 0 : table.rows.indexOf(row);
	const above = at > DASHES && from === state.doc.lineAt(from).from;
	const after = table.rows[above ? at - 1 : Math.max(at, DASHES)];
	if (after === undefined || row === null) return REFUSED;
	const start = newlineAt(state, after.from) + prefixOf(state, after);
	const insert = rows
		.map((cells) => {
			const all = Array.from({ length: table.columns }, (_, column) => cells[column] ?? "");
			return `${start}|${all.map((cell) => (cell === "" ? "  |" : ` ${cell} |`)).join("")}`;
		})
		.join("");
	return {
		edits: [{ from: after.to, to: after.to, insert }],
		cursor: { from: after.to, add: insert.length },
		rows: new Map([[table, rows.length]]),
	};
}

/** Whole rows are copied with both their outer pipes, so that they are rows again where they are pasted. */
export const copyRows = EditorView.clipboardOutputFilter.of((text, state) => {
	const { from, to } = state.selection.main;
	const line = state.doc.lineAt(from).number;
	const table = from === to ? null : tableOn(tablesOn(state, line, line), line);
	const first = table === null ? null : rowOn(table, line);
	const last = table === null ? null : rowOn(table, state.doc.lineAt(to).number);
	if (first === null || last === null || first.cells.length < 2) return text;
	if (from > (first.cells[0]?.from ?? 0) || to < (last.cells.at(-1)?.to ?? 0)) return text;
	return `| ${text} |`;
});

/** How many lines a text ends. */
const breaksIn = (text: string): number => text.split("\n").length - 1;

function plan(
	state: EditorState,
	edit: Edit,
	near: readonly Table[],
	event: "input" | "delete" | "move" | "paste",
): Plan | typeof NOTHING | Refusal {
	const { doc, selection } = state;
	const { head, empty } = selection.main;
	let { from, to } = edit;
	const { insert } = edit;
	const own = tableOn(near, doc.lineAt(from).number);
	const end = tableOn(near, doc.lineAt(to).number);
	const isStart = (pos: number): boolean => doc.lineAt(pos).from === pos;
	const raw = { edits: [edit] };
	const pasted = own === null || event !== "paste" ? null : rowsIn(insert);
	const covers = own !== null && own === end && isWhole(own, from, to);
	if (own !== null && pasted !== null && !covers) return pasteRows(state, edit, own, pasted);

	// With nothing selected, cut and paste take and give a whole line.
	const lines = to > from ? isStart(to) || to === doc.length : /\|[^\n]*\n$/.test(insert);
	if (empty && own !== null && isStart(from) && lines && head !== to) {
		const rows =
			breaksIn(insert) - Math.max(1, breaksIn(state.sliceDoc(from, to))) * (to > from ? 1 : 0);
		if (doc.lineAt(from).number > (own.rows[DASHES]?.line ?? 0) || to === from)
			return { edits: [edit], rows: new Map([[own, rows]]) };
		return REFUSED;
	}
	if (empty && event === "delete") {
		const line = doc.lineAt(head).number;
		const table = tableOn(near, line);
		// From outside it is a line break that goes: a table never joins the text beside it.
		if (table === null) return raw;
		const row = rowOn(table, line);
		if (row === null) return NOTHING;
		if (row === table.rows[DASHES]) {
			from = Math.max(from, row.from);
			to = Math.min(to, row.to);
			return to > from ? { edits: [{ from, to, insert }], free: new Set([table]) } : NOTHING;
		}
		const cell = cellOn(row, head)?.cell;
		if (cell === undefined) return NOTHING;
		from = Math.max(from, Math.min(cell.from, head));
		to = Math.min(to, Math.max(cell.to, head));
		if (to <= from) return NOTHING;
		const made = editCell(state, row, cell, { from, to, insert });
		return { edits: [made], cursor: { from: made.from, add: 0 } };
	}
	if (own === null && end === null && !near.some((table) => from < table.from && to > table.to))
		return { ...raw, beside: true };
	const line = doc.lineAt(from);
	if (own !== null && to <= line.to) {
		const row = rowOn(own, line.number);
		if (row === null) return REFUSED;
		if (row === own.rows[DASHES]) {
			const text = insert.replace(/[\r\n]+/g, " ");
			return { edits: [{ from, to, insert: text }], free: new Set([own]) };
		}
		const cell = row.cells.find((each) => from >= each.start && to <= each.end);
		if (cell !== undefined) {
			const made = editCell(state, row, cell, { from, to, insert });
			if (made.insert === "" && made.from === made.to) return NOTHING;
			return {
				edits: [made],
				cursor: { from: made.from, add: insert === "" ? 0 : typedLength(made.insert) },
			};
		}
		if (from === to) {
			// Before the first pipe or after the last one: the cell beside it, if a person types there.
			const near = cellOn(row, from)?.cell;
			if (from !== head || near === undefined) return raw;
			const at = Math.min(near.to, Math.max(near.from, from));
			const made = editCell(state, row, near, { from: at, to: at, insert });
			return {
				edits: [made],
				cursor: { from: made.from, add: insert === "" ? 0 : typedLength(made.insert) },
			};
		}
	}
	if (empty && event !== "delete") return to > from ? REFUSED : raw;
	return across(state, { from, to, insert }, near);
}

const spanOf = (each: Row | Cell): readonly [number, number] =>
	"start" in each ? [each.start, each.end] : [each.from, each.to];
const touches = (edits: readonly Edit[], each: Row | Cell): boolean => {
	const [from, to] = spanOf(each);
	return edits.some((edit) => edit.from <= to && edit.to >= from);
};

const EMPTY_ITEM = /^[\s>]*(?:[-*+]|\d+[.)])\s*$/;

/** Whether the tables are what they should be after a change: the same but for its rows, and for the cells it is in. */
function keeps(
	state: EditorState,
	next: EditorState,
	set: ChangeSet,
	tables: readonly Table[],
	{ edits, rows, free }: Pick<Plan, "edits" | "rows" | "free">,
): boolean {
	return tables.every((table) => {
		if (free?.has(table) === true) return true;
		const dashes = table.rows[DASHES];
		if (dashes === undefined) return false;
		const line = next.doc.lineAt(set.mapPos(dashes.from, 1)).number;
		const now = tableOn(tablesOn(next, line, line), line);
		if (now === null || now.rows[DASHES]?.line !== line || now.columns !== table.columns)
			return false;
		// To some readers the lines under an empty list item are still the item's, and no table.
		const head = (now.rows[0]?.line ?? 1) - 1;
		if (head > 0 && EMPTY_ITEM.test(next.doc.line(head).text)) return false;
		if (now.rows.length !== table.rows.length + (rows?.get(table) ?? 0)) return false;
		return table.rows.every((row) => {
			if (row === dashes || !touches(edits, row)) return true;
			// The row is gone, with the break before it.
			if (edits.some((edit) => edit.from < row.from && edit.to >= row.to)) return true;
			const own = rowOn(now, next.doc.lineAt(set.mapPos(row.to, -1)).number);
			if (own === null || own.cells.length < row.cells.length) return false;
			return row.cells.every((cell, column) => {
				const other = own.cells[column];
				if (other === undefined || cell.missing === true || touches(edits, cell)) return true;
				return state.sliceDoc(cell.from, cell.to) === next.sliceDoc(other.from, other.to);
			});
		});
	});
}

/** Whether an edit is in a row's text: not all of the row, nor only its end, where the rows after it are taken away. */
const changes = (edit: Edit, row: Row): boolean =>
	edit.from <= row.to &&
	edit.to >= row.from &&
	!(edit.from === row.to && edit.to > row.to) &&
	!(edit.from < row.from && edit.to >= row.to);

/** The outer pipes a row may need once its first or last cell is empty, or starts like another block. */
function closing(
	tables: readonly Table[],
	edits: readonly Edit[],
	open: boolean,
	closed: boolean,
): { before: Edit[]; after: Edit[] } {
	const rows = tables.flatMap((table) =>
		table.rows.filter((row, at) => at !== DASHES && edits.some((edit) => changes(edit, row))),
	);
	return {
		before: rows
			.filter((row) => open && !row.open)
			.map(({ from }) => ({ from, to: from, insert: "| " })),
		after: rows
			.filter((row) => closed && !row.closed)
			.map(({ to }) => ({ from: to, to, insert: " |" })),
	};
}

/** The blank lines that keep text apart from a table right above or below its line. */
function apart(
	state: EditorState,
	near: readonly Table[],
	{ from, to }: Edit,
): { before: Edit[]; after: Edit[] } {
	const { doc } = state;
	const first = lineText(state, doc.lineAt(from).number);
	const last = lineText(state, doc.lineAt(to).number);
	const newline = newlineAt(state, first.from);
	const bare = quoteOf(first.text).trimEnd();
	// Text typed over a table's edge from above stands on the line before the table.
	const over = near.find(
		(table) => firstLine(table) <= last.number && firstLine(table) > first.number,
	);
	const above = over === undefined ? null : lineText(state, firstLine(over) - 1);
	return {
		before: near.some((table) => lastLine(table) === first.number - 1)
			? [{ from: first.from, to: first.from, insert: bare + newline }]
			: [],
		after: near.some((table) => firstLine(table) === last.number + 1)
			? [{ from: last.to, to: last.to, insert: newline + bare }]
			: above !== null && above.to >= from
				? [{ from: above.to, to: above.to, insert: newline + bare }]
				: [],
	};
}

export const guardTables = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged || tr.annotation(Transaction.remote)) return tr;
	const event = (["input", "delete", "move"] as const).find((each) => tr.isUserEvent(each));
	if (event === undefined) return tr;
	const isPaste = ["input.paste", "input.drop", "move.drop"].some((each) => tr.isUserEvent(each));
	const state = tr.startState;
	const { doc } = state;
	const given: Edit[] = [];
	tr.changes.iterChanges((from, to, _fromB, _toB, text) => {
		given.push({ from, to, insert: text.toString() });
	});
	const [top] = given;
	const bottom = given.at(-1);
	if (top === undefined || bottom === undefined) return tr;
	// A blank line that goes can bring a table two lines away under another block's text.
	const near = tablesOn(state, doc.lineAt(top.from).number - 2, doc.lineAt(bottom.to).number + 2);
	if (near.length === 0) return tr;
	if (tr.annotation(planned)) {
		// A command knows what it does to the table it is in, and not what it does to the ones beside it.
		const beside = near.filter((table) =>
			given.every((edit) => edit.from > table.to || edit.to < doc.line(firstLine(table)).from),
		);
		return beside.length === 0 || keeps(state, tr.state, tr.changes, beside, { edits: given })
			? tr
			: { effects: refused.of(REFUSED.why) };
	}

	const edits: Edit[] = [];
	const rows = new Map<Table, number>();
	const free = new Set<Table>();
	let cursor: Plan["cursor"];
	let beside = false;
	for (const edit of given) {
		const made = plan(state, edit, near, isPaste ? "paste" : event);
		if (made === NOTHING) continue;
		if ("why" in made) return { effects: refused.of(made.why) };
		edits.push(...made.edits);
		for (const [table, count] of made.rows ?? []) rows.set(table, (rows.get(table) ?? 0) + count);
		for (const table of made.free ?? []) free.add(table);
		if (made.beside === true) beside = true;
		cursor = made.cursor ?? cursor;
	}
	if (edits.length === 0) return [];
	const same =
		edits.length === given.length &&
		edits.every((edit, at) => {
			const other = given[at];
			return other?.from === edit.from && other.to === edit.to && other.insert === edit.insert;
		});
	const wanted = { edits, rows, free };
	if (same && keeps(state, tr.state, tr.changes, near, wanted)) return tr;

	const userEvent = tr.annotation(Transaction.userEvent);
	const none = { before: [], after: [] };
	const pipes = [
		none,
		closing(near, edits, true, false),
		closing(near, edits, false, true),
		closing(near, edits, true, true),
	];
	const both = beside ? apart(state, near, { ...top, to: bottom.to }) : none;
	const blanks = beside ? [none, { ...both, after: [] }, { ...both, before: [] }, both] : [none];
	const tries = blanks.flatMap((blank) =>
		pipes.map((pipe) => ({
			before: [...blank.before, ...pipe.before],
			after: [...pipe.after, ...blank.after],
		})),
	);
	for (const { before, after } of tries) {
		const all = [...before, ...edits, ...after];
		const set = state.changes(
			all.map(({ from, to, insert }) => ({ from, to, insert: state.toText(insert) })),
		);
		const at = cursor ?? { from: edits.at(-1)?.from ?? 0, add: edits.at(-1)?.insert.length ?? 0 };
		const added = before
			.filter(({ from }) => from === at.from)
			.reduce((sum, { insert }) => sum + insert.length, 0);
		const place = set.mapPos(at.from, -1) + added + at.add;
		const spec: TransactionSpec = {
			changes: set,
			selection: EditorSelection.cursor(place),
			scrollIntoView: true,
			...(userEvent === undefined ? {} : { userEvent }),
		};
		const next = state.update({ ...spec, filter: false }).state;
		if (!keeps(state, next, set, near, wanted)) continue;
		// What went may leave the cursor on a pipe.
		const inside = placeIn(next, place);
		return inside === place ? spec : { ...spec, selection: EditorSelection.cursor(inside) };
	}
	return { effects: refused.of(REFUSED.why) };
});

/** A cursor's place after a change: as it is in a cell, with a space just typed, else in the nearest cell. */
function placeIn(state: EditorState, pos: number): number {
	const line = state.doc.lineAt(pos).number;
	const table = tableOn(tablesOn(state, line, line), line);
	const row = table === null ? null : rowOn(table, line);
	if (row === null || row.cells.some((cell) => pos >= cell.start && pos <= cell.end)) return pos;
	return inCell(state, pos, true);
}
