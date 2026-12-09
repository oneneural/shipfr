import { describe, expect, it } from "vitest";
import { openFence, readHeadings, readTaskItems } from "../src/index.ts";

// ADR 0027, append under a heading: the headings a body writes, with where they are.

/** Each heading's level, text, lines and the source its offsets cover. */
const found = (body: string): [number, string, number, number, string][] =>
	readHeadings(body).map((h) => [h.level, h.text, h.line, h.endLine, body.slice(h.start, h.end)]);

describe("readHeadings", () => {
	it("finds ATX and setext headings of every level, with their lines and source", () => {
		const body = [
			"# Title",
			"",
			"Intro",
			"",
			"Setup",
			"=====",
			"",
			"## Linux ##",
			"",
			"Under",
			"-----",
			"###### Six",
		].join("\n");
		expect(found(body)).toStrictEqual([
			[1, "Title", 1, 1, "# Title"],
			[1, "Setup", 5, 6, "Setup\n====="],
			[2, "Linux", 8, 8, "## Linux ##"],
			[2, "Under", 10, 11, "Under\n-----"],
			[6, "Six", 12, 12, "###### Six"],
		]);
	});

	it("reads inline markup as plain text, trimmed", () => {
		const body = "## Install `pnpm` *now*   \n\n### [The guide](guide.md) \\#1\n";
		expect(readHeadings(body).map((h) => h.text)).toStrictEqual([
			"Install pnpm now",
			"The guide #1",
		]);
	});

	it("skips headings in fenced and indented code, quotes, lists and HTML", () => {
		const body = [
			"```md",
			"# not",
			"```",
			"",
			"    # not",
			"",
			"> # quoted",
			"",
			"- # listed",
			"",
			"<div>",
			"# html",
			"</div>",
			"",
			"## Yes",
		].join("\n");
		expect(found(body).map(([level, text, line]) => [level, text, line])).toStrictEqual([
			[2, "Yes", 15],
		]);
	});

	it("keeps lines and offsets across CRLF, Unicode and a missing final newline", () => {
		const body = "# Café 🚀\r\n\r\nText\r\n\r\n## Ünïcode";
		expect(found(body)).toStrictEqual([
			[1, "Café 🚀", 1, 1, "# Café 🚀"],
			[2, "Ünïcode", 5, 5, "## Ünïcode"],
		]);
	});

	it("gives an empty heading as empty text, and nothing for a body without one", () => {
		expect(found("#\n\n## \n")).toStrictEqual([
			[1, "", 1, 1, "#"],
			[2, "", 3, 3, "## "],
		]);
		expect(readHeadings("")).toStrictEqual([]);
		expect(readHeadings("Just words.\n")).toStrictEqual([]);
	});
});

describe("openFence", () => {
	it("finds a top-level fence left open, by its line", () => {
		expect(openFence("Text\n\n```js\nlet a;\n")).toBe(3);
		expect(openFence("~~~~\ncode\n~~~\n")).toBe(1);
		expect(openFence("```\n")).toBe(1);
	});

	it("passes closed fences, indented code and a fence a container closes", () => {
		expect(openFence("```js\nlet a;\n```\n\n~~~\nb\n~~~~~\n")).toBeNull();
		expect(openFence("    ```\n")).toBeNull();
		expect(openFence("> ```\n> code\n\nAfter\n")).toBeNull();
		expect(openFence("- ```\n  code\n\nAfter\n")).toBeNull();
		expect(openFence("")).toBeNull();
		expect(openFence("```js\r\nlet a;\r\n```")).toBeNull();
	});
});

// ADR 0034, the Markdown import's `split: task`: the task items a body's top-level lists hold.
describe("readTaskItems", () => {
	const items = (body: string) =>
		readTaskItems(body).map((t) => [t.checked, t.text, t.nested, t.line, t.endLine]);

	it("finds top-level task items with their nested lines unindented", () => {
		const body = [
			"# TODO",
			"",
			"- [ ] Rotate the keys",
			"  Every key, then check.",
			"",
			"  ```sh",
			"    make rotate",
			"  ```",
			"  - [ ] a nested task stays in the body",
			"- [x] Renew the cert   ",
			"- plain item",
			"",
			"1. [X] Numbered",
			"",
			"Text after.",
			"",
		].join("\n");
		expect(items(body)).toStrictEqual([
			[
				false,
				"Rotate the keys",
				"Every key, then check.\n\n```sh\n  make rotate\n```\n- [ ] a nested task stays in the body",
				3,
				9,
			],
			[true, "Renew the cert", "", 10, 10],
			[true, "Numbered", "", 13, 13],
		]);
	});

	it("leaves out task items in code, quotes and nested lists, and keeps CRLF", () => {
		const body = "```\n- [ ] code\n```\n> - [ ] quoted\n\n* [ ] One\r\n  under\r\n+ [x]\r\n";
		expect(items(body)).toStrictEqual([
			[false, "One", "under", 6, 7],
			[true, "", "", 8, 8],
		]);
	});

	it("gives offsets from the start of the item's first line", () => {
		const body = "Intro\n\n  - [ ] Indented\n";
		const [item] = readTaskItems(body);
		expect(item === undefined ? "" : body.slice(item.start, item.end)).toBe("  - [ ] Indented");
	});
});
