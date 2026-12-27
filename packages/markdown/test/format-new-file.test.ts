import { describe, expect, it } from "vitest";
import { formatNewFile, parseSource } from "../src/index.ts";

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe("formatNewFile", () => {
	it("writes the v1 descriptor shape: LF, no BOM, final newline, quoted where asked", () => {
		const bytes = formatNewFile([
			{ key: "schema_version", value: 1 },
			{ key: "uid", value: "019b3fa1-2ce8-7000-8000-000000000001", quote: true },
			{ key: "key", value: "ATL", quote: true },
			{ key: "name", value: "Atlas", quote: true },
			{ key: "created_at", value: "2026-11-29T10:00:00Z", quote: true },
		]);
		expect(decode(bytes)).toBe(
			[
				"---",
				"schema_version: 1",
				'uid: "019b3fa1-2ce8-7000-8000-000000000001"',
				'key: "ATL"',
				'name: "Atlas"',
				'created_at: "2026-11-29T10:00:00Z"',
				"---",
				"",
			].join("\n"),
		);
		expect(bytes[0]).toBe(0x2d);
	});

	it.each([
		"true",
		"null",
		"~",
		"1",
		"0x1F",
		"a: b",
		"#x",
		"x #y",
		" leading",
		"trailing ",
		"",
		"'quoted'",
		'"double"',
		"- item",
		"[x]",
		"{a: 1}",
		"*alias",
		"&anchor",
		"!tag",
		"%directive",
		"@at",
		"`tick",
		"Café 東京 🚀",
		"line\nbreak",
		"tab\there",
		"back\\slash",
		"---",
	])("reads %j back as the same string", (value) => {
		const result = parseSource(formatNewFile([{ key: "name", value }]));
		expect(result.ok && result.data.name).toBe(value);
	});

	it("writes plain strings plain", () => {
		expect(decode(formatNewFile([{ key: "status", value: "todo" }]))).toBe(
			"---\nstatus: todo\n---\n",
		);
	});

	it("writes numbers, booleans and null", () => {
		const result = parseSource(
			formatNewFile([
				{ key: "a", value: 3 },
				{ key: "b", value: true },
				{ key: "c", value: null },
			]),
		);
		expect(result.ok && { ...result.data }).toStrictEqual({ a: 3, b: true, c: null });
	});

	it("adds the body, ending it with a newline", () => {
		expect(decode(formatNewFile([{ key: "a", value: 1 }], "Hello"))).toBe(
			"---\na: 1\n---\nHello\n",
		);
		expect(decode(formatNewFile([{ key: "a", value: 1 }], "Hi\n"))).toBe("---\na: 1\n---\nHi\n");
	});

	it("refuses keys that are not plain", () => {
		expect(() => formatNewFile([{ key: "a b", value: 1 }])).toThrow(/not a plain key/);
		expect(() => formatNewFile([{ key: "Key", value: 1 }])).toThrow(/not a plain key/);
	});

	it("refuses numbers that YAML can't hold", () => {
		expect(() => formatNewFile([{ key: "a", value: Number.NaN }])).toThrow(/finite/);
	});

	it("writes a list as a block list, each item plain when it reads back, else double-quoted", () => {
		const labels = ["backend", "no", "a, b", "#x", "- dash", "Café", "true"];
		const bytes = formatNewFile([{ key: "labels", value: labels }]);
		expect(decode(bytes)).toBe(
			[
				"---",
				"labels:",
				"  - backend",
				'  - "no"',
				"  - a, b",
				'  - "#x"',
				'  - "- dash"',
				"  - Café",
				'  - "true"',
				"---",
				"",
			].join("\n"),
		);
		const result = parseSource(bytes);
		expect(result.ok && result.data.labels).toStrictEqual(labels);
	});

	it("writes a mapping as a block mapping, in the given key order", () => {
		const bytes = formatNewFile([{ key: "estimate", value: { value: 2.5, unit: "days" } }]);
		expect(decode(bytes)).toBe("---\nestimate:\n  value: 2.5\n  unit: days\n---\n");
		const result = parseSource(bytes);
		expect(result.ok && result.data.estimate).toStrictEqual({ value: 2.5, unit: "days" });
	});

	it("writes a list of mappings as `doc mount` appends one, each item's keys in order", () => {
		const bytes = formatNewFile([
			{
				key: "documentation",
				value: [
					{ key: "docs", path: "docs" },
					{ key: "decisions", path: "decisions" },
				],
			},
		]);
		expect(decode(bytes)).toBe(
			"---\ndocumentation:\n  - key: docs\n    path: docs\n  - key: decisions\n    path: decisions\n---\n",
		);
		const result = parseSource(bytes);
		expect(result.ok && result.data.documentation).toStrictEqual([
			{ key: "docs", path: "docs" },
			{ key: "decisions", path: "decisions" },
		]);
		expect(decode(formatNewFile([{ key: "a", value: [{ path: "x: y" }] }]))).toBe(
			'---\na:\n  - path: "x: y"\n---\n',
		);
		expect(() => formatNewFile([{ key: "a", value: [{}] }])).toThrow(/empty/);
		expect(() => formatNewFile([{ key: "a", value: [{ "a b": "x" }] }])).toThrow(/not a plain key/);
	});

	it("writes a list that holds strings and mappings, as ADR 0013's link entries", () => {
		const value = ["u-1", { project_uid: "p-1", issue_uid: "u-2" }, "u-3"];
		expect(decode(formatNewFile([{ key: "blocked_by", value, quote: true }]))).toBe(
			'---\nblocked_by:\n  - "u-1"\n  - project_uid: "p-1"\n    issue_uid: "u-2"\n  - "u-3"\n---\n',
		);
	});

	it("refuses an empty list or mapping and mapping keys that are not plain", () => {
		expect(() => formatNewFile([{ key: "labels", value: [] }])).toThrow(/empty/);
		expect(() => formatNewFile([{ key: "estimate", value: {} }])).toThrow(/empty/);
		expect(() => formatNewFile([{ key: "estimate", value: { "a b": 1 } }])).toThrow(
			/not a plain key/,
		);
	});

	it("writes the body's line breaks as LF and reads it back as given", () => {
		const body = "## Goal\r\n\r\nPasskeys.\r\n";
		const bytes = formatNewFile([{ key: "a", value: 1 }], body);
		expect(decode(bytes)).toBe("---\na: 1\n---\n## Goal\n\nPasskeys.\n");
		const result = parseSource(bytes);
		expect(result.ok && result.body).toBe("## Goal\n\nPasskeys.\n");
	});

	it("keeps a body holding delimiter lines, fences and frontmatter-like text as the body", () => {
		const body = "\n---\nstatus: done\n---\n\n```yaml\n---\n```\n";
		const result = parseSource(formatNewFile([{ key: "status", value: "todo" }], body));
		expect(result.ok && result.body).toBe(body);
		expect(result.ok && result.data.status).toBe("todo");
	});

	it("writes an empty body as nothing after the closing line", () => {
		expect(decode(formatNewFile([{ key: "a", value: 1 }], ""))).toBe("---\na: 1\n---\n");
	});

	it("writes a new v1 issue with every M1 field, as ADR 0001's example does", () => {
		const bytes = formatNewFile(
			[
				{ key: "schema_version", value: 1 },
				{ key: "uid", value: "019b3fa1-2ce8-7000-8000-000000000042", quote: true },
				{ key: "id", value: "ATL-42", quote: true },
				{ key: "project_uid", value: "019b3fa1-2ce8-7000-8000-000000000001", quote: true },
				{ key: "title", value: "Add email sign-in", quote: true },
				{ key: "status", value: "todo" },
				{ key: "created_at", value: "2026-11-29T10:05:00Z", quote: true },
				{ key: "priority", value: "high" },
				{ key: "assignee", value: "ship-cl", quote: true },
				{ key: "labels", value: ["backend", "security"] },
				{ key: "estimate", value: { value: 3, unit: "points" } },
				{ key: "due", value: "2026-12-15", quote: true },
			],
			"## Goal\n",
		);
		expect(decode(bytes)).toBe(
			[
				"---",
				"schema_version: 1",
				'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
				'id: "ATL-42"',
				'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
				'title: "Add email sign-in"',
				"status: todo",
				'created_at: "2026-11-29T10:05:00Z"',
				"priority: high",
				'assignee: "ship-cl"',
				"labels:",
				"  - backend",
				"  - security",
				"estimate:",
				"  value: 3",
				"  unit: points",
				'due: "2026-12-15"',
				"---",
				"## Goal",
				"",
			].join("\n"),
		);
	});
});

