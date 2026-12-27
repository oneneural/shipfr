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
import { type Command, EditorView, keymap, tooltips } from "@codemirror/view";
import { note, place } from "./beside.ts";
import { leaveCode, typedBlocks } from "./blocks.ts";
import {
	backspace,
	deleteForward,
	enter,
	guardPrefixes,
	lineBreak,
	tab,
	toggleTaskAt,
	toggleTaskTree,
} from "./editing.ts";
import "./editor.css";
import { find, openFind } from "./find.ts";
import { isMac, KEYED } from "./formats.ts";
import { pendingMarks, writeComposed } from "./inline.ts";
import { markdown } from "./language.ts";
import {
	blankLine,
	copyLinesDown,
	copyLinesUp,
	deleteLines,
	moveLinesDown,
	moveLinesUp,
} from "./lines.ts";
import { linkField, openLink } from "./link-field.ts";
import { isGap, keepOutOfHidden, liveView, stayInCell, textStart, toggler } from "./live-view.ts";
import { type Lookups, lookups } from "./lookups.ts";
import { byPlace, editorShortcut } from "./shortcuts.ts";
import { slashMenu } from "./slash-menu.ts";
import { keepLineEndings, lineTextAt, planned } from "./source.ts";
import { suggestMenu } from "./suggest.ts";
import {
	breakCell,
	enterCell,
	leaveTable,
	madeRow,
	nextCell,
	wholeLines,
} from "./table-editing.ts";
import { copyRows, guardTables } from "./table-guard.ts";
import { drawnSelection, edgeOfCell, tableView, throughCells } from "./table-view.ts";
import { runFormat, toolbar } from "./toolbar.ts";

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
	/** How many pixels at the foot of the window something covers, such as a bar: the cursor stays above them. */
	readonly covered?: () => number;
}

export interface MarkdownEditor {
	/** Puts `text` in place of the editor's, as one change the person can undo. */
	setText(text: string): void;
	/** Draws the text again with what the host knows now. */
	setLookups(lookups: Lookups): void;
	/** Opens the find bar. */
	find(): void;
	/**
	 * Mod+K: opens the field for a link's address. False when no text is selected and the cursor is in no link, or the
	 * person isn't in the editor: the key is the host's then.
	 */
	link(): boolean;
	/** Gives it the focus, with the cursor at `at` when given. */
	focus(at?: number): void;
	destroy(): void;
}

