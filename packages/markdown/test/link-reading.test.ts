import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { madeUpTexts } from "../../../test/random.ts";
import { readLinks, readWikiLinks } from "../src/index.ts";
import { linksByTree, wikiLinksByTree } from "./whole-parse.ts";

// Links are read in one pass over a body, and are the ones the Markdown library's tree of the whole body has: the same,
// in the same order, at the same places.

/** The first text whose links differ from the tree's, with both; null when none does. */
function firstDifference(texts: Iterable<string>): unknown {
	for (const text of texts) {
		const mayLink = /\]\(|\]:/.test(text);
		const all = mayLink ? linksByTree(text) : [];
		const readers = [
			[readLinks(text, { images: true }), all],
			[readLinks(text), all.filter((link) => link.kind !== "image")],
			[readWikiLinks(text), text.includes("[[") ? wikiLinksByTree(text) : []],
		];
		for (const [got, want] of readers) {
			if (JSON.stringify(got) !== JSON.stringify(want)) return { text, got, want };
		}
	}
	return null;
}

const split = (pieces: string): string[] => pieces.split("¦");
const LINES = split("\n¦\n¦\r\n¦\n\n");

/** What the made-up texts are put together from, by what they try. */
const PIECES: Readonly<Record<string, readonly string[]>> = {
	brackets: split("[¦[¦]¦]¦![¦(¦)¦](x)¦](y z)¦[a]¦[b]¦[a]: u\n¦[b]: <v>\n¦[]¦a¦b¦ ¦\\¦\n¦\n\n"),
	"references and definitions": [
		...split(
			"[a]¦[A ]¦[a\nb]¦[a b]: /u 't'¦[a]: u¦\n[b]: v\n¦[a][b]¦[a][]¦[b][c]¦![a]¦![b][a]¦[a](u)",
		),
		...split("[¦]¦: ¦\"¦'¦(¦)¦=== ¦---¦# ¦> ¦- "),
		...LINES,
	],
	"what hides brackets": [
		...split(
			"[¦](u)¦]¦`¦``¦\\¦<¦>¦<b>¦<b c=\"¦<b c='¦\"¦'¦=¦/¦</b¦<!--¦-->¦-¦<?¦?>¦<!A¦<![CDATA[¦]]>",
		),
		...split("<http://x>¦<a@b.c>¦<ab:¦@¦.¦ ¦a¦!¦[a]: u\n¦\n"),
	],
	"addresses and titles": [
		...split(
			"[a](¦[b](¦![c](¦)¦)¦<¦>¦(¦\"¦'¦ ¦ ¦\\¦&amp;¦&copy¦;¦&#35;¦&#x41;¦&#0;¦&nope;¦%20¦#s¦?q¦\t¦u¦é",
		),
		...split("[d]: ¦\n[e]: ¦\n¦\n¦\r\n"),
	],
	"wiki links": [
		...split(
			'[[¦[[¦]]¦]]¦[¦]¦[[a]]¦[[b#c|d]]¦[[ ]]¦#¦|¦\\¦a¦ ¦`¦!¦](u)¦[a]¦[a]: u\n¦\n\n¦\n¦<b>¦<b c="¦"',
		),
	],
	containers: [
		...split(
			"> ¦>¦- ¦* ¦1. ¦2) ¦  ¦    ¦\t¦# ¦```¦~~~¦<div>¦<!--¦-->¦***¦===¦---¦a¦[a](u)¦[b](\n¦v)¦[a]¦[[w]]",
		),
		...split("[a]: ¦[a]:\n¦u¦[x\n¦y](z)¦[l\n¦`¦ "),
		...LINES,
	],
	"whole lines": split(
		"# [a](t)|text [b](u)||- item [[i]]|  more [c](v)|    code [n](o)|```js|```|> quote [d](w)|> - [e](x|1. ![f](y)|" +
			"===|<div>|</div>|<b>|[l]: x|[m]: <y> 'z'|<!-- c|-->|\t[g](h)|   - [l] and [m][l]| [o [l] p](q)|  > [r](\n  > s)",
	).map((line) => line.replaceAll("|", "\n").concat("\n")),
};
const pieces = {
	...PIECES,
	"whole lines": (PIECES["whole lines"] ?? []).join("").split(/(?<=\n)/),
};

describe("the links of made-up texts", () => {
	it.each(Object.entries(pieces))("are the tree's: %s", (_, parts) => {
		for (const longest of [6, 12, 24]) {
			const texts = madeUpTexts(parts, 400, { longest, seed: longest });
			expect(firstDifference(texts), `seed ${longest}`).toBeNull();
		}
	});
});