describe("formatNewFile nested mappings", () => {
	it("writes an extensions namespace as ADR 0017's imported issue does, every string quoted", () => {
		const bytes = formatNewFile([
			{ key: "blocked_by", value: ["1ee45219-b016-5d00-9a31-c53ed9a7a18f"], quote: true },
			{
				key: "extensions",
				value: {
					backlog: {
						updated_date: "2026-12-02T20:38:48Z",
						ordinal: 293000,
						archived: true,
						references: ["decision-33"],
						config: { statuses: ["To Do"] },
					},
				},
				quote: true,
			},
		]);
		expect(new TextDecoder().decode(bytes)).toBe(
			[
				"---",
				"blocked_by:",
				'  - "1ee45219-b016-5d00-9a31-c53ed9a7a18f"',
				"extensions:",
				"  backlog:",
				'    updated_date: "2026-12-02T20:38:48Z"',
				"    ordinal: 293000",
				"    archived: true",
				"    references:",
				'      - "decision-33"',
				"    config:",
				"      statuses:",
				'        - "To Do"',
				"---",
				"",
			].join("\n"),
		);
	});

	it("refuses an empty nested list or mapping", () => {
		expect(() => formatNewFile([{ key: "e", value: { a: [] } }])).toThrow(/empty/);
		expect(() => formatNewFile([{ key: "e", value: { a: {} } }])).toThrow(/empty/);
	});
});
