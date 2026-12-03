import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	applyBodyLines,
	type BodyLineEdit,
	bodyLines,
	editSource,
	parseSource,
	revisionOf,
} from "../src/index.ts";
import { expectedPath, fixture } from "./cases.ts";

// Set SHIPFR_UPDATE_GOLDEN=1 to write missing golden files; review every new one by hand before committing.
const update = process.env.SHIPFR_UPDATE_GOLDEN === "1";
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const encoder = new TextEncoder();

interface LineCase {
	/** The fixture under `body-lines/`. */
	readonly name: string;
	/** The golden's name, under `body-lines/`. */
	readonly golden: string;
	readonly lines: readonly BodyLineEdit[];
	/** Independent oracle: the original text with `from` (found exactly once) replaced by `to`. */
	readonly from: string;
	readonly to: string;
}

const CASES: readonly LineCase[] = [
	{
		name: "atl-44",
		golden: "atl-44-check-ac-2",
		lines: [{ kind: "splice", line: 8, start: 3, end: 4, text: "x" }],
		from: "- [ ] AC-2 ",
		to: "- [x] AC-2 ",
	},
	{
		name: "atl-44",
		golden: "atl-44-uncheck-dod-1",
		lines: [{ kind: "splice", line: 14, start: 3, end: 4, text: " " }],
		from: "- [x] DOD-1 ",
		to: "- [ ] DOD-1 ",
	},
	{
		name: "atl-44",
		golden: "atl-44-remove-ac-4",
		lines: [
			{
				kind: "splice",
				line: 10,
				start: 11,
				end: 57,
				text: "~~The owner revokes the link from the trip page.~~",
			},
		],
		from: "AC-4 The owner revokes the link from the trip page.\n",
		to: "AC-4 ~~The owner revokes the link from the trip page.~~\n",
	},
	{
		name: "atl-44",
		golden: "atl-44-add-ac-5",
		lines: [
			{ kind: "insert", before: 11, lines: ["- [ ] AC-5 A shared trip shows who shared it."] },
		],
		from: "trip page.\n\n## Definition",
		to: "trip page.\n- [ ] AC-5 A shared trip shows who shared it.\n\n## Definition",
	},
	{
		name: "crlf-bom-no-final-newline",
		golden: "crlf-bom-add-at-end",
		lines: [{ kind: "insert", before: 11, lines: ["- [ ] DOD-2 Two", "- [ ] DOD-3 Three"] }],
		from: "DOD-1: Shipped",
		to: "DOD-1: Shipped\r\n- [ ] DOD-2 Two\r\n- [ ] DOD-3 Three",
	},
	{
		name: "crlf-bom-no-final-newline",
		golden: "crlf-bom-add-after-nested",
		lines: [{ kind: "insert", before: 5, lines: ["- [ ] AC-2 Second"] }],
		from: "  nested line\r\n",
		to: "  nested line\r\n- [ ] AC-2 Second\r\n",
	},
	{
		name: "crlf-bom-no-final-newline",
		golden: "crlf-bom-check-two",
		lines: [
			{ kind: "splice", line: 3, start: 3, end: 4, text: "x" },
			{ kind: "splice", line: 10, start: 3, end: 4, text: " " },
		],
		from: "- [ ] AC-1 First ✓\r\n  nested line\r\n\r\nA paragraph.\r\n\r\n## Definition of Done\r\n\r\n- [X]",
		to: "- [x] AC-1 First ✓\r\n  nested line\r\n\r\nA paragraph.\r\n\r\n## Definition of Done\r\n\r\n- [ ]",
	},
	{
		name: "mixed",
		golden: "mixed-check-ac-1",
		lines: [{ kind: "splice", line: 3, start: 3, end: 4, text: "x" }],
		from: "- [ ] AC-1 one\n",
		to: "- [x] AC-1 one\n",
	},
	{
		name: "mixed",
		golden: "mixed-insert-after-crlf",
		lines: [{ kind: "insert", before: 5, lines: ["- [ ] AC-3 three"] }],
		from: "- [x] AC-2 two\r\n\n",
		to: "- [x] AC-2 two\r\n- [ ] AC-3 three\r\n\n",
	},
	{
		name: "closing-at-eof",
		golden: "closing-at-eof-add",
		lines: [{ kind: "insert", before: 0, lines: ["## Acceptance criteria", "", "- [ ] AC-1 one"] }],
		from: '"EOF"\n---',
		to: '"EOF"\n---\n## Acceptance criteria\n\n- [ ] AC-1 one\n',
	},
];

