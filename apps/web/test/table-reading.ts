import type { StateCommand } from "@codemirror/state";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Random } from "../../../test/markdown-samples.ts";
import {
	addColumnAfter,
	addColumnBefore,
	addRowAbove,
	addRowBelow,
	deleteColumn,
	deleteRows,
	deleteTable,
} from "../src/editor/table-editing.ts";
import { bodyOf } from "./markdown-reading.ts";

/**
 * A text's tables as the reading view's parser (micromark) finds them, and what an edit in or over one may do. None of
 * it is asked of the editor: its own reading of a table could be wrong in the same way as its commands.
 */

interface CellRead {
	readonly from: number;
	readonly to: number;
	/** The cell as written, without its pipes and the space around it. */
	readonly text: string;
}
interface RowRead {
	/** Its line, from its first character to its last, without the break. */
	readonly from: number;
	readonly to: number;
	readonly cells: readonly CellRead[];
}
export interface TableRead {
	readonly from: number;
	readonly to: number;
	readonly aligns: string;
	readonly rows: readonly RowRead[];
}

type Nodes = ReturnType<typeof fromMarkdown> | ReturnType<typeof fromMarkdown>["children"][number];

const lineFrom = (text: string, at: number): number => text.lastIndexOf("\n", at - 1) + 1;
const lineTo = (text: string, at: number): number => {
	const lf = text.indexOf("\n", at);
	if (lf < 0) return text.length;
	return lf > at && text[lf - 1] === "\r" ? lf - 1 : lf;
};

const known = new Map<string, readonly TableRead[]>();

/** A table's second line, or something like it: a text without one has no table, and isn't parsed to find that out. */
const DASHES = /^[ \t>\-*+\d.)]*[|:-][ \t|:-]*-[ \t|:-]*\r?$/m;

export function tablesOf(text: string): readonly TableRead[] {
	if (!text.includes("|") || !DASHES.test(text)) return [];
	const found = known.get(text);
	if (found !== undefined) return found;
	const start = bodyOf(text);
	const tables: TableRead[] = [];
	const visit = (node: Nodes): void => {
		if (!("children" in node)) return;
		for (const child of node.children as Nodes[]) {
			const from = start + (child.position?.start.offset ?? 0);
			const to = start + (child.position?.end.offset ?? 0);
			if (child.type === "table")
				tables.push({
					from,
					to,
					aligns: (child.align ?? []).join(),
					rows: child.children.map((row) => {
						const at = start + (row.position?.start.offset ?? 0);
						return {
							from: lineFrom(text, at),
							to: lineTo(text, at),
							cells: row.children.map((cell) => {
								const a = start + (cell.position?.start.offset ?? 0);
								const b = start + (cell.position?.end.offset ?? 0);
								const raw = text.slice(a, b);
								const inside = raw.replace(/^\|/, "").replace(/(?<!\\)((?:\\\\)*)\|\s*$/, "$1");
								const lead = raw.startsWith("|") ? 1 : 0;
								return { from: a + lead, to: a + lead + inside.length, text: inside.trim() };
							}),
						};
					}),
				});
			else visit(child);
		}
	};
	visit(
		fromMarkdown(text.slice(start), { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }),
	);
	if (known.size > 50) known.clear();
	known.set(text, tables);
	return tables;
}

export const cellsOf = (text: string): CellRead[] =>
	tablesOf(text).flatMap(({ rows }) => rows.flatMap(({ cells }) => cells));

/** A place in a cell: at its start, at its end or in its text. */
export function placeIn(text: string, cell: CellRead | undefined, rnd: Random): number {
	if (cell === undefined) return 0;
	const start = text.indexOf(cell.text, cell.from);
	const at = start + rnd.pick([0, cell.text.length, rnd.int(cell.text.length + 1)]);
	return /[\uDC00-\uDFFF]/.test(text[at] ?? "") ? at + 1 : at;
}

/** What a row or column command did, by the line it was on. Null when the text is what it should be. */
type Rule = (before: string, after: string, from: number, to: number) => string | null;