/** Everything that decides what a key writes, so a test runs the same editor without a browser. */
export const writing: readonly Extension[] = [
	// Only LF breaks a line: a CR stays in the text, as the file has it.
	EditorState.lineSeparator.of("\n"),
	history(),
	markdown,
	// Filters run from the last to the first: line endings, hidden marks, tables, what is typed, then the cursor's side.
	stayInCell,
	pendingMarks,
	typedBlocks,
	madeRow,
	copyRows,
	guardTables,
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
const toggleTask =
	(tree: boolean): Command =>
	(view) => {
		const { head } = view.state.selection.main;
		const taken = tree ? toggleTaskTree(view) : toggleTaskAt(view.state, view.dispatch, head);
		if (!taken) return false;
		const { text } = lineTextAt(view.state, head);
		view.dispatch({
			effects: EditorView.announce.of(/\[[xX]\]/.test(text) ? "Checked" : "Unchecked"),
		});
		return true;
	};

const homeKeys = { run: home(false), shift: home(true) };
const indent: StateCommand = tab(false);
const [cellStart, cellEnd] = [false, true].map((end) => ({
	run: edgeOfCell(end, false),
	shift: edgeOfCell(end, true),
}));
const edgeKeys = [
	{ key: "Home", mac: "Cmd-ArrowLeft", ...cellStart },
	{ mac: "Home", ...cellStart },
	{ mac: "Ctrl-a", ...cellStart },
	{ key: "End", mac: "Cmd-ArrowRight", ...cellEnd },
	{ mac: "End", ...cellEnd },
	{ mac: "Ctrl-e", ...cellEnd },
];

const keys = keymap.of([
	{ key: "Enter", run: enterCell, shift: breakCell },
	{ key: "Enter", run: enter, shift: lineBreak },
	{ key: "Tab", run: nextCell(false), shift: nextCell(true) },
	{ key: "Tab", run: indent, shift: tab(true) },
	{ key: "Mod-]", run: indent },
	{ key: "Mod-[", run: tab(true) },
	{ key: "Mod-Enter", run: leaveCode },
	{ key: "Mod-Enter", run: leaveTable },
	{ key: "Mod-Enter", run: toggleTask(false) },
	{ key: "Mod-Shift-Enter", run: toggleTask(true) },
	...[...KEYED.values()].flatMap((format) => {
		const {
			code,
			keys: [shortcut],
		} = editorShortcut(format.shortcut ?? "bold");
		const key = shortcut?.[0]?.map((each) => (each.length === 1 ? each.toLowerCase() : each));
		return code !== undefined || key === undefined
			? []
			: [
					{
						key: key.join("-"),
						run: (view: EditorView) => runFormat(view, format),
						preventDefault: true,
					},
				];
	}),
	{ key: "Backspace", run: backspace },
	{ key: "Mod-Backspace", mac: "Alt-Backspace", run: backspace },
	{ mac: "Mod-Backspace", run: backspace },
	{ key: "Delete", run: deleteForward },
	...edgeKeys,
	{ key: "Home", mac: "Cmd-ArrowLeft", ...homeKeys },
	{ mac: "Home", ...homeKeys },
	{ mac: "Ctrl-a", ...homeKeys },
	{ key: "ArrowUp", run: throughCells(false, false), shift: throughCells(false, true) },
	{ key: "ArrowDown", run: throughCells(true, false), shift: throughCells(true, true) },
	{ key: "ArrowUp", run: pastGap(cursorLineUp), shift: pastGap(selectLineUp) },
	{ key: "ArrowDown", run: pastGap(cursorLineDown), shift: pastGap(selectLineDown) },
	{ key: "Mod-Enter", run: blankLine },
	{ key: "Alt-ArrowUp", run: wholeLines("move", moveLinesUp) },
	{ key: "Alt-ArrowDown", run: wholeLines("move", moveLinesDown) },
	{ key: "Shift-Alt-ArrowUp", run: wholeLines("copy", copyLinesUp) },
	{ key: "Shift-Alt-ArrowDown", run: wholeLines("copy", copyLinesDown) },
	{ key: "Shift-Mod-k", run: wholeLines("delete", deleteLines) },
	...defaultKeymap,
	...historyKeymap,
]);

/** What floats over the text keeps 8 px from the window's edges. */
const insideWindow = (
	view: EditorView,
): { top: number; left: number; bottom: number; right: number } => {
	const { clientWidth, clientHeight } = view.dom.ownerDocument.documentElement;
	return { top: 8, left: 8, bottom: clientHeight - 8, right: clientWidth - 8 };
};

/** The keys matched by their place, before a layout's own character for them. */
const placedKeys = EditorView.domEventHandlers({
	keydown(event, view) {
		if (event.isComposing) return false;
		const format = KEYED.get(byPlace(event, isMac()) ?? "find");
		return format !== undefined && runFormat(view, format);
	},
	// The words an input method wrote get the marks that waited for them once its last change is in the text.
	compositionend(_event, view) {
		const settle = (tries: number): void => {
			if (!view.dom.isConnected || writeWhenDone(view) || tries === 0) return;
			window.setTimeout(() => settle(tries - 1), 30);
		};
		window.setTimeout(() => settle(5), 30);
		return false;
	},
});
const writeWhenDone = (view: EditorView): boolean => !view.composing && writeComposed(view);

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
				place,
				note,
				slashMenu,
				suggestMenu,
				linkField,
				toolbar,
				placedKeys,
				keymap.of(hostKeys),
				keys,
				writing,
				looks.of(lookups.of(options.lookups)),
				liveView,
				tableView,
				toggler.of((view, pos) => {
					toggleTaskAt(view.state, view.dispatch, pos);
				}),
				drawnSelection,
				tooltips({ tooltipSpace: insideWindow }),
				EditorView.lineWrapping,
				EditorView.scrollMargins.of(() => ({ bottom: options.covered?.() ?? 0 })),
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
			// What is drawn now may be taller than what was there: the line the person is on stays where it is.
			const line = (): number | null =>
				view.coordsAtPos(view.state.selection.main.head)?.top ?? null;
			const before = view.hasFocus ? line() : null;
			view.dispatch({ effects: looks.reconfigure(lookups.of(next)) });
			const after = before === null ? null : line();
			if (before !== null && after !== null && after !== before)
				view.scrollDOM.scrollTop += after - before;
		},
		find() {
			openFind(view);
		},
		link: () => view.state.field(place) !== "none" && openLink(view),
		focus(at) {
			if (at !== undefined) {
				const anchor = Math.min(at, view.state.doc.length);
				view.dispatch({ selection: { anchor }, scrollIntoView: true });
			}
			view.focus();
		},
		destroy() {
			view.destroy();
		},
	};
}
