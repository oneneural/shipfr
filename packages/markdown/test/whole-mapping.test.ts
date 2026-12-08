import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editSource, type FieldValue, parseIssue, revisionOf } from "../src/index.ts";

// ADR 0031: a saved view's `query` is replaced whole (`whole`): the entry lines of a block mapping become the new
// entries at their indent, lists on one line; a flow mapping is replaced where it stands. Every other byte stays.

function file(frontmatter: string[], newline = "\n", body = "Open bugs.\n"): string {
	return [
		"---",
		"schema_version: 1",
		'id: "view-2"',
		"name: Open bugs # the name",
		...frontmatter,
		"layout: list",
		"---",
		body,
	].join(newline);
}

function run(text: string, fields: FieldValue[]) {
	const bytes = new TextEncoder().encode(text);
	return editSource(bytes, { fields, expectedRevision: revisionOf(bytes) });
}

function edited(text: string, fields: FieldValue[]): string {
	const result = run(text, fields);
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return new TextDecoder().decode(result.bytes);
}

function refusedCode(text: string, fields: FieldValue[]): string | undefined {
	const result = run(text, fields);
	if (result.ok) return undefined;
	return "diagnostics" in result.error ? result.error.diagnostics[0]?.code : result.error.code;
}

const QUERY = { type: ["bug"], status: ["todo", "in_progress"], blocked: true };

describe("replacing a mapping whole", () => {
	it("writes a block mapping's new entries at its indent, lists on one line, and keeps every other byte", () => {
		const before = file(["query:", "    type:", "      - feature", "    cycle: [current]"]);
		const out = edited(before, [{ key: "query", value: QUERY, whole: true }]);
		expect(out).toBe(
			file(["query:", "    type: [bug]", "    status: [todo, in_progress]", "    blocked: true"]),
		);
		const parsed = parseIssue(new TextEncoder().encode(out));
		expect(parsed.ok && parsed.data.query).toEqual(QUERY);
	});

	it("keeps CRLF", () => {
		const before = file(["query:", "  type: [feature]"], "\r\n");
		expect(edited(before, [{ key: "query", value: { type: ["bug", "chore"] }, whole: true }])).toBe(
			file(["query:", "  type: [bug, chore]"], "\r\n"),
		);
	});

	it("replaces a flow mapping where it stands, keeping a comment after it", () => {
		const before = file(["query: { type: [feature] } # mine"]);
		expect(edited(before, [{ key: "query", value: QUERY, whole: true }])).toBe(
			file(["query: { type: [bug], status: [todo, in_progress], blocked: true } # mine"]),
		);
	});

	it("inserts a missing mapping as block lines, and puts a flow mapping in place of a null", () => {
		expect(edited(file([]), [{ key: "query", value: { label: ["web"] }, whole: true }])).toBe(
			[
				"---",
				"schema_version: 1",
				'id: "view-2"',
				"name: Open bugs # the name",
				"layout: list",
				"query:",
				"  label: [web]",
				"---",
				"Open bugs.\n",
			].join("\n"),
		);
		expect(
			edited(file(["query: null"]), [{ key: "query", value: { label: ["web"] }, whole: true }]),
		).toBe(file(["query: { label: [web] }"]));
	});

	it("quotes a value that would read as something else", () => {
		const out = edited(file(["query:", "  type: [bug]"]), [
			{ key: "query", value: { label: ["yes", "a, b", "12"] }, whole: true },
		]);
		expect(out).toBe(file(["query:", '  label: ["yes", "a, b", "12"]']));
	});

	it("changes nothing when the mapping already holds the values, in any order or style", () => {
		const before = file(["query:", "  status:", "    - todo", "    - in_progress", "  type: bug"]);
		const result = run(before, [
			{ key: "query", value: { type: "bug", status: ["todo", "in_progress"] }, whole: true },
		]);
		expect(result.ok && result.change).toBe("unchanged");
	});

	it("replaces an empty mapping where it stands, keeping a comment after it, and clears one with null", () => {
		expect(
			edited(file(["query: {}"]), [{ key: "query", value: { label: ["web"] }, whole: true }]),
		).toBe(file(["query: { label: [web] }"]));
		expect(
			edited(file(["query: { } # none yet"], "\r\n"), [
				{ key: "query", value: { type: ["bug"], blocked: true }, whole: true },
			]),
		).toBe(file(["query: { type: [bug], blocked: true } # none yet"], "\r\n"));
		expect(edited(file(["query: {}"]), [{ key: "query", value: null, whole: true }])).toBe(
			file(["query: null"]),
		);
		expect(
			refusedCode(file(["query: {", "  }"]), [
				{ key: "query", value: { label: ["web"] }, whole: true },
			]),
		).toBe("refused.value_shape");
	});

	it("fills a hand-written empty query in a view file, byte for byte (golden)", () => {
		const at = (name: string): string =>
			readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
		const value = { type: ["bug"], status: ["todo", "in_progress"] };
		expect(edited(at("view-empty-query.md"), [{ key: "query", value, whole: true }])).toBe(
			at("view-empty-query.expected.md"),
		);
	});

	it("clears it with null in place of its entry lines", () => {
		expect(
			edited(file(["query:", "  type: [bug]"]), [{ key: "query", value: null, whole: true }]),
		).toBe(file(["query: null"]));
	});

	it("refuses a mapping with a comment, an anchor, an alias or a deeper value, and writes nothing", () => {
		const value = { type: ["bug"] };
		expect(
			refusedCode(file(["query:", "  type: [feature] # mine"]), [
				{ key: "query", value, whole: true },
			]),
		).toBe("refused.value_comment");
		expect(
			refusedCode(file(["query: &q", "  type: [feature]"]), [{ key: "query", value, whole: true }]),
		).toBe("refused.value_anchor");
		expect(
			refusedCode(file(["other: &t feature", "query:", "  label: *t"]), [
				{ key: "query", value, whole: true },
			]),
		).toBe("refused.value_alias");
		expect(
			refusedCode(file(["query:", "  type:", "    deep: [feature]"]), [
				{ key: "query", value, whole: true },
			]),
		).toBe("refused.value_shape");
		expect(refusedCode(file(["query: bugs"]), [{ key: "query", value, whole: true }])).toBe(
			"refused.value_shape",
		);
		expect(
			refusedCode(file(["query: { type:", "  [feature] }"]), [
				{ key: "query", value, whole: true },
			]),
		).toBe("refused.value_multiline");
	});

	it("refuses a value that isn't a mapping of lines, numbers, booleans and lists", () => {
		expect(
			refusedCode(file([]), [{ key: "query", value: { type: [] } as never, whole: true }]),
		).toBe("invalid_input");
		expect(refusedCode(file([]), [{ key: "query", value: { "a b": "x" }, whole: true }])).toBe(
			"invalid_input",
		);
		expect(refusedCode(file([]), [{ key: "query", value: ["bug"], whole: true }])).toBe(
			"invalid_input",
		);
	});
});