describe("the links of texts that are easily read wrong", () => {
	it.each([
		["a definition after its use, in another block", "[a [b] c](x)\n\n> - [b]: y"],
		["a reference in a link's text, without a definition", "[a [b] c](x)"],
		["a wiki link in a reference's text", "[a [[b]] c][d] [[e]]\n\n[d]: y"],
		["a wiki link that is a link's text, read without the wiki syntax", "[[a]](b.md) [[a](b.md)]"],
		[
			"labels named as properties every object has",
			"[constructor] [a [__proto__] b](x)\n\n[__PROTO__]: y",
		],
		["labels in other letters and blanks", "[x [\u1e9e  a\n b] y](z)\n\n[SS A B]: y"],
		["a label before one that no definition has", "[a][b] [c](d)\n\n[a]: y"],
		["a link that ends on a later line of a quote", "> - [a\n>   b](\r\n>   c\n'd')"],
		["a lazy line after a tab", ">\t[a\nb](c) [d]: e"],
		["a comment closed by the dashes that open it", "<!--> [a](b) -->"],
		["a code span after an escaped backtick", "\\`` [a](b) ` [c](d)"],
	])("are the tree's: %s", (_, text) => {
		expect(firstDifference([text])).toBeNull();
	});

	it("are at their places after a byte order mark, where the tree is one off", () => {
		const [link] = readLinks("\uFEFF[a](b)");
		expect([link?.start, link?.end]).toStrictEqual([1, 7]);
	});
});

it("the links of the repo's documents and of every fixture are the tree's", () => {
	const root = fileURLToPath(new URL("../../../", import.meta.url));
	const folders = ["docs", "packages/markdown", "packages/core", "packages/store", "apps/site/src"];
	const bodies = folders
		.flatMap((folder) => readdirSync(join(root, folder), { recursive: true, withFileTypes: true }))
		.filter((entry) => entry.isFile() && /\.mdx?$/.test(entry.name))
		.map((entry) => join(entry.parentPath, entry.name))
		.filter((path) => !path.includes("node_modules"))
		.map((path) => readFileSync(path, "utf8").replace(/^\uFEFF/, ""))
		// The library is slow for the long ones.
		.filter((text) => text.length < 20_000);
	expect(bodies.length).toBeGreaterThan(100);
	expect(firstDifference(bodies)).toBeNull();
});

describe("the time to read links", () => {
	const size = 200_000;
	const fill = (piece: string): string => piece.repeat(size / piece.length);

	it.each([
		["nested lists", `${fill("- ")}[a](b)`],
		["quotes in quotes", `${fill("> ")}[a](b)`],
		["lists and quotes in turn", `${fill("- > ")}[a](b)`],
		["open brackets", `[a](b) ${fill("[")}`],
		["closing brackets", `[a](b) ${"[".repeat(size / 2)}${"]".repeat(size / 2)}`],
		["brackets of a defined label", `[a]: b\n\n${fill("[a][")}`],
		["links after many open brackets", `${"[".repeat(size / 2)}${"[a](b)".repeat(size / 12)}`],
		["images in images", `${"![".repeat(size / 5)}${"](b)".repeat(size / 5)}`],
		["links", fill("[a](b) ")],
		["links with named characters", fill("[a](&amp;&lt;&x1;) ")],
		["links that never end", `[a](b) ${fill("[a](b (")}`],
		["links whose title never ends", `[a](b) ${fill("[a](b 'c ")}`],
		["definitions", fill("[a]: b\n")],
		["definitions whose title never ends", fill("[a]: b (c\n")],
		["a label that never ends", `[a](b)\n\n[${fill("a")}`],
		["backticks", `[a](b) ${Array.from({ length: 600 }, (_, i) => "`".repeat(i + 1)).join(" ")}`],
		["unclosed tags", `[a](b) ${fill('<a b="')}`],
		["unclosed comments", `[a](b) ${fill("<!--")}`],
		["wiki links", fill("[[a]] ")],
		["unclosed wiki links", `[a](b) ${fill("[[a")}`],
		["many short items", `[a](b)\n\n${fill("- a\n")}`],
		["images in images over lines", `${"![\n".repeat(size / 8)}${"](b)\n".repeat(size / 8)}`],
		["a link over many lines of a quote", `> [a\n${fill("> a\n")}> b](c)`],
		["a log", `[a](b)\n${fill("[10:00:01] [INFO] [worker-0]: finished a job\n")}`],
		["a changelog", fill("## 1.2.3\n\n- one change\n- another, with [a link](to)\n\n")],
	])("is in proportion to the text: %s", (_, body) => {
		const plain = cpuOf(() => body.split("").length);
		const read = cpuOf(() => [readLinks(body, { images: true }), readWikiLinks(`${body}[[x]]`)], 1);
		expect(read).toBeLessThan(plain * 60 + 600);
	});
});
