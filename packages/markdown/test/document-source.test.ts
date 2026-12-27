import { describe, expect, it } from "vitest";
import { editDocument, parseDocument, revisionOf } from "../src/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const bytes = (text: string): Uint8Array => encoder.encode(text);
const text = (data: Uint8Array): string => decoder.decode(data);

function replace(before: string, source: string) {
	const original = bytes(before);
	return editDocument(original, { fields: [], source, expectedRevision: revisionOf(original) });
}

function written(before: string, source: string): string {
	const result = replace(before, source);
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return text(result.bytes);
}

describe("a document's source (SHIP-305.5)", () => {
	it("gives the frontmatter as it is in the file, so frontmatter and body are the whole text", () => {
		const cases = [
			"---\ntitle: Guide\n---\n# Guide\n\nText.\n",
			"---\r\ntitle: Guide\r\n---\r\nText.\r\n",
			"﻿---\ntitle: Guide # a comment\n---\n\nText.",
			"---\ntitle: Guide\n---",
			"---\ntitle: Guide\n---\n",
			"No frontmatter.\n",
			"﻿No frontmatter, a BOM.\n",
			"---\ntitle: [unclosed\n---\nBody.\n",
			"",
		];
		for (const whole of cases) {
			const parsed = parseDocument(bytes(whole), "guide.md");
			if (!parsed.ok) throw new Error("not a document");
			const withoutBom = whole.replace(/^﻿/, "");
			expect((parsed.frontmatterSource ?? "") + parsed.body).toBe(withoutBom);
		}
		const plain = parseDocument(bytes("No frontmatter.\n"), "a.md");
		const malformed = parseDocument(bytes("---\ntitle: [unclosed\n---\nBody.\n"), "a.md");
		expect(plain.ok && plain.frontmatterSource).toBeNull();
		expect(malformed.ok && malformed.frontmatterSource).toBeNull();
		const read = parseDocument(bytes("---\ntitle: Guide\n---\nBody.\n"), "a.md");
		expect(read.ok && read.frontmatterSource).toBe("---\ntitle: Guide\n---\n");
	});

	it("writes the text exactly as given, frontmatter included", () => {
		const before = "---\ntitle: Guide\n---\n# Guide\n\nText.\n";
		const source = "---\ntitle: Guide, fixed\nowner: dana\n---\n# Guide\n\nText, and more.\n";
		const result = replace(before, source);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(text(result.bytes)).toBe(source);
		expect(result.change).toBe("edited");
		expect(result.revision).toBe(revisionOf(bytes(source)));
		expect(result.previousRevision).toBe(revisionOf(bytes(before)));
		expect(result.body).toBe(source);
	});

	it("keeps a byte order mark, and writes none where there was none", () => {
		expect(written("﻿# Guide\n", "# Guide, fixed\n")).toBe("﻿# Guide, fixed\n");
		expect(written("# Guide\n", "# Guide, fixed\n")).toBe("# Guide, fixed\n");
	});

	it("keeps a CRLF file CRLF, typed with LF", () => {
		const before = "---\r\ntitle: Guide\r\n---\r\nOne.\r\nTwo.\r\n";
		expect(written(before, "---\ntitle: Guide\n---\nOne.\nTwo, more.\nThree.\n")).toBe(
			"---\r\ntitle: Guide\r\n---\r\nOne.\r\nTwo, more.\r\nThree.\r\n",
		);
	});

	it("changes a file with mixed line endings only where it was edited", () => {
		const before = "One.\r\nTwo.\nThree.\r\nFour.\n";
		expect(written(before, "One.\nTwo.\nThree, edited.\nFour.\n")).toBe(
			"One.\r\nTwo.\nThree, edited.\r\nFour.\n",
		);
		expect(written(before, "Zero.\nOne.\nTwo.\nThree.\nFour.\n")).toBe(
			"Zero.\r\nOne.\r\nTwo.\nThree.\r\nFour.\n",
		);
		expect(written(before, "One.\r\nFour.\n")).toBe("One.\r\nFour.\n");
	});

	it("keeps every line's own ending when the edit keeps the line count", () => {
		const before = "One.\nTwo.\r\n\r\nThree.\r\nFour.\n";
		expect(written(before, "One, edited.\nTwo.\n\nThree, edited.\nFour.\n")).toBe(
			"One, edited.\nTwo.\r\n\r\nThree, edited.\r\nFour.\n",
		);
	});

	it("keeps a missing final newline, or adds or drops one as typed", () => {
		expect(written("One.\nTwo.", "One.\nTwo, more.")).toBe("One.\nTwo, more.");
		expect(written("One.\nTwo.", "One.\nTwo.\n")).toBe("One.\nTwo.\n");
		expect(written("One.\r\nTwo.\r\n", "One.\nTwo.")).toBe("One.\r\nTwo.");
		expect(written("One.\r\nTwo.", "One.\nTwo.\n")).toBe("One.\r\nTwo.\r\n");
	});

	it("leaves a lone carriage return as it is", () => {
		expect(written("One.\rstill one.\nTwo.\n", "One.\rstill one.\nTwo, more.\n")).toBe(
			"One.\rstill one.\nTwo, more.\n",
		);
	});

	it("writes an empty source as an empty file, keeping a BOM", () => {
		expect(written("# Guide\n", "")).toBe("");
		expect(written("﻿# Guide\n", "")).toBe("﻿");
		expect(written("", "# New\n")).toBe("# New\n");
	});

	it("answers unchanged, with the original bytes, for the same text or only other line endings", () => {
		for (const [before, source] of [
			["One.\nTwo.\n", "One.\nTwo.\n"],
			["One.\r\nTwo.\r\n", "One.\nTwo.\n"],
			["One.\r\nTwo.\nThree.", "One.\nTwo.\nThree."],
			["﻿---\ntitle: G\n---\nBody.\n", "---\ntitle: G\n---\nBody.\n"],
		] as const) {
			const original = bytes(before);
			const result = replace(before, source);
			expect(result.ok && result.change).toBe("unchanged");
			expect(result.ok && result.bytes).toEqual(original);
		}
	});

	it("writes frontmatter typed so it no longer parses: the document reads it as text, with a warning", () => {
		const source = "---\ntitle: [unclosed\n---\nBody.\n";
		expect(written("---\ntitle: Guide\n---\nBody.\n", source)).toBe(source);
		const read = parseDocument(bytes(source), "guide.md");
		expect(read.ok && read.diagnostics.map((d) => d.code)).toEqual([
			"document.malformed_frontmatter",
		]);
	});

	it("refuses a stale revision, a NUL, and a source with keys or a body, writing nothing", () => {
		const original = bytes("One.\n");
		const stale = editDocument(original, {
			fields: [],
			source: "Two.\n",
			expectedRevision: revisionOf(bytes("Other.\n")),
		});
		expect(!stale.ok && stale.error.code).toBe("conflict.stale_revision");
		expect(
			!stale.ok && stale.error.code === "conflict.stale_revision" && stale.error.currentRevision,
		).toBe(revisionOf(original));
		const nul = replace("One.\n", "Two\0.\n");
		expect(!nul.ok && nul.error.code).toBe("invalid_input");
		const withBody = editDocument(original, {
			fields: [],
			body: "x",
			source: "y",
			expectedRevision: revisionOf(original),
		});
		expect(!withBody.ok && withBody.error.code).toBe("invalid_input");
		const withKey = editDocument(original, {
			fields: [{ key: "title", value: "T" }],
			source: "y",
			expectedRevision: revisionOf(original),
		});
		expect(!withKey.ok && withKey.error.code).toBe("invalid_input");
	});

	it("writes a source's own line endings into a file that has none: emptied, or a single line (SHIP-704)", () => {
		for (const source of ["# T\r\n\r\nup\r\n", "# T\n\nup\n", "up\r\ndown", "up\r\n\nmixed\r\n"]) {
			expect(written("", source)).toBe(source);
			expect(written("\uFEFF", source)).toBe(`\uFEFF${source}`);
			expect(written("up", source)).toBe(source);
		}
		// A file that has one keeps its own.
		expect(written("One.\n", "One.\r\nTwo.\r\n")).toBe("One.\nTwo.\n");
		expect(written("One.\r\n", "One.\nTwo.\n")).toBe("One.\r\nTwo.\r\n");
	});

	it("keeps emoji, CJK, right-to-left text and combining marks byte for byte", () => {
		const source = "# 文档 🚀\n\nשלום, éte.\n";
		expect(written("# Old\n", source)).toBe(source);
	});
});
