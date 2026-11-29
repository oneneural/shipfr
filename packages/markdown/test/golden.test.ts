import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseIssue, revisionOf } from "../src/index.ts";
import { expectedPath, fixture, insertCases, replaceCases, setStatus } from "./cases.ts";

// Set SHIPFR_UPDATE_GOLDEN=1 to write missing golden files; review every new one by hand before committing.
const update = process.env.SHIPFR_UPDATE_GOLDEN === "1";

function edit(name: string, status: string): Uint8Array {
	const original = fixture(name);
	const result = setStatus(original, { status, expectedRevision: revisionOf(original) });
	if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.error)}`);
	return result.bytes;
}

function matchesGolden(name: string, bytes: Uint8Array): void {
	const path = expectedPath(name);
	if (update && !existsSync(path)) writeFileSync(path, bytes);
	expect(Buffer.from(bytes).equals(readFileSync(path))).toBe(true);
}

/** Everything except the edited key reads back the same, and the status is the new value. */
function readsBackWithOnlyStatusChanged(
	original: Uint8Array,
	edited: Uint8Array,
	status: string,
): void {
	const before = parseIssue(original);
	const after = parseIssue(edited);
	if (!before.ok || !after.ok) throw new Error("fixture does not parse");
	const { status: _before, ...restBefore } = before.data;
	const { status: _after, ...restAfter } = after.data;
	expect(after.status).toBe(status);
	expect(restAfter).toStrictEqual(restBefore);
}

describe("replacing a status changes only the status value's bytes", () => {
	it.each(replaceCases)("$name", ({ name, status, from, to }) => {
		const original = Buffer.from(fixture(name));
		const edited = edit(name, status);

		matchesGolden(name, edited);

		// Independent oracle: a plain byte replacement of the one status line.
		const fromBytes = Buffer.from(from, "utf8");
		const at = original.indexOf(fromBytes);
		expect(at).toBeGreaterThan(-1);
		expect(original.indexOf(fromBytes, at + 1)).toBe(-1);
		const expected = Buffer.concat([
			original.subarray(0, at),
			Buffer.from(to, "utf8"),
			original.subarray(at + fromBytes.length),
		]);
		expect(Buffer.from(edited).equals(expected)).toBe(true);

		readsBackWithOnlyStatusChanged(original, edited, status);
	});
});

describe("a missing status is inserted as one line before the closing delimiter", () => {
	it.each(insertCases)("$name", ({ name, status, line }) => {
		const original = Buffer.from(fixture(name));
		const edited = edit(name, status);

		matchesGolden(name, edited);

		// Independent oracle: find the closing `---` line and insert one line, with the file's newline, before it.
		const text = original.toString("utf8");
		const closing = /^---[ \t]*\r?$/gm;
		closing.exec(text);
		const second = closing.exec(text);
		if (second === null) throw new Error("no closing delimiter");
		const at = Buffer.byteLength(text.slice(0, second.index), "utf8");
		const newline = text.slice(second.index - 2, second.index) === "\r\n" ? "\r\n" : "\n";
		const expected = Buffer.concat([
			original.subarray(0, at),
			Buffer.from(`${line}${newline}`, "utf8"),
			original.subarray(at),
		]);
		expect(Buffer.from(edited).equals(expected)).toBe(true);

		readsBackWithOnlyStatusChanged(original, edited, status);
	});
});

describe("edit results", () => {
	it("reports the new and previous revision and the kind of change", () => {
		const original = fixture("lf");
		const result = setStatus(original, { status: "done", expectedRevision: revisionOf(original) });
		if (!result.ok) throw new Error("edit failed");
		expect(result.change).toBe("edited");
		expect(result.previousRevision).toBe(revisionOf(original));
		expect(result.revision).toBe(revisionOf(result.bytes));
		expect(result.revision).not.toBe(result.previousRevision);
	});

	it("leaves the bytes and revision alone when the status already has that value", () => {
		const original = fixture("lf");
		const result = setStatus(original, { status: "ready", expectedRevision: revisionOf(original) });
		if (!result.ok) throw new Error("edit failed");
		expect(result.change).toBe("unchanged");
		expect(Buffer.from(result.bytes).equals(Buffer.from(original))).toBe(true);
		expect(result.revision).toBe(revisionOf(original));
	});

	it("marks an insert", () => {
		const original = fixture("missing-status");
		const result = setStatus(original, { status: "ready", expectedRevision: revisionOf(original) });
		expect(result.ok && result.edited).toStrictEqual([{ key: "status", how: "inserted" }]);
	});

	it.each(["", " done", "done ", "two\nlines", "tab\there", "nul\u0000", "sep\u2028"])(
		"rejects the status %j as invalid input",
		(status) => {
			const original = fixture("lf");
			const result = setStatus(original, { status, expectedRevision: revisionOf(original) });
			expect(result.ok ? null : result.error.code).toBe("invalid_input");
		},
	);
});
