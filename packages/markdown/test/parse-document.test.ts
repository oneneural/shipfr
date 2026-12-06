import { describe, expect, it } from "vitest";
import { documentRevision, parseDocument, revisionOf } from "../src/index.ts";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function parse(text: string, name = "guide.md") {
	const result = parseDocument(bytes(text), name);
	if (!result.ok) throw new Error("not a document");
	return result;
}

describe("a document's title", () => {
	it.each([
		[
			"the frontmatter title",
			"---\ntitle: Import recovery\n---\n# Other\n",
			"Import recovery",
			"frontmatter",
		],
		["a trimmed frontmatter title", '---\ntitle: "  Spaced  "\n---\n', "Spaced", "frontmatter"],
		["an ATX H1", "Intro line.\n\n# Import recovery\n\n# Second\n", "Import recovery", "heading"],
		[
			"an ATX H1 with closing hashes and inline code",
			"#  The `doc` *mount* ##\n",
			"The doc mount",
			"heading",
		],
		["a setext H1", "Import recovery\n===\n\nText.\n", "Import recovery", "heading"],
		["an H1 after an H2", "## Two\n\n# One\n", "One", "heading"],
		[
			"the H1 after a frontmatter without title",
			"---\nowner: dana\n---\n# From the body\n",
			"From the body",
			"heading",
		],
		[
			"the H1 after an empty frontmatter title",
			'---\ntitle: ""\n---\n# Body title\n',
			"Body title",
			"heading",
		],
		[
			"the H1 after a multi-line title",
			'---\ntitle: "a\\nb"\n---\n# Body title\n',
			"Body title",
			"heading",
		],
		[
			"the H1 after a non-string title",
			"---\ntitle: 42\n---\n# Body title\n",
			"Body title",
			"heading",
		],
		["the file name with no H1", "## Only two\n\nText.\n", "guide", "file_name"],
		[
			"the file name over an H1 inside a fence",
			"```\n# not a heading\n```\n",
			"guide",
			"file_name",
		],
		[
			"the file name over an H1 inside indented code",
			"Text.\n\n    # not a heading\n",
			"guide",
			"file_name",
		],
		["the file name over an H1 in a blockquote", "> # quoted\n", "guide", "file_name"],
		["the file name over an H1 in a list", "- # in a list\n", "guide", "file_name"],
		["the file name over an empty H1", "#\n\nText\n", "guide", "file_name"],
		["the file name for an empty file", "", "guide", "file_name"],
	] as const)("%s", (_, text, title, from) => {
		const doc = parse(text);
		expect(doc.title).toBe(title);
		expect(doc.titleFrom).toBe(from);
	});

	it("drops a .markdown extension in any case, and keeps NFC names", () => {
		expect(parse("Text\n", "Notes.MARKDOWN").title).toBe("Notes");
		expect(parse("Text\n", "café.md").title).toBe("café");
		expect(parse("Text\n", ".md").title).toBe(".md");
	});

	it("ignores an H1 inside the frontmatter", () => {
		const doc = parse("---\nnote: |\n  # not a heading\n---\nBody\n");
		expect(doc.titleFrom).toBe("file_name");
	});
});

describe("a document's frontmatter and body", () => {
	it("is an ordinary document without frontmatter, with no diagnostics", () => {
		const text = "# Import recovery\n\nAn interrupted import.\n";
		const doc = parse(text);
		expect(doc.frontmatter).toBeNull();
		expect(doc.body).toBe(text);
		expect(doc.diagnostics).toEqual([]);
		expect(doc.revision).toBe(revisionOf(bytes(text)));
	});

	it("reads frontmatter as data and the body after it", () => {
		const doc = parse("---\ntitle: Guide\ntags: [a, b]\n---\nBody\r\n");
		expect(doc.frontmatter).toEqual({ title: "Guide", tags: ["a", "b"] });
		expect(doc.body).toBe("Body\r\n");
		expect(doc.diagnostics).toEqual([]);
	});

	it("drops a byte order mark from the body of a file without frontmatter", () => {
		expect(parse("\ufeff# Title\n").body).toBe("# Title\n");
	});

	it.each([
		["unterminated", "---\ntitle: Guide\n# Guide\n", 1],
		["invalid YAML", "---\ntitle: [unclosed\n---\n# Guide\n", 3],
		["a duplicate key", "---\ntitle: a\ntitle: b\n---\n# Guide\n", 3],
		["not a mapping", "---\n- a\n---\n# Guide\n", 2],
	] as const)(
		"keeps the whole text when the frontmatter is %s, with a warning",
		(_, text, line) => {
			const doc = parse(text);
			expect(doc.frontmatter).toBeNull();
			expect(doc.body).toBe(text);
			expect(doc.diagnostics).toEqual([
				expect.objectContaining({
					code: "document.malformed_frontmatter",
					severity: "warning",
					line,
				}),
			]);
		},
	);

	it("is not a document when it holds a NUL byte or invalid UTF-8", () => {
		expect(parseDocument(new Uint8Array([0x23, 0x20, 0x00]), "a.md")).toMatchObject({
			ok: false,
			reason: "not_markdown",
		});
		expect(parseDocument(new Uint8Array([0x23, 0x20, 0xff]), "a.md")).toMatchObject({
			ok: false,
			reason: "not_markdown",
		});
	});
});

// SHIP-148.2: the reconciler compares documents by revision only, without the parse.
describe("a document's revision without the parse", () => {
	it("is the revision parseDocument gives, and null exactly when it gives no document", () => {
		const samples: Uint8Array[] = [
			bytes(""),
			bytes("# Title\n\nText.\n"),
			bytes("---\ntitle: Import recovery\n---\n# Other\n"),
			bytes("---\n: broken: [\n---\nBody\n"),
			bytes("\uFEFF# With a byte order mark\n"),
			bytes("Emoji 🚢 and accents é\n"),
			new Uint8Array([0x23, 0x20, 0x00]),
			new Uint8Array([0x23, 0x20, 0xff]),
			new Uint8Array([0xe0, 0x80, 0x80]),
			new Uint8Array([0xed, 0xa0, 0x80]),
			new Uint8Array([0xf4, 0x90, 0x80, 0x80]),
			new Uint8Array([0xc3]),
		];
		const wrong: number[] = [];
		samples.forEach((sample, i) => {
			const parsed = parseDocument(sample, "a.md");
			const expected = parsed.ok ? parsed.revision : null;
			if (documentRevision(sample) !== expected) wrong.push(i);
		});
		expect(wrong).toStrictEqual([]);
		expect(documentRevision(bytes("# A\n"))).toBe(revisionOf(bytes("# A\n")));
	});
});
