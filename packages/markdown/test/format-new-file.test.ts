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
});
