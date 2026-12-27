import {
	Compartment,
	EditorSelection,
	type EditorState,
	type Extension,
	EditorState as State,
	type StateCommand,
	StateEffect,
	StateField,
} from "@codemirror/state";
import {
	type Command,
	drawSelection,
	EditorView,
	type Rect,
	showTooltip,
	type Tooltip,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";
import { button, place as focus, follow, say, setPlace } from "./beside.ts";
import { canRun } from "./formats.ts";
import { icon } from "./icons.ts";
import { isGap, type Span, textStart } from "./live-view.ts";
import { lineText, planned } from "./source.ts";
import {
	addColumnAfter,
	addColumnBefore,
	addRowAbove,
	addRowBelow,
	deleteColumn,
	deleteRows,
	deleteTable,
} from "./table-editing.ts";
import { DASHES, type Place, placeAt, sayPlace, tableAt } from "./tables.ts";

/**
 * A table on the page: the keys that go by where its cells are drawn, what a screen reader hears as the cursor comes to
 * a cell, its scrolling sideways, and the button beside the cursor's row with what rows and columns can be given.
 */

// Keys ---------------------------------------------------------------------------------------------------------------

const select = (view: EditorView, head: number, extend: boolean, goal?: number): true => {
	const { main } = view.state.selection;
	const range = extend
		? EditorSelection.range(main.anchor, head, goal)
		: EditorSelection.cursor(head, 0, undefined, goal);
	view.dispatch({
		selection: EditorSelection.create([range]),
		annotations: planned.of(true),
		scrollIntoView: true,
		userEvent: "select",
	});
	return true;
};

/** Home and End: the start and the end of the cell's text. False outside a table. */
export const edgeOfCell =
	(end: boolean, extend: boolean): Command =>
	(view) => {
		const place = placeAt(view.state, view.state.selection.main.head);
		return place !== null && select(view, end ? place.cell.to : place.cell.from, extend);
	};

/** Where the cursor is drawn at a place: by the character before it, or after it at a cell's start. */
const coordsOf = (view: EditorView, pos: number, after: boolean): Rect | null =>
	view.coordsAtPos(pos, after ? 1 : -1) ?? view.coordsAtPos(pos, after ? -1 : 1);

/** The place at `x` on the first or the last line of a piece of text. */
function placeIn(view: EditorView, { from, to }: Span, x: number, first: boolean): number {
	if (from === to) return from;
	const edge = coordsOf(view, first ? from : to, first);
	if (edge === null) return first ? from : to;
	const pos = view.posAtCoords({ x, y: (edge.top + edge.bottom) / 2 }, false);
	return Math.min(to, Math.max(from, pos));
}

/** The place at `x` on the line above or below: in the nearest cell of a table, else in the line's text. */
function onLine(view: EditorView, number: number, x: number, down: boolean): number | null {
	const { state } = view;
	const by = down ? 1 : -1;
	const isLine = (each: number): boolean => each >= 1 && each <= state.doc.lines;
	if (!isLine(number)) return null;
	// The space between two blocks is passed in the same press.
	const line =
		isGap(state, state.doc.line(number).from) && isLine(number + by) ? number + by : number;
	const text = lineText(state, line);
	const table = tableAt(state, text.to);
	if (table === null) {
		const from = Math.min(text.to, textStart(state, text.from));
		return placeIn(view, { from, to: text.to }, x, down);
	}
	const row = down ? table.rows[0] : table.rows.at(table.rows.length > 2 ? -1 : 0);
	const cells = row?.cells ?? [];
	const cell = cells[columnAt(view, text.to, x)] ?? cells.at(-1);
	return cell === undefined ? text.to : placeIn(view, cell, x, down);
}

/** The column at `x`, by the widths a row of the table is drawn with. */
function columnAt(view: EditorView, pos: number, x: number): number {
	const row = elementAt(view, pos)?.closest(".lv-tr");
	if (row == null) return 0;
	const style = getComputedStyle(row);
	const widths = style.gridTemplateColumns.split(" ").map(Number.parseFloat);
	let right = row.getBoundingClientRect().left + Number.parseFloat(style.paddingLeft);
	const at = widths.findIndex((width) => {
		right += width;
		return x < right;
	});
	return at < 0 ? widths.length - 1 : at;
}

/** Up and Down in a table and into one: a line of the same cell, then the same column of the next row, then out. */
export const throughCells =
	(down: boolean, extend: boolean): Command =>
	(view) => {
		const { state } = view;
		const { main } = state.selection;
		const by = down ? 1 : -1;
		const place = placeAt(state, main.head);
		const line = state.doc.lineAt(main.head);
		if (place === null) {
			const next = line.number + by;
			const near = [next, next + by].some(
				(each, at) =>
					each >= 1 &&
					each <= state.doc.lines &&
					(at === 0 || isGap(state, state.doc.line(next).from)) &&
					tableAt(state, state.doc.line(each).to) !== null,
			);
			if (!near) return false;
		}
		if (!extend && !main.empty) return select(view, down ? main.to : main.from, false);
		const here = coordsOf(view, main.head, main.assoc > 0 || main.head === place?.cell.from);
		if (here === null) return false;
		const { left } = view.contentDOM.getBoundingClientRect();
		const goal = main.goalColumn ?? here.left - left;
		const x = goal + left;
		const own = place?.cell ?? {
			from: Math.min(lineText(state, line.number).to, textStart(state, line.from)),
			to: lineText(state, line.number).to,
		};
		const edge = coordsOf(view, down ? own.to : own.from, !down);
		const middle = (here.top + here.bottom) / 2;
		// Another line of the same cell, or of the text beside the table.
		if (edge !== null && (down ? edge.top > middle : edge.bottom < middle)) {
			if (place === null) return false;
			const y = middle + by * (here.bottom - here.top + 2);
			const pos = Math.min(own.to, Math.max(own.from, view.posAtCoords({ x, y }, false)));
			if (pos !== main.head) return select(view, pos, extend, goal);
		}
		if (place !== null) {
			const { table, row } = place;
			// A row that was short of this column doesn't lose it for the rows after it.
			const column = main.goalColumn === undefined ? place.column : columnAt(view, main.head, x);
			const near = row + by;
			const next = table.rows[near === DASHES ? near + by : near];
			const cell = next?.cells[column] ?? next?.cells.at(-1);
			if (cell !== undefined) return select(view, placeIn(view, cell, x, down), extend, goal);
		}
		const from =
			place === null
				? line.number
				: ((down ? place.table.rows.at(-1) : place.table.rows[0])?.line ?? 0);
		const head = onLine(view, from + by, x, down);
		return select(view, head ?? (down ? own.to : own.from), extend, goal);
	};

// What is heard ------------------------------------------------------------------------------------------------------

const isSame = (a: Place | null, b: Place): boolean =>
	a?.table === b.table && a.row === b.row && a.column === b.column;

const sayCells = State.transactionExtender.of((tr) => {
	if (tr.docChanged || tr.selection === undefined || tr.isUserEvent("select.pointer")) return null;
	const { startState: state } = tr;
	const now = placeAt(state, tr.selection.main.head);
	if (now === null || isSame(placeAt(state, state.selection.main.head), now)) return null;
	return { effects: EditorView.announce.of(sayPlace(state, now)) };
});

// Scrolling ----------------------------------------------------------------------------------------------------------

const elementAt = (view: EditorView, pos: number): Element | null => {
	const { node } = view.domAtPos(pos);
	return node instanceof Element ? node : node.parentElement;
};
const wrapperOf = (view: EditorView, pos: number): HTMLElement | null =>
	elementAt(view, pos)?.closest<HTMLElement>(".lv-table") ?? null;

/** Where a place is on the page, read from the page: while it scrolls, the editor doesn't say. */
function caretBox(view: EditorView, pos: number): { left: number; right: number } | null {
	for (const side of [-1, 1] as const) {
		const { node, offset } = view.domAtPos(pos, side);
		if (!(node instanceof Text)) continue;
		const range = view.dom.ownerDocument.createRange();
		range.setStart(node, offset);
		return range.getBoundingClientRect();
	}
	return elementAt(view, pos)?.closest(".lv-td")?.getBoundingClientRect() ?? null;
}

/** Brings the cursor's place into a table that is wider than the text. The editor does the rest of the way. */
const scrollTable = EditorView.scrollHandler.of((view, range) => {
	if (tableAt(view.state, range.head) === null) return false;
	const wrapper = wrapperOf(view, range.head);
	if (wrapper === null || wrapper.scrollWidth <= wrapper.clientWidth) return false;
	const at = caretBox(view, range.head);
	if (at === null) return false;
	const box = wrapper.getBoundingClientRect();
	const room = 24;
	if (at.left < box.left + room) wrapper.scrollLeft -= box.left + room - at.left;
	else if (at.right > box.right - room) wrapper.scrollLeft += at.right - box.right + room;

	return false;
});

// The button ---------------------------------------------------------------------------------------------------------

interface Action {
	readonly label: string;
	readonly run: StateCommand;
	/** Why it can't, where it can't. */
	readonly why: string;
	readonly done: string;
}

const ACTIONS: readonly (readonly Action[])[] = [
	[
		{ label: "Add row above", run: addRowAbove, why: "the header stays first", done: "Row added" },
		{ label: "Add row below", run: addRowBelow, why: "not here", done: "Row added" },
	],
	[
		{ label: "Add column before", run: addColumnBefore, why: "not here", done: "Column added" },
		{ label: "Add column after", run: addColumnAfter, why: "not here", done: "Column added" },
	],
	[
		{ label: "Delete row", run: deleteRows, why: "a table needs its header", done: "Row deleted" },
		{
			label: "Delete column",
			run: deleteColumn,
			why: "it is the only one",
			done: "Column deleted",
		},
		{ label: "Delete table", run: deleteTable, why: "not here", done: "Table deleted" },
	],
];

const open = StateEffect.define<boolean>();

/** How the cursor and the selection are drawn. Given again, they are drawn again, which a scroll inside the text needs. */
const drawing = new Compartment();
export const drawnSelection: Extension = drawing.of(drawSelection());

const createMenu: Tooltip["create"] = (view) => {
	const dom = document.createElement("div");
	dom.className = "lv-float lv-table-menu";
	dom.setAttribute("role", "menu");
	dom.setAttribute("aria-label", "Table");
	const rows: HTMLButtonElement[] = [];
	const { from, to } = view.state.selection.main;
	const [first, last] = [placeAt(view.state, from), placeAt(view.state, to)];
	const several = first !== null && last !== null && first.row !== last.row;
	for (const group of ACTIONS) {
		const box = document.createElement("div");
		box.className = "lv-table-group";
		box.setAttribute("role", "none");
		for (const { label, run, why, done } of group) {
			const name = several && run === deleteRows ? "Delete rows" : label;
			const can = canRun(view.state, run);
			const row = document.createElement("button");
			row.type = "button";
			row.setAttribute("role", "menuitem");
			row.tabIndex = -1;
			row.textContent = name;
			if (!can) {
				row.setAttribute("aria-disabled", "true");
				const reason = document.createElement("span");
				reason.textContent = why;
				row.append(" ", reason);
			}
			row.addEventListener("click", () => {
				if (!can) return;
				close(view);
				if (run(view)) view.dispatch({ effects: EditorView.announce.of(done) });
			});
			rows.push(row);
			box.append(row);
		}
		dom.append(box);
	}
	dom.addEventListener("keydown", (event) => {
		const at = rows.indexOf(event.target as HTMLButtonElement);
		if (event.key === "Escape" || event.key === "Tab") close(view);
		else if (event.key === "ArrowDown") rows[(at + 1) % rows.length]?.focus();
		else if (event.key === "ArrowUp") rows.at(at <= 0 ? -1 : at - 1)?.focus();
		else if (event.key === "Home") rows[0]?.focus();
		else if (event.key === "End") rows.at(-1)?.focus();
		else return;
		event.preventDefault();
		event.stopPropagation();
	});
	dom.addEventListener("mousemove", ({ target }) => {
		const row = target instanceof Element ? target.closest("button") : null;
		if (row !== null && row !== dom.ownerDocument.activeElement) row.focus();
	});
	follow(view, dom);
	return {
		dom,
		offset: { x: 0, y: 4 },
		getCoords: (pos) => {
			const handle = view.dom.querySelector(".lv-table-button");
			const box = handle?.getBoundingClientRect();
			return box !== undefined && box.width > 0
				? { left: box.left, right: box.right, top: box.top, bottom: box.bottom }
				: (view.coordsAtPos(pos) ?? { left: 0, right: 0, top: -1, bottom: -1 });
		},
		mount: () => {
			queueMicrotask(() => rows[0]?.focus());
		},
	};
};

const menu = StateField.define<Tooltip | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(open))
				return effect.value
					? { pos: tr.state.selection.main.head, above: false, create: createMenu }
					: null;
			if (effect.is(setPlace) && effect.value !== "beside") return null;
		}
		return tr.docChanged || tr.selection !== undefined ? null : value;
	},
	provide: (field) => showTooltip.from(field),
});

