import { undo } from "@codemirror/commands";
import { EditorState, type StateCommand } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { inlineOn, linkHere, setLink, toggleInline } from "../src/editor/inline.ts";
import { writing } from "../src/editor/markdown-editor.ts";
import { marked, press, run, stateOf, stories, type } from "./editor-press.ts";

const bold = toggleInline("bold");
const italic = toggleInline("italic");
const strike = toggleInline("strike");
const code = toggleInline("code");

describe("bold", () => {
	stories(bold, [
		["marks the selected words", "a |b c| d\n", "a **|b c|** d\n"],
		["leaves the spaces around them out", "a| b |c\n", "a **|b|** c\n"],
		["takes the marks away again", "a **|b c|** d\n", "a |b c| d\n"],
		["with the marks selected too", "a |**b c**| d\n", "a |b c| d\n"],
		["only from the part selected", "**one |two| three**\n", "**one** |two| **three**\n"],
		["from the start of a phrase", "**|one| two**\n", "|one| **two**\n"],
		["from the end of a phrase", "**one |two|**\n", "**one** |two|\n"],
		["keeps a phrase's own marks", "__one |two|__\n", "__one__ |two|\n"],
		["covers a partly bold selection", "|a **b** c|\n", "**|a b c|**\n"],
		["joins the bold text beside it", "|foo|**bar** x\n", "**|foo|bar** x\n"],
		["grows a phrase it overlaps", "a **b |c** d| e\n", "a **b |c d|** e\n"],
		[
			"marks each block by itself",
			"o|ne\n\ntwo\n\nth|ree\n",
			"o**|ne**\n\n**two**\n\n**th|**ree\n",
		],
		[
			"keeps list, quote and heading marks out",
			"|# A\n\n- b\n- [ ] c\n\n> d|\n",
			"# **|A**\n\n- **b**\n- [ ] **c**\n\n> **d|**\n",
		],
		["goes over a line break in a paragraph", "|a\nb|\n", "**|a\nb|**\n"],
		["leaves a hard break outside", "|a\\\n|b\n", "**|a|**\\\nb\n"],
		["goes around the italic text it covers", "x |*b*| y\n", "x **|*b*|** y\n"],
		["never crosses other marks", "|a *b| c* d\n", "**|a** ***b|** c* d\n"],
		["goes around a link", "[|text|](https://a.b)\n", "**[|text|](https://a.b)**\n"],
		["takes all of a code span", "a `b |c` d| e\n", "a **|`b c` d|** e\n"],
		[
			"leaves code among the blocks alone",
			"|a\n\n```\nb\n```\n\nc|\n",
			"**|a**\n\n```\nb\n```\n\n**c|**\n",
		],
		["the word the cursor is in", "one tw|o three\n", "one **tw|o** three\n"],
		["and that word back", "one **tw|o** three\n", "one tw|o three\n"],
		["goes out of bold text at its end", "**one|** two\n", "**one**| two\n"],
		["and back in", "**one**| two\n", "**one|** two\n"],
		["puts a space after the marks it leaves", "**one |**\n", "**one** |\n"],
	]);

	it("does nothing where Markdown can't say it", () => {
		for (const text of [
			"```\n|a|\n```\n",
			"---\n|a: b|\n---\n",
			"    |code|\n",
			"<div>\n|a|\n</div>\n",
			"a|   |b\n",
			// A closing mark after a bracket and before a letter closes nothing.
			"a|(b)|c\n",
		])
			expect(press(text, bold), text).toBe("not taken");
	});
});

describe("italic, strikethrough and code", () => {
	stories(italic, [
		["italic", "a |b| c\n", "a *|b|* c\n"],
		["inside bold text", "**a |b| c**\n", "**a *|b|* c**\n"],
		["keeps its own marks", "_a |b|_\n", "_a_ |b|\n"],
	]);
	stories(strike, [["strikethrough", "a |b| c\n", "a ~~|b|~~ c\n"]]);
	stories(code, [
		["code", "a |b| c\n", "a `|b|` c\n"],
		["goes inside other marks", "|a **b** c|\n", "`|a` **`b`** `c|`\n"],
		["one for each line about a line break", "|a\\\nb|\n", "`|a`\\\n`b|`\n"],
		["holds a backtick", "a |b`c| d\n", "a ``|b`c|`` d\n"],
		["holds an address", "a |https://a.b/c| d\n", "a `|https://a.b/c|` d\n"],
	]);
	it("code leaves an escaped character alone, since it would show its backslash", () => {
		expect(press("|a \\* b|\n", code)).toBe("not taken");
	});
});

