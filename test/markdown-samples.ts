import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The files the editor's tests edit: the format's conformance corpus, the Markdown package's fixtures and hard cases. */

export interface Sample {
	readonly name: string;
	/** The file's text without its byte order mark, as a host gives it to the editor. */
	readonly text: string;
	readonly bom: boolean;
	readonly bytes: Buffer;
}

const root = fileURLToPath(new URL("../", import.meta.url));
const BOM = "\uFEFF";

/** A file's sample, or null when it isn't UTF-8 text, which ShipFR never opens to edit. */
function sample(name: string, bytes: Buffer): Sample | null {
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return null;
	}
	if (text.includes("\0")) return null;
	const bom = text.startsWith(BOM);
	return { name, text: bom ? text.slice(1) : text, bom, bytes };
}

export const bytesOf = (text: string, bom = false): Buffer =>
	Buffer.from(`${bom ? BOM : ""}${text}`, "utf8");

function markdownUnder(folder: string): Sample[] {
	return readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
		.filter((name) => name.endsWith(".md"))
		.sort()
		.flatMap((name) => {
			const path = join(root, folder, name);
			return sample(relative(root, path), readFileSync(path)) ?? [];
		});
}

const RICH = [
	"---",
	'title: "Sample"   # a comment',
	"labels: [a,  b]",
	"---",
	"",
	"# Title with **bold** ##",
	"",
	'Some *text* and __strong__, ~~gone~~, `code`, a [link](https://example.com "T") and [[docs/a.md|a page]].  ',
	"Hard break above, ATL-12 here\\",
	"and a third line.",
	"",
	"* star item",
	"* second",
	"    * four spaces in",
	"    * again",
	"",
	"+ plus item",
	"",
	"1) one",
	"1) also one",
	"   continued line",
	"1) three",
	"",
	"- [ ] open",
	"- [x] done",
	"  - [X] nested done",
	"  - [ ] nested open",
	"",
	"> quoted *text*",
	">> twice",
	"> - a list in a quote",
	"",
	"| Name | Count |Loose|",
	"|:--|--:|---|",
	"| a \\| b | 1 | x",
	"|c||  |",
	"",
	"a | b",
	"--- | ---",
	"1 | 2",
	"",
	"```ts",
	"const a = 1;\t// tab",
	"",
	"```",
	"",
	"    indented code",
	"",
	"Setext",
	"======",
	"",
	"***",
	"",
	"![alt](images/a.png)",
	"",
	"<details>",
	"<summary>Raw</summary>",
	"</details>",
	"",
	"[ref]: https://example.com",
	"The end &amp; more \\* escaped.",
	"",
].join("\n");

const CRLF = RICH.replaceAll("\n", "\r\n");

/** Tables as people and tools write them: lined up, tight, without outer pipes, short and long rows, in other blocks. */
const TABLES = [
	"Some words above.",
	"",
	"| Name       | Count | Note            |",
	"| :--------- | ----: | :-------------: |",
	"| **Apples** |    12 | see [a](b.md)   |",
	"| Pears      |     7 | `a \\| b` and \\| c |",
	"|            |       |                 |",
	"| Plums      |     3 | ends in \\\\ |",
	"",
	"|a|b|",
	"|-|-|",
	"|1|2|",
	"||4|",
	"",
	"one | two | three",
	"--- | --- | ---",
	"1 | 2 | 3",
	"4 | 5",
	"6 | 7 | 8 | 9",
	"",
	"| only |",
	"| ---- |",
	"| x    |",
	"",
	"> Quoted:",
	">",
	"> | q | *r* |",
	"> | --- | --- |",
	"> | 1 | 2 |",
	">",
	"> after",
	"",
	"- item",
	"",
	"  | k | v |",
	"  |---|---|",
	"  | 日本語 | é |",
	"  | ~~old~~ | 👍 |",
	"",
	"- last",
	"",
	"| end | of file |",
	"| --- | --- |",
	"| y | z |",
	"",
].join("\n");

