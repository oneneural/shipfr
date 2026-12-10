import { describe, expect, it } from "vitest";
import { editSource, type FieldValue, parseSource, revisionOf } from "../src/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function attempt(text: string, fields: readonly FieldValue[], body?: string) {
	const bytes = encoder.encode(text);
	return editSource(bytes, {
		fields,
		...(body === undefined ? {} : { body }),
		expectedRevision: revisionOf(bytes),
	});
}

/** Edits `text` at its own revision and returns the new text; throws on any error. */
function edit(text: string, fields: readonly FieldValue[], body?: string): string {
	const result = attempt(text, fields, body);
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return decoder.decode(result.bytes);
}

function dataOf(text: string): Readonly<Record<string, unknown>> {
	const parsed = parseSource(encoder.encode(text));
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
	return parsed.data;
}

const file = (...lines: string[]): string => ["---", ...lines, "---", "", "Body.", ""].join("\n");
const labels = (value: readonly string[] | null): FieldValue[] => [{ key: "labels", value }];

describe("editSource edits a block list line by line", () => {
	const list = ["title: T", "labels:", "  - backend", "  - 'security'", "next: 1"];

	it.each([
		[
			"adds one line after the last item",
			["backend", "security", "ux"],
			["title: T", "labels:", "  - backend", "  - 'security'", "  - ux", "next: 1"],
		],
		[
			"deletes a removed item's line",
			["security"],
			["title: T", "labels:", "  - 'security'", "next: 1"],
		],
		[
			"removes and adds",
			["backend", "ux"],
			["title: T", "labels:", "  - backend", "  - ux", "next: 1"],
		],
		[
			"reorders by moving the item, keeping its text",
			["security", "backend"],
			["title: T", "labels:", "  - 'security'", "  - backend", "next: 1"],
		],
	])("%s", (_what, next, lines) => {
		expect(edit(file(...list), labels(next))).toBe(file(...lines));
	});

	it("leaves the same list alone", () => {
		expect(attempt(file(...list), labels(["backend", "security"]))).toMatchObject({
			ok: true,
			change: "unchanged",
		});
	});

	it("keeps a zero-indent list's form, CRLF and a comment after the last item", () => {
		const original = "---\r\nlabels:\r\n- a\r\n- b\r\n# about next\r\nnext: 1\r\n---\r\n";
		expect(edit(original, labels(["a", "b", "c"]))).toBe(
			"---\r\nlabels:\r\n- a\r\n- b\r\n- c\r\n# about next\r\nnext: 1\r\n---\r\n",
		);
	});

	it("quotes a new item that would not read back as the same string", () => {
		for (const item of ["true", "2026", "#x", "a: b", "[x]", "- x", "~"]) {
			const edited = edit(file("labels:", "  - a"), labels(["a", item]));
			expect(edited).toBe(file("labels:", "  - a", `  - ${JSON.stringify(item)}`));
			expect(dataOf(edited).labels).toStrictEqual(["a", item]);
		}
		expect(edit(file("labels:", "  - a"), labels(["a", "a,b", "日本語"]))).toBe(
			file("labels:", "  - a", "  - a,b", "  - 日本語"),
		);
	});

	it("clears to null in place of the item lines, keeping the key line and what follows", () => {
		expect(edit(file(...list), labels(null))).toBe(file("title: T", "labels: null", "next: 1"));
	});
});

describe("editSource edits a flow list in place", () => {
	it.each([
		["tight", "labels: [a,b]", ["a", "b", "c"], "labels: [a,b,c]"],
		["spaced", "labels: [ a,  'b' ]", ["b", "c"], "labels: [ 'b',  c ]"],
		["one item", "labels: [a]", ["a", "b"], "labels: [a, b]"],
		["empty", "labels: []", ["a", "b"], "labels: [a, b]"],
		["trailing comment kept", "labels: [a] # why", ["b"], "labels: [b] # why"],
		["a new item that needs quotes", "labels: [a]", ["a", "x,y"], 'labels: [a, "x,y"]'],
		["a trailing comma", "labels: [a, ]", ["a", "b"], "labels: [a, b, ]"],
	])("%s", (_what, from, next, to) => {
		const original = file("title: T", from, "next: 1");
		const edited = edit(original, labels(next));
		expect(edited).toBe(original.replace(from, to));
		expect(dataOf(edited).labels).toStrictEqual(next);
	});

	it("clears to null, keeping a trailing comment", () => {
		expect(edit(file("labels: [a, b] # why"), labels(null))).toBe(file("labels: null # why"));
	});

	it("leaves an empty list alone when clearing", () => {
		expect(attempt(file("labels: []"), labels(null))).toMatchObject({
			ok: true,
			change: "unchanged",
		});
	});
});

