import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { madeUpTexts } from "../../../test/random.ts";
import { openBlock, openFence, readHeadings, readTaskItems } from "../src/index.ts";
import { headingsByTree, openBlockByTree, taskItemsByTree } from "./whole-parse.ts";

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

describe("headings and open blocks of made-up texts", () => {
	const pieces =
		"# |## |#|a|b c|*|**|_|`|[a]|[a]: u\n|![x](y)|&amp;|\\\\|<b>|<!--|-->|<div>|<?|```|~~~|````|===|---|> |- |1. |  |    |\t| "
			.split("|")
			.concat("\n", "\n", "\n", "\n\n", "\r\n", "\n===\n", "\n---\n");

	it.each([6, 12, 24])("are the ones of the library's tree, up to %i pieces", (longest) => {
		for (const text of madeUpTexts(pieces, 700, { longest, seed: longest })) {
			const open = openBlockByTree(text);
			const got = [readHeadings(text), openBlock(text), openFence(text)];
			const want = [
				headingsByTree(text),
				open?.line ?? null,
				open?.code === true ? open.line : null,
			];
			if (JSON.stringify(got) !== JSON.stringify(want))
				expect({ text, got }).toStrictEqual({ text, got: want });
		}
	});
});

it("a NUL in a heading's text is U+FFFD, with markup and without, as the library's tree has it", () => {
	const body = "## \0\n\n# a\0b\n\n# *a\0*\n\nc\0\n===\n";
	expect(readHeadings(body)).toStrictEqual(headingsByTree(body));
	expect(readHeadings(body).map(({ text }) => text)).toStrictEqual([
		"\uFFFD",
		"a\uFFFDb",
		"a\uFFFD",
		"c\uFFFD",
	]);
});

describe("task items of made-up texts", () => {
	const pieces =
		"- |- [ ] |* [x] |1. [ ] |2. |[ ]|a|a|b c|> |# |===|<div>|  |  |    |\t| |[a]: u|```\ncode\n```|\n- [ ] a|\n  - [x] b"
			.split("|")
			.concat("\n", "\n", "\n", "\n\n", "\r\n");

	it.each([6, 12, 24])("are the ones of the library's tree, up to %i pieces", (longest) => {
		for (const text of madeUpTexts(pieces, 700, { longest, seed: longest })) {
			if (openFence(text.replaceAll(/^[ \t]+/gm, "")) !== null) continue;
			const got = readTaskItems(text).map(({ line, end, endLine }) => [line, end, endLine]);
			const want = taskItemsByTree(text);
			if (JSON.stringify(got) !== JSON.stringify(want))
				expect({ text, got }).toStrictEqual({ text, got: want });
		}
	});

	it("end with their own last line when their code is never closed, where the tree takes the next marker", () => {
		const items = readTaskItems("- [ ] a\n  ```\n\n\n- [x] b\n");
		expect(items.map(({ text, nested }) => [text, nested])).toStrictEqual([
			["a", "```"],
			["b", ""],
		]);
	});
});

describe("the time to read headings, open blocks and task items", () => {
	const fill = (piece: string): string => piece.repeat(200_000 / piece.length);
	const FENCE = "```";

	it.each([
		["nested lists", `# a\n\n${fill("- ")}x\n\n${FENCE}`],
		["quotes in quotes", `# a\n\n${fill("> ")}x\n\n${FENCE}`],
		["brackets", `# a\n\n${fill("[a][")}\n\n${FENCE}`],
		["one long heading", `# ${fill("[a][")}\n\n${FENCE}`],
		["many tasks", `${fill("- [ ] a\n")}\n${FENCE}`],
		["a changelog", `${fill("## 1.2.3\n\n- one change\n- another\n\n")}\n${FENCE}`],
	])("is in proportion to the text: %s", (_, body) => {
		const plain = cpuOf(() => body.split("").length);
		const read = cpuOf(
			() => [readHeadings(body), openFence(body), openBlock(body), readTaskItems(`${body}\n[ ]`)],
			1,
		);
		expect(read).toBeLessThan(plain * 60 + 1500);
	});

	it("is in proportion to how many headings have markup", () => {
		// The library reads each one's text, so this reader is compared with itself: eight times as many, eight times as long.
		const read = (count: number) => {
			const body = Array.from({ length: count }, (_, i) => `# *${i}*`).join("\n");
			return cpuOf(() => readHeadings(body));
		};
		read(500);
		expect(read(8000)).toBeLessThan(read(1000) * 20 + 200);
	});
});