const CASES: readonly (readonly [string, string])[] = [
	["every element, LF", RICH],
	["every element, CRLF", CRLF],
	[
		"every element, mixed line endings",
		RICH.split("\n")
			.map((line, at) => line + (at % 3 === 0 ? "\r\n" : "\n"))
			.join(""),
	],
	["every element, no final newline", RICH.trimEnd()],
	["CRLF, no final newline", CRLF.trimEnd()],
	["BOM and CRLF", BOM + CRLF],
	[
		"tabs",
		"-\tone\n\t- nested by a tab\n\t\t- twice\n\t- [ ] task\n\n1.\tnumbered\n\t1. inner\n\n\tcode by a tab\n\n|\ta\t|\tb\t|\n|---|---|\n|\t1\t|\t2\t|\n",
	],
	[
		"trailing spaces",
		"# Title   \n\ntext   \nmore \n\n- item  \n-  \n- [ ]  \n   \n\t\n| a |  \n|---|  \n| 1 |   \n",
	],
	[
		"odd list markers",
		"* a\n+ b\n- c\n\n0. zero\n0. zero\n\n7) seven\n9) nine\n\n-   wide\n    under\n\n10. ten\n    - in ten\n\n- \n-\n- [ ] \n-     five spaces\n- - two on a line\n",
	],
	[
		"unicode",
		"# Ünïcødé 日本語 العربية\n\n- [ ] 👩‍👩‍👧‍👦 family, é combining, 🇮🇳 flag\n- שלום **עולם** end\n\n> \u200bzero width\u00a0nbsp\u2028separator\n",
	],
	["lone CR", "one\rstill one\n\n- a\rb\n\r\n"],
	["empty", ""],
	["one newline", "\n"],
	["only a BOM", BOM],
	["blank lines", "\n\n\na\n\n\n\nb\n\n\n"],
	["unclosed fence", "text\n\n```js\nlet a;\n\n- not a list\n"],
	["unclosed frontmatter", "---\ntitle: a\n\n# Not a heading\n"],
	["unclosed marks", "**bold *it `co [a](b [[c\n\n~~x\n\n|a|b|\n"],
	[
		"fences in lists and quotes",
		"- item\n\n  ```sh\n  ls\n\n  ```\n\n> ~~~\n> code\n> ~~~\n\n1. a\n   | x | y |\n   | - | - |\n   | 1 | 2 |\n",
	],
	["tables, LF", TABLES],
	["tables, CRLF", TABLES.replaceAll("\n", "\r\n")],
	["tables, no final newline", TABLES.trimEnd()],
	["very long lines", `${"word **bold** and `code` ".repeat(800)}\n\n- ${"item ".repeat(1500)}\n`],
];

export function samples(): Sample[] {
	return [
		...markdownUnder("docs/format/conformance"),
		...markdownUnder("packages/markdown/test/fixtures"),
		...hardCases(),
	];
}

export function hardCases(): Sample[] {
	return CASES.flatMap(([name, text]) => sample(`case: ${name}`, bytesOf(text)) ?? []);
}

export interface Random {
	/** From 0 to `below`, without it. */
	readonly int: (below: number) => number;
	readonly pick: <T>(from: readonly T[]) => T;
}

/** A small seeded generator (mulberry32), so a failing run is the same run again. */
export function random(seed: number): Random {
	let state = seed >>> 0;
	const next = (): number => {
		state = (state + 0x6d2b79f5) >>> 0;
		let mixed = Math.imul(state ^ (state >>> 15), state | 1);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
	};
	const int = (below: number): number => Math.floor(next() * below);
	return { int, pick: (from) => from[int(from.length)] as (typeof from)[number] };
}

export function hash(text: string): number {
	let value = 2_166_136_261;
	for (const char of text) value = Math.imul(value ^ (char.codePointAt(0) ?? 0), 16_777_619);
	return value >>> 0;
}
