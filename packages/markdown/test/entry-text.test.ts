import { describe, expect, it } from "vitest";
import { readEntryText } from "../src/index.ts";

// ADR 0014, text that agents send (SHIP-277.4): what core needs to check an agent's text and to read a handoff
// written in the entry's own shape.

describe("readEntryText", () => {
	it("splits the text and the level-3 fields, outside fenced code", () => {
		const read = readEntryText(
			[
				"",
				"The context is nearly full.",
				"",
				"### Done",
				"",
				"- The links table.",
				"",
				"```md",
				"### Not a field",
				"```",
				"### Next step",
				"Add the revoke button.",
				"",
			].join("\n"),
		);
		expect(read.text).toBe("The context is nearly full.");
		expect(read.fields).toStrictEqual([
			{ name: "Done", line: 4, value: "- The links table.\n\n```md\n### Not a field\n```" },
			{ name: "Next step", line: 11, value: "Add the revoke button." },
		]);
		expect(read.headings).toStrictEqual([
			{ level: 3, line: 4 },
			{ level: 3, line: 11 },
		]);
		expect(read.setext).toStrictEqual([]);
		expect(read.openFence).toBeNull();
	});

	it("finds ATX headings of every level, setext underlines and a fence left open, with their lines", () => {
		const read = readEntryText(
			[
				"# One",
				"#### Four is fine",
				"A paragraph",
				"===",
				"",
				"- a list item",
				"---",
				"",
				"Another paragraph",
				"---",
				"~~~",
				"## inside a fence",
			].join("\r\n"),
		);
		expect(read.headings).toStrictEqual([
			{ level: 1, line: 1 },
			{ level: 4, line: 2 },
		]);
		// A list item followed by --- is a thematic break, not a heading.
		expect(read.setext).toStrictEqual([4, 10]);
		expect(read.openFence).toBe(11);
	});

	it("reads text without fields, and an empty text", () => {
		expect(readEntryText("Only a summary.\n")).toMatchObject({
			text: "Only a summary.",
			fields: [],
		});
		expect(readEntryText("")).toMatchObject({ text: "", fields: [], headings: [] });
	});
});
