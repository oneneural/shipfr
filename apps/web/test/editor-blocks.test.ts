import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { codeBlock, insertBlock, leaveCode, setBlock, setQuote } from "../src/editor/blocks.ts";
import { toggleTaskTree } from "../src/editor/editing.ts";
import { writing } from "../src/editor/markdown-editor.ts";
import { marked, press, run, stateOf, stories, type } from "./editor-press.ts";

describe("headings", () => {
	stories(setBlock("h2"), [
		["marks the line", "on|e\n", "## on|e\n"],
		["changes a level", "# on|e\n", "## on|e\n"],
		["takes the mark back", "## on|e\n", "on|e\n"],
		[
			"and its closing marks, set apart from the text around",
			"a\n## on|e ##\nb\n",
			"a\n\non|e\n\nb\n",
		],
		["starts one on an empty line", "a\n\n|\n", "a\n\n## |\n"],
		["is each selected line of a paragraph", "a\n|b\nc|\nd\n", "a\n## |b\n## c|\nd\n"],
		["takes the backslash of a line break with it", "a\\\nb|\n", "a\n## b|\n"],
		["takes a line out of a list", "- a\n- b|\n- c\n", "- a\n## b|\n- c\n"],
		["keeps to a quote", "> a|\n", "> ## a|\n"],
		["changes an underlined heading's line", "On|e\n===\n", "On|e\n---\n"],
	]);
	stories(setBlock("h3"), [
		["an underlined heading of level 3 loses its line", "On|e\n===\n", "### On|e\n"],
	]);
	stories(setBlock("h1"), [
		["makes text and other headings one kind", "|a\n\n## b|\n", "# |a\n\n# b|\n"],
	]);
});

describe("lists", () => {
	stories(setBlock("bullet"), [
		["marks each selected paragraph", "|a\n\nb|\n", "- |a\n\n- b|\n"],
		["indents a paragraph's other lines", "a|\n2. b\n", "- a|\n  2. b\n"],
		["takes the marks back, each item its own paragraph", "|- a\n- b|\n", "|a\n\nb|\n"],
		["takes the bullet of the list it joins", "* a\n\nb|\n", "* a\n\n* b|\n"],
		["from a checklist", "- [x] a|\n", "- a|\n"],
		["starts one on an empty line, set apart", "a\n|\nb\n", "a\n\n- |\n\nb\n"],
		["a heading, set apart from the text under it", "# a|\nb\n", "- a|\n\nb\n"],
	]);
	stories(setBlock("number"), [
		["counts", "|a\n\nb|\n", "1. |a\n\n2. b|\n"],
		["goes on from the list above", "3) a\n\nb|\n", "3) a\n\n4) b|\n"],
		["from bullets", "- a|\n- b\n", "1. a|\n- b\n"],
		[
			"moves what is nested along with a wider mark",
			"- a|\n  - b\n\n  c\n",
			"1. a|\n   - b\n\n   c\n",
		],
		["in a quote", "> - a|\n", "> 1. a|\n"],
	]);
	stories(setBlock("task"), [
		["adds a box to a bullet", "* a|\n", "* [ ] a|\n"],
		["takes the boxes back", "- [ ] a|\n", "a|\n"],
		["leaves checked items as they are", "|- [x] a\n- b|\n", "|- [x] a\n- [ ] b|\n"],
		["starts one", "|\n", "- [ ] |\n"],
	]);
});

describe("quotes", () => {
	stories(setQuote(), [
		["takes in the whole paragraph", "a|\nb\n\nc\n", "> a|\n> b\n\nc\n"],
		["is one quote for several blocks", "|a\n\n- b|\n", "> |a\n>\n> - b|\n"],
		["may hold code", "|a\n\n```\nb\n```|\n", "> |a\n>\n> ```\n> b\n> ```|\n"],
		["takes in a heading and its mark", "# a|\n", "> # a|\n"],
		["takes in indented code", "    a|\n", ">     a|\n"],
		["takes in an item with what is nested in it", "- a|\n  - b\n- c\n", "> - a|\n>   - b\n- c\n"],
		["takes one paragraph out", "> a\n>\n> b|\n", "> a\n>\nb|\n"],
		["takes one level away", "> > a|\n", "> a|\n"],
		["starts one", "|\n", "> |\n"],
	]);
});

