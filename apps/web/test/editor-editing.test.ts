import { EditorSelection, EditorState, type StateCommand } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
	backspace,
	deleteForward,
	enter,
	indentItem,
	lineBreak,
	outdentItem,
	toggleTaskAt,
} from "../src/editor/editing.ts";
import { copyLinesDown, deleteLines, moveLinesDown, moveLinesUp } from "../src/editor/lines.ts";
import { writing } from "../src/editor/markdown-editor.ts";

/** `|` is the cursor; two of them are a selection. The same in what a command gives. */
function press(text: string, command: StateCommand, newline = "\n"): string {
	const source = text.replaceAll("\n", newline);
	const from = source.indexOf("|");
	const last = source.lastIndexOf("|");
	const doc = source.replaceAll("|", "");
	const selection =
		last === from ? EditorSelection.cursor(from) : EditorSelection.range(from, last - 1);
	let state = EditorState.create({ doc, selection, extensions: writing });
	const taken = command({
		state,
		dispatch: (tr) => {
			state = tr.state;
		},
	});
	if (!taken) return "not taken";
	const { main } = state.selection;
	const now = state.doc.toString();
	const marked = main.empty
		? `${now.slice(0, main.head)}|${now.slice(main.head)}`
		: `${now.slice(0, main.from)}|${now.slice(main.from, main.to)}|${now.slice(main.to)}`;
	if (newline === "\r\n") expect(now.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
	return marked.replaceAll(newline, "\n");
}

type Story = readonly [name: string, before: string, after: string];

/** Each story in LF and in CRLF: the same characters, each with the file's own ending. */
function stories(command: StateCommand, all: readonly Story[]): void {
	for (const [name, before, after] of all) {
		it(name, () => {
			expect(press(before, command)).toBe(after);
			expect(press(before, command, "\r\n"), "in CRLF").toBe(after);
		});
	}
}

describe("Enter", () => {
	stories(enter, [
		["leaves a blank line between paragraphs", "one|\n", "one\n\n|\n"],
		["splits a paragraph in two", "one |two\n", "one \n\n|two\n"],
		["on a blank line adds one", "one\n\n|\n", "one\n\n\n|\n"],
		["after a heading starts a paragraph", "# One|\n", "# One\n\n|\n"],
		["starts the next bullet with the same mark", "* a|\n", "* a\n* |\n"],
		["counts on in a numbered list", "3) a|\n", "3) a\n4) |\n"],
		["leaves the numbers after it alone", "1. a|\n2. b\n", "1. a\n2. |\n2. b\n"],
		["starts an unchecked item", "- [x] a|\n", "- [x] a\n- [ ] |\n"],
		["keeps a nested item's indent", "- a\n  - b|\n", "- a\n  - b\n  - |\n"],
		["goes a level out of an empty nested item", "- a\n  - |\n", "- a\n- |\n"],
		["leaves the list from an empty item", "- a\n- |\n", "- a\n\n|\n"],
		["sets off what follows the item it left", "- a\n- |\n- b\n", "- a\n\n|\n\n- b\n"],
		["goes on with a quote", "> a|\n", "> a\n>\n> |\n"],
		["leaves a quote from its empty line", "> a\n>\n> |\n", "> a\n\n|\n"],
		["is one new line in code", "```\na|\n```\n", "```\na\n|\n```\n"],
		["keeps the indent in code", "```\n  a|\n```\n", "```\n  a\n  |\n```\n"],
		["closes a fence just opened", "```js|\n", "```js\n|\n```\n"],
		["is one new line in frontmatter", "---\na: b|\n---\n", "---\na: b\n|\n---\n"],
	]);
});

describe("Shift+Enter", () => {
	stories(lineBreak, [
		["breaks the line in a paragraph", "one|two\n", "one\\\n|two\n"],
		["keeps to an item's text", "- one|\n", "- one\\\n  |\n"],
		["keeps to a checklist item's text", "- [ ] one|\n", "- [ ] one\\\n  |\n"],
		["keeps a quote's mark", "> one|\n", "> one\\\n> |\n"],
		["writes no backslash after a heading", "# One|\n", "# One\n|\n"],
		["writes no backslash in code", "```\na|\n```\n", "```\na\n|\n```\n"],
		["writes no backslash on a blank line", "one\n\n|\n", "one\n\n\n|\n"],
	]);
});

describe("Tab", () => {
	stories(indentItem, [
		["moves an item under the one before", "- a\n- |b\n", "- a\n  - |b\n"],
		["as deep as a number is wide", "10. a\n11. |b\n", "10. a\n    1. |b\n"],
		["with what is nested in it", "- a\n- |b\n  - c\n", "- a\n  - |b\n    - c\n"],
		["in tabs where the list has tabs", "- a\n\t- b\n- |c\n", "- a\n\t- b\n\t- |c\n"],
		["the first item stays", "- |a\n- b\n", "- |a\n- b\n"],
		// Point 2: only the moved item's number is written, and 1 only where it starts a list.
		[
			"numbers the first of a new list 1, and no neighbour",
			"1. a\n2. |b\n3. c\n4. d\n",
			"1. a\n   1. |b\n3. c\n4. d\n",
		],
		[
			"keeps the number where it joins a list",
			"1. a\n   1. x\n2. |b\n3. c\n",
			"1. a\n   1. x\n   2. |b\n3. c\n",
		],
		["moves several selected items", "- a\n- |b\n- c|\n- d\n", "- a\n  - |b\n  - c|\n- d\n"],
	]);
	it("isn't taken outside a list", () => {
		expect(press("on|e\n", indentItem)).toBe("not taken");
		expect(press("on|e\n", outdentItem)).toBe("not taken");
	});
});

describe("Shift+Tab", () => {
	stories(outdentItem, [
		["moves an item a level out", "- a\n  - |b\n", "- a\n- |b\n"],
		["with what is nested in it", "- a\n  - |b\n    - c\n", "- a\n- |b\n  - c\n"],
		["a first-level item stays", "- |a\n", "- |a\n"],
		[
			"keeps its number in a list of the same kind",
			"1. a\n   1. x\n   2. |b\n2. c\n",
			"1. a\n   1. x\n2. |b\n2. c\n",
		],
		// Point 3: the next item's number stays, and a blank line keeps it a list.
		[
			"sets off the items after it, whose numbers stay",
			"- a\n  1. x\n  2. |b\n  3. c\n",
			"- a\n  1. x\n1. |b\n\n  3. c\n",
		],
		[
			"no blank line where the next item starts at 1",
			"- a\n  1. |b\n  1. c\n",
			"- a\n1. |b\n  1. c\n",
		],
	]);
});

describe("Backspace at a line's start", () => {
	stories(backspace, [
		["takes a heading's mark", "## |One\n", "|One\n"],
		["takes a list's mark", "- |a\n", "|a\n"],
		["makes an item its own paragraph", "- a\n- |b\n- c\n", "- a\n\n|b\n\n- c\n"],
		["takes a nested item a level out", "- a\n  - |b\n", "- a\n- |b\n"],
		["takes a quote's mark", "> |a\n", "|a\n"],
		["joins two paragraphs in one press", "one\n\n|two\n", "one|two\n"],
		["never joins code to its fence", "```js\n|a\n```\n", "```js\n|a\n```\n"],
	]);
	it("isn't taken inside a word", () => {
		expect(press("on|e\n", backspace)).toBe("not taken");
	});
	it("after a table goes to the table's end", () => {
		const table = "a | b\n--- | ---\n1 | 2";
		const state = EditorState.create({
			doc: `${table}\n\nafter\n`,
			selection: { anchor: table.length + 2 },
			extensions: writing,
		});
		let next = state;
		backspace({
			state,
			dispatch: (tr) => {
				next = tr.state;
			},
		});
		expect(next.doc.toString()).toBe(state.doc.toString());
		expect(next.selection.main.head).toBe(table.length);
	});
});

describe("Delete at a line's end", () => {
	stories(deleteForward, [
		["joins the next paragraph", "one|\n\ntwo\n", "one|two\n"],
		["joins the next item without its mark", "- a|\n- b\n", "- a|b\n"],
	]);
	it("doesn't take a rule or a fence into the text", () => {
		expect(press("one|\n\n---\n", deleteForward)).not.toContain("one|-");
		expect(press("one|\n\n```\na\n```\n", deleteForward)).not.toContain("one|`");
	});
});

describe("whole lines", () => {
	stories(moveLinesUp, [
		["move up", "a\n|b\nc", "|b\na\nc"],
		["move the last one up, without a newline", "a\nb|", "b|\na"],
	]);
	stories(moveLinesDown, [
		["move down", "|a\nb\nc", "b\n|a\nc"],
		["move onto the last one, without a newline", "a|\nb", "b\na|"],
		["move several", "|a\nb|\nc\n", "c\n|a\nb|\n"],
	]);
	stories(copyLinesDown, [["copy", "a|\nb", "a\na|\nb"]]);
	stories(deleteLines, [
		["delete", "a\n|b\nc", "a\n|c"],
		["delete the last one", "a\n|b", "|a"],
	]);
	it("keep their own endings in a mixed file", () => {
		expect(press("a\r\n|b\nc\n", moveLinesUp)).toBe("|b\na\r\nc\n");
	});
});

describe("a checkbox", () => {
	const toggled = (doc: string, at: number): string => {
		let state = EditorState.create({ doc, extensions: writing });
		toggleTaskAt(
			state,
			(tr) => {
				state = tr.state;
			},
			at,
		);
		return state.doc.toString();
	};
	it("is one character, in either case", () => {
		expect(toggled("- [ ] a\n- [X] b\n", 0)).toBe("- [x] a\n- [X] b\n");
		expect(toggled("- [ ] a\n- [X] b\n", 10)).toBe("- [ ] a\n- [ ] b\n");
		expect(toggled("- a\n", 0)).toBe("- a\n");
	});
});
