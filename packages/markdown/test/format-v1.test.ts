import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseIssue, revisionOf } from "../src/index.ts";
import { expectedPath, fixture, setStatus } from "./cases.ts";

// The complete examples of file format v1 (docs/adr/0001-file-format-v1.md).
const project = "format-v1/project";
const issue = "format-v1/ATL-42-add-email-sign-in";
const adr = fileURLToPath(new URL("../../../docs/adr/0001-file-format-v1.md", import.meta.url));

// Set SHIPFR_UPDATE_GOLDEN=1 to write a missing golden file; review it by hand before committing.
const update = process.env.SHIPFR_UPDATE_GOLDEN === "1";

/** The example the ADR shows after `<!-- fixture: <name>.md -->`, inside a four-backtick fence. */
function inlineExample(name: string): string {
	const lines = readFileSync(adr, "utf8").split("\n");
	const marker = lines.indexOf(`<!-- fixture: ${name}.md -->`);
	expect(marker, `the ADR has no example marked ${name}.md`).toBeGreaterThan(-1);
	expect(lines[marker + 1]).toMatch(/^````\w*$/);
	const end = lines.indexOf("````", marker + 2);
	expect(end).toBeGreaterThan(marker);
	return `${lines.slice(marker + 2, end).join("\n")}\n`;
}

describe("the ADR shows each example byte for byte", () => {
	it.each([project, issue])("%s", (name) => {
		expect(Buffer.from(inlineExample(name), "utf8").equals(Buffer.from(fixture(name)))).toBe(true);
	});
});

describe("the v1 examples parse with @shipfr/markdown", () => {
	it("reads the project descriptor", () => {
		const result = parseIssue(fixture(project));
		if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
		expect(result.data).toStrictEqual({
			schema_version: 1,
			uid: "019b3fa1-2ce8-7000-8000-000000000001",
			key: "ATL",
			name: "Atlas",
			description: "A trip planner, used as the ShipFR example project.",
			created_at: "2026-11-29T10:00:00Z",
			extensions: { acme: { team: "platform" } },
		});
	});

	it("reads the issue, including a key ShipFR doesn't know", () => {
		const result = parseIssue(fixture(issue));
		if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
		expect(result.status).toBe("todo");
		expect(result.data).toStrictEqual({
			schema_version: 1,
			uid: "019b3fa1-2ce8-7000-8000-000000000042",
			id: "ATL-42",
			project_uid: "019b3fa1-2ce8-7000-8000-000000000001",
			title: "Add email sign-in",
			status: "todo",
			created_at: "2026-11-29T10:05:00Z",
			blocked: true,
			blocked_reason: "Waiting for the session design review",
			priority: "high",
			assignee: "ship-cl",
			labels: ["backend", "security"],
			estimate: { value: 3, unit: "points" },
			due: "2026-12-15",
			blocked_by: ["019b3fa1-2ce8-7000-8000-000000000031"],
			reviewer: "dana",
			extensions: { acme: { cost_center: "eng-7" } },
		});
	});
});

describe("setting a v1 issue's status changes only the status value", () => {
	it("todo to in_progress", () => {
		const original = Buffer.from(fixture(issue));
		const result = setStatus(original, {
			status: "in_progress",
			expectedRevision: revisionOf(original),
		});
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		const edited = Buffer.from(result.bytes);

		const golden = expectedPath(issue);
		if (update && !existsSync(golden)) writeFileSync(golden, edited);
		expect(edited.equals(readFileSync(golden))).toBe(true);

		// Independent oracle: a plain byte replacement of the one status line.
		const from = Buffer.from("status: todo\n", "utf8");
		const at = original.indexOf(from);
		expect(original.indexOf(from, at + 1)).toBe(-1);
		const expected = Buffer.concat([
			original.subarray(0, at),
			Buffer.from("status: in_progress\n", "utf8"),
			original.subarray(at + from.length),
		]);
		expect(edited.equals(expected)).toBe(true);

		const before = parseIssue(original);
		const after = parseIssue(edited);
		if (!before.ok || !after.ok) throw new Error("the example does not parse");
		const { status: _before, ...restBefore } = before.data;
		const { status: _after, ...restAfter } = after.data;
		expect(after.status).toBe("in_progress");
		expect(restAfter).toStrictEqual(restBefore);
		expect(result.revision).toBe(revisionOf(edited));
	});
});
