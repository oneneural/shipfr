import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { draw, type Reveal } from "../src/editor/live-view.ts";
import { type Lookups, lookups, NO_LOOKUPS } from "../src/editor/lookups.ts";
import { writing } from "../src/editor/markdown-editor.ts";

function stateOf(text: string, look: Partial<Lookups> = {}): EditorState {
	const at = text.indexOf("|");
	const end = text.lastIndexOf("|");
	return EditorState.create({
		doc: text.replaceAll("|", ""),
		selection: at < 0 ? { anchor: 0 } : EditorSelection.range(at, end === at ? at : end - 1),
		extensions: [writing, lookups.of({ ...NO_LOOKUPS, ...look })],
	});
}

/** The text a person sees: the file's, without what is hidden. */
function shown(text: string, reveal: Reveal = "touched"): string {
	const state = stateOf(text);
	const { hidden } = draw(state, { from: 0, to: state.doc.length }, reveal);
	let visible = "";
	let from = 0;
	for (const span of [...hidden].sort((a, b) => a.from - b.from || a.to - b.to)) {
		visible += state.sliceDoc(from, Math.max(from, span.from));
		from = Math.max(from, span.to);
	}
	return visible + state.sliceDoc(from);
}

/** Each line's attributes and classes, by its number. */
function lines(text: string): Map<number, Record<string, string>> {
	const state = stateOf(text);
	const found = new Map<number, Record<string, string>>();
	for (const each of draw(state, { from: 0, to: state.doc.length }, "none").decorations) {
		const { spec } = each.value;
		if (each.from !== each.to || spec.attributes === undefined) continue;
		found.set(state.doc.lineAt(each.from).number, { ...spec.attributes, class: spec.class });
	}
	return found;
}

describe("what is hidden", () => {
	it.each([
		["a heading's mark", "# One\n", "One\n"],
		["bold, italic, strike and code", "**a** *b* ~~c~~ `d`\n", "a b c d\n"],
		["a link's address", "[text](https://example.com)\n", "text\n"],
		["a wiki link's brackets", "[[plan]] and [[plan#Goal]]\n", "plan and plan#Goal\n"],
		["a list's marks", "- a\n  - b\n1. c\n", "a\nb\nc\n"],
		["a checkbox", "- [ ] a\n- [x] b\n", "a\nb\n"],
		["a quote's marks", "> a\n> > b\n", "a\nb\n"],
		["a code block's fences", "```ts\na\n```\n", "\na\n\n"],
		["a rule", "a\n\n---\n", "a\n\n\n"],
		["the backslash of an escape", "a \\* b\n", "a * b\n"],
	])("%s", (_name, text, visible) => {
		expect(shown(text, "none")).toBe(visible);
	});

	it.each([
		["a reference to nothing", "see [1] and [a][b]\n"],
		["an unclosed mark", "a **b\n"],
		["a bare address in angle brackets that is no link", "a < b > c\n"],
		["raw HTML", "<details>\n**a**\n</details>\n"],
		["frontmatter", "---\ntitle: '**a**'\n---\n"],
	])("%s stays as it is in the file", (_name, text) => {
		expect(shown(text, "none")).toBe(text);
	});

	it("a table's cells hide their marks, and an escaped pipe its backslash", () => {
		const state = EditorState.create({
			doc: "| a | b |\n|---|---|\n| **x** | `y \\| z` |\n",
			extensions: writing,
		});
		const { hidden } = draw(state, { from: 0, to: state.doc.length }, "none");
		expect(hidden.map(({ from, to }) => state.sliceDoc(from, to)).sort()).toEqual(
			["**", "**", "\\", "`", "`"].sort(),
		);
	});
});

describe("the mark at the cursor", () => {
	it("shows only the one the cursor touches", () => {
		expect(shown("**a|** and **b**\n")).toBe("**a** and b\n");
		expect(shown("**a**| and *b*\n")).toBe("**a** and b\n");
		expect(shown("**a** a|nd *b*\n")).toBe("a and b\n");
	});
	it("shows none while the editor doesn't have the focus", () => {
		expect(shown("**a|** b\n", "none")).toBe("a b\n");
	});
	it("doesn't show a list's or a heading's mark, but one still being typed", () => {
		expect(shown("# One|\n")).toBe("One\n");
		expect(shown("#|\n")).toBe("#\n");
		expect(shown("-|\n")).toBe("-\n");
	});
	it("shows the marks of the match a person finds, at a line's start too", () => {
		expect(shown("|# One|\n", "found")).toBe("# One\n");
	});
});

describe("what a screen reader is told", () => {
	it("headings, with their level", () => {
		const found = lines("# One\n\n### Two\n");
		expect(found.get(1)).toMatchObject({ role: "heading", "aria-level": "1" });
		expect(found.get(3)).toMatchObject({ role: "heading", "aria-level": "3" });
	});
	it("list items, with their level, in one list", () => {
		const text = "- a\n  - b\n- c\n";
		expect(lines(text).get(2)).toMatchObject({ role: "listitem", "aria-level": "2" });
		const state = stateOf(text);
		const { wrappers } = draw(state, { from: 0, to: state.doc.length }, "none");
		expect(wrappers).toHaveLength(1);
		expect(wrappers[0]?.value).toMatchObject({ attributes: { role: "list" } });
	});
	it("a checkbox by its text, without marks", () => {
		const state = stateOf("- [x] a **bold** [link](x)\n");
		const labels = draw(state, { from: 0, to: state.doc.length }, "none").decorations.flatMap(
			({ value }) => (value.spec.widget?.label === undefined ? [] : [value.spec.widget.label]),
		);
		expect(labels).toEqual(["a bold link"]);
	});
});

describe("what the page looks up", () => {
	it("asks for no ID in code or in a link's address", () => {
		const asked: string[] = [];
		const state = stateOf("ATL-1 `ATL-2`\n", {
			references: (text) => {
				asked.push(text);
				return [
					{ from: 0, to: 5, title: "One", status: "Done" },
					{ from: 7, to: 12, title: "Two", status: null },
				];
			},
		});
		const titles = draw(state, { from: 0, to: state.doc.length }, "none").decorations.flatMap(
			({ value }) => value.spec.attributes?.title ?? [],
		);
		expect(asked).toHaveLength(1);
		expect(titles).toEqual(["One"]);
	});
});

describe("a long document", () => {
	it("costs the lines asked for, not the document", () => {
		const long = "- [ ] **item** with `code`\n".repeat(5_000);
		const state = stateOf(long);
		const from = Math.floor(long.length / 2);
		const drawn = draw(state, { from, to: from + 1_000 }, "none");
		expect(drawn.decorations.length).toBeLessThan(500);
	});
});