const inTable =
	(
		rule: (table: TableRead, now: TableRead | undefined, args: Parameters<Rule>) => string | null,
	): Rule =>
	(...args) => {
		const [before, after, from] = args;
		if (before === after) return null;
		const tables = tablesOf(before);
		const at = tables.findIndex(
			(table) => from >= lineFrom(before, table.from) && from <= table.to,
		);
		const table = tables[at];
		if (table === undefined) return "it wrote outside a table";
		const start = lineFrom(before, table.from);
		if (!after.startsWith(before.slice(0, start))) return "the text above changed";
		if (!after.endsWith(before.slice(table.to))) return "the text below changed";
		const why = rule(table, tablesOf(after)[at], args);
		// The cursor is at one end of what is selected: a command goes by its cell.
		return why !== null && args[2] !== args[3]
			? rule(table, tablesOf(after)[at], [before, after, args[3], args[3]])
			: why;
	};

/** One new line in the table, a row of empty cells; every other line the same bytes. */
const rowAdded = inTable((table, now, [before, after, from, to]) => {
	if (now === undefined || now.rows.length !== table.rows.length + 1)
		return "it isn't one row more";
	if (now.aligns !== table.aligns) return "the columns changed";
	const first = table.rows.findIndex((row) => from <= row.to);
	const last = table.rows.findLastIndex((row) => to >= row.from);
	// Beside a row the selection is on. Where the rows there are empty too, the new one may be any of them.
	const made = now.rows.slice(Math.max(1, first), last + 2).some((row) => {
		const empty = row.cells.every(({ text }) => text === "");
		const rest = after.slice(0, row.from - 1).replace(/\r$/, "") + after.slice(row.to);
		return empty && row.cells.length === now.rows[0]?.cells.length && rest === before;
	});
	return made ? null : "it isn't one empty row more, beside the cursor's";
});

const rowsDeleted = inTable((table, now, [before, after, from, to]) => {
	const gone = table.rows.filter((row) => row.to >= from && row.from <= to);
	const [first] = gone;
	const last = gone.at(-1);
	if (first === undefined || last === undefined || first === table.rows[0])
		return "the header is gone";
	const wanted = before.slice(0, first.from - 1).replace(/\r$/, "") + before.slice(last.to);
	if (after !== wanted) return "more or less than the rows is gone";
	return now?.aligns === table.aligns ? null : "the columns changed";
});

const texts = (row: RowRead): string[] => row.cells.map(({ text }) => text);

const columnAdded = inTable((table, now, [before, after, from]) => {
	const columns = table.rows[0]?.cells.length ?? 0;
	if (now === undefined || now.rows.length !== table.rows.length) return "the rows changed";
	const own = table.rows.find((row) => from >= row.from && from <= row.to);
	const column = own?.cells.findIndex((cell) => from >= cell.from && from <= cell.to) ?? -1;
	const place = [column, column + 1].find((at) => {
		const aligns = now.aligns.split(",");
		if (aligns.splice(at, 1)[0] !== "" || aligns.join() !== table.aligns) return false;
		return table.rows.every((row, index) => {
			const cells = texts(now.rows[index] ?? row);
			const old = texts(row);
			if (old.length < columns && at >= old.length) return cells.join("\n") === old.join("\n");
			return cells.splice(at, 1)[0] === "" && cells.join("\n") === old.join("\n");
		});
	});
	if (place === undefined) return "it isn't one empty column more";
	// Each line has one thing put into it, or nothing.
	const a = before.slice(lineFrom(before, table.from), table.to).split("\n");
	const b = after.slice(lineFrom(after, now.from), now.to).split("\n");
	return a.every((line, at) => {
		const other = b[at] ?? "";
		let start = 0;
		while (start < line.length && line[start] === other[start]) start += 1;
		return (
			other.endsWith(line.slice(start)) &&
			/^[| -]*$/.test(other.slice(start, other.length - line.length + start))
		);
	})
		? null
		: "more than one place in a row changed";
});

const columnDeleted = inTable((table, now, [, , from]) => {
	if (now === undefined || now.rows.length !== table.rows.length) return "the rows changed";
	const own = table.rows.find((row) => from >= row.from && from <= row.to);
	const column = own?.cells.findIndex((cell) => from >= cell.from && from <= cell.to) ?? -1;
	const places = column < 0 ? (own?.cells.map((_, at) => at) ?? []) : [column];
	const columns = table.rows[0]?.cells.length ?? 0;
	return places.some((at) => {
		const aligns = table.aligns.split(",");
		if (at < columns) aligns.splice(at, 1);
		if (aligns.join() !== now.aligns) return false;
		return table.rows.every((row, index) => {
			const cells = texts(row);
			cells.splice(at, 1);
			return cells.join("\n") === texts(now.rows[index] ?? row).join("\n");
		});
	})
		? null
		: "it isn't that column that is gone";
});