function close(view: EditorView): void {
	view.dispatch({ effects: open.of(false) });
	view.focus();
}

/** Opens the menu of the cursor's row and column. False outside a table. */
export function openTableMenu(view: EditorView): boolean {
	if (placeAt(view.state, view.state.selection.main.head) === null) return false;
	view.dispatch({ effects: open.of(true) });
	return true;
}

const isShown = (state: EditorState): boolean =>
	state.field(focus) !== "none" && placeAt(state, state.selection.main.head) !== null;

/** The button in the margin beside the cursor's row, where no text is. */
const handle = ViewPlugin.fromClass(
	class {
		private readonly dom: HTMLButtonElement;
		private readonly view: EditorView;
		private readonly scrolled: (event: Event) => void;
		constructor(view: EditorView) {
			this.view = view;
			this.dom = button("Table: rows and columns", "Rows and columns (Alt+F10)");
			this.dom.className = "lv-table-button";
			this.dom.setAttribute("aria-haspopup", "menu");
			this.dom.setAttribute("aria-keyshortcuts", "Alt+F10");
			// The keyboard has Alt+F10 for it, so Tab from the text leaves the editor as it did.
			this.dom.tabIndex = -1;
			this.dom.hidden = true;
			this.dom.append(icon("more"));
			this.dom.addEventListener("click", () => {
				if (view.state.field(menu) !== null) close(view);
				else if (!openTableMenu(view)) say(view, "Table: put the cursor in a cell first");
			});
			follow(view, this.dom);
			view.scrollDOM.append(this.dom);
			// A table's own scroll moves the cursor and the selection, which are drawn over the text.
			this.scrolled = ({ target }) => {
				if (!(target instanceof HTMLElement) || !target.classList.contains("lv-table")) return;
				view.dispatch({ effects: drawing.reconfigure(drawSelection()) });
				this.place();
			};
			view.scrollDOM.addEventListener("scroll", this.scrolled, true);
			this.place();
		}
		update(update: ViewUpdate): void {
			const moved = update.selectionSet || update.docChanged || update.geometryChanged;
			const seen = isShown(update.state);
			const isOpen = update.state.field(menu) !== null;
			this.dom.setAttribute("aria-expanded", String(isOpen));
			if (moved || seen === this.dom.hidden) this.place();
		}
		private place(): void {
			this.view.requestMeasure({
				key: this,
				read: (view) => {
					const { state } = view;
					if (!isShown(state)) return null;
					const { head } = state.selection.main;
					const row = elementAt(view, head)?.closest(".lv-tr")?.getBoundingClientRect();
					if (row === undefined) return null;
					const table = wrapperOf(view, head)?.getBoundingClientRect();
					const at = coordsOf(view, head, true);
					const box = view.scrollDOM.getBoundingClientRect();
					const text = view.contentDOM.getBoundingClientRect();
					return {
						top: row.top - box.top + view.scrollDOM.scrollTop + 4,
						left: text.left - box.left + 4,
						away:
							table !== undefined &&
							at !== null &&
							(at.left < table.left - 2 || at.left > table.right + 2),
					};
				},
				write: (at) => {
					this.dom.hidden = at === null;
					// The cursor is drawn over the text, so nothing cuts it off where its table is scrolled away from it.
					this.view.scrollDOM.classList.toggle("lv-away", at?.away === true);
					if (at === null) return;
					this.dom.style.top = `${at.top}px`;
					this.dom.style.left = `${at.left}px`;
				},
			});
		}
		destroy(): void {
			this.view.scrollDOM.removeEventListener("scroll", this.scrolled, true);
			this.dom.remove();
		}
	},
);

export const tableView: Extension = [sayCells, scrollTable, menu, handle];
