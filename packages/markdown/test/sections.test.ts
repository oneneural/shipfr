import { describe, expect, it } from "vitest";
import {
	applyBodyLines,
	openFenceIn,
	planSection,
	readSections,
	type SectionWrite,
	sectionTextProblem,
	startsWithBlock,
} from "../src/index.ts";

const notes = (mode: "append" | "set", lines: readonly string[]): SectionWrite => ({
	mode,
	names: ["Notes", "Implementation Notes"],
	heading: "Notes",
	lines,
});

/** The body after the write, applied as the writer applies line edits. */
function written(body: string, write: SectionWrite, newline: "\n" | "\r\n" = "\n"): string {
	const planned = planSection(body, write);
	const applied = applyBodyLines(body, planned.edits, newline);
	if (!applied.ok) throw new Error(applied.message);
	return applied.body;
}

describe("readSections", () => {
	it("finds level-2 sections, ending at the next level-1 or level-2 heading outside fenced code", () => {
		const body = [
			"Intro",
			"## Goal ##",
			"Text",
			"```",
			"## Not a heading",
			"```",
			"### Kept inside",
			"# Top",
			"## Notes",
			"x",
		].join("\n");
		expect(readSections(body)).toEqual([
			{ title: "Goal", heading: 1, end: 7 },
			{ title: "Notes", heading: 8, end: 10 },
		]);
	});

	it("does not start a section at an indented heading, but ends one there", () => {
		expect(readSections("## A\nx\n ## B\ny\n")).toEqual([{ title: "A", heading: 0, end: 2 }]);
	});
});

describe("planSection: append", () => {
	it("adds the entry after the section's last text, keeping the blank line before the next heading", () => {
		const body = "## Notes\n\nfirst\n\n## Summary\n\ndone\n";
		expect(written(body, notes("append", ["second"]))).toBe(
			"## Notes\n\nfirst\n\nsecond\n\n## Summary\n\ndone\n",
		);
	});

	it("adds a blank line before a heading that follows the text directly", () => {
		const body = "## Notes\nfirst\n## Summary\n";
		expect(written(body, notes("append", ["second"]))).toBe(
			"## Notes\nfirst\n\nsecond\n\n## Summary\n",
		);
	});

	it("appends at the end of the body, keeping trailing blank lines after the entry", () => {
		expect(written("## Notes\n\nfirst\n\n\n", notes("append", ["second"]))).toBe(
			"## Notes\n\nfirst\n\nsecond\n\n\n",
		);
	});

	it("keeps a body that ends without a line break ending without one", () => {
		expect(written("## Notes\n\nfirst", notes("append", ["second", "", "more"]))).toBe(
			"## Notes\n\nfirst\n\nsecond\n\nmore",
		);
	});

	it("writes the file's CRLF line breaks", () => {
		expect(written("## Notes\r\n\r\nfirst\r\n", notes("append", ["second"]), "\r\n")).toBe(
			"## Notes\r\n\r\nfirst\r\n\r\nsecond\r\n",
		);
	});

	it("puts the entry right under a heading with no text", () => {
		expect(written("## Notes\n## Summary\n", notes("append", ["first"]))).toBe(
			"## Notes\n\nfirst\n\n## Summary\n",
		);
	});

	it("uses the first section of a repeated heading, and the first name that matches", () => {
		const body = "## Implementation Notes\n\na\n\n## Notes\n\nb\n\n## Notes\n\nc\n";
		expect(written(body, notes("append", ["d"]))).toBe(
			"## Implementation Notes\n\na\n\n## Notes\n\nb\n\nd\n\n## Notes\n\nc\n",
		);
	});

	it("matches a heading in any case and with closing hashes", () => {
		expect(written("## NOTES ##\nfirst\n", notes("append", ["second"]))).toBe(
			"## NOTES ##\nfirst\n\nsecond\n",
		);
	});

	it("ignores a heading inside fenced code", () => {
		const body = "Intro\n```\n## Notes\n```\n";
		expect(written(body, notes("append", ["first"]))).toBe(
			"Intro\n```\n## Notes\n```\n\n## Notes\n\nfirst\n",
		);
	});
});

describe("planSection: a missing section", () => {
	it("is added after the body's last text, keeping trailing blank lines", () => {
		expect(written("Intro\n\n\n", notes("append", ["first"]))).toBe(
			"Intro\n\n## Notes\n\nfirst\n\n\n",
		);
	});

	it("is the first line of an empty body", () => {
		expect(written("", notes("set", ["text"]))).toBe("## Notes\n\ntext\n");
	});

	it("goes after a last line without a line break", () => {
		expect(written("Intro", notes("append", ["first"]))).toBe("Intro\n\n## Notes\n\nfirst");
	});
});

