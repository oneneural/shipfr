import { readLinks, readWikiLinks, wikiIndex } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { madeUpTexts } from "../../../test/random.ts";
import { relativePath, rewriteLinks, spliced } from "../src/rename-links.ts";

// ADR 0027: the text side of a rename. Each link to the moved document is rewritten where it stands, keeping its style
// and every other byte.

const FROM = "docs/guide/setup.md";
const TO = "docs/install.md";
const OTHERS = ["docs/spec.md", "docs/guide/intro.md", "notes/setup-old.md", "README.md"];

const before = wikiIndex([FROM, ...OTHERS].map((path) => ({ path, id: null })));
const after = wikiIndex([TO, ...OTHERS].map((path) => ({ path, id: null })));
const moved = (path: string): string => (path === FROM ? TO : path);

function rewrite(text: string, base: string, newBase = base): string {
	const { splices } = rewriteLinks(text, { base, newBase, moved, before, after });
	return spliced(text, splices);
}

describe("relativePath", () => {
	it("climbs out of the folders the path doesn't share", () => {
		expect(relativePath("docs/guide", "docs/install.md")).toBe("../install.md");
		expect(relativePath("", "docs/install.md")).toBe("docs/install.md");
		expect(relativePath("docs", "docs/install.md")).toBe("install.md");
		expect(relativePath("notes/a", "docs/x.md")).toBe("../../docs/x.md");
	});
});

