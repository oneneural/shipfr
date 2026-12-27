import type { Shortcut } from "../commands.ts";

/**
 * The editor's own keys, written once: the editor binds the ones with a `code` or an `id` it knows, its toolbar and
 * menu show them, and the app's shortcuts help lists them all. The help loads this file when it opens, so the first
 * load doesn't carry it.
 */

export interface EditorShortcut {
	readonly id: string;
	readonly title: string;
	readonly keys: readonly Shortcut[];
	/**
	 * The key's place (`KeyboardEvent.code`) for one whose character moves: Shift and 7 is `/` on a German keyboard and
	 * 7 on a French one.
	 */
	readonly code?: string;
}

export const EDITOR_SHORTCUTS = [
	{ id: "bold", title: "Bold", keys: [[["Mod", "B"]]] },
	{ id: "italic", title: "Italic", keys: [[["Mod", "I"]]] },
	{ id: "strike", title: "Strikethrough", keys: [[["Mod", "Shift", "X"]]] },
	{ id: "code", title: "Code", keys: [[["Mod", "E"]]] },
	{ id: "link", title: "Link, with text selected or in a link", keys: [[["Mod", "K"]]] },
	{ id: "task", title: "Checklist", keys: [[["Mod", "Shift", "7"]]], code: "Digit7" },
	{ id: "bullet", title: "Bulleted list", keys: [[["Mod", "Shift", "8"]]], code: "Digit8" },
	{ id: "number", title: "Numbered list", keys: [[["Mod", "Shift", "9"]]], code: "Digit9" },
	{ id: "block", title: "Code block", keys: [[["Mod", "Shift", "\\"]]], code: "Backslash" },
	{ id: "menu", title: "Menu of blocks", keys: [[["/"]]] },
	{
		id: "name",
		title: "Name an issue, a record or a document; an issue's ID does too",
		keys: [[["@"]], [["[["]]],
	},
	{
		id: "toolbar",
		title: "To the toolbar of selected text, or a table's menu",
		keys: [[["Alt", "F10"]]],
	},
	{
		id: "check",
		title: "Check an item, or leave a code block or table",
		keys: [[["Mod", "Enter"]]],
	},
	{ id: "check.tree", title: "Check an item and those in it", keys: [[["Mod", "Shift", "Enter"]]] },
	{ id: "indent", title: "Indent a list item, or go to a table's next cell", keys: [[["Tab"]]] },
	{
		id: "outdent",
		title: "Outdent a list item, or go to the cell before",
		keys: [[["Shift", "Tab"]]],
	},
	{ id: "line.up", title: "Move the line up", keys: [[["Alt", "ArrowUp"]]] },
	{ id: "line.down", title: "Move the line down", keys: [[["Alt", "ArrowDown"]]] },
	{ id: "line.delete", title: "Delete the line", keys: [[["Mod", "Shift", "K"]]] },
	{ id: "find", title: "Find", keys: [[["Mod", "F"]]] },
	{ id: "save", title: "Save", keys: [[["Mod", "S"]]] },
	{ id: "undo", title: "Undo", keys: [[["Mod", "Z"]]] },
	{ id: "redo", title: "Redo", keys: [[["Mod", "Shift", "Z"]]] },
] as const satisfies readonly EditorShortcut[];

export type EditorShortcutId = (typeof EDITOR_SHORTCUTS)[number]["id"];

export function editorShortcut(id: EditorShortcutId): EditorShortcut {
	const found = EDITOR_SHORTCUTS.find((each) => each.id === id);
	if (found === undefined) throw new Error(`No shortcut ${id}`);
	return found;
}

/** A key press, as `KeyboardEvent` gives it. */
export interface Press {
	readonly code: string;
	readonly ctrlKey: boolean;
	readonly metaKey: boolean;
	readonly altKey: boolean;
	readonly shiftKey: boolean;
}

/** The shortcut of a press matched by the key's place. AltGr, which Windows sends as Ctrl and Alt, is never one. */
export function byPlace(press: Press, mac: boolean): EditorShortcutId | null {
	const mod = mac ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey;
	if (!mod || !press.shiftKey || press.altKey) return null;
	const found = EDITOR_SHORTCUTS.find((each) => "code" in each && each.code === press.code);
	return found?.id ?? null;
}
