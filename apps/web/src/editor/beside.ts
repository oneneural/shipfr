import { StateEffect, StateField } from "@codemirror/state";
import { type EditorView, EditorView as View, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { beside } from "./live-view.ts";

/** What the toolbar, the link's field and the menu share: where the focus is, and the quiet line under the text. */

/** In the text, in a part of the editor beside it, or elsewhere. */
type Place = "text" | "beside" | "none";

export const setPlace = StateEffect.define<Place>();

export const place = StateField.define<Place>({
	create: () => "none",
	update(value, tr) {
		for (const effect of tr.effects) if (effect.is(setPlace)) return effect.value;
		return value;
	},
	provide: (field) => [
		beside.from(field, (value) => value === "beside"),
		View.focusChangeEffect.of((state, focused) => {
			if (focused) return setPlace.of("text");
			return state.field(field) === "beside" ? null : setPlace.of("none");
		}),
	],
});

/** Follows the focus in and out of a part beside the text, and keeps the app's single keys from it. */
export function follow(view: EditorView, part: HTMLElement): void {
	const settle = (): void =>
		// After the event: a part may be on its way out of the page in the middle of an update.
		queueMicrotask(() => {
			if (!view.dom.isConnected) return;
			const { activeElement } = view.dom.ownerDocument;
			const now: Place = view.contentDOM.contains(activeElement)
				? "text"
				: view.dom.contains(activeElement)
					? "beside"
					: "none";
			if (view.state.field(place) !== now) view.dispatch({ effects: setPlace.of(now) });
		});
	part.addEventListener("focusin", settle);
	part.addEventListener("focusout", settle);
	part.addEventListener("keydown", (event) => {
		if (!event.metaKey && !event.ctrlKey) event.stopPropagation();
	});
}

/** A button of these parts: a press keeps the focus where it is. */
export function button(label: string, title = label): HTMLButtonElement {
	const made = document.createElement("button");
	made.type = "button";
	made.setAttribute("aria-label", label);
	made.title = title;
	made.addEventListener("mousedown", (event) => event.preventDefault());
	return made;
}

/** Why a change wasn't made, from a rule that sees only the text. */
export const refused = StateEffect.define<string>();

/** How long the line stays when nothing else happens. */
const NOTE_MS = 5_000;

/** One quiet line at the text's lower edge, read out as it comes: why a command did nothing. */
export const note = ViewPlugin.fromClass(
	class {
		private readonly dom: HTMLElement;
		private timer = 0;
		constructor(view: EditorView) {
			this.dom = document.createElement("div");
			this.dom.className = "lv-note";
			this.dom.setAttribute("role", "status");
			view.dom.append(this.dom);
		}
		say(text: string): void {
			window.clearTimeout(this.timer);
			this.dom.textContent = text;
			if (text !== "") this.timer = window.setTimeout(() => this.say(""), NOTE_MS);
		}
		update({ docChanged, selectionSet, transactions }: ViewUpdate): void {
			if ((docChanged || selectionSet) && this.dom.textContent !== "") this.say("");
			for (const { effects } of transactions)
				for (const effect of effects) if (effect.is(refused)) this.say(effect.value);
		}
		destroy(): void {
			window.clearTimeout(this.timer);
			this.dom.remove();
		}
	},
);

export const say = (view: EditorView, text: string): void => view.plugin(note)?.say(text);
