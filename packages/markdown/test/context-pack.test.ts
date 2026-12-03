import { describe, expect, it } from "vitest";
import { capText, contextText, entrySource, fenceFor } from "../src/index.ts";

// ADR 0015's text rules for the context pack, pure: how a file's text is held, fenced and capped. The packs built
// from them are checked byte for byte against the ADR's examples in core (`packages/core/test/context.test.ts`).

describe("contextText", () => {
	it("writes line endings as LF and trims blank lines at the start and end only", () => {
		expect(contextText("\r\n  \n# Title\r\n\r\nText\rmore\n\n  \n")).toBe("# Title\n\nText\nmore");
		expect(contextText("  indented\n")).toBe("  indented");
		expect(contextText("\n\n")).toBe("");
	});
});

describe("fenceFor", () => {
	it("is three backticks, or one more than the longest run that starts a line", () => {
		expect(fenceFor("plain text")).toBe("```");
		expect(fenceFor("inline ```code``` is fine")).toBe("```");
		expect(fenceFor("```js\nx\n```")).toBe("````");
		expect(fenceFor("   `````\nx")).toBe("``````");
		// Four spaces make an indented code line, which can't close a fence; one more backtick is still safe.
		expect(fenceFor("    ````")).toBe("```");
		expect(fenceFor("~~~~\nx\n~~~~")).toBe("```");
	});
});

describe("capText", () => {
	it("keeps the longest run of whole lines within the bytes", () => {
		expect(capText("short", 1000)).toStrictEqual({ text: "short", cut: false });
		expect(capText("aaaa\nbbbb\ncccc", 9)).toStrictEqual({ text: "aaaa\nbbbb", cut: true });
		expect(capText("aaaa\nbbbb\ncccc", 8)).toStrictEqual({ text: "aaaa", cut: true });
		expect(capText("ééé\nx", 6)).toStrictEqual({ text: "ééé", cut: true });
		expect(capText("toolong", 3)).toStrictEqual({ text: "", cut: true });
	});
});

describe("entrySource", () => {
	const body = [
		"## Progress 1",
		"",
		"- At: 2026-12-03T12:40:00Z",
		"",
		"## Handoff 1",
		"",
		"- At: 2026-12-03T13:05:00Z",
		"",
		"```",
		"## not a heading",
		"```",
		"",
		"### Next step",
		"",
		"Carry on.",
		"",
		"",
		"## Ended",
		"",
	].join("\n");

	it("is one entry as written, from its heading to the next level-2 heading outside fences", () => {
		expect(entrySource(body, 5)).toBe(
			[
				"## Handoff 1",
				"",
				"- At: 2026-12-03T13:05:00Z",
				"",
				"```",
				"## not a heading",
				"```",
				"",
				"### Next step",
				"",
				"Carry on.",
			].join("\n"),
		);
		expect(entrySource(body, 18)).toBe("## Ended");
	});
});
