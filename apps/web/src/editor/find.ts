import {
	EditorSelection,
	type EditorState,
	type Extension,
	type Range,
	StateEffect,
	StateField,
	type Text,
} from "@codemirror/state";
import {
	type Command,
	Decoration,
	type DecorationSet,
	EditorView,
	keymap,
	type Panel,
	runScopeHandlers,
	showPanel,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";
import { draw, finding, type Span } from "./live-view.ts";
import { NO_LOOKUPS } from "./lookups.ts";
import { planned } from "./source.ts";

/**
 * Find in the text (Mod+F). The browser's own find sees only the lines near the view, which are all the editor puts on
 * the page, and none of the hidden marks. This one reads the document: its source, marks included, and the text as it
 * is shown, so "bold word" is found in `**bold** word`. `:12` goes to a line, as other screens name one.
 */

interface Finding {
	readonly query: string;
	readonly matches: readonly Span[];
	/** The text changed since the matches were found: the next step finds them again. */
	readonly stale: boolean;
}

const setFinding = StateEffect.define<Finding | null>();

const LINE = /^:(\d{1,9})$/;

/** Text without its capitals, each character in its place. */
function folded(text: string): string {
	const lower = text.toLowerCase();
	if (lower.length === text.length) return lower;
	return Array.from(text, (char) => {
		const small = char.toLowerCase();
		return small.length === char.length ? small : char;
	}).join("");
}

function occurrences(text: string, query: string): number[] {
	const found: number[] = [];
	for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length))
		found.push(at);
	return found;
}

/** The text as shown, and where each of its pieces is in the document. */
interface Shown {
	readonly text: string;
	readonly pieces: readonly { readonly at: number; readonly from: number }[];
}
const shownTexts = new WeakMap<Text, Shown>();

function shownText(state: EditorState): Shown {
	const known = shownTexts.get(state.doc);
	if (known !== undefined) return known;
	const hidden = [...draw(state, { from: 0, to: state.doc.length }, "none", NO_LOOKUPS).hidden];
	hidden.sort((a, b) => a.from - b.from || a.to - b.to);
	const source = state.doc.toString();
	const pieces: { at: number; from: number }[] = [];
	let text = "";
	let from = 0;
	const keep = (to: number): void => {
		if (to > from) {
			pieces.push({ at: text.length, from });
			text += source.slice(from, to);
		}
	};
	for (const span of hidden) {
		keep(span.from);
		from = Math.max(from, span.to);
	}
	keep(source.length);
	const made = { text: folded(text), pieces };
	shownTexts.set(state.doc, made);
	return made;
}

/** Every place the query is, in order: in the source, and where the text shown has it with hidden marks between. */
export function findAll(state: EditorState, query: string): Span[] {
	if (query === "") return [];
	const wanted = folded(query);
	const matches: Span[] = occurrences(folded(state.doc.toString()), wanted).map((from) => ({
		from,
		to: from + wanted.length,
	}));
	const { text, pieces } = shownText(state);
	let piece = 0;
	const place = (at: number): number => {
		while ((pieces[piece + 1]?.at ?? Number.POSITIVE_INFINITY) <= at) piece += 1;
		const own = pieces[piece];
		return own === undefined ? at : own.from + at - own.at;
	};
	for (const at of occurrences(text, wanted)) {
		const from = place(at);
		const to = place(at + wanted.length - 1) + 1;
		if (to - from > wanted.length) matches.push({ from, to });
	}
	return matches.sort((a, b) => a.from - b.from || a.to - b.to);
}

const field = StateField.define<Finding | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) if (effect.is(setFinding)) return effect.value;
		if (value === null || !tr.docChanged) return value;
		const matches = value.matches.flatMap(({ from, to }) => {
			if (tr.changes.touchesRange(from, to) !== false) return [];
			return [{ from: tr.changes.mapPos(from, 1), to: tr.changes.mapPos(to, -1) }];
		});
		return { ...value, matches, stale: true };
	},
	provide: (field) => [
		showPanel.from(field, (value) => (value === null ? null : bar)),
		finding.from(field, (value) => value !== null && value.query !== ""),
	],
});

/** The match the selection is, or -1. */
function currentOf(state: EditorState, matches: readonly Span[]): number {
	const { from, to } = state.selection.main;
	return matches.findIndex((each) => each.from === from && each.to === to);
}

function go(view: EditorView, { from, to }: Span, effects: StateEffect<unknown>[] = []): void {
	view.dispatch({
		selection: EditorSelection.single(from, to),
		effects: [...effects, EditorView.scrollIntoView(from, { y: "center" })],
		annotations: planned.of(true),
		userEvent: "select.search",
	});
}

/** Finds the query and goes to the first match from the cursor on. */
function search(view: EditorView, query: string): void {
	const { state } = view;
	const line = LINE.exec(query)?.[1];
	if (line !== undefined) {
		const { from } = state.doc.line(Math.min(state.doc.lines, Math.max(1, Number(line))));
		go(view, { from, to: from }, [setFinding.of({ query, matches: [], stale: false })]);
		return;
	}
	const matches = findAll(state, query);
	const effect = setFinding.of({ query, matches, stale: false });
	const { from } = state.selection.main;
	const next = matches.find((each) => each.from >= from) ?? matches[0];
	if (next === undefined) view.dispatch({ effects: effect });
	else go(view, next, [effect]);
}

