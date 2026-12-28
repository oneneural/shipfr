import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "vitest";
import { nestingOf } from "../src/index.ts";

// SHIP-711: how deep a body nests, asked before something draws it with the Markdown library, which calls itself for
// each level. The count needs no tree, so the deepest body costs no more than a flat one.

type Nodes = ReturnType<typeof fromMarkdown> | ReturnType<typeof fromMarkdown>["children"][number];

const LEVELS = new Set<string>([
	"blockquote",
	"listItem",
	"emphasis",
	"strong",
	"link",
	"linkReference",
]);

/** The levels of the library's tree. An image's text and brackets that are no link's are not in it. */
function levelsOf(body: string): number {
	let deepest = 0;
	const open: [Nodes, number][] = [[fromMarkdown(body), 0]];
	for (let next = open.pop(); next !== undefined; next = open.pop()) {
		const [node, above] = next;
		const levels = above + (LEVELS.has(node.type) ? 1 : 0);
		deepest = Math.max(deepest, levels);
		if ("children" in node) for (const child of node.children) open.push([child, levels]);
	}
	return deepest;
}

/** Numbers from a seed (mulberry32), the same on every run. */
function randomFrom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

describe("nestingOf", () => {
	it.each([
		["plain words", "One line.\n\nAnother.\n", 0],
		["a quote in a quote", "> > a\n", 2],
		["a quote that holds nothing", "> > >\n", 3],
		["a list by its indentation", "- a\n  - b\n    - c\n", 3],
		["emphasis in a list", "- a *b **c***\n", 3],
		["marks that close nothing", "a *b *c *d\n", 0],
		["pairs side by side", "*a* *b* *c*\n", 1],
		["brackets that are no link", "[[[a]]]\n", 3],
		["emphasis in a link", "[*a*](b.md)\n", 2],
		["images in images", "![a ![b ![c](d)](d)](d)\n", 3],
		["marks in code and escaped", "`*a *b c* d*` \\*a\\*\n", 0],
		["marks in a fence", "```\n> > *a*\n```\n", 0],
	])("counts %s", (_, body, levels) => {
		expect(nestingOf(body)).toBe(levels);
	});

	it.each<[string, (n: number) => string, number?]>([
		["quotes", (n: number) => `${">".repeat(n)} a`],
		["lists", (n: number) => `${"- ".repeat(n)}a`],
		["emphasis", (n: number) => `${"*a ".repeat(n)}${"b* ".repeat(n)}`],
		["emphasis of two marks", (n: number) => `${"*a _a ".repeat(n / 2)}${"b_ b* ".repeat(n / 2)}`],
		["a run of stars", (n: number) => `${"*".repeat(2 * n)}a${"*".repeat(2 * n)}`],
		["emphasis across brackets", (n: number) => `${"*a [".repeat(n)}${"b* ]".repeat(n)}`, 79_999],
		["images", (n: number) => `${"![".repeat(n)}a${"](b)".repeat(n)}`],
		["strikethrough", (n: number) => `${"~a ".repeat(n)}${"b~ ".repeat(n)}`],
		["brackets", (n: number) => `${"[".repeat(n)}a${"]".repeat(n)}`],
	])("counts very many levels of %s", (_, body, levels = 40_000) => {
		expect(nestingOf(body(40_000))).toBe(levels);
	});

	it("is never far below the library's tree on made-up texts", () => {
		const pieces = ["*", "**", "_", "[", "](b)", "]", "a", " ", "> ", "- ", "\n", "`", "\\", "!a"];
		const random = randomFrom(711);
		for (let i = 0; i < 1000; i += 1) {
			let body = "";
			for (let j = 0; j < 60; j += 1) body += pieces[Math.floor(random() * pieces.length)];
			const [ours, theirs] = [nestingOf(body), levelsOf(body)];
			if (ours < theirs - 3) {
				expect.fail(`text ${i}: ${ours} levels, ${theirs} in the tree of ${JSON.stringify(body)}`);
			}
		}
	});
});
