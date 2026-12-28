import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeFolder } from "../../../test/temp.ts";
import { type EditSourceResult, parseIssue, revisionOf } from "../src/index.ts";
import { fixture, setStatus } from "./cases.ts";

/** The write path a store will follow: read the bytes, edit, and write only when the edit applies. */
function setStatusInFile(path: string, status: string, expectedRevision: string): EditSourceResult {
	const result = setStatus(new Uint8Array(readFileSync(path)), { status, expectedRevision });
	if (result.ok) writeFileSync(path, result.bytes);
	return result;
}

describe("revisions", () => {
	it("is the SHA-256 of the exact bytes", () => {
		expect(revisionOf(new TextEncoder().encode("abc"))).toBe(
			"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});

	it("changes with any byte, including line endings", () => {
		expect(revisionOf(fixture("lf"))).not.toBe(revisionOf(fixture("crlf")));
	});

	it("is reported by parseIssue for good and bad files alike", () => {
		expect(parseIssue(fixture("lf")).revision).toBe(revisionOf(fixture("lf")));
		expect(parseIssue(fixture("broken-yaml")).revision).toBe(revisionOf(fixture("broken-yaml")));
	});
});

describe("an edit with an out-of-date expected revision", () => {
	it("fails with a typed conflict carrying the current and the expected revision", () => {
		const original = fixture("lf");
		const stale = revisionOf(fixture("crlf"));
		const result = setStatus(original, { status: "done", expectedRevision: stale });
		expect(result).toStrictEqual({
			ok: false,
			error: {
				code: "conflict.stale_revision",
				expectedRevision: stale,
				currentRevision: revisionOf(original),
			},
		});
	});

	it("is checked before the file is parsed, so it applies to malformed files too", () => {
		const result = setStatus(fixture("broken-yaml"), {
			status: "done",
			expectedRevision: "sha256:old",
		});
		expect(result.ok ? null : result.error.code).toBe("conflict.stale_revision");
	});

	describe("on disk", () => {
		let folder: string;
		beforeEach(() => {
			folder = mkdtempSync(join(tmpdir(), "shipfr-markdown-"));
		});
		afterEach(() => removeFolder(folder));

		it("leaves the file untouched", () => {
			const path = join(folder, "ATL-042.md");
			writeFileSync(path, fixture("crlf"));
			const before = statSync(path);

			const result = setStatusInFile(path, "done", "sha256:0000");

			expect(result.ok ? null : result.error.code).toBe("conflict.stale_revision");
			expect(readFileSync(path).equals(Buffer.from(fixture("crlf")))).toBe(true);
			expect(statSync(path).mtimeMs).toBe(before.mtimeMs);
		});

		it("lets only the first of two writers that read the same revision win", () => {
			const path = join(folder, "ATL-042.md");
			writeFileSync(path, fixture("lf"));
			const read = revisionOf(new Uint8Array(readFileSync(path)));

			const first = setStatusInFile(path, "In Progress", read);
			const afterFirst = readFileSync(path);
			const second = setStatusInFile(path, "done", read);

			expect(first.ok).toBe(true);
			if (!first.ok) return;
			expect(second).toStrictEqual({
				ok: false,
				error: {
					code: "conflict.stale_revision",
					expectedRevision: read,
					currentRevision: first.revision,
				},
			});
			expect(readFileSync(path).equals(afterFirst)).toBe(true);
			expect(parseIssue(new Uint8Array(readFileSync(path)))).toMatchObject({
				ok: true,
				status: "In Progress",
			});
		});
	});
});
