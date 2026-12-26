import {
	cursorLineDown,
	cursorLineUp,
	defaultKeymap,
	history,
	historyKeymap,
	isolateHistory,
	selectLineDown,
	selectLineUp,
} from "@codemirror/commands";
import {
	Compartment,
	EditorSelection,
	EditorState,
	type Extension,
	type StateCommand,
} from "@codemirror/state";
import { type Command, drawSelection, EditorView, keymap } from "@codemirror/view";
import {
	backspace,
	deleteForward,
	enter,
	guardPrefixes,
	lineBreak,
	tab,
	toggleTaskAt,
} from "./editing.ts";
import "./editor.css";
import { find, openFind } from "./find.ts";
import { markdown } from "./language.ts";
import {
	blankLine,
	copyLinesDown,
	copyLinesUp,
	deleteLines,
	moveLinesDown,
	moveLinesUp,
} from "./lines.ts";
import { isGap, keepOutOfHidden, liveView, textStart, toggler } from "./live-view.ts";
import { type Lookups, lookups } from "./lookups.ts";
import { keepLineEndings, lineTextAt, planned } from "./source.ts";

/**
 * The Markdown editor (SHIP-224.1, ADR 0038): the text is the file's own, and its marks are hidden until the cursor
 * touches them. Loaded on demand (`import()`), so the app's first load doesn't carry it. It knows nothing of what it
 * edits: the host gives it the text, a name, the keys it wants and what to look up, and hears each change.
 */

export interface MarkdownEditorOptions {
	readonly text: string;
	/** The editor's accessible name. */
	readonly label: string;
	readonly lookups: Lookups;
	readonly onChange: (text: string) => void;
	/** The host's own keys, by CodeMirror's names (`Mod-s`, `Escape`): they come before the editor's. */
	readonly keys?: readonly { readonly key: string; readonly run: () => void }[];
	/** Attributes for the editable element. */
	readonly attributes?: Readonly<Record<string, string>>;
}

export interface MarkdownEditor {
	/** Puts `text` in place of the editor's, as one change the person can undo. */
	setText(text: string): void;
	/** Draws the text again with what the host knows now. */
	setLookups(lookups: Lookups): void;
	/** Opens the find bar. */
	find(): void;
	focus(): void;
	destroy(): void;
}

/** Everything that decides what a key writes, so a test runs the same editor without a browser. */
export const writing: readonly Extension[] = [
	// Only LF breaks a line: a CR stays in the text, as the file has it.
	EditorState.lineSeparator.of("\n"),
	history(),
	markdown,
	// Filters run from the last to the first: line endings, then hidden marks.
	keepOutOfHidden,
	guardPrefixes,
	keepLineEndings,
];

/** To the start of the line's text, not to its hidden marks. */
const home =
	(extend: boolean): Command =>
	(view) => {
		const { main } = view.state.selection;
		const start = view.moveToLineBoundary(main, false).head;
		const head = Math.max(start, textStart(view.state, main.head));
		view.dispatch({
			selection: extend ? EditorSelection.single(main.anchor, head) : { anchor: head },
			annotations: planned.of(true),
			scrollIntoView: true,
			userEvent: "select",
		});
		return true;
	};

/** Up and Down pass the space between two blocks, which is a blank line in the file, in one press. */
const pastGap =
	(move: Command): Command =>
	(view) => {
		const line = view.state.doc.lineAt(view.state.selection.main.head).from;
		if (!move(view)) return false;
		const { head } = view.state.selection.main;
		if (view.state.doc.lineAt(head).from !== line && isGap(view.state, head)) move(view);
		return true;
	};

/** Checks the item the cursor is on, and says so: its box is drawn beside the text, not in it. */
const toggleTask: Command = (view) => {
	const { head } = view.state.selection.main;
	if (!toggleTaskAt(view.state, view.dispatch, head)) return false;
	const { text } = lineTextAt(view.state, head);
	view.dispatch({
		effects: EditorView.announce.of(/\[[xX]\]/.test(text) ? "Checked" : "Unchecked"),
	});
	return true;
};

const homeKeys = { run: home(false), shift: home(true) };
const indent: StateCommand = tab(false);

const keys = keymap.of([
	{ key: "Enter", run: enter, shift: lineBreak },
	{ key: "Tab", run: indent, shift: tab(true) },
	{ key: "Mod-]", run: indent },
	{ key: "Mod-[", run: tab(true) },
	{ key: "Mod-Enter", run: toggleTask },
	{ key: "Backspace", run: backspace },
	{ key: "Mod-Backspace", mac: "Alt-Backspace", run: backspace },
	{ mac: "Mod-Backspace", run: backspace },
	{ key: "Delete", run: deleteForward },
	{ key: "Home", mac: "Cmd-ArrowLeft", ...homeKeys },
	{ mac: "Home", ...homeKeys },
	{ mac: "Ctrl-a", ...homeKeys },
	{ key: "ArrowUp", run: pastGap(cursorLineUp), shift: pastGap(selectLineUp) },
	{ key: "ArrowDown", run: pastGap(cursorLineDown), shift: pastGap(selectLineDown) },
	{ key: "Mod-Enter", run: blankLine },
	{ key: "Alt-ArrowUp", run: moveLinesUp },
	{ key: "Alt-ArrowDown", run: moveLinesDown },
	{ key: "Shift-Alt-ArrowUp", run: copyLinesUp },
	{ key: "Shift-Alt-ArrowDown", run: copyLinesDown },
	{ key: "Shift-Mod-k", run: deleteLines },
	...defaultKeymap,
	...historyKeymap,
]);

export function mountMarkdownEditor(
	parent: HTMLElement,
	options: MarkdownEditorOptions,
): MarkdownEditor {
	const looks = new Compartment();
	const hostKeys = (options.keys ?? []).map(({ key, run }) => ({
		key,
		preventDefault: true,
		run: () => {
			run();
			return true;
		},
	}));
	const view = new EditorView({
		parent,
		state: EditorState.create({
			doc: options.text,
			extensions: [
				// Before the host's keys: Escape closes an open find bar first.
				find,
				keymap.of(hostKeys),
				keys,
				writing,
				looks.of(lookups.of(options.lookups)),
				liveView,
				toggler.of((view, pos) => {
					toggleTaskAt(view.state, view.dispatch, pos);
				}),
				drawSelection(),
				EditorView.lineWrapping,
				EditorView.editorAttributes.of({ class: "lv" }),
				EditorView.contentAttributes.of({
					"aria-label": options.label,
					"aria-multiline": "true",
					spellcheck: "true",
					autocapitalize: "off",
					...options.attributes,
				}),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) options.onChange(update.state.doc.toString());
				}),
			],
		}),
	});
	return {
		setText(text) {
			if (text === view.state.doc.toString()) return;
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: text },
				annotations: [planned.of(true), isolateHistory.of("full")],
			});
		},
		setLookups(next) {
			view.dispatch({ effects: looks.reconfigure(lookups.of(next)) });
		},
		find() {
			openFind(view);
		},
		focus() {
			view.focus();
		},
		destroy() {
			view.destroy();
		},
	};
}