describe("new blocks", () => {
	stories(insertBlock("code"), [
		["code on an empty line", "a\n\n|\n", "a\n\n```\n|\n```\n"],
		["after the paragraph the cursor is in", "a|\nb\n\nc\n", "a\nb\n\n```\n|\n```\n\nc\n"],
		["in an item", "- a|\n- b\n", "- a\n  ```\n  |\n  ```\n- b\n"],
		["in an empty item", "- |\n", "- ```\n  |\n  ```\n"],
		["in a quote", "> a|\n", "> a\n>\n> ```\n> |\n> ```\n"],
	]);
	stories(insertBlock("diagram"), [["a diagram", "|\n", "```mermaid\n|\n```\n"]]);
	stories(insertBlock("rule"), [
		["a divider, and a line to go on writing", "a|\n\nb\n", "a\n\n---\n\n|\n\nb\n"],
		["right under text, set apart", "a\n|\nb\n", "a\n\n---\n\n|\n\nb\n"],
	]);
	it("a table", () => {
		const cells = "|  |  |  |";
		const next = type(stateOf("a\n\n¦\n".replace("¦", "|")), "|--");
		expect(next.doc.toString()).toBe(`a\n\n${cells}\n| --- | --- | --- |\n${cells}\n${cells}\n`);
		expect(next.selection.main.head).toBe(5);
	});
	it("a heading never cuts a phrase or a link in two", () => {
		for (const text of ["a **b\nc|** d\n", "[a\nb|](https://a.b)\n"])
			expect(press(text, setBlock("h2")), text).toBe("not taken");
	});
	it("leaves an empty item that holds something after a blank line", () => {
		expect(press("- [ ] |\n\n  ---\n", setBlock("bullet"))).toBe("not taken");
		expect(press("- [ ] |\n\n  ---\n", setBlock("h1"))).toBe("not taken");
		expect(press("- |\n  - a\n", setBlock("task"))).toBe("- [ ] |\n  - a\n");
	});
	it("keeps the blank line it adds in a quote that is in a list item", () => {
		expect(press("- a\n\t> - b\n\t> \t- c|\n", setBlock("text"))).toMatch(
			/^- a\n\t> - b\n\t>\n\t> \t *c\|\n$/,
		);
	});
	it("starts no item after indented code, where an empty one is text", () => {
		expect(press("    a\n\n|\nb\n", setBlock("number"))).toBe("not taken");
	});
	it("keeps a new item apart from an underlined heading or a table under it", () => {
		expect(press("|\nb\n===\n", setBlock("number"))).toBe("1. |\n\nb\n===\n");
		const state = EditorState.create({ doc: "\n| a |\n| - |\n", extensions: writing });
		expect(run(state, setBlock("task"))?.doc.toString()).toBe("- [ ] \n\n| a |\n| - |\n");
	});
	it("does nothing to a line that Markdown ends early, at a lone CR", () => {
		expect(press("a|\rb\n", setQuote())).toBe("not taken");
		expect(press("a|\rb\n", codeBlock)).toBe("not taken");
		expect(press("- *`a\rb`*|\n", setBlock("h2"))).toBe("not taken");
		expect(press("a|\rb\n", setBlock("h1"))).toBe("not taken");
		expect(press("a|\nb\n", setBlock("h1"), "\r\n")).toBe("# a|\nb\n");
	});
	it("does nothing in code, a table or frontmatter", () => {
		for (const text of ["```\n|\n```\n", "---\na: |\n---\n", "    co|de\n"])
			for (const command of [
				insertBlock("table"),
				setBlock("h1"),
				setBlock("bullet"),
				setBlock("task"),
			])
				expect(press(text, command), text).toBe("not taken");
	});
});

describe("the code block key", () => {
	stories(codeBlock, [
		["fences the paragraph", "a|\nb\n\nc\n", "```\na|\nb\n```\n\nc\n"],
		[
			"takes along what is nested in a selected item",
			"- a\n- |b\n  - c|\n  - d\n",
			"- a\n```\n- |b\n  - c|\n  - d\n```\n",
		],
		["fences the selected blocks as they are", "|# a\n\n- b|\n", "```\n|# a\n\n- b|\n```\n"],
		["an item's text stays in the item", "- a|\n- b\n", "- ```\n  a|\n  ```\n- b\n"],
		["starts one on an empty line", "|\n", "```\n|\n```\n"],
	]);
	it("leaves what a link or a footnote elsewhere points to", () => {
		expect(press("a[^1]\n\n[^1]: no|te\n", codeBlock)).toBe("not taken");
		expect(press("[a]\n\n|b\n\n[a]: https://a.b|\n", codeBlock)).toBe("not taken");
	});
	stories(leaveCode, [
		["Mod+Enter goes on to what follows", "```\na|\n```\n\n## b\n", "```\na\n```\n\n## |b\n"],
		["or to a new paragraph", "```\na|\n```", "```\na\n```\n\n|"],
		["using the last line there is", "```\na|\n```\n", "```\na\n```\n\n|"],
	]);
});

describe("checklists", () => {
	stories(toggleTaskTree, [
		[
			"checks an item and those under it",
			"- [ ] a|\n  - [x] b\n  - [ ] c\n- [ ] d\n",
			"- [x] a|\n  - [x] b\n  - [x] c\n- [ ] d\n",
		],
		["unchecks them", "- [x] a|\n  - [ ] b\n    - [x] c\n", "- [ ] a|\n  - [ ] b\n    - [ ] c\n"],
	]);
	it("starts one from [] and a space", () => {
		expect(marked(type(stateOf("|\n"), "[] a"))).toBe("- [ ] a|\n");
		expect(marked(type(stateOf("- |\n"), "[] a"))).toBe("- [ ] a|\n");
		expect(marked(type(stateOf("> |\n"), "[ ] a"))).toBe("> - [ ] a|\n");
		expect(marked(type(stateOf("- |\n"), "[ ] a"))).toBe("- [ ] a|\n");
		expect(marked(type(stateOf("x|\n"), "[] a"))).toBe("x[] a|\n");
		expect(marked(type(stateOf("```\n|\n```\n"), "[] a"))).toBe("```\n[] a|\n```\n");
	});
});