describe("editSource writes a new list on one line", () => {
	it.each([
		["missing", ["title: T"], ["title: T", "labels: [a, b]"]],
		["null", ["labels: null", "x: 1"], ["labels: [a, b]", "x: 1"]],
		["a tilde", ["labels: ~"], ["labels: [a, b]"]],
		["no value", ["labels:", "x: 1"], ["labels: [a, b]", "x: 1"]],
		["no value and a comment", ["labels:  # later"], ["labels:  [a, b] # later"]],
	])("in place of %s", (_what, from, to) => {
		expect(edit(file(...from), labels(["a", "b"]))).toBe(file(...to));
	});

	it("leaves a missing or null list alone when clearing", () => {
		expect(attempt(file("title: T"), labels(null))).toMatchObject({ change: "unchanged" });
		expect(attempt(file("labels: null"), labels(null))).toMatchObject({ change: "unchanged" });
	});
});

describe("editSource edits a mapping's values in place", () => {
	const estimate = (value: number, unit: string): FieldValue[] => [
		{ key: "estimate", value: { value, unit } },
	];

	it("splices a block mapping's values, keeping their styles and a comment after the mapping", () => {
		const original = file("estimate:", "  value: 3", '  unit: "points"', "# about next", "next: 1");
		expect(edit(original, estimate(2.5, "days"))).toBe(
			file("estimate:", "  value: 2.5", '  unit: "days"', "# about next", "next: 1"),
		);
	});

	it("keeps a flow mapping's form", () => {
		const original = file("estimate: {value: 3, unit: points}");
		expect(edit(original, estimate(5, "points"))).toBe(file("estimate: {value: 5, unit: points}"));
	});

	it("writes a new mapping on one line, in place of null or before the closing ---", () => {
		expect(edit(file("estimate: null"), estimate(3, "hours"))).toBe(
			file("estimate: { value: 3, unit: hours }"),
		);
		expect(edit(file("a: 1"), estimate(3, "hours"))).toBe(
			file("a: 1", "estimate: { value: 3, unit: hours }"),
		);
	});

	it("clears a block mapping to null and a flow one in place", () => {
		expect(
			edit(file("estimate:", "  value: 3", "  unit: points", "x: 1"), [
				{ key: "estimate", value: null },
			]),
		).toBe(file("estimate: null", "x: 1"));
		expect(
			edit(file("estimate: { value: 3, unit: points }"), [{ key: "estimate", value: null }]),
		).toBe(file("estimate: null"));
	});

	it("leaves the same values alone", () => {
		expect(
			attempt(file("estimate: {value: 3, unit: points}"), estimate(3, "points")),
		).toMatchObject({
			change: "unchanged",
		});
	});

	it("refuses a mapping without exactly the asked keys", () => {
		expect(attempt(file("estimate: {value: 3}"), estimate(3, "points"))).toMatchObject({
			ok: false,
			error: { diagnostics: [{ code: "refused.value_shape", key: "estimate" }] },
		});
	});
});