describe("rewriteLinks", () => {
	it("rewrites relative links and definitions to the moved document, keeping style, section and label", () => {
		const text = [
			'See [setup](guide/setup.md#run "the title") and [again](./guide/setup.md).',
			"Angled: [s](<guide/setup.md?raw=1#top>) and `[code](guide/setup.md)`.",
			"",
			"[ref]: guide/setup.md",
			"Others stay: [spec](spec.md), [web](https://example.com/guide/setup.md).",
			"",
		].join("\r\n");
		expect(rewrite(text, "docs")).toBe(
			[
				'See [setup](install.md#run "the title") and [again](./install.md).',
				"Angled: [s](<install.md?raw=1#top>) and `[code](guide/setup.md)`.",
				"",
				"[ref]: install.md",
				"Others stay: [spec](spec.md), [web](https://example.com/guide/setup.md).",
				"",
			].join("\r\n"),
		);
	});

	it("percent-encodes when the address did, or when the new path needs it", () => {
		const spaced = wikiIndex([{ path: "docs/my setup.md", id: null }]);
		const text = "[a](guide/setup.md) [b](<guide/setup.md>)\n";
		const { splices } = rewriteLinks(text, {
			base: "docs",
			newBase: "docs",
			moved: (path) => (path === FROM ? "docs/my setup.md" : path),
			before,
			after: spaced,
		});
		expect(spliced(text, splices)).toBe("[a](my%20setup.md) [b](<my setup.md>)\n");
	});

	it("rewrites wiki path links, and name links only when the name changes", () => {
		const text = "[[docs/guide/setup.md#Run|how]] [[setup]] [[SETUP.md]] [[spec]] [[decision-1]]\n";
		expect(rewrite(text, "")).toBe(
			"[[docs/install.md#Run|how]] [[install]] [[install.md]] [[spec]] [[decision-1]]\n",
		);
	});

	it("writes a name link as a path when the new name would be ambiguous, and fixes links the move would make so", () => {
		const twice = wikiIndex(
			[TO, ...OTHERS, "other/install.md"].map((path) => ({ path, id: null })),
		);
		const plain = wikiIndex(
			[FROM, ...OTHERS, "other/install.md"].map((path) => ({ path, id: null })),
		);
		const text = "[[setup]] and [[install]]\n";
		const { splices } = rewriteLinks(text, {
			base: "",
			newBase: "",
			moved,
			before: plain,
			after: twice,
		});
		expect(spliced(text, splices)).toBe("[[docs/install.md]] and [[other/install.md]]\n");
	});

	it("rewrites the moved document's own links against its new folder", () => {
		const text = "[spec](../spec.md) [intro](intro.md) [self](setup.md#top) [[setup]]\n";
		expect(rewrite(text, "docs/guide", "docs")).toBe(
			"[spec](spec.md) [intro](guide/intro.md) [self](install.md#top) [[install]]\n",
		);
	});

	it("re-bases the moved document's images and links to files of any kind, and only .md targets elsewhere", () => {
		const text = [
			"![shot](../../assets/shot.png) [code](../../src/a.ts#L3) [![badge](img/b.svg)](intro.md)",
			"[web](https://example.com/x.png) [top](#run) ![remote](https://example.com/y.png)",
			"",
			"[def]: ../../assets/table.csv",
			"",
		].join("\n");
		expect(rewrite(text, "docs/guide", "docs/guide/deep")).toBe(
			[
				"![shot](../../../assets/shot.png) [code](../../../src/a.ts#L3) [![badge](../img/b.svg)](../intro.md)",
				"[web](https://example.com/x.png) [top](#run) ![remote](https://example.com/y.png)",
				"",
				"[def]: ../../../assets/table.csv",
				"",
			].join("\n"),
		);
		// A referrer that stays put: its image and non-Markdown links are none of the rename's business.
		const referrer = "![shot](guide/setup.png) [code](guide/setup.ts) [doc](guide/setup.md)\n";
		expect(rewrite(referrer, "docs")).toBe(
			"![shot](guide/setup.png) [code](guide/setup.ts) [doc](install.md)\n",
		);
	});

	it("keeps a folder link's trailing slash, and lists the moved document's links to the root or above as unwritable", () => {
		const text = [
			"[src](../../src/) [here](./) [repo](../..) [root](../../) [up](../../../x.md)",
			"[web](https://example.com/) [mail](mailto:a@b.c) [abs](/docs/x.md) [top](#run)",
			"",
		].join("\n");
		const { splices, unwritable } = rewriteLinks(text, {
			base: "docs/guide",
			newBase: "docs/guide/deep",
			moved,
			before,
			after,
		});
		expect(spliced(text, splices)).toBe(
			[
				"[src](../../../src/) [here](../../guide/) [repo](../..) [root](../../) [up](../../../x.md)",
				"[web](https://example.com/) [mail](mailto:a@b.c) [abs](/docs/x.md) [top](#run)",
				"",
			].join("\n"),
		);
		expect(unwritable).toStrictEqual([
			{
				line: 1,
				why: "it leads to the project root, and from the new folder it would lead elsewhere",
			},
			{
				line: 1,
				why: "it leads to the project root, and from the new folder it would lead elsewhere",
			},
			{
				line: 1,
				why: "it climbs above the project root, and from the new folder it would lead into the project",
			},
		]);
		// A move to a folder as deep keeps a root link leading to the root, and one above the root stays above it: neither
		// is the rename's to break (SHIP-336).
		const level = "[repo](../..) [root](../../) [up](../../../x.md) [src](../../src/)\n";
		const same = rewriteLinks(level, {
			base: "docs/guide",
			newBase: "notes/other",
			moved,
			before,
			after,
		});
		expect(same.unwritable).toStrictEqual([]);
		expect(spliced(level, same.splices)).toBe(level);
		// Percent-encoded dots climb as `..` does, and a query or fragment is no segment (SHIP-339).
		const encoded = "[up](%2E%2E/%2e%2e/%2E%2E/x.md#top) [q](../../../x.md?raw)\n";
		expect(
			rewriteLinks(encoded, { base: "docs/guide", newBase: "notes/other", moved, before, after })
				.unwritable,
		).toStrictEqual([]);
		expect(
			rewriteLinks(encoded, { base: "docs/guide", newBase: "notes", moved, before, after })
				.unwritable,
		).toHaveLength(2);
		// One above the root names another file above it from a folder at another depth (SHIP-336).
		for (const [climb, newBase] of [
			["[up](../../../x.md)\n", "notes"],
			["[up](../../../../x.md)\n", "docs/guide/a"],
		] as const) {
			expect(
				rewriteLinks(climb, { base: "docs/guide", newBase, moved, before, after }).unwritable,
				newBase,
			).toStrictEqual([
				{
					line: 1,
					why: "it climbs above the project root, and from the new folder it would lead somewhere else above it",
				},
			]);
		}
		// A referrer that stays put never re-bases, so its root links are fine.
		expect(
			rewriteLinks("[repo](..) [up](../../x.md)\n", {
				base: "docs",
				newBase: "docs",
				moved,
				before,
				after,
			}).unwritable,
		).toStrictEqual([]);
	});

	it("finds the address after the link's text, not inside a title holding `](`", () => {
		const text = '[a `]( `](guide/setup.md "x](y") [b [c]](guide/setup.md)\n';
		expect(rewrite(text, "docs")).toBe('[a `]( `](install.md "x](y") [b [c]](install.md)\n');
	});

	it("keeps every other byte, and leaves a text without links to it alone", () => {
		const text = "﻿# Title\n\nNo [link](spec.md) to it.\n";
		expect(
			rewriteLinks(text, { base: "docs", newBase: "docs", moved, before, after }).splices,
		).toStrictEqual([]);
	});
});

