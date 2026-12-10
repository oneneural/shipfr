import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyEditCase, readEditCase } from "./edit-case.ts";

// The conformance corpus's edit cases (docs/format/conformance/edits/, ADR 0037): each case's edit.json applied to its
// before.md through @shipfr/markdown must give its after.md, byte for byte.

const EDITS = new URL("../../../docs/format/conformance/edits/", import.meta.url);
const FILES = ["after.md", "before.md", "edit.json"];
/** The corpus's limit on one file's size. */
const MAX_BYTES = 4096;

const entries = readdirSync(EDITS, { withFileTypes: true });
const names = entries
	.filter((entry) => entry.isDirectory())
	.map((entry) => entry.name)
	.sort();

/** Where two byte arrays first differ, with a few bytes of each from there; null when they are equal. */
function firstDifference(want: Uint8Array, got: Uint8Array): string | null {
	const length = Math.min(want.length, got.length);
	let at = 0;
	while (at < length && want[at] === got[at]) at += 1;
	if (at === length && want.length === got.length) return null;
	const show = (bytes: Uint8Array): string =>
		JSON.stringify(Buffer.from(bytes.subarray(at, at + 24)).toString("utf8"));
	return `at byte ${at} (after.md has ${want.length} bytes, the result ${got.length}): after.md ${show(want)}, the result ${show(got)}`;
}

describe("conformance corpus: edit cases", () => {
	it("holds at least 15 cases, each its three files under the size limit, and nothing else", () => {
		expect(names.length).toBeGreaterThanOrEqual(15);
		const problems = entries
			.filter((entry) => !entry.isDirectory())
			.map((entry) => `${entry.name}: not a case folder`);
		for (const name of names) {
			const files = readdirSync(new URL(`${name}/`, EDITS)).sort();
			if (files.join() !== FILES.join()) problems.push(`${name}: has ${files.join(", ")}`);
			for (const file of files) {
				const size = statSync(new URL(`${name}/${file}`, EDITS)).size;
				if (size >= MAX_BYTES) problems.push(`${name}/${file}: ${size} bytes`);
			}
		}
		if (problems.length > 0) expect.fail(problems.join("\n"));
	});

	it.each([
		["an unknown top-level key", '{ "field": [] }', "edit.json has unknown keys: field"],
		[
			"a misspelled key in a field",
			'{ "fields": [{ "key": "status", "value": "done", "quoted": true }] }',
			"fields[0] has unknown keys: quoted",
		],
		[
			"a key of another kind in a line edit",
			'{ "lines": [{ "kind": "insert", "before": 0, "lines": ["a"], "to": 1 }] }',
			"lines[0] has unknown keys: to",
		],
		["an unknown line edit kind", '{ "lines": [{ "kind": "delete" }] }', "lines[0].kind is not"],
		[
			"a misspelled key in a section",
			'{ "section": { "mode": "set", "names": ["Plan"], "heading": "Plan", "line": ["a"] } }',
			"section lacks lines",
		],
		["two of body, lines and section", '{ "body": "", "lines": [] }', "give one"],
	])("refuses an edit.json with %s", (_what, text, message) => {
		expect(() => readEditCase(text)).toThrow(message);
	});

	it.each(names)("%s", (name) => {
		const read = (file: string): Uint8Array =>
			new Uint8Array(readFileSync(new URL(`${name}/${file}`, EDITS)));
		const edit = readEditCase(readFileSync(new URL(`${name}/edit.json`, EDITS), "utf8"));
		const before = read("before.md");
		const want = read("after.md");
		const result = applyEditCase(before, edit);
		if (!result.ok) {
			expect.fail(`edit case ${name}: the edit was not made: ${JSON.stringify(result.error)}`);
		}
		const difference = firstDifference(want, result.bytes);
		if (difference !== null) expect.fail(`edit case ${name}: after.md differs ${difference}`);
	});
});
