import { describe, expect, it } from "vitest";
import { readLinks } from "../src/index.ts";

// SHIP-330.1 (ADR 0027): the links a body writes, with where they are, for backlinks and later for renames.

/** Each link's kind, address and the text its positions cover. */
const found = (body: string): [string, string, string, number][] =>
	readLinks(body).map((link) => [link.kind, link.url, body.slice(link.start, link.end), link.line]);

describe("readLinks", () => {
	it("finds inline links and reference definitions with their positions and lines", () => {
		const body =
			"See [the guide](guide.md#install) first.\n\nThen [notes][n].\n\n[n]: ../notes/today.md\n";
		expect(found(body)).toStrictEqual([
			["inline", "guide.md#install", "[the guide](guide.md#install)", 1],
			["definition", "../notes/today.md", "[n]: ../notes/today.md", 5],
		]);
	});

	it("reads the address as CommonMark does: angle brackets, escapes and references, percent escapes kept", () => {
		const body = '[a](<my doc.md>) [b](a%20b.md "Title") [c](x&amp;y.md) [d](e\\_f.md)\n';
		expect(readLinks(body).map((link) => link.url)).toStrictEqual([
			"my doc.md",
			"a%20b.md",
			"x&y.md",
			"e_f.md",
		]);
	});

	it("gives images only when asked, inside a link too, never in code", () => {
		const body = '[![shot](img/a.png)](guide.md) and ![b](<my b.svg> "T") `![c](c.png)`\n';
		expect(found(body)).toStrictEqual([
			["inline", "guide.md", "[![shot](img/a.png)](guide.md)", 1],
		]);
		expect(
			readLinks(body, { images: true }).map((link) => [
				link.kind,
				link.url,
				body.slice(link.start, link.end),
			]),
		).toStrictEqual([
			["inline", "guide.md", "[![shot](img/a.png)](guide.md)"],
			["image", "img/a.png", "![shot](img/a.png)"],
			["image", "my b.svg", '![b](<my b.svg> "T")'],
		]);
	});

	it("skips code spans, fenced and indented code, images and HTML", () => {
		const body = [
			"Inline `[no](span.md)` code.",
			"",
			"```md",
			"[no](fence.md)",
			"```",
			"",
			"    [no](indented.md)",
			"",
			'![diagram](picture.md) and <a href="html.md">html</a>',
			"",
			"~~~",
			"[no]: tilde.md",
			"~~~",
			"",
			"[yes](kept.md)",
			"",
		].join("\n");
		expect(found(body).map(([, url, , line]) => [url, line])).toStrictEqual([["kept.md", 15]]);
	});

	it("keeps offsets in UTF-16 code units and lines across CRLF and Unicode", () => {
		const body = "# Café 🚀\r\n\r\nVoir [le guide](café.md).\r\n";
		const [link] = readLinks(body);
		expect(link?.url).toBe("café.md");
		expect(link?.line).toBe(3);
		expect(body.slice(link?.start, link?.end)).toBe("[le guide](café.md)");
	});

	it("finds links inside lists and quotes, in order", () => {
		const body = "- [one](1.md)\n  - [two](2.md)\n\n> [three](3.md)\n";
		expect(readLinks(body).map((link) => link.url)).toStrictEqual(["1.md", "2.md", "3.md"]);
	});

	it("gives nothing for a body without a link, without parsing it", () => {
		expect(readLinks("")).toStrictEqual([]);
		expect(readLinks("Plain words, a [bracket] and (parens).\n")).toStrictEqual([]);
	});

	it("gives a link with an empty address, and an autolink only beside another form", () => {
		expect(
			readLinks("[empty]() [x](y.md) <https://example.com>\n").map((l) => l.url),
		).toStrictEqual(["", "y.md", "https://example.com"]);
	});
});
