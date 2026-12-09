import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { validateDescriptor } from "../src/validate-descriptor.ts";

const UID = "019b3fa1-2ce8-7000-8000-000000000001";
const BASE: Record<string, string> = {
	schema_version: "1",
	uid: `"${UID}"`,
	key: '"ATL"',
	name: '"Atlas"',
};

/** A descriptor from the base keys with `changes` applied: a string replaces a value, null removes the key. */
function validate(changes: Record<string, string | null> = {}, extra: readonly string[] = []) {
	const keys = { ...BASE, ...changes };
	const lines = Object.entries(keys)
		.filter((entry): entry is [string, string] => entry[1] !== null)
		.map(([key, value]) => `${key}: ${value}`);
	const parsed = parseSource(
		new TextEncoder().encode(["---", ...lines, ...extra, "---", ""].join("\n")),
	);
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
	return validateDescriptor(parsed);
}

const codes = (result: ReturnType<typeof validate>) =>
	result.diagnostics.map(({ code, key, severity }) => ({ code, key, severity }));

describe("a valid descriptor", () => {
	it("has no diagnostics", () => {
		expect(validate()).toStrictEqual({
			brokenKeys: new Set(),
			diagnostics: [],
			newerSchema: false,
			valid: true,
		});
	});

	it("accepts every optional key", () => {
		const result = validate(
			{
				description: '"A trip planner."',
				created_at: '"2026-11-29T10:00:00Z"',
			},
			["extensions:", "  acme:", "    team: platform", "  com.example.sync: {}"],
		);
		expect(result.diagnostics).toStrictEqual([]);
	});

	it("treats null as omitted for optional keys", () => {
		expect(
			validate({ description: "null", created_at: "~", extensions: "null" }).diagnostics,
		).toStrictEqual([]);
	});

	it("accepts fractional seconds and any UUID version", () => {
		expect(validate({ created_at: '"2026-11-29T10:00:00.123Z"' }).valid).toBe(true);
		expect(validate({ uid: '"6ba7b810-9dad-11d1-80b4-00c04fd430c8"' }).valid).toBe(true);
	});

	it("accepts any YAML string style", () => {
		expect(validate({ key: "ATL", name: "'Atlas'" }).valid).toBe(true);
	});

	it("keeps reserved keys silent", () => {
		const result = validate({}, [
			"workflow: x",
			"path_base: .",
			"repositories: []",
			"documentation: []",
			"aliases: [OLD]",
		]);
		expect(result.diagnostics).toStrictEqual([]);
	});
});

describe("required keys", () => {
	it.each(["schema_version", "uid", "key", "name"])("%s missing is an error on no line", (key) => {
		const result = validate({ [key]: null });
		expect(result.valid).toBe(false);
		expect(result.diagnostics).toStrictEqual([
			expect.objectContaining({ code: "validation.missing_key", severity: "error", key }),
		]);
		expect(result.diagnostics[0]?.line).toBeUndefined();
	});

	it.each(["schema_version", "uid", "key", "name"])("%s null is missing, on its line", (key) => {
		const result = validate({ [key]: "null" });
		expect(codes(result)).toStrictEqual([
			{ code: "validation.missing_key", key, severity: "error" },
		]);
		expect(result.diagnostics[0]?.line).toBeGreaterThan(1);
	});
});

describe("wrong types", () => {
	it.each([
		["schema_version", '"1"'],
		["schema_version", "1.5"],
		["schema_version", "true"],
		["uid", "12"],
		["key", "123"],
		["name", "2026"],
		["name", "[a, b]"],
		["description", "42"],
		["created_at", "2026"],
		["extensions", "[acme]"],
		["extensions", "acme"],
	])("%s: %s", (key, value) => {
		const result = validate({ [key]: value });
		expect(codes(result)).toStrictEqual([
			{ code: "validation.wrong_type", key, severity: "error" },
		]);
	});
});

describe("bad values", () => {
	it.each([
		["schema_version", "0"],
		["schema_version", "-1"],
		["uid", '"019B3FA1-2CE8-7000-8000-000000000001"'],
		["uid", '"019b3fa12ce870008000000000000001"'],
		["uid", '"not-a-uid"'],
		["key", '"atl"'],
		["key", '"A"'],
		["key", '"ABCDEFGHIJK"'],
		["key", '"1AT"'],
		["key", '"AT-L"'],
		["name", '""'],
		["name", '"   "'],
		["name", '"two\\nlines"'],
		["created_at", '"2026-11-29"'],
		["created_at", '"2026-11-29T10:00:00+01:00"'],
		["created_at", '"2026-11-29 10:00:00Z"'],
		["created_at", '"2026-02-30T10:00:00Z"'],
		["created_at", '"2025-02-29T10:00:00Z"'],
		["created_at", '"2026-13-01T10:00:00Z"'],
		["created_at", '"2026-11-29T24:00:00Z"'],
		["created_at", '"2026-11-29T10:60:00Z"'],
	])("%s: %s", (key, value) => {
		const result = validate({ [key]: value });
		expect(codes(result)).toStrictEqual([{ code: "validation.bad_value", key, severity: "error" }]);
	});

	it("accepts a leap day", () => {
		expect(validate({ created_at: '"2028-02-29T10:00:00Z"' }).valid).toBe(true);
	});

	it.each([["Acme"], ["1acme"], ["ac_me"], ["shipfr"]])("extension namespace %s", (namespace) => {
		const result = validate({}, ["extensions:", `  ${namespace}:`, "    x: 1"]);
		expect(codes(result)).toStrictEqual([
			{ code: "validation.bad_value", key: "extensions", severity: "error" },
		]);
	});
});

