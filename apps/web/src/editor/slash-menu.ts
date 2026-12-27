import { type EditorState, type Extension, Prec, StateEffect, StateField } from "@codemirror/state";
import { type Command, EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";
import { place, say } from "./beside.ts";
import { inPlaceOf } from "./blocks.ts";
import { hiddenIn, LITERAL } from "./editing.ts";
import { canRun, keysOf, type MenuItem, matching, whyNot } from "./formats.ts";
import { icon } from "./icons.ts";
import { nodeAt } from "./language.ts";
import { planned } from "./source.ts";

/**
 * The menu of blocks that `/` opens. Only a `/` that is typed opens it, at the start of a word, and it closes with the
 * first character that fits nothing in it, so a slash in ordinary writing is a slash and Enter after it a new line.
 */

interface Menu {
	/** Where the slash is, and the end of what is typed after it. */
	readonly from: number;
	readonly to: number;
	readonly items: readonly MenuItem[];
	readonly active: number;
	readonly tip: Tooltip;
}

const close = StateEffect.define<null>();
const choose = StateEffect.define<number>();

/** Blocks and inline elements in which a slash is only a slash. */
const PLAIN = [
	...LITERAL,
	"InlineCode",
	"Link",
	"Image",
	"Autolink",
	"URL",
	"WikiLink",
	"HTMLTag",
	"Comment",
];

function opensAt(state: EditorState, at: number): boolean {
	const before = state.sliceDoc(Math.max(0, at - 1), at);
	if (before !== "" && !/\s/.test(before)) return false;
	if (nodeAt(state, at, PLAIN) !== null) return false;
	const paragraph = nodeAt(state, at, ["Paragraph"]);
	return paragraph === null || hiddenIn(state, paragraph) === null;
}

const optionId = (item: MenuItem): string => `lv-menu-${item.id}`;

const create: Tooltip["create"] = (view) => {
	const dom = document.createElement("div");
	dom.className = "lv-float lv-menu";
	dom.id = "lv-menu";
	dom.setAttribute("role", "listbox");
	dom.setAttribute("aria-label", "Blocks");
	dom.addEventListener("mousedown", (event) => event.preventDefault());
	const rows = new Map<string, HTMLElement>();
	const refused = new Map<string, string>();
	const mark = (id: string, row: HTMLElement): void => {
		const why = refused.get(id);
		if (why === undefined) return;
		row.setAttribute("aria-disabled", "true");
		const label = row.querySelector(".lv-menu-label");
		if (label !== null && row.querySelector(".lv-menu-why") === null) {
			const text = document.createElement("span");
			text.className = "lv-menu-why";
			text.textContent = `, ${why}`;
			label.append(text);
		}
	};
	const rowOf = (item: MenuItem): HTMLElement => {
		const known = rows.get(item.id);
		if (known !== undefined) return known;
		const row = document.createElement("div");
		row.id = optionId(item);
		row.setAttribute("role", "option");
		const label = document.createElement("span");
		label.className = "lv-menu-label";
		label.textContent = item.label;
		row.append(icon(item.icon), label);
		if (item.shortcut !== undefined) {
			const keys = keysOf(item.shortcut);
			const chip = document.createElement("kbd");
			chip.textContent = keys.shown;
			row.setAttribute("aria-keyshortcuts", keys.aria);
			row.append(chip);
		} else {
			const typed = document.createElement("span");
			typed.className = "lv-menu-typed";
			typed.setAttribute("aria-hidden", "true");
			typed.textContent = item.typed;
			row.append(typed);
		}
		const index = (): number =>
			view.state.field(menu)?.items.findIndex((each) => each.id === item.id) ?? -1;
		row.addEventListener("mousemove", () => {
			const at = index();
			if (at >= 0 && at !== view.state.field(menu)?.active)
				view.dispatch({ effects: choose.of(at) });
		});
		row.addEventListener("click", () => {
			pick(view, item);
		});
		rows.set(item.id, row);
		mark(item.id, row);
		return row;
	};
	const show = ({ items, active }: Menu): void => {
		const wanted = items.map(rowOf);
		if (wanted.length !== dom.children.length || wanted.some((row, at) => dom.children[at] !== row))
			dom.replaceChildren(...wanted);
		wanted.forEach((row, at) => {
			row.setAttribute("aria-selected", String(at === active));
		});
	};
	const reveal = (): void =>
		dom.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
	const first = view.state.field(menu);
	if (first !== null) show(first);
	// Each command is asked whether it can, after the slash is on the page: each reads the text again.
	const timer = window.setTimeout(() => {
		const now = view.state.field(menu);
		if (now === null) return;
		const { state } = view.state.update({
			changes: { from: now.from, to: now.to },
			selection: { anchor: now.from },
			annotations: planned.of(true),
			filter: false,
		});
		for (const item of matching(""))
			if (!canRun(state, item.run)) refused.set(item.id, whyNot(state));
		for (const [id, row] of rows) mark(id, row);
	}, 0);
	return {
		dom,
		offset: { x: 0, y: 4 },
		mount: reveal,
		update: ({ state, startState }) => {
			const now = state.field(menu);
			if (now === null || now === startState.field(menu)) return;
			show(now);
			view.requestMeasure({ read: () => {}, write: reveal, key: dom });
		},
		destroy: () => window.clearTimeout(timer),
	};
};

const menu = StateField.define<Menu | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(close)) return null;
			if (effect.is(choose) && value !== null) return { ...value, active: effect.value };
		}
		if (tr.state.field(place) === "none") return null;
		const { main } = tr.state.selection;
		if (value === null) {
			if (!tr.docChanged || !tr.isUserEvent("input.type") || tr.isUserEvent("input.type.compose"))
				return null;
			let typed: number | null = null;
			let count = 0;
			tr.changes.iterChanges((_fromA, _toA, fromB, _toB, text) => {
				count += 1;
				if (text.toString() === "/") typed = fromB;
			});
			if (count !== 1 || typed === null || !main.empty || main.head !== typed + 1) return null;
			if (!opensAt(tr.state, typed)) return null;
			return {
				from: typed,
				to: main.head,
				items: matching(""),
				active: 0,
				tip: { pos: typed, above: false, create },
			};
		}
		if (!tr.docChanged && tr.selection === undefined) return value;
		if (tr.isUserEvent("input.type.compose") || !main.empty) return null;
		const from = tr.changes.mapPos(value.from, 1);
		const to = main.head;
		const text = tr.state.sliceDoc(from, to);
		// Left by the cursor, a space or a slash right after it, or a word that nothing starts with.
		if (!/^\/(?:[^\s/][^\n/]{0,24})?$/.test(text)) return null;
		if (tr.state.field(place) !== "text") return null;
		if (!tr.docChanged && to !== value.to) return null;
		const items = text === "/" ? matching("") : matching(text.slice(1));
		if (items.length === 0) return null;
		if (from === value.from && to === value.to && !tr.docChanged) return value;
		return {
			from,
			to,
			items,
			active: 0,
			tip: from === value.from ? value.tip : { ...value.tip, pos: from },
		};
	},
	provide: (field) => [
		showTooltip.from(field, (value) => value?.tip ?? null),
		EditorView.contentAttributes.from(field, (value): Record<string, string> => {
			const item = value?.items[value.active];
			return item === undefined
				? { "aria-haspopup": "listbox" }
				: {
						"aria-haspopup": "listbox",
						"aria-autocomplete": "list",
						"aria-controls": "lv-menu",
						"aria-activedescendant": optionId(item),
					};
		}),
	],
});

