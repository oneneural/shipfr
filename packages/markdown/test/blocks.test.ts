import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as textOf } from "mdast-util-to-string";
import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { madeUpTexts } from "../../../test/random.ts";
import { definitionsAt, visitText } from "../src/blocks.ts";
import { parseDocument, startsWithBlock } from "../src/index.ts";

// The scanner sees the blocks the Markdown library sees, and the title is the one its tree of the whole body gives.

const encoder = new TextEncoder();

interface Block {
	readonly type: string;
	readonly depth?: number;
	readonly identifier?: string;
	readonly children?: readonly Block[];
}

/** Each heading and paragraph with how deep it is, then every defined label, as the library has them. */
function byLibrary(body: string): string {
	const blocks: string[] = [];
	const labels: string[] = [];
	const walk = (parent: Block, depth: number): void => {
		for (const node of parent.children ?? []) {
			if (node.type === "heading") blocks.push(`h${node.depth} ${depth}`);
			else if (node.type === "paragraph") blocks.push(`p ${depth}`);
			else if (node.type === "definition") labels.push(node.identifier?.toUpperCase() ?? "");
			else if (node.type === "list") walk(node, depth);
			else walk(node, depth + 1);
		}
	};
	walk(fromMarkdown(body) as Block, 0);
	return [...blocks, ...labels].join("; ");
}

function byScanner(body: string): string {
	const blocks: string[] = [];
	const labels: string[] = [];
	visitText(body, ({ kind, level, depth, text }) => {
		const marked = kind === "heading" && /^#+(?:[ \t]|$)/.test(text());
		const found = marked ? { definitions: [], end: 0 } : definitionsAt(text());
		for (const { label } of found.definitions) {
			labels.push(
				label
					.replace(/[\t\n ]+/g, " ")
					.trim()
					.toLowerCase()
					.toUpperCase(),
			);
		}
		if (kind === "heading") blocks.push(`h${level} ${depth}`);
		else if (found.end < text().length) blocks.push(`p ${depth}`);
		return false;
	});
	return [...blocks, ...labels].join("; ");
}

function titleByLibrary(body: string): string {
	for (const node of fromMarkdown(body).children) {
		if (node.type !== "heading" || node.depth !== 1) continue;
		const text = textOf(node).replace(/\s+/g, " ").trim();
		if (text !== "") return text;
	}
	return "file";
}

function title(body: string): string {
	const read = parseDocument(encoder.encode(body), "file.md");
	return read.ok ? read.title : "";
}

function firstDifference(
	texts: Iterable<string>,
	ours: (text: string) => string,
	library: (text: string) => string,
): unknown {
	for (const text of texts) {
		const [got, want] = [ours(text), library(text)];
		if (got !== want) return { text, got, want };
	}
	return null;
}

/** What the made-up texts are put together from, by what they try. */
const PIECES: Readonly<Record<string, readonly string[]>> = {
	"lists and quotes": [
		..."- |* |+ |1. |2. |1) |10. |-|1.|a| |  |    |\t|# h|> |>|---|- - -|==".split("|"),
		..."\n|\n|\n|\n\n".split("|"),
	],
	"headings, fences and code": [
		..."# |#|## b|a|b c|===|---|--|-|=|***|* * *|```|~~~|````|`| |    |\t|> |- |_ _ _".split("|"),
		..."\n|\n|\n|\n\n".split("|"),
	],
	HTML: [
		..."<|>|/|div|a|pre|script| |=|\"|'|<!--|-->|-|<?|?>|<!A|<![CDATA[|]|]]>|> |- |</|b:c|`".split(
			"|",
		),
		..."\n|\n|\n|\n\n".split("|"),
	],
	definitions: [
		..."[a]: |[a]|:| |b|\"|'|(|)|<|>|\\|===|---|> |- |[|]|[\\]x]: |\t|# ".split("|"),
		..."\n|\n|\n|\n\n".split("|"),
	],
	"whole lines": [
		..."# Title|text||- item|  more|    code|```js|```|> quote|1. one|2. two|===|---|<div>|</div>|<b>".split(
			"|",
		),
		..."[l]: x|<!-- c|-->|\tx|   - y| # z|  |>|* * *".split("|"),
	].map((line) => `${line}\n`),
	"a heading's text": [
		..."# |[a]|[ B ]: y\n|[a]: x\n|[a][b]|![a]|(u)|*|**|_|`|c|\\|&amp;|<b>|<!-- x -->|===|\t|#|![](x)|&#32;|ß".split(
			"|",
		),
		..."\n|\n===\n|\n| |2. |    |\r\n".split("|"),
	],
};