describe("unknown keys", () => {
	it("are a note on their line and keep the file valid", () => {
		const result = validate({}, ["stauts: todo", "owner: dana"]);
		expect(result.valid).toBe(true);
		expect(result.diagnostics).toStrictEqual([
			expect.objectContaining({
				code: "metadata.unknown_key",
				severity: "note",
				key: "stauts",
				line: 6,
			}),
			expect.objectContaining({
				code: "metadata.unknown_key",
				severity: "note",
				key: "owner",
				line: 7,
			}),
		]);
	});

	it("are not mistaken for object properties", () => {
		const result = validate({}, ["toString: x", "constructor: y"]);
		expect(result.diagnostics.map((d) => d.key)).toStrictEqual(["toString", "constructor"]);
	});
});

describe("a newer schema", () => {
	it("is read-only, reported as a warning, and still valid as far as v1 goes", () => {
		const result = validate({ schema_version: "2" }, ["workflow_v2: {}"]);
		expect(result.newerSchema).toBe(true);
		expect(result.valid).toBe(true);
		expect(codes(result)).toStrictEqual([
			{ code: "schema.unsupported", key: "schema_version", severity: "warning" },
		]);
		expect(result.diagnostics[0]?.line).toBe(2);
	});

	it("still reports v1 errors in the keys it shares", () => {
		const result = validate({ schema_version: "3", key: '"x"' });
		expect(codes(result)).toStrictEqual([
			{ code: "validation.bad_value", key: "key", severity: "error" },
			{ code: "schema.unsupported", key: "schema_version", severity: "warning" },
		]);
	});
});

it("orders errors before warnings and notes, each by line", () => {
	const result = validate({ name: '""', schema_version: "2" }, ["zz: 1"]);
	expect(result.diagnostics.map((d) => d.severity)).toStrictEqual(["error", "warning"]);
	const notes = validate({ name: '""' }, ["zz: 1"]);
	expect(notes.diagnostics.map((d) => d.code)).toStrictEqual([
		"validation.bad_value",
		"metadata.unknown_key",
	]);
});

it("names the found value in each message", () => {
	expect(validate({ key: '"atl"' }).diagnostics[0]?.message).toBe(
		'`key` must be 2 to 10 characters: an uppercase letter, then uppercase letters or digits (ATL); found "atl".',
	);
});

describe("forked_from (ADR 0034)", () => {
	const OLD = "019b3fa1-2ce8-7000-8000-0000000000f0";
	const item = (uid: string, at = '"2026-12-01T09:00:00Z"') => [
		`  - uid: "${uid}"`,
		`    at: ${at}`,
	];

	it("accepts a list of former uids, newest first", () => {
		const result = validate({}, [
			"forked_from:",
			...item(OLD),
			...item("019b3fa1-2ce8-7000-8000-0000000000f9", '"2026-11-01T09:00:00Z"'),
		]);
		expect(result.diagnostics).toStrictEqual([]);
		expect(result.valid).toBe(true);
	});

	it("reads an empty list as none (ADR 0001)", () => {
		const result = validate({}, ["forked_from: []"]);
		expect(result.diagnostics).toStrictEqual([]);
		expect(result.valid).toBe(true);
	});

	it.each([
		["a string", [`forked_from: "${OLD}"`]],
		["an item without at", ["forked_from:", `  - uid: "${OLD}"`]],
		["an item whose uid isn't one", ["forked_from:", ...item("not-a-uid")]],
		["an item whose at isn't a time", ["forked_from:", ...item(OLD, '"yesterday"')]],
	])("refuses %s", (_name, extra) => {
		const result = validate({}, extra);
		expect(result.valid).toBe(false);
		expect(codes(result).map((c) => c.key)).toContain("forked_from");
	});

	it("keeps an item's other keys as written, as anywhere in a file (ADR 0001)", () => {
		const result = validate({}, ["forked_from:", ...item(OLD), "    by: dana"]);
		expect(result.valid).toBe(true);
		expect(codes(result).filter((c) => c.severity !== "note")).toStrictEqual([]);
	});

	it("refuses its own uid: a fork always has a new one", () => {
		const result = validate({}, ["forked_from:", ...item(UID)]);
		expect(result.valid).toBe(false);
		expect(codes(result)).toStrictEqual([
			{ code: "validation.bad_value", key: "forked_from", severity: "error" },
		]);
		expect(result.brokenKeys.has("forked_from")).toBe(false);
	});
});
