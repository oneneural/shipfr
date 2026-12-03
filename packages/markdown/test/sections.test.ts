import { describe, expect, it } from "vitest";
import {
	applyBodyLines,
	planSection,
	readSections,
	type SectionWrite,
	sectionTextProblem,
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
		expect(written(body, write)).toBe("## Goal\n\ng\n\n## plan  ##\n\nnew\n\n## Notes\n\nn\n");
	});

	it("replaces up to the end of the body", () => {
		const write: SectionWrite = {
			mode: "set",
			names: ["Plan"],
			heading: "Plan",
			lines: ["a", "b"],
		};
		expect(written("## Plan\nold\n\n", write)).toBe("## Plan\n\na\nb\n");
		expect(written("## Plan\nold", write)).toBe("## Plan\n\na\nb");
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
			"## Plan\r\n\r\na\r\n\r\n## Notes\r\n",
		);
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