describe("with nothing selected", () => {
	const from = (text: string, ...commands: StateCommand[]) =>
		commands.reduce((state, command) => run(state, command) ?? state, stateOf(text));

	it("writes nothing until something is typed", () => {
		const state = from("a | b\n", bold);
		expect(marked(state)).toBe("a | b\n");
		expect(inlineOn(state, "bold")).toBe(true);
		expect(marked(type(state, "xy z"))).toBe("a **xy z|** b\n");
	});
	it("a second press, or a move, leaves nothing behind", () => {
		expect(marked(type(from("a |\n", bold, bold), "x"))).toBe("a x|\n");
		const moved = from("a |\n", bold).update({ selection: { anchor: 0 } }).state;
		expect(marked(type(moved, "x"))).toBe("x|a \n");
	});
	it("puts several kinds around the same words, code innermost", () => {
		expect(marked(type(from("|\n", code, bold, italic), "x"))).toBe("***`x|`***\n");
	});
	it("starts after a space typed first, and ends with the same key", () => {
		const state = run(type(from("a|\n", bold), " b"), bold);
		expect(marked(type(state ?? stateOf("|"), " c"))).toBe("a **b** c|\n");
	});
	it("one undo takes the words and their marks", () => {
		let state = type(from("a |\n", bold), "xy");
		undo({
			state,
			dispatch: (tr) => {
				state = tr.state;
			},
		});
		expect(marked(state)).toBe("a |\n");
	});
	it("does nothing in code", () => {
		expect(press("```\n|\n```\n", bold)).toBe("not taken");
		expect(press("`a | b`\n", bold)).toBe("not taken");
	});
});

describe("links", () => {
	stories(setLink("https://a.b"), [
		["makes the selected words a link", "a |b c| d\n", "a [|b c|](https://a.b) d\n"],
		["goes around marks it covers", "|**b**|\n", "[|**b**|](https://a.b)\n"],
		["changes an address and nothing else", '[a|b](<x y> "T")\n', '[a|b](https://a.b "T")\n'],
	]);
	stories(setLink(""), [
		["an empty address takes the link away", 'a [b|c](https://a.b "T") d\n', "a b|c d\n"],
	]);
	it("writes an address with a space or a bracket so that it holds", () => {
		expect(press("|a|\n", setLink("my file (1).md"))).toBe("[|a|](<my file (1).md>)\n");
		expect(linkHere(stateOf("[a|](<my file (1).md>)\n"))).toEqual({
			address: "my file (1).md",
			exists: true,
		});
	});
	it("does nothing over two blocks, half of a marked phrase, another link or code", () => {
		for (const text of [
			"|a\n\nb|\n",
			"|a *b| c*\n",
			"|a [b](https://c.d) e|\n",
			"```\n|a|\n```\n",
			"a|b\n",
		])
			expect(press(text, setLink("https://a.b")), text).toBe("not taken");
	});
});

describe("what the reading view reads otherwise", () => {
	stories(code, [
		[
			"code goes around a footnote's reference",
			"refer|ence[^1] and| on\n",
			"refer`|ence`[^1] `and|` on\n",
		],
		["and does nothing to one alone", "a |[^1]| b\n", "not taken"],
	]);
	stories(bold, [["bold takes one whole", "a|b[^1]| c\n", "a**|b[^1]|** c\n"]]);

	stories(strike, [["no strikethrough beside a stray mark", "a ~~|x| b\n", "not taken"]]);
	stories(bold, [
		[
			"a selection of only marks changes nothing beside it",
			"a **b|**\n\n**c|** d\n",
			"a **b**\n\n|c| d\n",
		],
	]);
	it("does nothing to a line with a lone CR in it", () => {
		expect(press("a |b| c\rd\n", bold)).toBe("not taken");
	});

	it("formats text right above a table, and each of its cells", () => {
		const formatted = (text: string): string | undefined =>
			run(
				EditorState.create({
					doc: text,
					selection: { anchor: 0, head: text.length },
					extensions: writing,
				}),
				bold,
			)?.doc.toString();
		const table = "| x | y |\n| - | - |\n| 1 | 2 |\n";
		const bolded = table.replace(/[a-z\d]/g, "**$&**");
		expect(formatted(`a b\n${table}`)).toBe(`**a b**\n${bolded}`);
		expect(formatted(`a b\nc\n${table}`)).toBe(`**a b\nc**\n${bolded}`);
		expect(formatted(table)).toBe(bolded);
	});
});
