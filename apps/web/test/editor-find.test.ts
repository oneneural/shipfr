import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { findAll } from "../src/editor/find.ts";
import { writing } from "../src/editor/markdown-editor.ts";

function found(doc: string, query: string): string[] {
	const state = EditorState.create({ doc, extensions: writing });
	return findAll(state, query).map(({ from, to }) => state.sliceDoc(from, to));
}

describe("find", () => {
	it("finds text anywhere in the document, in any case", () => {
		expect(found(`${"line\n".repeat(20_000)}The End\n`, "the end")).toEqual(["The End"]);
	});
	it("finds the marks, which are hidden", () => {
		expect(found("a **b** c\n", "**b")).toEqual(["**b"]);
		expect(found("[a](https://example.com/x)\n", "example.com")).toEqual(["example.com"]);
		expect(found("# One\n", "# o")).toEqual(["# O"]);
	});
	it("finds the text as it is shown, with hidden marks inside it", () => {
		expect(found("a **bold** word\n", "bold word")).toEqual(["bold** word"]);
		expect(found("see [the plan](x.md) now\n", "plan now")).toEqual(["plan](x.md) now"]);
	});
	it("counts each place once, in order", () => {
		expect(found("one **one** one\n", "one")).toEqual(["one", "one", "one"]);
	});
	it("keeps its places after letters whose small form is longer", () => {
		expect(found("İİ word\n", "word")).toEqual(["word"]);
	});
	it("finds nothing for nothing", () => {
		expect(found("one\n", "")).toEqual([]);
	});
});