describe("planSection: set", () => {
	it("replaces only the section's lines, keeping its heading's bytes", () => {
		const body = "## Goal\n\ng\n\n## plan  ##\nold\n\n### Inner\nmore\n## Notes\n\nn\n";
		const write: SectionWrite = { mode: "set", names: ["Plan"], heading: "Plan", lines: ["new"] };
		expect(written(body, write)).toBe("## Goal\n\ng\n\n## plan  ##\nnew\n## Notes\n\nn\n");
	});

	it("replaces up to the end of the body", () => {
		const write: SectionWrite = {
			mode: "set",
			names: ["Plan"],
			heading: "Plan",
			lines: ["a", "b"],
		};
		expect(written("## Plan\nold\n\n", write)).toBe("## Plan\na\nb\n\n");
		expect(written("## Plan\nold", write)).toBe("## Plan\na\nb");
		expect(written("## Plan", write)).toBe("## Plan\n\na\nb");
		expect(written("## Plan\n", write)).toBe("## Plan\n\na\nb\n");
	});

	it("fills an empty section before a heading", () => {
		const write: SectionWrite = { mode: "set", names: ["Plan"], heading: "Plan", lines: ["a"] };
		expect(written("## Plan\n## Notes\n", write)).toBe("## Plan\n\na\n\n## Notes\n");
	});

	it("keeps CRLF line breaks", () => {
		const write: SectionWrite = { mode: "set", names: ["Plan"], heading: "Plan", lines: ["a"] };
		expect(written("## Plan\r\nold\r\n## Notes\r\n", write, "\r\n")).toBe(
			"## Plan\r\na\r\n## Notes\r\n",
		);
	});

	// SHIP-429: what a set doesn't change stays, line endings and blank lines with it.
	it("writes only the lines that differ", () => {
		const body = "## Plan\r\n\r\n\r\none\r\ntwo\nthree\r\n  \n\n## Notes\n\nn\n";
		const set = (lines: readonly string[]): string =>
			written(body, { mode: "set", names: ["Plan"], heading: "Plan", lines });
		expect(set(["one", "two", "three"])).toBe(body);
		expect(set(["one", "2", "three"])).toBe(body.replace("two\n", "2\n"));
		expect(set(["one", "three"])).toBe(body.replace("two\n", ""));
		expect(set(["", "one", "two", "three", " "])).toBe(body);
		expect(planSection(body, { ...notes("set", ["n"]) }).edits).toEqual([]);
	});

	it("adds and takes out lines without touching their neighbours", () => {
		const body = "## Plan\r\n\r\na\r\nb\nc\r\n\r\n## Notes\r\n";
		const { edits } = planSection(body, {
			mode: "set",
			names: ["Plan"],
			heading: "Plan",
			lines: ["a", "b", "new", "c"],
		});
		expect(edits).toEqual([{ kind: "insert", before: 4, lines: ["new"] }]);
	});
});

describe("sectionTextProblem", () => {
	it("finds a level-1 or level-2 heading outside fenced code", () => {
		expect(sectionTextProblem(["a", "## B"])).toEqual({ reason: "heading_in_text", line: 2 });
		expect(sectionTextProblem(["# A"])).toEqual({ reason: "heading_in_text", line: 1 });
		expect(sectionTextProblem(["### A", "```", "## B", "```"])).toBeNull();
	});

	it("finds a fence left open", () => {
		expect(sectionTextProblem(["a", "~~~", "b"])).toEqual({ reason: "unclosed_fence", line: 2 });
	});
});

// SHIP-541: words put before a block's first line on that line take the block away.
describe("startsWithBlock", () => {
	const blocks: readonly [string, string][] = [
		["a backtick fence", "```bash\npnpm test\n```"],
		["a tilde fence", "~~~\nx\n~~~"],
		["an indented fence", "   ```\nx\n   ```"],
		["a heading", "### Steps"],
		["a bullet list", "- one\n- two"],
		["a one-item list", "* one"],
		["a task list", "- [ ] one"],
		["a numbered list", "1. one\n2. two"],
		["a numbered list with )", "3) one"],
		["a quote", "> said"],
		["a thematic break", "---\nafter"],
		["code indented by spaces", "    code"],
		["code indented by a tab", "\tcode"],
		["an HTML block", "<details>\n<summary>Log</summary>"],
		["an HTML comment", "<!-- note -->"],
		["a link definition", "[docs]: https://example.com"],
		["a footnote definition", "[^1]: More than one word."],
		["a table", "| a | b |\n| --- | :-: |\n| 1 | 2 |"],
		["a table without outer pipes", "a | b\n--- | ---\n1 | 2"],
		["a table with an escaped pipe", "| a \\| b |\n| --- |"],
		["a one-column table", "| a |\n| - |"],
	];
	for (const [what, text] of blocks) {
		it(`is true for ${what}`, () => expect(startsWithBlock(text.split("\n"))).toBe(true));
	}

	const plain: readonly [string, string][] = [
		["a sentence", "Built it."],
		["a sentence before a fence", "Ran:\n```\nx\n```"],
		["a sentence over a line of dashes", "Built it.\n---\nMore."],
		["code in a line", "```npm test``` passes"],
		["bold text", "**Result:** green"],
		["a number that starts no list", "2026 was fine. 3.5 too"],
		["a hashtag or an issue number", "#541 is fixed"],
		["an address in angle brackets", "<https://example.com> has it"],
		["an inline tag", "<b>Done</b> today"],
		["a pipe without a table", "a | b\nc | d"],
		["a delimiter row of another width", "a | b\n---|---|---"],
		["a wiki link", "[[sign-in]] says so"],
		["up to three spaces", "   Built it."],
	];
	for (const [what, text] of plain) {
		it(`is false for ${what}`, () => expect(startsWithBlock(text.split("\n"))).toBe(false));
	}
});

describe("openFenceIn", () => {
	it("gives the line of the fence that is never closed, by the rule that bounds sections", () => {
		expect(openFenceIn("## A\n\n```\nx\n```\n\n~~~sh\ny\n```\n")).toEqual({ line: 7, mark: "~~~" });
		expect(openFenceIn("a\r\n````\r\n```\r\n")).toEqual({ line: 2, mark: "````" });
	});

	it("is null when every fence closes, or there is none", () => {
		expect(openFenceIn("## A\n\n```\nx\n```\n")).toBeNull();
		expect(openFenceIn("")).toBeNull();
	});
});
