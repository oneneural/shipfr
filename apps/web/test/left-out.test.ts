import { describe, expect, it } from "vitest";
import { issueParts } from "../src/issue-sections.ts";
import { leftOutOf } from "../src/left-out.ts";

// What a plan holds and the page doesn't draw, which a person sees before they approve it (ADR 0026).

/** The lines of a plan the page leaves out, as `why: text`. */
function leftOut(plan: string, before = "Text.\n", after = ""): string[] {
	const parts = issueParts(`${before}\n## Plan\n\n${plan}\n${after}`);
	return leftOutOf(parts, parts.parts.get("plan")).map(({ why, text }) => `${why}: ${text}`);
}

describe("leftOutOf", () => {
	it("says nothing of a plan the page draws whole", () => {
		for (const plan of [
			"1. Add `a` table.\n2. *Fill* it, **then** ~~drop~~ keep it.\n\n   More of it.\n",
			"- [ ] One\n- [x] Two\n  * Three\n  + Four\n",
			"# One #\n\nTwo\n===\n\n### Three ###\n\n---\n\n***\n",
			"See [the guide](docs/guide.md), <https://example.com/a>, https://example.com/b, www.example.com and a@example.com.\n",
			"[[Guide]] and [[docs/guide#Setup|the setup]] and ATL-12.\n",
			"> [!NOTE]\n> Read this.\n\n> [!WARNING] not one\n",
			"| a | b |\n| :- | -: |\n| 1 | 2 |\n| 3 |\n",
			"```ts\nconst a = 1;\n```\n\n~~~objective-c\nx\n~~~\n\n```\nplain\n\n\n    indented\n",
			"<!-- a comment is text on the page -->\n\n<b>bold</b> and <span hidden>this</span>\n",
			"<details open>\n<summary>Steps</summary>\n\nOne.\n\n</details>\n",
			"Text[^1] and more[^note].\n\n[^1]: One[^b].\n[^note]: Two\n    and three.\n[^b]: Four.\n",
			"![remote](https://example.com/a.png)\n",
			"&copy; and \\* and a  \nbreak\\\nhere\r\nand CRLF\r\n",
			"שלום C++\u200f 2, نمی\u200cخواهم, क्\u200dष, \u{1f468}\u200d\u{1f469}\u200d\u{1f467}\n",
			"",
		]) {
			expect(leftOut(plan), plan).toStrictEqual([]);
		}
	});

	it.each([
		["a link definition", "One.\n\n[//]: # (Drop it)\n", ["undrawn: [//]: # (Drop it)"]],
		["one without a word", "[//]: # (\u{1f5d1})\n", ["undrawn: [//]: # (\u{1f5d1})"]],
		[
			"one that a link uses",
			"[a][b]\n\n[b]: https://example.com\n",
			["undrawn: [b]: https://example.com"],
		],
		[
			"one over lines",
			"[a]:\n/b\n'c\nd'\n",
			["undrawn: [a]:", "undrawn: /b", "undrawn: 'c", "undrawn: d'"],
		],
		["one in a quote", "> One\n>\n> [a]: b\n", ["undrawn: > [a]: b"]],
		["a footnote nobody names", "One.\n\n[^1]: Drop it\n", ["undrawn: [^1]: Drop it"]],
		["the second of a name", "A[^1]\n\n[^1]: One\n\n[^1]: Two\n", ["undrawn: [^1]: Two"]],
		[
			"a footnote's name that says something",
			"A[^drop-it-all]\n\n[^drop-it-all]: One\n",
			["undrawn: A[^drop-it-all]"],
		],
		[
			"a link's title",
			'[a](https://example.com "Drop it")\n',
			['undrawn: [a](https://example.com "Drop it")'],
		],
		["a drawn picture's text", "![Drop it](a.png)\n", ["undrawn: ![Drop it](a.png)"]],
		[
			"a remote picture's title",
			'![a](https://example.com/a.png "b")\n',
			['undrawn: ![a](https://example.com/a.png "b")'],
		],
		["words after a code's language", "```sh drop it\nls\n```\n", ["undrawn: ```sh drop it"]],
		[
			"a language that says something",
			"```drop-it-all-now\nls\n```\n",
			["undrawn: ```drop-it-all-now"],
		],
		["a cell beyond the header", "| a |\n| - |\n| b | Drop it |\n", ["undrawn: | b | Drop it |"]],
		[
			"a folded part",
			"<details><summary>More</summary>\n\nOne.\n\n</details>\n",
			["folded: <details><summary>More</summary>"],
		],
		["a diagram", "```mermaid\ngraph TD\n%% Drop it\n```\n", ["diagram: ```mermaid"]],
		["what draws nothing", "One\u200b.\n", ["unseen: One\\u200b."]],
		["what draws nothing in code", "`a\u{e0041}`\n", ["unseen: `a\\udb40\\udc41`"]],
		["what draws nothing, by its name", "One&#8203;.\n", ["unseen: One&#8203;."]],
		["a direction override", "a \u202eb\n", ["unseen: a \\u202eb"]],
	])("lists %s", (_name, plan, lines) => {
		expect(leftOut(plan)).toStrictEqual(lines);
	});

	it("lists the lines a block begun before the plan takes with it", () => {
		expect(leftOut("Drop it.\n\n</details>\n", "<details>\n\nOne.\n")).toStrictEqual([
			"undrawn: Drop it.",
			"undrawn: </details>",
		]);
	});

	it("reads only the plan, and says which of the body's lines each is", () => {
		const parts = issueParts(
			"[a]: b\n\n## Plan\n\nOne[^1].\n\n[c]: d\n\n## Notes\n\n[e]: f\n\n[^1]: Two\n",
		);
		expect(leftOutOf(parts, parts.parts.get("plan"))).toStrictEqual([
			{ line: 6, text: "[c]: d", why: "undrawn" },
		]);
		expect(leftOutOf(parts, undefined)).toStrictEqual([]);
		expect(leftOutOf(null, undefined)).toStrictEqual([]);
	});
});
