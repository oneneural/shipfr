import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { validateIssue } from "../src/validate-issue.ts";

const BASE: Record<string, string> = {
	schema_version: "1",
	uid: '"019b3fa1-2ce8-7000-8000-000000000042"',
	id: '"ATL-42"',
	project_uid: '"019b3fa1-2ce8-7000-8000-000000000001"',
	title: '"Add email sign-in"',
	status: "todo",
	created_at: '"2026-11-29T10:05:00Z"',
};

/** An issue from the base keys with `changes` applied: a string replaces a value, null removes the key. */
function validate(changes: Record<string, string | null> = {}) {
	const lines = Object.entries({ ...BASE, ...changes })
		.filter((entry): entry is [string, string] => entry[1] !== null)
		.map(([key, value]) => `${key}: ${value}`);
	const parsed = parseSource(new TextEncoder().encode(["---", ...lines, "---", ""].join("\n")));
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
	return validateIssue(parsed);
}

const codes = (result: ReturnType<typeof validate>) =>
	result.diagnostics.map(({ code, key, severity }) => ({ code, key, severity }));

const error = (code: string, key: string) => ({ code, key, severity: "error" });

describe("a valid issue", () => {
	it("needs only the seven required keys", () => {
		expect(validate()).toStrictEqual({
			brokenKeys: new Set(),
			diagnostics: [],
			newerSchema: false,
			valid: true,
		});
	});

	it("accepts every optional key in its form", () => {
		const result = validate({
			blocked: "true",
			blocked_reason: '"Waiting for review"',
			priority: "urgent",
			assignee: '"ship-cl"',
			labels: "[backend, security]",
			estimate: "{ value: 2.5, unit: hours }",
			due: '"2024-02-29"',
			blocked_by: '["019b3fa1-2ce8-7000-8000-000000000031"]',
			extensions: "{ acme: { cost: 1 } }",
		});
		expect(result.diagnostics).toStrictEqual([]);
	});

	it.each([
		"blocked",
		"blocked_reason",
		"priority",
		"assignee",
		"labels",
		"estimate",
		"due",
		"blocked_by",
	])("treats a null %s as omitted", (key) => {
		expect(validate({ [key]: "null" }).diagnostics).toStrictEqual([]);
	});

	it("treats empty lists as omitted", () => {
		expect(validate({ labels: "[]", blocked_by: "[]" }).diagnostics).toStrictEqual([]);
	});

	// `type`, `parent_uid` and `milestone_uid` were reserved until ADR 0017 gave them a meaning (SHIP-282.5, SHIP-282.6).
	it("keeps reserved keys silently", () => {
		const reserved = ["cycle_uid", "release_uid", "updated_at", "aliases"];
		expect(
			validate(Object.fromEntries(reserved.map((key) => [key, '"x"']))).diagnostics,
		).toStrictEqual([]);
	});

	it("takes any list of strings as `documents`: what each names is checked where links resolve (SHIP-13.4)", () => {
		expect(validate({ documents: '["docs/a.md", "../x.md", ""]' }).diagnostics).toStrictEqual([]);
		expect(validate({ documents: "[]" }).diagnostics).toStrictEqual([]);
		expect(validate({ documents: "null" }).diagnostics).toStrictEqual([]);
	});

	it("refuses `documents` that is not a list of strings (ADR 0010)", () => {
		for (const wrong of ['"docs/a.md"', "[1]", "{a: b}"]) {
			expect(validate({ documents: wrong }).diagnostics).toMatchObject([
				{ code: "validation.wrong_type", severity: "error", key: "documents" },
			]);
		}
	});
});

describe("required keys", () => {
	it.each(["uid", "id", "project_uid", "title", "status", "created_at"])(
		"%s missing or null is validation.missing_key",
		(key) => {
			expect(codes(validate({ [key]: null }))).toStrictEqual([
				error("validation.missing_key", key),
			]);
			expect(codes(validate({ [key]: "null" }))).toStrictEqual([
				error("validation.missing_key", key),
			]);
		},
	);
});

