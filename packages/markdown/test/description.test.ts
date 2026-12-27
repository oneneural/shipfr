import { describe, expect, it } from "vitest";
import { applyBodyLines, coveringBlock, readDescription } from "../src/index.ts";

const of = (body: string) => readDescription(body);

describe("readDescription (SHIP-427)", () => {
	it("is the lines before the first section the page shows apart, without the blank lines around them", () => {
		expect(of("\nWhy.\n\nMore.\n\n## Acceptance criteria\n\n- [ ] AC-1 One\n")).toStrictEqual({
			text: "Why.\n\nMore.",
			from: 1,
			to: 4,
			limit: 5,
			section: "Acceptance criteria",
		});
	});

	it.each([
		["Acceptance criteria"],
		["definition of done"],
		["Plan"],
		["Implementation Plan"],
		["Notes ##"],
		["Final Summary"],
	])("ends at ## %s", (heading) => {
		expect(of(`Why.\n\n## ${heading}\n\nx\n`)).toMatchObject({ text: "Why.", limit: 2 });
	});

	it.each([
		["plan ##", "## plan ##  "],
		["spaces around the name", "##   PLAN   "],
	])("ends at %s", (_name, heading) => {
		expect(of(`Why.\n\n${heading}\n\nx\n`)).toMatchObject({ text: "Why.", limit: 2 });
	});

	it.each([
		["a setext heading", "Plan\n----"],
		["no space after the marks", "##Plan"],
		["a tab after the marks", "##\tPlan"],
		["a heading in a quote", "> ## Plan"],
		["a heading in a list", "- ## Plan"],
		["a deeper heading", "### Plan"],
		["an indented heading", " ## Plan"],
	])("goes on past %s, which no reader takes for the section", (_name, heading) => {
		expect(of(`Why.\n\n${heading}\n\nx\n`)).toMatchObject({
			text: `Why.\n\n${heading}\n\nx`,
			section: null,
		});
	});

	it("goes on past other headings, and is the whole body when it has no such section", () => {
		const body = "# Title\n\nWhy.\n\n## Risks\n\nSome.\n";
		expect(of(body)).toMatchObject({
			text: "# Title\n\nWhy.\n\n## Risks\n\nSome.",
			from: 0,
			limit: 7,
			section: null,
		});
	});

	it("goes on past a second name of a section whose first name the body has", () => {
		expect(of("## Implementation Plan\n\nOld.\n\n## Plan\n\nNew.\n")).toMatchObject({
			text: "## Implementation Plan\n\nOld.",
			section: "Plan",
		});
	});

	it("reads a heading in a code block as code, and one never closed as running to the end", () => {
		expect(of("Why.\n\n```md\n## Plan\n```\n\n## Plan\n\nx\n")).toMatchObject({
			text: "Why.\n\n```md\n## Plan\n```",
			limit: 6,
		});
		expect(of("```\ncode\n\n## Plan\n\nx\n")).toMatchObject({
			text: "```\ncode\n\n## Plan\n\nx",
			section: null,
		});
	});

	it("reads CRLF as LF, and nothing where only blank lines are", () => {
		expect(of("\r\nOne.\r\nTwo.\r\n\r\n## Notes\r\n").text).toBe("One.\nTwo.");
		expect(of("")).toStrictEqual({ text: "", from: 0, to: 0, limit: 0, section: null });
		expect(of("\n  \n## Notes\n")).toMatchObject({ text: "", from: 0, to: 0, limit: 2 });
	});
});

describe("coveringBlock", () => {
	it("names the first line of a block that runs over a line, by the parser that draws the body", () => {
		expect(coveringBlock("Why.\n\n<!-- open\n\n## Plan\n", 4)).toBe(2);
		expect(coveringBlock("Why.\n\n<!-- shut -->\n\n## Plan\n", 4)).toBeNull();
		expect(coveringBlock("<div>\n\n## Plan\n", 2)).toBeNull();
		expect(coveringBlock("```\n## Plan\n", 1)).toBe(0);
	});
});

describe("a replace with no lines", () => {
	it("takes the lines out with their own line breaks, and every other line keeps its own", () => {
		const cut = (body: string, from: number, to: number) =>
			applyBodyLines(body, [{ kind: "replace", from, to, lines: [] }], "\n");
		expect(cut("a\r\nb\nc\r\n", 1, 2)).toStrictEqual({ ok: true, body: "a\r\nc\r\n" });
		expect(cut("a\r\nb", 1, 2)).toStrictEqual({ ok: true, body: "a\r\n" });
		expect(cut("a\n", 0, 1)).toStrictEqual({ ok: true, body: "" });
	});
});
