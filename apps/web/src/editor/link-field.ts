import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import { button, follow, say, setPlace } from "./beside.ts";
import { canRun, LINK, whyNot } from "./formats.ts";
import { icon } from "./icons.ts";
import { linkHere, setLink } from "./inline.ts";

/** The small field a link's address is written in (Mod+K). Nothing is written until Enter. */

const open = StateEffect.define<boolean>();

const create: Tooltip["create"] = (view) => {
	const here = linkHere(view.state);
	const dom = document.createElement("div");
	dom.className = "lv-float lv-link-field";
	dom.setAttribute("role", "group");
	dom.setAttribute("aria-label", "Link");
	const input = document.createElement("input");
	input.type = "text";
	input.inputMode = "url";
	input.spellcheck = false;
	input.autocomplete = "off";
	input.placeholder = "Address or file path";
	input.setAttribute("aria-label", "Link address");
	input.value = here?.address ?? "";
	const close = (): void => {
		view.dispatch({ effects: open.of(false) });
		view.focus();
	};
	const write = (address: string): void => {
		if (address.trim() === "" && here?.exists !== true) close();
		else if (setLink(address)(view)) close();
		else say(view, `Link: ${whyNot(view.state, false)}`);
	};
	dom.addEventListener("keydown", (event) => {
		if (event.isComposing) return;
		if (event.key === "Escape") close();
		else if (event.key === "Enter" && event.target === input) write(input.value);
		else return;
		event.preventDefault();
		event.stopPropagation();
	});
	const apply = button(here?.exists === true ? "Change link" : "Add link");
	apply.append(icon("check"));
	apply.addEventListener("click", () => write(input.value));
	dom.append(input, apply);
	if (here?.exists === true) {
		const remove = button("Remove link");
		remove.append(icon("unlink"));
		remove.addEventListener("click", () => write(""));
		dom.append(remove);
	}
	follow(view, dom);
	return {
		dom,
		offset: { x: 0, y: 6 },
		mount: () => {
			queueMicrotask(() => {
				input.focus();
				input.select();
			});
		},
	};
};

export const linking = StateField.define<Tooltip | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(open))
				return effect.value ? { pos: tr.state.selection.main.from, above: false, create } : null;
			if (effect.is(setPlace) && effect.value !== "beside") return null;
		}
		return tr.docChanged || tr.selection !== undefined ? null : value;
	},
	provide: (field) => showTooltip.from(field),
});

/**
 * Opens the field for the selected text or the link the cursor is in. False where there is neither, so the key can
 * mean something else.
 */
export function openLink(view: EditorView): boolean {
	const { state } = view;
	if (state.selection.main.empty && linkHere(state) === null) return false;
	if (canRun(state, LINK.run)) view.dispatch({ effects: open.of(true) });
	else say(view, `Link: ${whyNot(state, false)}`);
	return true;
}

/** An address pasted over selected words makes them a link to it. */
const pasteLink = EditorView.domEventHandlers({
	paste(event, view) {
		const text = event.clipboardData?.getData("text/plain").trim() ?? "";
		if (view.state.selection.main.empty || !/^https?:\/\/[^\s<>]+$/i.test(text)) return false;
		if (linkHere(view.state)?.exists !== false) return false;
		if (!setLink(text, "input.paste")(view)) return false;
		event.preventDefault();
		return true;
	},
});

export const linkField: Extension = [linking, pasteLink];
