import { describe, expect, it } from "vitest";
import { editSource, type FieldValue, parseSource, revisionOf } from "../src/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Edits `text` at its own revision and returns the new text; throws on any error. */
function edit(text: string, fields: readonly FieldValue[]): string {
	const bytes = encoder.encode(text);
	const result = editSource(bytes, { fields, expectedRevision: revisionOf(bytes) });
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return decoder.decode(result.bytes);
}

function attempt(text: string, fields: readonly FieldValue[]) {
	const bytes = encoder.encode(text);
	return editSource(bytes, { fields, expectedRevision: revisionOf(bytes) });
}

function dataOf(text: string): Readonly<Record<string, unknown>> {
	const parsed = parseSource(encoder.encode(text));
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
	return parsed.data;
}

const file = (...lines: string[]): string => ["---", ...lines, "---", "", "Body.", ""].join("\n");

describe("editSource replaces each value in its own style", () => {
	it.each([
		["plain", "title: Old", "title: New words"],
		["double-quoted", 'title: "Old"', 'title: "New words"'],
		["single-quoted", "title: 'Old'", "title: 'New words'"],
		["a trailing comment", "title: Old # keep me", "title: New words # keep me"],
		["null", "title: null", "title: New words"],
		["a tilde", "title: ~", "title: New words"],
		["no value", "title:", "title: New words"],
		["no value and a comment", "title:   # later", "title:   New words # later"],
	])("%s", (_what, from, to) => {
		const original = file("a: 1", from, "b: 2");
		expect(edit(original, [{ key: "title", value: "New words" }])).toBe(original.replace(from, to));
	});

	it("double-quotes a plain value that would not read back as the same string", () => {
		const original = file("title: Old");
		expect(edit(original, [{ key: "title", value: "Fix: the # thing" }])).toBe(
			original.replace("title: Old", 'title: "Fix: the # thing"'),
		);
	});

	it("keeps an existing date's style and quotes a date only where it writes a new one", () => {
		const plain = file("due: 2026-12-15");
		const asked = [{ key: "due", value: "2026-12-31", quote: true }];
		expect(edit(plain, asked)).toBe(plain.replace("2026-12-15", "2026-12-31"));
		const single = file("due: '2026-12-15'");
		expect(edit(single, asked)).toBe(single.replace("2026-12-15", "2026-12-31"));
		const empty = file("due: null");
		expect(edit(empty, asked)).toBe(empty.replace("due: null", 'due: "2026-12-31"'));
		const missing = file("a: 1");
		expect(edit(missing, asked)).toBe(file("a: 1", 'due: "2026-12-31"'));
	});
});

describe("editSource clears with null", () => {
	it.each([
		["plain", "assignee: dana"],
		["double-quoted", 'assignee: "dana"'],
		["single-quoted", "assignee: 'dana'"],
		["a string that reads null", 'assignee: "null"'],
	])("writes plain null in place of a %s value", (_what, from) => {
		const original = file(from, "b: 2");
		const edited = edit(original, [{ key: "assignee", value: null }]);
		expect(edited).toBe(original.replace(from, "assignee: null"));
		expect(dataOf(edited).assignee).toBeNull();
	});

	it("keeps a trailing comment", () => {
		const original = file("assignee: dana # owner");
		expect(edit(original, [{ key: "assignee", value: null }])).toBe(
			original.replace("dana", "null"),
		);
	});

	it.each([
		["null", "assignee: null"],
		["a tilde", "assignee: ~"],
		["no value", "assignee:"],
		["a missing key", "other: x"],
	])("changes nothing when the value is already %s", (_what, line) => {
		const result = attempt(file(line), [{ key: "assignee", value: null }]);
		expect(result).toMatchObject({ ok: true, change: "unchanged", edited: [] });
	});
});

describe("editSource edits several keys in one splice", () => {
	it("replaces and inserts together, inserting missing keys in the given order", () => {
		const original = file("title: Old", "status: todo", "# a comment", "assignee: dana");
		const edited = edit(original, [
			{ key: "title", value: "New" },
			{ key: "priority", value: "high" },
			{ key: "assignee", value: null },
			{ key: "due", value: "2026-12-31", quote: true },
		]);
		expect(edited).toBe(
			file(
				"title: New",
				"status: todo",
				"# a comment",
				"assignee: null",
				"priority: high",
				'due: "2026-12-31"',
			),
		);
	});

	it("keeps CRLF, a byte order mark and a closing delimiter at the end of the file", () => {
		const original = `${String.fromCharCode(0xfeff)}---\r\ntitle: Old\r\nstatus: todo\r\n---`;
		const bytes = encoder.encode(original);
		const result = editSource(bytes, {
			fields: [
				{ key: "title", value: "Ünïcödé 👀" },
				{ key: "priority", value: "low" },
			],
			expectedRevision: revisionOf(bytes),
		});
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		expect(decoder.decode(result.bytes, { stream: false })).toBe(
			"---\r\ntitle: Ünïcödé 👀\r\nstatus: todo\r\npriority: low\r\n---",
		);
		expect(Array.from(result.bytes.subarray(0, 3))).toStrictEqual([0xef, 0xbb, 0xbf]);
		expect(result.edited).toStrictEqual([
			{ key: "title", how: "replaced" },
			{ key: "priority", how: "inserted" },
		]);
	});

	it("reports only the keys whose bytes changed", () => {
		const result = attempt(file("title: Same", "priority: high"), [
			{ key: "title", value: "Same" },
			{ key: "priority", value: "low" },
		]);
		expect(result).toMatchObject({
			ok: true,
			change: "edited",
			edited: [{ key: "priority", how: "replaced" }],
		});
	});

	it("leaves a value that is the same string written another way", () => {
		const result = attempt(file('title: "caf\\u00e9"'), [{ key: "title", value: "café" }]);
		expect(result).toMatchObject({ ok: true, change: "unchanged" });
	});

	it("edits only top-level keys", () => {
		const original = file("extensions:", "  acme:", "    title: nested");
		expect(edit(original, [{ key: "title", value: "Top" }])).toBe(
			file("extensions:", "  acme:", "    title: nested", "title: Top"),
		);
	});
});

