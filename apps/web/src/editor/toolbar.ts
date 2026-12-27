import { type EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import {
	type Command,
	EditorView,
	keymap,
	showTooltip,
	type Tooltip,
	ViewPlugin,
} from "@codemirror/view";
import { button, follow, place, say } from "./beside.ts";
import { canRun, type Format, isInline, keysOf, LINK, TOOLS, whyNot } from "./formats.ts";
import { icon } from "./icons.ts";
import { hasText } from "./inline.ts";
import { linking, openLink } from "./link-field.ts";
import { finding } from "./live-view.ts";
import { openTableMenu } from "./table-view.ts";

/** The toolbar over selected text: Tab or Alt+F10 goes to it, the arrows move in it, Escape closes it. */

/** Runs a command and says what it did, or why it did nothing. Always takes the key: it is never the browser's. */
export function runFormat(view: EditorView, format: Format): true {
	if (format.id === LINK.id) {
		if (!openLink(view)) say(view, "Link: select the words first");
		return true;
	}
	if (!format.run(view)) say(view, `${format.label}: ${whyNot(view.state, !isInline(format))}`);
	else if (format.on !== undefined) {
		const now = format.on(view.state) ? "on" : "off";
		view.dispatch({ effects: EditorView.announce.of(`${format.label} ${now}`) });
	}
	return true;
}

/** Past this many characters the buttons don't say what a selection has: it would be felt on each move. */
const READ = 20_000;

const createBar = (view: EditorView): ReturnType<Tooltip["create"]> => {
	const dom = document.createElement("div");
	dom.className = "lv-float lv-bar";
	dom.setAttribute("role", "toolbar");
	dom.setAttribute("aria-label", "Formatting");
	const buttons: { readonly dom: HTMLButtonElement; readonly tool: Format }[] = [];
	for (const group of TOOLS) {
		const box = document.createElement("div");
		box.className = "lv-bar-group";
		for (const tool of group) {
			const keys = tool.shortcut === undefined ? null : keysOf(tool.shortcut);
			const made = button(tool.label, keys === null ? tool.label : `${tool.label} (${keys.shown})`);
			if (keys !== null) made.setAttribute("aria-keyshortcuts", keys.aria);
			made.dataset.format = tool.id;
			made.tabIndex = buttons.length === 0 ? 0 : -1;
			made.append(icon(tool.icon));
			made.addEventListener("click", () => {
				runFormat(view, tool);
				if (view.state.field(linking) === null) view.focus();
			});
			buttons.push({ dom: made, tool });
			box.append(made);
		}
		dom.append(box);
	}
	const go = (to: HTMLButtonElement | undefined): void => {
		if (to === undefined) return;
		for (const each of buttons) each.dom.tabIndex = each.dom === to ? 0 : -1;
		to.focus();
	};
	dom.addEventListener("keydown", (event) => {
		const at = buttons.findIndex((each) => each.dom === event.target);
		if (event.key === "Escape") {
			view.dispatch({ effects: dismiss.of(null) });
			view.focus();
		} else if (event.key === "ArrowRight") go(buttons[(at + 1) % buttons.length]?.dom);
		else if (event.key === "ArrowLeft") go(buttons.at(at - 1)?.dom);
		else if (event.key === "Home") go(buttons[0]?.dom);
		else if (event.key === "End") go(buttons.at(-1)?.dom);
		else return;
		event.preventDefault();
		event.stopPropagation();
	});
	follow(view, dom);

	const show = (state: EditorState): void => {
		const { from, to } = state.selection.main;
		for (const { dom: each, tool } of buttons)
			if (tool.on !== undefined && tool.id !== LINK.id)
				each.setAttribute("aria-pressed", String(to - from <= READ && tool.on(state)));
	};
	/** Each command is asked whether it can: after the selection has settled, since each reads the text again. */
	const ask = (): void => {
		const { state } = view;
		const { from, to } = state.selection.main;
		if (to - from > READ) return;
		const why = { block: whyNot(state), inline: whyNot(state, false) };
		for (const { dom: each, tool } of buttons) {
			const can = canRun(state, tool.run);
			each.setAttribute("aria-disabled", String(!can));
			each.setAttribute(
				"aria-label",
				can ? tool.label : `${tool.label}, ${why[isInline(tool) ? "inline" : "block"]}`,
			);
		}
	};
	let timer = window.setTimeout(ask, 0);
	show(view.state);
	return {
		dom,
		offset: { x: 0, y: 6 },
		getCoords: (pos) => {
			const at = view.coordsAtPos(pos);
			const box = view.scrollDOM.getBoundingClientRect();
			if (at !== null && at.bottom > box.top && at.top < box.bottom) return at;
			// Its end is scrolled away: while some of the selection shows, the bar is at the text's lower edge.
			const { from, to } = view.state.selection.main;
			const top = view.scrollDOM.scrollTop;
			const shown =
				from <= view.lineBlockAtHeight(top + box.height).to &&
				to >= view.lineBlockAtHeight(top).from;
			const y = box.bottom - 8;
			return shown
				? { left: box.left + 32, right: box.left + 32, top: y, bottom: y }
				: { left: 0, right: 0, top: -1, bottom: -1 };
		},
		update: (update) => {
			if (!update.docChanged && !update.selectionSet) return;
			show(update.state);
			window.clearTimeout(timer);
			timer = window.setTimeout(ask, 80);
		},
		destroy: () => window.clearTimeout(timer),
	};
};
// Two, so that a bar that changes sides is placed again: the editor keeps the side of one it knows.
const above: Tooltip["create"] = (view) => createBar(view);
const below: Tooltip["create"] = (view) => createBar(view);

const dismiss = StateEffect.define<null>();
const pressing = StateEffect.define<boolean>();

interface Bar {
	/** Closed with Escape, until the selection changes. */
	readonly dismissed: boolean;
	/** The pointer is still selecting. */
	readonly pointer: boolean;
	readonly tip: Tooltip | null;
}

function tipFor(state: EditorState): Tooltip | null {
	const { from, to, head, empty } = state.selection.main;
	if (empty || state.field(place) === "none" || state.facet(finding)) return null;
	if (state.field(linking) !== null || !hasText(state, from, to)) return null;
	const line = state.doc.lineAt(from);
	// Clear of the words selected: over them, or under them where the selection grew downwards.
	return head === to && to > line.to
		? { pos: to, above: false, create: below }
		: { pos: from, above: true, create: above };
}

const bar = StateField.define<Bar>({
	create: () => ({ dismissed: false, pointer: false, tip: null }),
	update(value, tr) {
		let { dismissed, pointer } = value;
		if (tr.docChanged || tr.selection !== undefined) dismissed = false;
		for (const effect of tr.effects) {
			if (effect.is(dismiss)) dismissed = true;
			if (effect.is(pressing)) pointer = effect.value;
		}
		const quiet = !tr.docChanged && tr.selection === undefined && tr.effects.length === 0;
		if (quiet && !tr.reconfigured) return value;
		const next = dismissed || pointer ? null : tipFor(tr.state);
		const same =
			next?.pos === value.tip?.pos &&
			next?.create === value.tip?.create &&
			next?.above === value.tip?.above;
		return { dismissed, pointer, tip: same ? value.tip : next };
	},
	provide: (field) => showTooltip.from(field, (value) => value.tip),
});

/** Whether the pointer is down in the text: the bar waits until it is let go. */
const pointer = ViewPlugin.fromClass(
	class {
		private readonly up: () => void;
		private readonly page: Document;
		constructor(view: EditorView) {
			this.page = view.dom.ownerDocument;
			this.up = () => {
				if (view.state.field(bar).pointer) view.dispatch({ effects: pressing.of(false) });
			};
			this.page.addEventListener("mouseup", this.up, true);
			this.page.addEventListener("dragend", this.up, true);
		}
		destroy(): void {
			this.page.removeEventListener("mouseup", this.up, true);
			this.page.removeEventListener("dragend", this.up, true);
		}
	},
	{
		eventHandlers: {
			mousedown(event, view) {
				if (event.button === 0) view.dispatch({ effects: pressing.of(true) });
			},
		},
	},
);

const toBar: Command = (view) => {
	const { state } = view;
	if (state.selection.main.empty && openTableMenu(view)) return true;
	if (state.field(bar).tip === null) {
		// Closed with Escape, it comes back for the key.
		if (state.selection.main.empty) say(view, "Toolbar: select the words first");
		else view.dispatch({ selection: state.selection });
	}
	view.dom.querySelector<HTMLElement>('.lv-bar button[tabindex="0"]')?.focus();
	return true;
};

const closeBar: Command = (view) => {
	if (view.state.field(bar).tip === null) return false;
	view.dispatch({ effects: dismiss.of(null) });
	return true;
};

export const toolbar: Extension = [
	bar,
	pointer,
	keymap.of([
		{ key: "Alt-F10", run: toBar, preventDefault: true },
		{ key: "Escape", run: closeBar },
	]),
];
