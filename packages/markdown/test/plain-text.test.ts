import { describe, expect, it } from "vitest";
import { plainText } from "../src/index.ts";

// SHIP-311.1: what search indexes and shows of a body is its text, never its Markdown syntax (SHIP-267).

/** The text's lines, as the index holds them. */
const lines = (markdown: string): string[] => plainText(markdown).text.split("\n");

describe("plainText", () => {
	it.each([
		["an ATX heading", "# Recovery\n\nHow to recover.\n", ["Recovery", "How to recover."]],
		["a setext heading", "Recovery\n===\n\nText.\n", ["Recovery", "Text."]],
		[
			"emphasis, strong and strikethrough",
			"Some *soft*, __hard__ and ~~gone~~ words.\n",
			["Some soft, hard and gone words."],
		],
		[
			"a link's text, not its target",
			"See [the guide](https://example.com/guide) and <https://example.com>.\n",
			["See the guide and https://example.com."],
		],
		[
			"a reference link and its definition",
			"See [the guide][g].\n\n[g]: https://example.com/guide\n",
			["See the guide."],
		],
		["an image's alt text", "![A diagram](diagram.png) below.\n", ["A diagram below."]],
		["inline code", "Run `shipfr search` now.\n", ["Run shipfr search now."]],
		[
			"a fenced block's code without its fence or language",
			"Before.\n\n```sh\nshipfr index rebuild\n```\n\nAfter.\n",
			["Before.", "shipfr index rebuild", "After."],
		],
		["list markers and task boxes", "- one\n- [x] two\n1. three\n", ["one", "two", "three"]],
		["a block quote", "> Quoted *words*.\n", ["Quoted words."]],
		[
			"a table's cells, a row per line",
			"| Name | Owner |\n| --- | :-: |\n| Atlas | Dana |\n",
			["Name\tOwner", "Atlas\tDana"],
		],
		[
			"HTML tags",
			"<details><summary>More</summary>\n\nHidden <b>text</b>.\n\n</details>\n",
			["More", "Hidden text."],
		],
		["a thematic break", "One.\n\n---\n\nTwo.\n", ["One.", "Two."]],
		["escapes and entities", "A \\*star\\* &amp; more.\n", ["A *star* & more."]],
		["a hard break", "One  \nTwo\\\nThree\n", ["One", "Two", "Three"]],
		[
			"an HTML comment",
			"Keep <!-- hidden --> this.\n<!-- one\ntwo -->\nAfter.\n",
			["Keep this.", "After."],
		],
		["footnotes", "A claim.[^1]\n\n[^1]: The source.\n", ["A claim.", "The source."]],
		["closing heading hashes", "## Restore ##\n", ["Restore"]],
		["a setext level two heading", "Restore\n---\n\nText.\n", ["Restore", "Text."]],
		["a single-column table", "| Step |\n| --- |\n| one |\n", ["Step", "one"]],
		["a quoted list", "> - one\n> - two\n", ["one", "two"]],
		["a fence inside a quote", "> ```\n> code\n> ```\n", ["code"]],
	])("drops the syntax of %s", (_name, markdown, expected) => {
		expect(lines(markdown)).toEqual(expected);
	});

	it("keeps an entity named after a built-in as written", () => {
		// Only the entity table's own names: `&constructor;` is no entity, never a function's source.
		expect(
			lines("Hello &constructor;, &toString;, &valueOf; and &HasOwnProperty; &amp; more.\n"),
		).toEqual(["Hello &constructor;, &toString;, &valueOf; and &HasOwnProperty; & more."]);
		// An entity name is letters, so `&__proto__;` is never looked up: written so a page shows it, it stays as
		// written; bare, `__proto__` is strong emphasis, as CommonMark and the web app read it.
		expect(lines("`&__proto__;` and &\\_\\_proto\\_\\_;\n")).toEqual([
			"&__proto__; and &__proto__;",
		]);
		expect(lines("Hello &__proto__;\n")).toEqual(["Hello &proto;"]);
	});

	it("is empty for an empty body", () => {
		expect(plainText("")).toEqual({ text: "", headings: [] });
		expect(plainText("\n\n")).toEqual({ text: "", headings: [] });
	});

	it("names each heading's place, depth and text in the plain text", () => {
		const plain = plainText(
			"# Recovery\n\nIntro.\n\n## Restoring a `backup`\n\nSteps.\n\n### Last *step*\n",
		);
		expect(plain.text).toBe("Recovery\nIntro.\nRestoring a backup\nSteps.\nLast step");
		expect(plain.headings).toEqual([
			{ at: 0, end: 8, depth: 1, text: "Recovery" },
			{ at: 16, end: 34, depth: 2, text: "Restoring a backup" },
			{ at: 42, end: 51, depth: 3, text: "Last step" },
		]);
		for (const heading of plain.headings) {
			expect(plain.text.slice(heading.at, heading.end)).toBe(heading.text);
		}
	});

	it("keeps a heading inside a list item or quote, and skips an empty one", () => {
		const plain = plainText("> ## Quoted heading\n\n#\n\nText.\n");
		expect(plain.text).toBe("Quoted heading\nText.");
		expect(plain.headings).toEqual([{ at: 0, end: 14, depth: 2, text: "Quoted heading" }]);
	});

	it("collapses white space inside a line, and keeps words that only look like syntax", () => {
		expect(lines("A   line\nwrapped\tthere.\n")).toEqual(["A line", "wrapped there."]);
		expect(lines("snake_case_name and 2 * 3 and a_b\n")).toEqual([
			"snake_case_name and 2 * 3 and a_b",
		]);
		expect(lines("Use `**not bold**` here.\n")).toEqual(["Use **not bold** here."]);
	});

	it("counts in UTF-16 code units, as JavaScript strings do", () => {
		const plain = plainText("Café 🚀 notes.\n\n## Crème brûlée\n");
		expect(plain.headings[0]).toMatchObject({ text: "Crème brûlée" });
		const heading = plain.headings[0];
		expect(heading === undefined ? "" : plain.text.slice(heading.at, heading.end)).toBe(
			"Crème brûlée",
		);
	});
});