/** Puts the block in place of the slash and what was typed after it, as one change to undo. */
function pick(view: EditorView, item: MenuItem): true {
	const now = view.state.field(menu);
	if (now === null) return true;
	const spec = inPlaceOf(view.state, now.from, now.to, item.run);
	if (spec === null) {
		const { state } = view.state.update({
			changes: { from: now.from, to: now.to },
			annotations: planned.of(true),
		});
		say(view, `${item.label}: ${whyNot(state)}`);
		return true;
	}
	view.dispatch({ ...spec, effects: [close.of(null), EditorView.announce.of(item.label)] });
	view.focus();
	return true;
}

const whileOpen =
	(run: (view: EditorView, menu: Menu) => boolean): Command =>
	(view) => {
		const now = view.state.field(menu);
		return now !== null && run(view, now);
	};

const move = (by: number): Command =>
	whileOpen((view, { items, active }) => {
		view.dispatch({ effects: choose.of((active + by + items.length) % items.length) });
		return true;
	});

const take = whileOpen((view, { items, active }) => {
	const item = items[active];
	return item !== undefined && pick(view, item);
});

export const slashMenu: Extension = [
	menu,
	Prec.high(
		keymap.of([
			{ key: "ArrowDown", run: move(1) },
			{ key: "ArrowUp", run: move(-1) },
			{ key: "Enter", run: take },
			{ key: "Tab", run: take },
			{
				key: "Escape",
				run: whileOpen((view) => {
					view.dispatch({ effects: close.of(null) });
					return true;
				}),
			},
		]),
	),
];
