import { describe, expect, it } from "vitest";
import { editSource, type FieldValue, parseIssue, revisionOf } from "../src/index.ts";

// ADR 0031: `duplicate_of` holds one link entry, a UID or a mapping of project_uid and issue_uid. A new one is one
// line; a change between the two forms replaces the value in place; every other byte stays.

const A = "019b3fa1-2ce8-7000-8000-000000000044";
const P = "019b3fa1-2ce8-7000-8000-000000000200";
const I = "019b3fa1-2ce8-7000-8000-000000000207";
const CROSS = { project_uid: P, issue_uid: I };

function file(frontmatter: string[], newline = "\n"): string {
	return ["---", "schema_version: 1", 'title: "T"', ...frontmatter, "---", "", "Body.", ""].join(
		newline,
	);
}

function edited(text: string, field: FieldValue): string {
	const bytes = new TextEncoder().encode(text);
	const result = editSource(bytes, { fields: [field], expectedRevision: revisionOf(bytes) });
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return new TextDecoder().decode(result.bytes);
}

describe("duplicate_of (ADR 0031)", () => {
	it("is inserted as one line: a quoted UID, or a flow mapping", () => {
		expect(edited(file([]), { key: "duplicate_of", value: A, quote: true })).toBe(
			file([`duplicate_of: "${A}"`]),
		);
		expect(edited(file([]), { key: "duplicate_of", value: CROSS })).toBe(
			file([`duplicate_of: { project_uid: ${P}, issue_uid: ${I} }`]),
		);
	});

	it("goes from a UID to a mapping in place with replaceScalar, a comment after it kept", () => {
		const before = file([`duplicate_of: "${A}" # the first report`, "priority: low"]);
		expect(edited(before, { key: "duplicate_of", value: CROSS, replaceScalar: true })).toBe(
			file([
				`duplicate_of: { project_uid: ${P}, issue_uid: ${I} } # the first report`,
				"priority: low",
			]),
		);
		const bytes = new TextEncoder().encode(before);
		const refused = editSource(bytes, {
			fields: [{ key: "duplicate_of", value: CROSS }],
			expectedRevision: revisionOf(bytes),
		});
		expect(refused.ok).toBe(false);
	});

	it("goes from a mapping, block or flow, to a UID with replaceCollection", () => {
		const block = file([
			"duplicate_of:",
			`  project_uid: ${P}`,
			`  issue_uid: ${I}`,
			"priority: low",
		]);
		expect(
			edited(block, { key: "duplicate_of", value: A, quote: true, replaceCollection: true }),
		).toBe(file([`duplicate_of: "${A}"`, "priority: low"]));
		const flow = file([`duplicate_of: {project_uid: ${P}, issue_uid: ${I}}`]);
		expect(
			edited(flow, { key: "duplicate_of", value: A, quote: true, replaceCollection: true }),
		).toBe(file([`duplicate_of: "${A}"`]));
	});

	it("keeps a mapping's form when only its values change, and clears to null", () => {
		const other = "019b3fa1-2ce8-7000-8000-000000000208";
		const block = file(["duplicate_of:", `  project_uid: ${P}`, `  issue_uid: ${I}`]);
		expect(
			edited(block, { key: "duplicate_of", value: { project_uid: P, issue_uid: other } }),
		).toBe(file(["duplicate_of:", `  project_uid: ${P}`, `  issue_uid: ${other}`]));
		expect(edited(block, { key: "duplicate_of", value: null })).toBe(file(["duplicate_of: null"]));
	});

	it("reads both forms back as the values written", () => {
		const text = edited(file([]), { key: "duplicate_of", value: CROSS });
		const parsed = parseIssue(new TextEncoder().encode(text));
		expect(parsed.ok && parsed.data.duplicate_of).toStrictEqual(CROSS);
	});

	it("gives an empty blocked_by that is there a flow list when a mapping is added (ADR 0013)", () => {
		for (const empty of ["blocked_by:", "blocked_by: []", "blocked_by: null"]) {
			expect(edited(file([empty]), { key: "blocked_by", value: [CROSS] })).toBe(
				file([`blocked_by: [{ project_uid: ${P}, issue_uid: ${I} }]`]),
			);
		}
	});
});