describe("line edits in the body keep every other byte", () => {
	it.each(CASES)("$golden", ({ name, golden, lines, from, to }) => {
		const bytes = fixture(`body-lines/${name}`);
		const result = editSource(bytes, { fields: [], lines, expectedRevision: revisionOf(bytes) });
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		expect(result.change).toBe("edited");
		expect(result.edited).toStrictEqual([]);

		const text = decoder.decode(bytes);
		expect(text.split(from).length, `"${from}" must be in ${name} exactly once`).toBe(2);
		const oracle = encoder.encode(text.replace(from, to));
		expect(Buffer.from(result.bytes).equals(Buffer.from(oracle))).toBe(true);

		const path = expectedPath(`body-lines/${golden}`);
		if (update && !existsSync(path)) writeFileSync(path, result.bytes);
		expect(Buffer.from(result.bytes).equals(readFileSync(path))).toBe(true);

		// The body it reports is the body that reads back; the frontmatter reads the same.
		const before = parseSource(bytes);
		const after = parseSource(result.bytes);
		if (!before.ok || !after.ok) throw new Error("does not parse");
		expect(after.body).toBe(result.body);
		expect(after.data).toStrictEqual(before.data);
		expect(result.revision).toBe(revisionOf(result.bytes));
	});
});

describe("line edits", () => {
	const bytes = fixture("body-lines/atl-44");
	const expectedRevision = revisionOf(bytes);

	it("a splice that writes the same text changes nothing", () => {
		const result = editSource(bytes, {
			fields: [],
			lines: [{ kind: "splice", line: 7, start: 3, end: 4, text: "x" }],
			expectedRevision,
		});
		expect(result.ok && result.change).toBe("unchanged");
		expect(result.ok && result.body).toBeNull();
	});

	it("goes with field edits in one write", () => {
		const result = editSource(bytes, {
			fields: [{ key: "status", value: "review" }],
			lines: [{ kind: "splice", line: 8, start: 3, end: 4, text: "x" }],
			expectedRevision,
		});
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		const text = decoder.decode(result.bytes);
		expect(text).toContain("status: review\n");
		expect(text).toContain("- [x] AC-2 ");
	});

	it.each([
		[{ lines: [] }, "at least one line edit"],
		[{ lines: [{ kind: "splice", line: 99, start: 0, end: 0, text: "x" }] }, "no line 99"],
		[{ lines: [{ kind: "splice", line: 8, start: 3, end: 999, text: "x" }] }, "not on line 8"],
		[{ lines: [{ kind: "splice", line: 8, start: 3, end: 4, text: "x\ny" }] }, "break a line"],
		[{ lines: [{ kind: "insert", before: 99, lines: ["x"] }] }, "no line 99"],
		[{ lines: [{ kind: "insert", before: 1, lines: [] }] }, "at least one line"],
		[{ lines: [{ kind: "insert", before: 1, lines: ["a\r"] }] }, "line break"],
		[{ lines: [{ kind: "insert", before: 1, lines: ["a\0"] }] }, "NUL"],
		[
			{
				lines: [
					{ kind: "splice", line: 8, start: 3, end: 5, text: "x" },
					{ kind: "splice", line: 8, start: 4, end: 6, text: "x" },
				],
			},
			"overlap",
		],
		[{ body: "x", lines: [{ kind: "insert", before: 0, lines: ["x"] }] }, "not both"],
	] as const)("refuses bad input: %j", (input, message) => {
		const result = editSource(bytes, { fields: [], expectedRevision, ...input } as never);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe("invalid_input");
		expect(result.error.code === "invalid_input" && result.error.message).toContain(message);
	});

	it("checks the revision first", () => {
		const result = editSource(bytes, {
			fields: [],
			lines: [{ kind: "splice", line: 8, start: 3, end: 4, text: "x" }],
			expectedRevision: revisionOf(new Uint8Array([1])),
		});
		expect(!result.ok && result.error.code).toBe("conflict.stale_revision");
	});
});

describe("applyBodyLines on text", () => {
	it("splits lines on LF, keeping CR with the break", () => {
		expect(bodyLines("")).toStrictEqual([]);
		expect(bodyLines("a\r\nb\nc")).toStrictEqual([
			{ start: 0, end: 1, newline: "\r\n" },
			{ start: 3, end: 4, newline: "\n" },
			{ start: 5, end: 6, newline: "" },
		]);
		expect(bodyLines("a\rb\n")).toStrictEqual([{ start: 0, end: 3, newline: "\n" }]);
	});

	it("inserts into an empty body with the given newline", () => {
		expect(
			applyBodyLines("", [{ kind: "insert", before: 0, lines: ["a", "b"] }], "\n"),
		).toStrictEqual({
			ok: true,
			body: "a\nb\n",
		});
	});

	it("inserts at the end of a body without a final newline, keeping none", () => {
		expect(
			applyBodyLines("x\r\ny", [{ kind: "insert", before: 2, lines: ["z"] }], "\n"),
		).toStrictEqual({ ok: true, body: "x\r\ny\r\nz" });
		expect(
			applyBodyLines("y", [{ kind: "insert", before: 1, lines: ["z"] }], "\r\n"),
		).toStrictEqual({
			ok: true,
			body: "y\r\nz",
		});
	});

	it("inserts before the first line with that line's break", () => {
		expect(
			applyBodyLines("a\r\n", [{ kind: "insert", before: 0, lines: ["z"] }], "\n"),
		).toStrictEqual({
			ok: true,
			body: "z\r\na\r\n",
		});
	});
});