describe("editSource refuses lists and mappings it can't splice safely", () => {
	it.each([
		["a comment between items", ["labels:", "  - a", "  # why", "  - b"], "refused.value_comment"],
		["a comment on an item", ["labels:", "  - a # why"], "refused.value_comment"],
		["a comment after the key", ["labels: # why", "  - a"], "refused.value_comment"],
		["an anchor on the list", ["labels: &l [a]"], "refused.value_anchor"],
		["an anchor on an item", ["labels: [&a a]"], "refused.value_anchor"],
		["an alias item", ["x: &a a", "labels: [*a]"], "refused.value_alias"],
		["an alias list", ["x: &a [a]", "labels: *a"], "refused.value_alias"],
		["a tag on the list", ["labels: !!seq [a]"], "refused.value_tag"],
		["a tag on an item", ["labels: [!!str a]"], "refused.value_tag"],
		["a block item", ["labels:", "  - |", "    a"], "refused.value_multiline"],
		["a flow list over two lines", ["labels: [a,", "  b]"], "refused.value_multiline"],
		["a nested list", ["labels:", "  - [a]"], "refused.value_shape"],
		["a mapping where a list is asked", ["labels: {a: 1}"], "refused.value_shape"],
		["a string where a list is asked", ["labels: a"], "refused.value_shape"],
	])("%s", (_what, lines, code) => {
		const result = attempt(file("title: T", ...lines), [
			{ key: "title", value: "New" },
			{ key: "labels", value: ["a", "z"] },
		]);
		expect(result).toMatchObject({
			ok: false,
			error: { code: "refused", diagnostics: [{ code, key: "labels" }] },
		});
	});

	it.each([
		["a comment between entries", ["estimate:", "  # why", "  value: 3", "  unit: points"]],
		["a comment on an entry", ["estimate:", "  value: 3 # why", "  unit: points"]],
	])("refuses an estimate with %s", (_what, lines) => {
		const result = attempt(file(...lines), [
			{ key: "estimate", value: { value: 5, unit: "days" } },
		]);
		expect(result).toMatchObject({
			ok: false,
			error: { diagnostics: [{ code: "refused.value_comment", key: "estimate" }] },
		});
	});

	it("names the mapping key for an estimate refusal, also when clearing", () => {
		const result = attempt(file("estimate:", "  value: 3 # why", "  unit: points"), [
			{ key: "estimate", value: null },
		]);
		expect(result).toMatchObject({
			ok: false,
			error: { diagnostics: [{ code: "refused.value_comment", key: "estimate", line: 2 }] },
		});
	});

	it.each([
		["a comment line between items", ["labels:", "  - a", "  # why", "  - b"]],
		["a comment on an item", ["labels:", "  - a # why", "  - b"]],
		["a comment after the key", ["labels: # why", "  - a"]],
	])("refuses to clear a block list with %s, so no comment is dropped", (_what, lines) => {
		const result = attempt(file("title: T", ...lines), labels(null));
		expect(result).toMatchObject({
			ok: false,
			error: { code: "refused", diagnostics: [{ code: "refused.value_comment", key: "labels" }] },
		});
	});

	it("clears a block list in place of its item lines, keeping its key's line and a comment line after it", () => {
		const result = attempt(
			file("title: T", "labels:", "  - a", "  - b", "# after the list", "next: 1"),
			labels(null),
		);
		if (!result.ok) expect.fail(JSON.stringify(result.error));
		expect(decoder.decode(result.bytes)).toBe(
			file("title: T", "labels: null", "# after the list", "next: 1"),
		);
	});

	it("keeps refusing a scalar edit of a list", () => {
		expect(attempt(file("labels: [a]"), [{ key: "labels", value: "a" }])).toMatchObject({
			ok: false,
			error: { diagnostics: [{ code: "refused.value_not_scalar" }] },
		});
	});
});

