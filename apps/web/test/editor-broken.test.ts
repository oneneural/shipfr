import { EditorState, type Extension } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { hardCases } from "../../../test/markdown-samples.ts";
import { writing } from "../src/editor/markdown-editor.ts";
import { keepLineEndings } from "../src/editor/source.ts";
import { check, told } from "./editor-bytes.ts";

/** The property test must be able to fail: these editors are broken on purpose, and it has to say so. */

const failuresOf = (extensions: readonly Extension[]): string[] =>
	hardCases()
		.filter(({ text }) => text.length < 5_000)
		.flatMap((file) => check(file, extensions, 40).failures)
		.map(told);

/** An editor that also changes the document in a second place on each edit. */
const meddling = (find: RegExp, insert: string): Extension =>
	EditorState.transactionFilter.of((tr) => {
		if (!tr.docChanged || tr.isUserEvent("undo") || tr.isUserEvent("redo")) return tr;
		const at = find.exec(tr.newDoc.toString());
		if (at === null) return tr;
		return [
			tr,
			{ changes: { from: at.index, to: at.index + at[0].length, insert }, sequential: true },
		];
	});

describe("the property test fails when the editor is broken", () => {
	it("passes as it is", () => {
		expect(failuresOf(writing)).toEqual([]);
	});

	it("without the rule that keeps CRLF", () => {
		const failures = failuresOf(writing.filter((each) => each !== keepLineEndings));
		expect(failures.join("\n")).toMatch(/CRLF.*: (?:type|Backspace|Delete)/);
	});

	it("when it writes list marks in its own style", () => {
		expect(failuresOf([...writing, meddling(/^\*(?= )/m, "-")]).length).toBeGreaterThan(10);
	});

	it("when it trims the spaces at a line's end", () => {
		expect(failuresOf([...writing, meddling(/[ \t]+$/m, "")]).length).toBeGreaterThan(10);
	});
});