const tableDeleted = inTable((table, _now, [before, after]) =>
	after === before.slice(0, table.from) + before.slice(table.to)
		? null
		: "more than the table is gone",
);

export const TABLE_COMMANDS: readonly (readonly [string, StateCommand, Rule])[] = [
	["add a row above", addRowAbove, rowAdded],
	["add a row below", addRowBelow, rowAdded],
	["add a column before", addColumnBefore, columnAdded],
	["add a column after", addColumnAfter, columnAdded],
	["delete rows", deleteRows, rowsDeleted],
	["delete a column", deleteColumn, columnDeleted],
	["delete a table", deleteTable, tableDeleted],
];

export interface Edited {
	readonly before: string;
	readonly after: string;
	readonly from: number;
	readonly to: number;
	readonly typed: string;
	readonly key: string;
}

const strip = (text: string): string => text.replace(/\\\|/g, "|");

/**
 * An edit in one cell: what was typed is in it, on one line and with its pipes escaped, and no other byte changed but
 * for the outer pipes its row may have needed. Null where it is right.
 */
function inOneCell({ before, after, from, to, typed, key }: Edited, row: RowRead): string | null {
	const wanted = typed.replace(/^[\r\n]+|[\r\n]+$/g, "").replace(/\s*[\r\n]+\s*/g, " ");
	const start = row.from + (/^[ \t>]*/.exec(before.slice(row.from, row.to))?.[0].length ?? 0);
	const size = after.length - before.length;
	for (const open of ["", "| "])
		for (const close of ["", " |"]) {
			const end = row.to + size - close.length;
			if (open !== "" && !after.startsWith(open, start)) continue;
			if (close !== "" && after.slice(end, end + 2) !== close) continue;
			const line =
				after.slice(0, start) +
				after.slice(start + open.length, end) +
				after.slice(end + close.length);
			// An escaped pipe goes with its backslash, and one character may be several in the file.
			for (const [a, b] of [
				[0, 0],
				[1, 0],
				[0, 1],
				[1, 1],
				[-1, 1],
			] as const) {
				const [left, right] = [from - a, to + b];
				if (!line.startsWith(before.slice(0, left)) || !line.endsWith(before.slice(right)))
					continue;
				const put = line.slice(left, line.length - (before.length - right));
				if (key === "type") {
					const tail = put.replace(/ ?\|$/, "").replace(/^ /, "");
					// A space keeps a backslash off the pipe after it.
					if (put === `${typed} ` && typed.endsWith("\\")) return null;
					if (strip(put) === wanted || strip(tail) === wanted.trim()) return null;
					if (put === "" && line === before) return null;
				} else if (put === "") return null;
			}
			if (key === "Backspace" || key === "Delete") {
				let same = 0;
				while (same < line.length && line[same] === before[same]) same += 1;
				const gone = before.length - line.length;
				if (
					gone >= 0 &&
					gone <= 20 &&
					same >= from - gone - 1 &&
					line.endsWith(before.slice(Math.max(same, 0) + gone))
				)
					return null;
			}
		}
	return "more than the cell's text changed";
}

/**
 * What is wrong with an edit that touches a table; the edit's own rule judges one that doesn't. Whatever was selected,
 * each table is still one with its columns, or is gone as a whole; the rows and cells that weren't selected are the
 * same; and so is all text on other lines.
 */