describe("the blocks of made-up texts", () => {
	it.each(Object.entries(PIECES))("are the library's: %s", (_, pieces) => {
		for (const longest of [6, 14]) {
			const texts = [...madeUpTexts(pieces, 1500, { longest, seed: longest })];
			expect(firstDifference(texts, byScanner, byLibrary)).toBeNull();
			expect(firstDifference(texts, title, titleByLibrary)).toBeNull();
		}
	});
});

it("the blocks and the title of the repo's own documents are the library's", () => {
	const docs = fileURLToPath(new URL("../../../docs/", import.meta.url));
	const bodies = readdirSync(docs, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
		.map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
		// Their frontmatter would be read as such, not as text; the library is slow for the long ones.
		.filter((text) => !/^\uFEFF?---/.test(text) && text.length < 20_000);
	expect(bodies.length).toBeGreaterThan(30);
	expect(firstDifference(bodies, byScanner, byLibrary)).toBeNull();
	expect(firstDifference(bodies, title, titleByLibrary)).toBeNull();
});

it("a first line starts a block where the library has one", () => {
	const pieces = "# |- |1. |a| |    |\t|```|`|<b>|<div|>|[a]: |b|---|***|<!--|\\|'".split("|");
	const lines = [...madeUpTexts(pieces, 4000, { longest: 7 })];
	const byTree = (line: string): string => {
		const first = fromMarkdown(line).children[0];
		return String(first !== undefined && first.type !== "paragraph");
	};
	expect(firstDifference(lines, (line) => String(startsWithBlock([line])), byTree)).toBeNull();
});

describe("a heading's text read without the tree", () => {
	it("is the text of a very long one, and of one after many without any", () => {
		expect(title(`# ${"word [link](to) ".repeat(500)}`)).toBe("word link ".repeat(500).trim());
		expect(title(`${"# ![](x)\n".repeat(200)}\n# The *end*\n`)).toBe("The end");
	});
});

describe("the time to find a title", () => {
	const size = 200_000;
	const fill = (piece: string): string => piece.repeat(size / piece.length);

	it.each([
		["a long list item before it", `# \n${fill("- ")}x`],
		["quotes in quotes", `=\n${fill("> ")}x`],
		["lists and quotes in turn", `=\n${fill("- > ")}x`],
		["many blank lines in a deep list", `=\n${"- ".repeat(size / 4)}a${"\n".repeat(size / 2)}`],
		["many short items", `=\n${fill("- a\n")}`],
		["a long paragraph", `=\n${fill("a\n")}`],
		["many brackets", `=\n${fill("[a][")}`],
		["a long heading", `# ${fill("[a][")}`],
		["many headings without text", fill("# ![](x)\n")],
		["definitions and headings that name them", `${fill("[a]: b\n")}\n${"# ![][a]\n".repeat(100)}`],
		["unclosed tags", `=\n${fill('<a b="')}`],
		["a changelog", `=\n${fill("## 1.2.3\n\n- one change\n- another, with [a link](to)\n\n")}`],
	])("is in proportion to the text: %s", (_, body) => {
		// The library takes 0.7 s for unclosed tags and seconds to minutes for the rest; this, 0.3 s at most when cold.
		const bytes = encoder.encode(body);
		const plain = cpuOf(() => new TextDecoder().decode(bytes).split("").length);
		expect(cpuOf(() => parseDocument(bytes, "file.md"))).toBeLessThan(plain * 30 + 400);
	});
});