const step =
	(back: boolean): Command =>
	(view) => {
		const { state } = view;
		const value = state.field(field);
		if (value === null || value.query === "") return false;
		const matches = value.stale ? findAll(state, value.query) : value.matches;
		const effects = value.stale ? [setFinding.of({ ...value, matches, stale: false })] : [];
		const { from, to } = state.selection.main;
		const next = back
			? (matches.findLast((each) => each.from < from) ?? matches.at(-1))
			: (matches.find((each) => each.from > from || (each.from === from && each.to > to)) ??
				matches[0]);
		if (next !== undefined) go(view, next, effects);
		return true;
	};

const close: Command = (view) => {
	if (view.state.field(field) === null) return false;
	view.dispatch({ effects: setFinding.of(null) });
	view.focus();
	return true;
};

const inputOf = (view: EditorView): HTMLInputElement | null =>
	view.dom.querySelector<HTMLInputElement>("[data-editor-find] input");

/** Opens the find bar, with the selected words in it. */
export const openFind: Command = (view) => {
	const { state } = view;
	const { from, to } = state.selection.main;
	const selected = state.sliceDoc(from, to);
	const words = selected.includes("\n") ? "" : selected;
	const value = state.field(field);
	if (value === null)
		view.dispatch({ effects: setFinding.of({ query: "", matches: [], stale: false }) });
	const input = inputOf(view);
	if (input === null) return false;
	if (
		words !== "" &&
		!view.dom.contains(document.activeElement?.closest("[data-editor-find]") ?? null)
	)
		input.value = words;
	input.focus();
	input.select();
	if (input.value !== "") search(view, input.value);
	return true;
};

const SVG = "http://www.w3.org/2000/svg";

function button(label: string, path: string, run: () => void): HTMLButtonElement {
	const made = document.createElement("button");
	made.type = "button";
	made.setAttribute("aria-label", label);
	made.title = label;
	const icon = document.createElementNS(SVG, "svg");
	icon.setAttribute("viewBox", "0 0 24 24");
	icon.setAttribute("aria-hidden", "true");
	const line = document.createElementNS(SVG, "path");
	line.setAttribute("d", path);
	icon.append(line);
	made.append(icon);
	made.addEventListener("click", run);
	return made;
}

function bar(view: EditorView): Panel {
	const dom = document.createElement("div");
	dom.className = "lv-find";
	dom.dataset.editorFind = "";
	dom.setAttribute("role", "search");
	const input = document.createElement("input");
	input.type = "text";
	input.setAttribute("aria-label", "Find in this text");
	input.placeholder = "Find, or :12 for a line";
	input.autocomplete = "off";
	input.spellcheck = false;
	const count = document.createElement("span");
	count.className = "lv-find-count";
	count.setAttribute("role", "status");
	dom.append(
		input,
		count,
		button("Previous match", "m18 15-6-6-6 6", () => step(true)(view)),
		button("Next match", "m6 9 6 6 6-6", () => step(false)(view)),
		button("Close find", "M18 6 6 18M6 6l12 12", () => close(view)),
	);
	const tell = (state: EditorState): void => {
		const value = state.field(field);
		if (value === null || value.query === "") count.textContent = "";
		else if (LINE.test(value.query))
			count.textContent = `Line ${state.doc.lineAt(state.selection.main.head).number} of ${state.doc.lines}`;
		else if (value.matches.length === 0) count.textContent = "No matches";
		else {
			const at = currentOf(state, value.matches);
			count.textContent =
				at < 0 ? `${value.matches.length} found` : `${at + 1} of ${value.matches.length}`;
		}
	};
	input.addEventListener("input", () => search(view, input.value));
	dom.addEventListener("keydown", (event) => {
		if (event.isComposing) return;
		if (event.key === "Enter" && event.target === input) {
			event.preventDefault();
			// From a line's number, Enter goes on writing there.
			if (LINE.test(input.value)) close(view);
			else step(event.shiftKey)(view);
		} else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
			// A second Mod+F is for the browser's own find.
			event.stopPropagation();
		} else if (runScopeHandlers(view, event, "find")) event.preventDefault();
	});
	return {
		dom,
		top: true,
		update: (update) => tell(update.state),
		mount: () => tell(view.state),
	};
}

const FOUND = Decoration.mark({ class: "lv-found" });
const CURRENT = Decoration.mark({ class: "lv-found lv-found-current" });

/** The matches near the view, marked. */
const marks = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.decorations = this.read(view);
		}
		update(update: ViewUpdate): void {
			if (
				update.docChanged ||
				update.selectionSet ||
				update.viewportChanged ||
				update.state.field(field) !== update.startState.field(field)
			)
				this.decorations = this.read(update.view);
		}
		read(view: EditorView): DecorationSet {
			const matches = view.state.field(field)?.matches ?? [];
			const { from, to } = view.viewport;
			const current = currentOf(view.state, matches);
			const near: Range<Decoration>[] = [];
			matches.forEach((each, at) => {
				if (each.to > each.from && each.to >= from && each.from <= to)
					near.push((at === current ? CURRENT : FOUND).range(each.from, each.to));
			});
			return Decoration.set(near, true);
		}
	},
	{ decorations: (plugin) => plugin.decorations },
);

export const find: Extension = [
	field,
	marks,
	keymap.of([
		{ key: "Mod-f", run: openFind, scope: "editor" },
		{ key: "F3", run: step(false), shift: step(true), scope: "editor find", preventDefault: true },
		{ key: "Mod-g", run: step(false), shift: step(true), scope: "editor find" },
		{ key: "Escape", run: close, scope: "editor find" },
	]),
];