describe("editSource replaces the body", () => {
	it("keeps every frontmatter byte and writes the body as given", () => {
		const original = file("title: T # c", "status: todo");
		const body = "# A heading\n\n---\ntitle: not a key\n\nNo final newline";
		const edited = edit(original, [], body);
		const frontmatter = original.slice(0, original.indexOf("---\n", 4) + 4);
		expect(edited).toBe(`${frontmatter}${body}`);
		expect(dataOf(edited)).toStrictEqual(dataOf(original));
	});

	it("converts the new body's line breaks to the closing line's newline", () => {
		const original = "﻿---\r\ntitle: T\r\n---\r\nOld\r\n";
		const result = attempt(original, [], "One\nTwo\r\nThree\n");
		if (!result.ok) throw new Error("edit failed");
		expect(decoder.decode(result.bytes)).toBe("---\r\ntitle: T\r\n---\r\nOne\r\nTwo\r\nThree\r\n");
		expect(Array.from(result.bytes.subarray(0, 3))).toStrictEqual([0xef, 0xbb, 0xbf]);
		expect(result.body).toBe("One\r\nTwo\r\nThree\r\n");
	});

	it("puts a body after a closing --- at the end of the file on its own line", () => {
		expect(edit("---\r\ntitle: T\r\n---", [], "Text\n")).toBe("---\r\ntitle: T\r\n---\r\nText\r\n");
		expect(attempt("---\ntitle: T\n---", [], "")).toMatchObject({ change: "unchanged" });
	});

	it("empties the body", () => {
		expect(edit(file("title: T"), [], "")).toBe("---\ntitle: T\n---\n");
	});

	it("treats a body that differs only in newlines as unchanged", () => {
		expect(attempt("---\r\na: 1\r\n---\r\nText\r\n", [], "Text\n")).toMatchObject({
			ok: true,
			change: "unchanged",
			body: null,
		});
	});

	it("edits keys and the body together, all or none", () => {
		const result = attempt(
			file("title: T", "labels: [a]"),
			[{ key: "labels", value: ["b"] }],
			"New\n",
		);
		expect(result).toMatchObject({
			ok: true,
			edited: [{ key: "labels", how: "replaced" }],
			body: "New\n",
		});
		if (result.ok)
			expect(decoder.decode(result.bytes)).toBe("---\ntitle: T\nlabels: [b]\n---\nNew\n");
		const refused = attempt(file("labels: &x [a]"), [{ key: "labels", value: ["b"] }], "New\n");
		expect(refused.ok).toBe(false);
	});

	it("rejects a NUL byte as invalid input", () => {
		expect(attempt(file("a: 1"), [], "a\0b")).toMatchObject({
			ok: false,
			error: { code: "invalid_input" },
		});
	});

	it("replaces the body of a flow-mapping frontmatter, whose keys it never edits", () => {
		expect(edit("---\n{ a: 1 }\n---\nOld\n", [], "New\n")).toBe("---\n{ a: 1 }\n---\nNew\n");
	});
});

describe("editSource checks list and mapping input", () => {
	it.each([
		["an empty list", [{ key: "labels", value: [] }]],
		["an empty item", [{ key: "labels", value: ["a", ""] }]],
		["an item with a line break", [{ key: "labels", value: ["a\nb"] }]],
		["an item with surrounding spaces", [{ key: "labels", value: [" a"] }]],
		["an empty mapping", [{ key: "estimate", value: {} }]],
		[
			"a non-finite number",
			[{ key: "estimate", value: { value: Number.POSITIVE_INFINITY, unit: "days" } }],
		],
		["a mapping key that needs quoting", [{ key: "estimate", value: { "a b": 1 } }]],
	])("rejects %s", (_what, fields) => {
		const result = attempt(file("a: 1"), fields as FieldValue[]);
		expect(result.ok ? null : result.error.code).toBe("invalid_input");
	});

	it("checks the revision before anything else", () => {
		const result = editSource(encoder.encode("---\n[\n---\n"), {
			fields: [],
			body: "x",
			expectedRevision: "sha256:old",
		});
		expect(result.ok ? null : result.error.code).toBe("conflict.stale_revision");
	});
});

describe("editSource writes booleans plain", () => {
	const blocked = (value: boolean | null): FieldValue[] => [{ key: "blocked", value }];

	it("replaces a boolean or a null in place, and leaves the same value alone", () => {
		expect(edit(file("blocked: false # why"), blocked(true))).toBe(file("blocked: true # why"));
		expect(edit(file("blocked: true"), blocked(false))).toBe(file("blocked: false"));
		expect(edit(file("blocked: null"), blocked(true))).toBe(file("blocked: true"));
		expect(edit(file("blocked: ~"), blocked(false))).toBe(file("blocked: false"));
		expect(edit(file("blocked: True"), blocked(true))).toBe(file("blocked: True"));
		expect(edit(file("blocked: true"), blocked(null))).toBe(file("blocked: null"));
	});

	it("inserts a missing key before the closing ---", () => {
		expect(edit(file("title: T"), blocked(true))).toBe(file("title: T", "blocked: true"));
		expect(edit(file("title: T"), blocked(null))).toBe(file("title: T"));
	});

	it("refuses a boolean in place of a list", () => {
		const result = attempt(file("blocked:", "  - a"), blocked(true));
		expect(result.ok).toBe(false);
	});
});