describe("values", () => {
	it.each([
		["id", "42", "validation.wrong_type"],
		["id", '"ATL-042"', "validation.bad_value"],
		["id", '"ATL-0"', "validation.bad_value"],
		["id", '"atl-42"', "validation.bad_value"],
		["id", '"ATL42"', "validation.bad_value"],
		["uid", '"019B3FA1-2CE8-7000-8000-000000000042"', "validation.bad_value"],
		["project_uid", '"atlas"', "validation.bad_value"],
		["title", "2026", "validation.wrong_type"],
		["title", '"two\\nlines"', "validation.bad_value"],
		["title", '"  "', "validation.bad_value"],
		["status", '"In Progress"', "validation.bad_value"],
		["status", "doing", "validation.bad_value"],
		["status", "1", "validation.wrong_type"],
		["created_at", '"2026-11-29"', "validation.bad_value"],
		["created_at", '"2026-11-29T10:05:00+01:00"', "validation.bad_value"],
		["blocked", '"yes"', "validation.wrong_type"],
		["blocked_reason", "[a]", "validation.wrong_type"],
		["priority", "p1", "validation.bad_value"],
		["priority", "1", "validation.wrong_type"],
		["assignee", '""', "validation.bad_value"],
		["assignee", "[a, b]", "validation.wrong_type"],
		["labels", "backend", "validation.wrong_type"],
		["labels", "[1]", "validation.wrong_type"],
		["labels", '[""]', "validation.bad_value"],
		["estimate", "3", "validation.wrong_type"],
		["estimate", "{ value: 3 }", "validation.bad_value"],
		["estimate", "{ unit: points }", "validation.bad_value"],
		["estimate", "{ value: 0, unit: points }", "validation.bad_value"],
		["estimate", "{ value: -1, unit: points }", "validation.bad_value"],
		["estimate", '{ value: "3", unit: points }', "validation.bad_value"],
		["estimate", "{ value: 3, unit: weeks }", "validation.bad_value"],
		["estimate", "{ value: 3, unit: points, note: x }", "validation.bad_value"],
		["due", '"2026-02-30"', "validation.bad_value"],
		["due", '"2026-12-1"', "validation.bad_value"],
		["due", "20261215", "validation.wrong_type"],
		["blocked_by", '"019b3fa1-2ce8-7000-8000-000000000031"', "validation.wrong_type"],
		["blocked_by", '["ATL-31"]', "validation.bad_value"],
		["blocked_by", "[31]", "validation.wrong_type"],
		["extensions", "{ shipfr: { x: 1 } }", "validation.bad_value"],
		["extensions", "[acme]", "validation.wrong_type"],
	])("%s: %s is %s", (key, value, code) => {
		const result = validate({ [key]: value });
		expect(codes(result)).toStrictEqual([error(code, key)]);
		expect(result.valid).toBe(false);
		expect(result.brokenKeys).toStrictEqual(new Set([key]));
	});

	it("names the line of the key and the value it found", () => {
		const [diagnostic] = validate({ status: "doing" }).diagnostics;
		expect(diagnostic).toStrictEqual({
			code: "validation.bad_value",
			severity: "error",
			message: '`status` must be one of todo, in_progress, review, done, canceled; found "doing".',
			key: "status",
			line: 7,
		});
	});
});

describe("schema and unknown keys", () => {
	it("notes an unknown key and stays valid", () => {
		const result = validate({ stauts: "done" });
		expect(codes(result)).toStrictEqual([
			{ code: "metadata.unknown_key", key: "stauts", severity: "note" },
		]);
		expect(result.valid).toBe(true);
	});

	it("shows a newer schema read-only, without unknown-key notes, still checking shared keys", () => {
		const result = validate({ schema_version: "2", workflow_state: "triage", status: "waiting" });
		expect(result.newerSchema).toBe(true);
		expect(codes(result)).toStrictEqual([
			error("validation.bad_value", "status"),
			{ code: "schema.unsupported", key: "schema_version", severity: "warning" },
		]);
		expect(result.diagnostics[1]?.message).toBe(
			"The issue uses schema_version 2; this ShipFR supports 1. It is shown read-only and never written.",
		);
	});

	it.each([
		[null, "validation.missing_key"],
		['"1"', "validation.wrong_type"],
		["1.5", "validation.wrong_type"],
		["0", "validation.bad_value"],
	])("schema_version %s is %s", (value, code) => {
		expect(codes(validate({ schema_version: value }))).toStrictEqual([
			error(code, "schema_version"),
		]);
	});
});