describe("editSource refuses, naming the key", () => {
	it.each([
		["refused.value_alias", ["x: &p high", "priority: *p"], 3],
		["refused.value_anchor", ["priority: &p high", "y: *p"], 2],
		["refused.value_tag", ["priority: !!str high"], 2],
		["refused.value_multiline", ["priority: |", "  high"], 2],
		["refused.value_multiline", ['priority: "hi', '  gh"'], 2],
		["refused.value_not_scalar", ["priority:", "  - high"], 2],
	])("%s", (code, lines, line) => {
		const result = attempt(file("title: T", ...lines), [
			{ key: "title", value: "New" },
			{ key: "priority", value: "low" },
		]);
		expect(result).toMatchObject({
			ok: false,
			error: { code: "refused", diagnostics: [{ code, key: "priority", line: line + 1 }] },
		});
	});

	it("refuses a flow mapping", () => {
		const result = attempt("---\n{ title: T }\n---\n", [{ key: "title", value: "New" }]);
		expect(result).toMatchObject({
			ok: false,
			error: { code: "refused", diagnostics: [{ code: "refused.flow_mapping" }] },
		});
	});
});

describe("editSource checks its input and the revision first", () => {
	const lineSeparator = String.fromCharCode(0x2028);
	it.each([
		["no keys", []],
		[
			"a repeated key",
			[
				{ key: "a", value: "1" },
				{ key: "a", value: null },
			],
		],
		["a key that needs quoting", [{ key: "a b", value: "1" }]],
		["an empty value", [{ key: "a", value: "" }]],
		["surrounding spaces", [{ key: "a", value: " x" }]],
		["a line break", [{ key: "a", value: "x\ny" }]],
		["a line separator", [{ key: "a", value: `x${lineSeparator}y` }]],
		["a control character", [{ key: "a", value: "x\ty" }]],
	])("rejects %s as invalid input", (_what, fields) => {
		const result = attempt(file("a: 0"), fields as FieldValue[]);
		expect(result.ok ? null : result.error.code).toBe("invalid_input");
	});

	it("fails stale before parsing", () => {
		const result = editSource(encoder.encode("---\n[\n---\n"), {
			fields: [{ key: "a", value: "1" }],
			expectedRevision: "sha256:old",
		});
		expect(result.ok ? null : result.error.code).toBe("conflict.stale_revision");
	});

	it("reports a malformed file", () => {
		const result = attempt("---\na: [\n---\n", [{ key: "a", value: "1" }]);
		expect(result.ok ? null : result.error.code).toBe("malformed");
	});
});

describe("editSource puts a single value in place of a list or mapping, when asked (SHIP-272)", () => {
	const workflow = (value: string): FieldValue => ({
		key: "workflow",
		value,
		replaceCollection: true,
	});

	it.each([
		["a block list", ["workflow:", "  - simple", "  - software"]],
		["a block list without indent", ["workflow:", "- simple", "- software"]],
		["a block mapping", ["workflow:", "  name: delivery", "  file: delivery.md"]],
		["an empty flow list", ["workflow: []"]],
	])("%s: only the value's bytes change, the key keeps its line", (_name, lines) => {
		const original = file("title: T", ...lines, "key: ATL");
		expect(edit(original, [workflow("software")])).toBe(
			file("title: T", "workflow: software", "key: ATL"),
		);
	});

	it("a flow list or mapping is replaced where it stands, its line's comment kept", () => {
		expect(edit(file("workflow: [simple, software] # pick one"), [workflow("software")])).toBe(
			file("workflow: software # pick one"),
		);
		expect(edit(file("workflow: { name: delivery }"), [workflow("delivery.md")])).toBe(
			file("workflow: delivery.md"),
		);
	});

	it("keeps CRLF line ends and the comment after the last entry", () => {
		const original = "---\r\nworkflow:\r\n  - simple\r\n# next\r\nkey: ATL\r\n---\r\nBody.\r\n";
		expect(edit(original, [workflow("simple")])).toBe(
			"---\r\nworkflow: simple\r\n# next\r\nkey: ATL\r\n---\r\nBody.\r\n",
		);
	});

	it.each([
		["refused.value_comment", ["workflow:", "  - simple # old", "  - software"]],
		["refused.value_shape", ["workflow:", "  name: delivery", "  states:", "    - todo"]],
		["refused.value_anchor", ["workflow: &w", "  - simple"]],
	])("still refuses %s, naming the key's line", (code, lines) => {
		expect(attempt(file("title: T", ...lines), [workflow("software")])).toMatchObject({
			ok: false,
			error: { code: "refused", diagnostics: [{ code, key: "workflow", line: 3 }] },
		});
	});

	it("is off by default", () => {
		expect(
			attempt(file("workflow:", "  - simple"), [{ key: "workflow", value: "software" }]),
		).toMatchObject({
			ok: false,
			error: { diagnostics: [{ code: "refused.value_not_scalar" }] },
		});
	});
});