describe("the text a rename would write", () => {
	/** What a rename of the document to `to` does to a text. */
	const renamed = (text: string, to: string) =>
		rewriteLinks(text, {
			base: "docs",
			newBase: "docs",
			moved: (path) => (path === FROM ? to : path),
			before,
			after: wikiIndex([to, ...OTHERS].map((path) => ({ path, id: null }))),
		});

	it.each([
		["an address that would read as another", "docs/a&amp;b.md", "Hi\n\n[a](guide/setup.md)"],
		["an address that would end at a `#`", "docs/c#.md", "Hi\n\n[a](guide/setup.md)"],
		["a wiki link that would name a section", "docs/c#.md", "Hi\n\n[[setup]] [b](spec.md)"],
		["a wiki link that would be none", "docs/a]b.md", "Hi\n\n[[setup]]"],
	])("is not written when its links would not be the meant ones: %s", (_, to, text) => {
		expect(renamed(text, to)).toStrictEqual({
			splices: [],
			unwritable: [{ line: 3, why: "with the new path, the text would not have the same links" }],
		});
	});

	it("is written when a wiki link and a link start at the same place", () => {
		expect(rewrite("[[setup]](guide/setup.md)\n", "docs")).toBe("[[install]](install.md)\n");
	});

	it("has the same links but for the meant ones, in made-up texts, and every other byte", () => {
		const pieces = (
			"[a](guide/setup.md)|[b](<guide/setup.md#x> 't')|![c](guide/setup.md)|[d]: guide/setup.md|[[setup]]|[[docs/guide/setup.md#s|l]]|" +
			"[|]|![|](|](guide/setup.md)|)|`|\\|<b>|<!--|-->|> |- |\t|    |```|a| |[d]|[spec](spec.md)|[[spec]]"
		).split("|");
		let changed = 0;
		for (const text of madeUpTexts([...pieces, "\n", "\n", "\r\n", "\n\n"], 1500, {
			longest: 16,
		})) {
			const { splices, unwritable } = renamed(text, TO);
			const next = spliced(text, splices);
			changed += splices.length;
			const said = (from: string, to: string) =>
				[
					...readLinks(from, { images: true }).map(({ kind, url }) =>
						kind === "image" ? [kind, url] : [kind, url.replace("guide/setup.md", to)],
					),
					...readWikiLinks(from).map(({ target, section, label }) => [
						target.replace("docs/guide/setup.md", "docs/install.md").replace("setup", "install"),
						section,
						label,
					]),
				] as const;
			const kept = (from: string): string =>
				from.replaceAll(/(?:docs\/)?(?:guide\/setup|install)|setup/g, "");
			const same =
				unwritable.length === 0 &&
				kept(next) === kept(text) &&
				JSON.stringify(said(next, "install.md")) === JSON.stringify(said(text, "install.md"));
			if (!same) expect({ text, next, unwritable }).toBeNull();
		}
		expect(changed).toBeGreaterThan(800);
	});
});
