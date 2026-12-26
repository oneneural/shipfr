import { EditorSelection, EditorState, type StateCommand } from "@codemirror/state";
import { expect, it } from "vitest";
import { writing } from "../src/editor/markdown-editor.ts";

/** What a command does to a short text, for the editor's tests. In a text `|` is the cursor; two are a selection. */

export function stateOf(text: string, newline = "\n"): EditorState {
	const source = text.replaceAll("\n", newline);
	const from = source.indexOf("|");
	const last = source.lastIndexOf("|");
	return EditorState.create({
		doc: source.replaceAll("|", ""),
		selection: last === from ? EditorSelection.cursor(from) : EditorSelection.range(from, last - 1),
		extensions: writing,
	});
}

/** The text with its cursor or selection marked. */
export function marked(state: EditorState): string {
	const { main } = state.selection;
	const now = state.doc.toString();
	return main.empty
		? `${now.slice(0, main.head)}|${now.slice(main.head)}`
		: `${now.slice(0, main.from)}|${now.slice(main.from, main.to)}|${now.slice(main.to)}`;
}

/** The state a command gives, or null when it isn't taken. */
export function run(state: EditorState, command: StateCommand): EditorState | null {
	let next = state;
	return command({
		state,
		dispatch: (tr) => {
			next = tr.state;
		},
	})
		? next
		: null;
}

export function press(text: string, command: StateCommand, newline = "\n"): string {
	const next = run(stateOf(text, newline), command);
	if (next === null) return "not taken";
	if (newline === "\r\n") expect(next.doc.toString().replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
	return marked(next).replaceAll(newline, "\n");
}

/** Types text as a person does, a character at a time. */
export function type(state: EditorState, text: string): EditorState {
	let next = state;
	for (const char of text) {
		const { from, to } = next.selection.main;
		next = next.update({
			changes: { from, to, insert: next.toText(char) },
			selection: EditorSelection.cursor(from + char.length),
			userEvent: "input.type",
		}).state;
	}
	return next;
}

export type Story = readonly [name: string, before: string, after: string];

/** Each story in LF and in CRLF: the same characters, each with the file's own ending. */
export function stories(command: StateCommand, all: readonly Story[]): void {
	for (const [name, before, after] of all) {
		it(name, () => {
			expect(press(before, command)).toBe(after);
			expect(press(before, command, "\r\n"), "in CRLF").toBe(after);
		});
	}
}
