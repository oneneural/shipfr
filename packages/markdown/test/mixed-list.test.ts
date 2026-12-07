import { describe, expect, it } from "vitest";
import { editSource, type ListItem, parseIssue, revisionOf } from "../src/index.ts";

// ADR 0013: `blocked_by` lists UIDs and mappings of project_uid and issue_uid. Adding an entry keeps the list's own
// style; removing one deletes only its lines or text. Every other byte stays.

const A = "019b3fa1-2ce8-7000-8000-000000000044";
const B = "019b3fa1-2ce8-7000-8000-000000000045";
const P = "019b3fa1-2ce8-7000-8000-000000000200";
const I = "019b3fa1-2ce8-7000-8000-000000000207";
const CROSS = { project_uid: P, issue_uid: I };

function file(frontmatter: string[], newline = "\n"): string {
	return ["---", "schema_version: 1", 'title: "T"', ...frontmatter, "---", "", "Body.", ""].join(
		newline,
	);
}

function edited(text: string, value: readonly ListItem[] | null): string {
	const bytes = new TextEncoder().encode(text);
	const result = editSource(bytes, {
		fields: [{ key: "blocked_by", value }],
		expectedRevision: revisionOf(bytes),
	});
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return new TextDecoder().decode(result.bytes);
}

describe("a mixed blocked_by list (ADR 0013)", () => {
	it("appends a block mapping to a block list, the dash at the first item's indent", () => {
		const before = file(["blocked_by:", `  - "${A}"`]);
		expect(edited(before, [A, CROSS])).toBe(
			file(["blocked_by:", `  - "${A}"`, `  - project_uid: ${P}`, `    issue_uid: ${I}`]),
		);
		// Unindented, as YAML allows: the mapping lines up with its dash.
		const flush = file(["blocked_by:", `- ${A}`]);
		expect(edited(flush, [A, CROSS])).toBe(
			file(["blocked_by:", `- ${A}`, `- project_uid: ${P}`, `  issue_uid: ${I}`]),
		);
	});

	it("appends a flow mapping to a flow list", () => {
		const before = file([`blocked_by: ["${A}"]`]);
		expect(edited(before, [A, CROSS])).toBe(
			file([`blocked_by: ["${A}", { project_uid: ${P}, issue_uid: ${I} }]`]),
		);
	});

	it("starts a block list when there is none, and keeps a file's CRLF", () => {
		expect(edited(file([]), [CROSS])).toBe(
			file(["blocked_by:", `  - project_uid: ${P}`, `    issue_uid: ${I}`]),
		);
		const crlf = file(["blocked_by:", `  - ${A}`], "\r\n");
		expect(edited(crlf, [A, CROSS])).toBe(
			file(["blocked_by:", `  - ${A}`, `  - project_uid: ${P}`, `    issue_uid: ${I}`], "\r\n"),
		);
	});

	it("removes a block mapping's lines and a flow mapping's text, and nothing else", () => {
		const block = file([
			"blocked_by:",
			`  - project_uid: "${P}"`,
			`    issue_uid: "${I}"`,
			`  - "${A}"`,
			"priority: high",
		]);
		expect(edited(block, [A])).toBe(file(["blocked_by:", `  - "${A}"`, "priority: high"]));
		const flow = file([`blocked_by: [${A}, { project_uid: ${P}, issue_uid: ${I} }, ${B}]`]);
		expect(edited(flow, [A, B])).toBe(file([`blocked_by: [${A}, ${B}]`]));
	});

	it("keeps a mapping as written, in either style or key order, when a string goes or comes", () => {
		const block = file([
			"blocked_by:",
			`  - { issue_uid: ${I}, project_uid: ${P} }`,
			`  - ${A}`,
			`  - issue_uid: ${I}`,
			`    project_uid: ${P}`,
		]);
		// The same entries in another key order: nothing to write.
		expect(edited(block, [CROSS, A, CROSS])).toBe(block);
		expect(edited(block, [CROSS, A, CROSS, B])).toBe(
			file([
				"blocked_by:",
				`  - { issue_uid: ${I}, project_uid: ${P} }`,
				`  - ${A}`,
				`  - issue_uid: ${I}`,
				`    project_uid: ${P}`,
				`  - ${B}`,
			]),
		);
		expect(edited(block, [CROSS, CROSS])).toBe(
			file([
				"blocked_by:",
				`  - { issue_uid: ${I}, project_uid: ${P} }`,
				`  - issue_uid: ${I}`,
				`    project_uid: ${P}`,
			]),
		);
	});

	it("reads ADR 0013's both forms back as the values written", () => {
		const block = edited(file(["blocked_by:", `  - ${A}`]), [A, CROSS]);
		const read = parseIssue(new TextEncoder().encode(block));
		expect(read.ok && read.data.blocked_by).toStrictEqual([A, CROSS]);
	});

	it("still refuses a comment inside the list, or a nested mapping", () => {
		for (const lines of [
			["blocked_by:", `  - project_uid: ${P} # web`, `    issue_uid: ${I}`],
			["blocked_by:", "  - project_uid:", `      nested: ${P}`],
		]) {
			const bytes = new TextEncoder().encode(file(lines));
			const result = editSource(bytes, {
				fields: [{ key: "blocked_by", value: [A] }],
				expectedRevision: revisionOf(bytes),
			});
			expect(result.ok).toBe(false);
		}
	});
});
