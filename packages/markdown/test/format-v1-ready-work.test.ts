import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseIssue } from "../src/index.ts";
import { fixture } from "./cases.ts";

// The examples of cross-project dependencies (docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md).
const waiting = "format-v1-ready-work/ATL-46-open-a-shared-trip-in-the-web-app";
const target = "format-v1-ready-work/WEB-7-serve-shared-trip-pages";
const sameProjectTarget = "format-v1-workflows/ATL-44-share-a-trip-by-link";
const adr = fileURLToPath(
	new URL(
		"../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md",
		import.meta.url,
	),
);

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

function parsed(name: string): Readonly<Record<string, unknown>> {
	const result = parseIssue(fixture(name));
	if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
	return result.data;
}

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Entry =
	| { readonly kind: "same"; readonly issue_uid: string }
	| { readonly kind: "other"; readonly project_uid: string; readonly issue_uid: string };

/**
 * An independent reading of the ADR's rule for `blocked_by` entries: a canonical UID, or a mapping of exactly
 * `project_uid` and `issue_uid`, each a canonical UID; anything else is null. The task that builds cross-project
 * dependencies puts the real rule in core; this stays as its oracle.
 */
function entry(value: unknown): Entry | null {
	if (typeof value === "string") return UID.test(value) ? { kind: "same", issue_uid: value } : null;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	const { project_uid, issue_uid } = record;
	if (keys.join(",") !== "issue_uid,project_uid") return null;
	if (typeof project_uid !== "string" || typeof issue_uid !== "string") return null;
	if (!UID.test(project_uid) || !UID.test(issue_uid)) return null;
	return { kind: "other", project_uid, issue_uid };
}

describe("ADR 0013 shows each issue example byte for byte", () => {
	it.each([waiting, target])("%s", (name) => {
		expect(Buffer.from(inlineExample(name), "utf8").equals(Buffer.from(fixture(name)))).toBe(true);
	});
});

describe("the ADR 0013 examples parse with @shipfr/markdown", () => {
	it("reads the issue with a same-project and a cross-project entry", () => {
		expect(parsed(waiting)).toStrictEqual({
			schema_version: 1,
			uid: "019b3fa1-2ce8-7000-8000-000000000046",
			id: "ATL-46",
			project_uid: "019b3fa1-2ce8-7000-8000-000000000001",
			title: "Open a shared trip in the web app",
			status: "todo",
			created_at: "2026-12-03T10:00:00Z",
			priority: "high",
			blocked_by: [
				"019b3fa1-2ce8-7000-8000-000000000044",
				{
					project_uid: "019b3fa1-2ce8-7000-8000-000000000200",
					issue_uid: "019b3fa1-2ce8-7000-8000-000000000207",
				},
			],
		});
	});

	it("reads the issue it waits on in the other project", () => {
		expect(parsed(target)).toStrictEqual({
			schema_version: 1,
			uid: "019b3fa1-2ce8-7000-8000-000000000207",
			id: "WEB-7",
			project_uid: "019b3fa1-2ce8-7000-8000-000000000200",
			title: "Serve shared trip pages",
			status: "done",
			created_at: "2026-12-01T09:30:00Z",
		});
	});

	it("each entry has one of the two forms, and names the example it says it does", () => {
		const data = parsed(waiting);
		const entries = (data.blocked_by as readonly unknown[]).map(entry);
		const web = parsed(target);
		const atl44 = parsed(sameProjectTarget);
		expect(entries).toStrictEqual([
			{ kind: "same", issue_uid: atl44.uid },
			{ kind: "other", project_uid: web.project_uid, issue_uid: web.uid },
		]);
		// The same-project entry is in ATL-46's own project; the mapping names another one.
		expect(atl44.project_uid).toBe(data.project_uid);
		expect(web.project_uid).not.toBe(data.project_uid);
	});
});

describe("the entry oracle follows the ADR's rule breaks", () => {
	it.each([
		["a non-canonical UID", "019B3FA1-2CE8-7000-8000-000000000044"],
		["a readable ID", "WEB-7"],
		["a number", 7],
		["a list", ["019b3fa1-2ce8-7000-8000-000000000044"]],
		["a mapping without issue_uid", { project_uid: "019b3fa1-2ce8-7000-8000-000000000200" }],
		[
			"a mapping with another key",
			{
				project_uid: "019b3fa1-2ce8-7000-8000-000000000200",
				issue_uid: "019b3fa1-2ce8-7000-8000-000000000207",
				note: "x",
			},
		],
		[
			"a mapping with a readable ID",
			{ project_uid: "019b3fa1-2ce8-7000-8000-000000000200", issue_uid: "WEB-7" },
		],
	])("refuses %s", (_, value) => {
		expect(entry(value)).toBeNull();
	});

	it("reads a mapping in flow style the same", () => {
		const text = [
			"---",
			"blocked_by:",
			"  - { project_uid: 019b3fa1-2ce8-7000-8000-000000000200, issue_uid: 019b3fa1-2ce8-7000-8000-000000000207 }",
			"---",
			"",
		].join("\n");
		const result = parseIssue(new TextEncoder().encode(text));
		if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
		expect((result.data.blocked_by as readonly unknown[]).map(entry)).toStrictEqual([
			{
				kind: "other",
				project_uid: "019b3fa1-2ce8-7000-8000-000000000200",
				issue_uid: "019b3fa1-2ce8-7000-8000-000000000207",
			},
		]);
	});
});