export function tableWrong(edited: Edited, own: Rule): string | null {
	const { before, after, from, to, key } = edited;
	const tables = tablesOf(before);
	const top = lineFrom(before, from);
	const low = lineTo(before, to);
	const isOn = (table: TableRead): boolean =>
		lineFrom(before, table.from) <= low && table.to >= top;
	const on = tables.filter(isOn);
	// A line that moves goes one further than the others.
	const reach = key.startsWith("move") ? 4 : 3;
	const near = tables.some(
		(table) =>
			!isOn(table) &&
			(table.to < from
				? before.slice(table.to, from).split("\n").length <= reach
				: before.slice(to, table.from).split("\n").length <= reach),
	);
	const now = tablesOf(after);
	const kept = (all: readonly TableRead[]): string | null => {
		// The tables that weren't touched, from both ends.
		const first = tables.findIndex((table) => all.includes(table));
		const last = tables.length - 1 - tables.findLastIndex((table) => all.includes(table));
		const same = (a: TableRead | undefined, b: TableRead | undefined): boolean =>
			a !== undefined &&
			b !== undefined &&
			before.slice(a.from, a.to) === after.slice(b.from, b.to);
		for (let at = 0; at < first; at++)
			if (!same(tables[at], now[at])) return "a table above changed";
		for (let at = 1; at <= last; at++)
			if (!same(tables.at(-at), now.at(-at))) return "a table below changed";
		return null;
	};
	if (on.length === 0) {
		if (!near) return own(before, after, from, to);
		if (before === after) return null;
		// Beside a table a blank line may have to keep the two apart.
		if (now.length < tables.length) return "the table beside it is gone";
		const why = own(before, after, from, to);
		if (why === null) return null;
		const lines = (text: string): string =>
			text
				.split(/\r?\n/)
				.filter((line) => /[^\s>]/.test(line))
				.map((line) => line.trim())
				.join("\n");
		const plain = before.slice(0, from) + edited.typed + before.slice(to);
		return /^(?:type|delete a selection)$/.test(key) && lines(after) === lines(plain) ? null : why;
	}
	if (before === after) {
		// What is selected can always go, and be typed over: refusing it is no way to keep a table whole.
		// But not after a fence: without its other one the rest would be code, and the table with it.
		const selected = before.slice(from, to);
		const words =
			edited.typed !== selected &&
			/[\p{L}\p{N}]/u.test(selected) &&
			!/```|~~~/.test(before.slice(0, to));
		return words && /^(?:type|delete a selection)$/.test(key)
			? "what was selected is still there"
			: null;
	}
	const others = kept(on);
	if (others !== null) return others;
	if (key === "paste rows")
		return rowsPasted(edited, on[0], now[tables.indexOf(on[0] as TableRead)]);
	if (/line/.test(key)) return wholeRows(edited, on, now);

	const [table] = on;
	const row = table?.rows.find((each) => from >= each.from && to <= each.to);
	if (
		row !== undefined &&
		table !== undefined &&
		/^(?:type|Backspace|Delete|delete a selection)$/.test(key)
	) {
		const cell = row.cells.find((each) => from >= each.from && to <= each.to);
		const next = now[tables.indexOf(table)];
		if (next?.aligns !== table.aligns || next.rows.length !== table.rows.length)
			return "the table isn't the same rows and columns";
		if (cell !== undefined || row.cells.every((each) => from < each.from || from > each.to))
			return inOneCell(edited, row);
	}
	const inside = table !== undefined && from >= top && from >= table.from && to <= table.to;
	if ((key === "Enter" || key === "Tab") && inside) {
		const added = rowAdded(before, after, from, to);
		return added === null || key === "Tab" ? added : leftRow(edited, table);
	}
	if (key.endsWith("Tab")) return own(before, after, from, to);
	if (key === "Mod+Enter" && !on.some((each) => to >= each.from && to <= each.to))
		return own(before, after, from, to);
	if (key === "Mod+Enter")
		return after.startsWith(before) && /^[\r\n]+$/.test(after.slice(before.length))
			? null
			: "leaving the table changed it";

	// Over cells, or over the table's edge.
	if (!after.startsWith(before.slice(0, top))) return "a line above changed";
	if (!after.endsWith(before.slice(low))) return "a line below changed";
	/** Whether all the text of these cells was selected. */
	const covers = (cells: readonly CellRead[]): boolean => {
		const [first] = cells;
		const last = cells.at(-1);
		if (first === undefined || last === undefined) return true;
		// The cursor stands after one space of an empty cell.
		const start = first.text === "" ? first.to : before.indexOf(first.text, first.from);
		return from <= start && to >= before.indexOf(last.text, last.from) + last.text.length;
	};
	/** Whether the rows are those from before, in order, without some of the selected ones. */
	const matches = (old: readonly RowRead[], made: readonly RowRead[]): boolean => {
		const [own, ...rest] = old;
		if (own === undefined) return made.length === 0;
		const [found, ...others] = made;
		const same =
			found !== undefined &&
			own.cells.every(
				(cell, index) =>
					(cell.from <= to && cell.to >= from) || found.cells[index]?.text === cell.text,
			);
		return (same && matches(rest, others)) || (covers(own.cells) && matches(rest, made));
	};
	let at = tables.indexOf(on[0] as TableRead);
	for (const each of on) {
		const next = now[at];
		if (covers(each.rows.flatMap(({ cells }) => cells))) {
			if (next?.rows.length === each.rows.length && now.length === tables.length) at += 1;
			continue;
		}
		at += 1;
		if (next === undefined) return "a table is no table any more";
		if (next.aligns !== each.aligns) return "a table lost its columns";
		if (!matches(each.rows, next.rows)) return "a row or a cell that wasn't selected changed";
	}
	return at === now.length - (tables.length - 1 - tables.indexOf(on.at(-1) as TableRead))
		? null
		: "there is another table";
}

/** Pasted rows: as many rows more in one place, with what was pasted in their cells; every other line the same bytes. */
function rowsPasted(
	{ before, after, typed }: Edited,
	table: TableRead | undefined,
	now: TableRead | undefined,
): string | null {
	const wanted = typed
		.split("\n")
		.filter((line) => line !== "" && !/^\| - \|$/.test(line))
		.map((line) => line.replace(/^\| ?| ?\|$/g, "").split(" | "));
	if (table === undefined || now?.aligns !== table.aligns) return "the table lost its columns";
	const old = before.slice(0, table.to).split(/\r?\n/);
	const made = after.slice(0, now.to).split(/\r?\n/);
	const size = made.length - old.length;
	if (size !== wanted.length) return "it isn't as many rows more as were pasted";
	for (let at = 0; at + size <= made.length; at++) {
		const rest = [...made.slice(0, at), ...made.slice(at + size)];
		if (rest.join("\n") !== old.join("\n") || !after.endsWith(before.slice(table.to))) continue;
		const rows = made.slice(at, at + size).map((line) =>
			line
				.replace(/^[\s>]*\|/, "")
				.replace(/\|$/, "")
				.split("|")
				.map((cell) => cell.trim()),
		);
		const columns = now.rows[0]?.cells.length ?? 0;
		if (
			rows.every(
				(row, index) =>
					row.length === columns &&
					row.every((cell, column) => cell === (wanted[index]?.[column] ?? "")),
			)
		)
			return null;
	}
	return "the rows aren't those that were pasted";
}

/** Enter in an empty last row: a new line comes under it, or in its place where a key had just made it. */
function leftRow({ before, after }: Edited, table: TableRead | undefined): string | null {
	const last = table?.rows.at(-1);
	if (table === undefined || last === undefined || last.cells.some(({ text }) => text !== ""))
		return "Enter did more than add a row";
	const own = before.slice(last.from, last.to);
	const put = after.slice(last.from, after.length - (before.length - last.to));
	return after.startsWith(before.slice(0, last.from)) &&
		after.endsWith(before.slice(last.to)) &&
		/^[\s>]*$/.test(put.startsWith(own) ? put.slice(own.length) : put)
		? null
		: "Enter did more than leave the table";
}

/** Whole lines moved, copied or deleted: a table keeps its header, and its rows are the same lines. */
function wholeRows(
	{ before, after, key }: Edited,
	on: readonly TableRead[],
	now: readonly TableRead[],
): string | null {
	const lines = (text: string): string[] =>
		text
			.split(/\r?\n/)
			.filter((line) => /[^\s>]/.test(line))
			.sort();
	const old = lines(before);
	const made = lines(after);
	if (key.startsWith("move") && old.join("\n") !== made.join("\n"))
		return "a line changed as it moved";
	for (const line of made) if (!old.includes(line)) return "a line is new";
	for (const table of on) {
		const header = (each: TableRead, text: string): string =>
			text.slice(each.from, each.rows[1]?.from ?? each.to);
		const same = now.some(
			(each) =>
				header(each, after).trimEnd() === header(table, before).trimEnd() &&
				each.aligns === table.aligns,
		);
		const text = before.slice(table.from, table.to);
		if (!same && after.includes(text.slice(0, text.indexOf("\n"))))
			return "a table lost its header";
	}
	return null;
}
