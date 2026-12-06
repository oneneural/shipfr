import { describe, expect, it } from "vitest";
import { editDocument, type FieldValue, parseDocument, revisionOf } from "../src/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const bytes = (text: string): Uint8Array => encoder.encode(text);
const text = (data: Uint8Array): string => decoder.decode(data);

function edit(
	before: string,
	fields: readonly FieldValue[],
	extra: { body?: string; insert?: boolean } = {},
) {
	const original = bytes(before);
	return editDocument(original, {
		fields,
		...(extra.body === undefined ? {} : { body: extra.body }),
		expectedRevision: revisionOf(original),
		...(extra.insert === false ? {} : { insertFrontmatter: true }),
	});
}

function written(before: string, fields: readonly FieldValue[], body?: string): string {
	const result = edit(before, fields, body === undefined ? {} : { body });
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return text(result.bytes);
}

describe("a new frontmatter block on a document without one (ADR 0027)", () => {
	it("puts the keys set in a new block at the start, keeping every byte after it", () => {
		const before = "# Guide\n\nSome *text*  \nwith two spaces.\n";
		expect(written(before, [{ key: "type", value: "guide" }])).toBe(
			`---\ntype: guide\n---\n${before}`,
		);
		const result = edit(before, [{ key: "type", value: "guide" }]);
		if (!result.ok) throw new Error("not ok");
		expect(result.change).toBe("edited");
		expect(result.edited).toEqual([{ key: "type", how: "inserted" }]);
		expect(result.previousRevision).toBe(revisionOf(bytes(before)));
		expect(result.revision).toBe(revisionOf(result.bytes));
		const parsed = parseDocument(result.bytes, "guide.md");
		expect(parsed.ok && parsed.frontmatter).toEqual({ type: "guide" });
		expect(parsed.ok && parsed.body).toBe(before);
	});

	it("writes after a byte order mark, in the file's newline, and keeps a missing final newline", () => {
		expect(written("﻿# Guide\n", [{ key: "owner", value: "ada" }])).toBe(
			"﻿---\nowner: ada\n---\n# Guide\n",
		);
		expect(written("# Guide\r\nText.\r\n", [{ key: "owner", value: "ada" }])).toBe(
			"---\r\nowner: ada\r\n---\r\n# Guide\r\nText.\r\n",
		);
		expect(written("No newline", [{ key: "type", value: "note" }])).toBe(
			"---\ntype: note\n---\nNo newline",
		);
		expect(written("", [{ key: "type", value: "note" }])).toBe("---\ntype: note\n---\n");
	});

	it("keeps every byte of a file with mixed endings and no final newline, byte for byte", () => {
		// A CRLF line, then LF lines, a lone CR inside a line, and no final newline: the block takes the first ending.
		const before = "# Guide\r\nFirst line.\nSecond\rline.\n\nLast, no newline";
		const result = edit(before, [{ key: "type", value: "guide" }]);
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		const block = bytes("---\r\ntype: guide\r\n---\r\n");
		expect([...result.bytes]).toEqual([...block, ...bytes(before)]);
		expect(result.body).toBe(before);
		// Clearing a key on such a file writes nothing.
		const cleared = edit(before, [{ key: "type", value: null }]);
		if (!cleared.ok) throw new Error("not ok");
		expect(cleared.change).toBe("unchanged");
		expect([...cleared.bytes]).toEqual([...bytes(before)]);
	});

	it("returns the body as written when a new body comes with the keys", () => {
		const result = edit("Old.\r\nText.\n", [{ key: "type", value: "spec" }], {
			body: "New.\nMore.\n",
		});
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		expect(text(result.bytes)).toBe("---\r\ntype: spec\r\n---\r\nNew.\r\nMore.\r\n");
		expect(result.body).toBe("New.\r\nMore.\r\n");
	});

	it("quotes what needs it, and skips the keys being cleared", () => {
		expect(
			written("Text.\n", [
				{ key: "reviewed_at", value: "2026-12-06", quote: true },
				{ key: "owner", value: "a: b" },
				{ key: "status", value: null },
			]),
		).toBe('---\nreviewed_at: "2026-12-06"\nowner: "a: b"\n---\nText.\n');
	});

	it("writes a new body after the new block", () => {
		expect(written("Old.\n", [{ key: "type", value: "spec" }], "New.\n")).toBe(
			"---\ntype: spec\n---\nNew.\n",
		);
	});

	it("leaves a document unchanged when every key named is cleared", () => {
		const before = "Text.\n";
		const result = edit(before, [{ key: "type", value: null }]);
		if (!result.ok) throw new Error("not ok");
		expect(result.change).toBe("unchanged");
		expect(text(result.bytes)).toBe(before);
	});

	it("refuses a key without the option, and a frontmatter that can't be read even with it", () => {
		const refusedWithout = edit("Text.\n", [{ key: "type", value: "spec" }], { insert: false });
		expect(refusedWithout.ok).toBe(false);
		if (!refusedWithout.ok) expect(refusedWithout.error.code).toBe("refused");
		for (const broken of ["---\ntitle: [unclosed\n---\nBody.\n", "---\ntitle: Open\nBody.\n"]) {
			const result = edit(broken, [{ key: "type", value: "spec" }]);
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.error.code).toBe("refused");
		}
	});

	it("refuses a stale revision, writing nothing", () => {
		const result = editDocument(bytes("Text.\n"), {
			fields: [{ key: "type", value: "spec" }],
			expectedRevision: revisionOf(bytes("Other.\n")),
			insertFrontmatter: true,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe("conflict.stale_revision");
	});

	it("splices into a frontmatter that is there, as before", () => {
		expect(
			written("---\ntitle: Guide # mine\n---\nText.\n", [{ key: "type", value: "guide" }]),
		).toBe("---\ntitle: Guide # mine\ntype: guide\n---\nText.\n");
	});
});
