import { describe, expect, it } from "vitest";
import { editSource, type FieldValue, parseIssue, revisionOf } from "../src/index.ts";

// ADR 0031: a release's `source` and `shipped`, written at ship, are inserted one entry per line (`block`), as the
// ADR's example shows them. Without `block`, a new list of strings or mapping stays on one line.

const U1 = "019b3fa1-2ce8-7000-8000-000000000042";
const U2 = "019b3fa1-2ce8-7000-8000-000000000046";
const COMMIT = "9f2c4e1d0a7b3c5e8f6a1b2c3d4e5f6a7b8c9d0e";

function file(frontmatter: string[], newline = "\n"): string {
	return ["---", "schema_version: 1", "status: planned", ...frontmatter, "---", ""].join(newline);
}

function edited(text: string, fields: FieldValue[]): string {
	const bytes = new TextEncoder().encode(text);
	const result = editSource(bytes, { fields, expectedRevision: revisionOf(bytes) });
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return new TextDecoder().decode(result.bytes);
}

describe("inserting a list or mapping in block style", () => {
	it("writes a mapping and a list one entry per line, read back as the values given", () => {
		const out = edited(file([]), [
			{ key: "source", value: { repository: "app", commit: COMMIT }, block: true },
			{ key: "shipped", value: [U1, U2], block: true },
		]);
		expect(out).toBe(
			file([
				"source:",
				"  repository: app",
				`  commit: ${COMMIT}`,
				"shipped:",
				`  - ${U1}`,
				`  - ${U2}`,
			]),
		);
		const parsed = parseIssue(new TextEncoder().encode(out));
		expect(parsed.ok && parsed.data).toMatchObject({
			source: { repository: "app", commit: COMMIT },
			shipped: [U1, U2],
		});
	});

	it("keeps CRLF, and quotes a value that would read as something else", () => {
		expect(
			edited(file([], "\r\n"), [
				{ key: "source", value: { repository: "app", commit: "1234567" }, block: true },
			]),
		).toBe(file(["source:", "  repository: app", '  commit: "1234567"'], "\r\n"));
	});

	it("leaves a list of strings and a mapping on one line without it", () => {
		expect(
			edited(file([]), [
				{ key: "source", value: { repository: "app", commit: COMMIT } },
				{ key: "shipped", value: [U1] },
			]),
		).toBe(file([`source: { repository: app, commit: ${COMMIT} }`, `shipped: [${U1}]`]));
	});
});
