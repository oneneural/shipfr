import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "vitest";
import {
	readWikiLinks,
	resolveWikiTarget,
	wikiIndex,
	wikiLinkFromMarkdown,
	wikiLinkSyntax,
	wikiNameKey,
	wikiParts,
} from "../src/index.ts";

// SHIP-330.2 (ADR 0027): wiki links, `[[target#section|label]]`, read where CommonMark reads text and nowhere else.

/** Each wiki link's target, section, label, the text its positions cover, and its line. */
const found = (body: string): [string, string | null, string | null, string, number][] =>
	readWikiLinks(body).map((link) => [
		link.target,
		link.section,
		link.label,
		body.slice(link.start, link.end),
		link.line,
	]);

describe("readWikiLinks", () => {
	it("reads a target, a section and a label, with positions and lines", () => {
		const body =
			"See [[decision-34]] and [[docs/releasing.md#tags]].\n\nThen [[ releasing # how to tag | the tags ]].\n";
		expect(found(body)).toStrictEqual([
			["decision-34", null, null, "[[decision-34]]", 1],
			["docs/releasing.md", "tags", null, "[[docs/releasing.md#tags]]", 1],
			["releasing", "how to tag", "the tags", "[[ releasing # how to tag | the tags ]]", 3],
		]);
	});

	it("finds none in code spans, fenced or indented code, raw HTML, images or a link's text", () => {
		const body = [
			"`[[in-code]]` and ``[[also]]``",
			"",
			"```md",
			"[[fenced]]",
			"```",
			"",
			"~~~",
			"[[tilde]]",
			"~~~",
			"",
			"    [[indented]]",
			"",
			"<div>[[html]]</div>",
			"",
			"An image ![[image]] and ![alt [[alt]]](a.png).",
			"",
			"[a link with [[inside]]](https://example.com)",
			"",
			"After [[real]].",
		].join("\n");
		expect(found(body).map(([target]) => target)).toStrictEqual(["real"]);
	});

	it("takes a backslash before the first bracket as an escape", () => {
		expect(found("\\[[not]] but [[yes]], and [\\[no]]")).toStrictEqual([
			["yes", null, null, "[[yes]]", 1],
		]);
	});

	it("keeps lines with CRLF and a byte order mark's absence alike, and reads Unicode names in NFC", () => {
		const decomposed = "Café notes";
		const body = `# Title\r\n\r\nFirst [[${decomposed}]].\r\n\r\nThen [[Ünïcödé#Größe|Größe]].`;
		expect(found(body)).toStrictEqual([
			["Café notes", null, null, `[[${decomposed}]]`, 3],
			["Ünïcödé", "Größe", "Größe", "[[Ünïcödé#Größe|Größe]]", 5],
		]);
	});

	it("is never across lines, never empty, and never with a bracket inside", () => {
		expect(found("[[a\nb]] [[]] [[ ]] [[a]b]] [[[x]]] [[ok]]").map(([t]) => t)).toStrictEqual([
			"x",
			"ok",
		]);
	});

	it("reads a link to a section of the same page, and `\\|` as the label's bar", () => {
		expect(found("[[#install]] and | [[guide\\|the guide]] |")).toStrictEqual([
			["", "install", null, "[[#install]]", 1],
			["guide", null, "the guide", "[[guide\\|the guide]]", 1],
		]);
	});

	it("parses nothing for a body without `[[`", () => {
		expect(readWikiLinks("Just [a](b.md) text.")).toStrictEqual([]);
	});
});

describe("the mdast extension", () => {
	it("gives `wikiLink` nodes beside text, and text for one with nothing in it", () => {
		const tree = fromMarkdown("a [[b#c|d]] e [[ | ]]", {
			extensions: [wikiLinkSyntax],
			mdastExtensions: [wikiLinkFromMarkdown],
		});
		const paragraph = tree.children[0] as unknown as {
			children: { type: string; value?: string; target?: string }[];
		};
		expect(
			paragraph.children.map(({ type, value, target }) =>
				type === "wikiLink" ? [type, target] : [type, value],
			),
		).toStrictEqual([
			["text", "a "],
			["wikiLink", "b"],
			["text", " e "],
			["text", "[[ | ]]"],
		]);
	});
});

describe("wikiParts", () => {
	it("splits at the first `|` and then the first `#`, trimming each", () => {
		expect(wikiParts("a#b#c|d|e")).toStrictEqual({ target: "a", section: "b#c", label: "d|e" });
		expect(wikiParts("a# |")).toStrictEqual({ target: "a", section: null, label: null });
		expect(wikiParts(" |x")).toBeNull();
	});
});

describe("resolveWikiTarget", () => {
	const index = wikiIndex([
		{ path: "decisions/decision-34-pick.md", id: "decision-34" },
		{ path: "docs/releasing.md", id: null },
		{ path: "docs/Café Notes.md", id: null },
		{ path: "docs/guide.md", id: null },
		{ path: "archive/guide.markdown", id: null },
		{ path: "docs/decision-35.md", id: null },
		{ path: "a/doc-1.md", id: "doc-1" },
		{ path: "b/doc-1-copy.md", id: "doc-1" },
		{ path: "docs/doc-1.md", id: null },
	]);

	it("tries a record ID, then a path from the project root, then a file name", () => {
		expect(resolveWikiTarget("decision-34", index)).toStrictEqual({
			kind: "document",
			path: "decisions/decision-34-pick.md",
			by: "id",
		});
		expect(resolveWikiTarget("docs/releasing.md", index)).toStrictEqual({
			kind: "document",
			path: "docs/releasing.md",
			by: "path",
		});
		expect(resolveWikiTarget("RELEASING", index)).toStrictEqual({
			kind: "document",
			path: "docs/releasing.md",
			by: "name",
		});
		expect(resolveWikiTarget("releasing.md", index)).toMatchObject({ by: "name" });
		// A record ID no document has is still a file name.
		expect(resolveWikiTarget("decision-35", index)).toStrictEqual({
			kind: "document",
			path: "docs/decision-35.md",
			by: "name",
		});
	});

	it("ignores case and Unicode form in names, never in paths", () => {
		expect(resolveWikiTarget("café notes", index)).toMatchObject({
			path: "docs/Café Notes.md",
		});
		expect(resolveWikiTarget("docs/RELEASING.md", index)).toStrictEqual({ kind: "missing" });
		expect(wikiNameKey("docs/Café Notes.MD")).toBe("café notes");
	});

	it("is ambiguous for a name two files share or an ID two documents have, and stops there", () => {
		expect(resolveWikiTarget("guide", index)).toStrictEqual({
			kind: "ambiguous",
			by: "name",
			paths: ["archive/guide.markdown", "docs/guide.md"],
		});
		expect(resolveWikiTarget("doc-1", index)).toStrictEqual({
			kind: "ambiguous",
			by: "id",
			paths: ["a/doc-1.md", "b/doc-1-copy.md"],
		});
	});

	it("is missing for an unknown target, a path that isn't listed and an empty one", () => {
		expect(resolveWikiTarget("nothing", index)).toStrictEqual({ kind: "missing" });
		expect(resolveWikiTarget("docs/nothing", index)).toStrictEqual({ kind: "missing" });
		expect(resolveWikiTarget("", index)).toStrictEqual({ kind: "missing" });
	});
});
