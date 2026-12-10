import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyEditCase, readEditCase } from "./edit-case.ts";

// The conformance corpus's edit cases (docs/format/conformance/edits/, ADR 0037): each case's edit.json applied to its
// before.md through @shipfr/markdown must give its after.md, byte for byte.

const EDITS = new URL("../../../docs/format/conformance/edits/", import.meta.url);
const FILES = ["after.md", "before.md", "edit.json"];
/** The corpus's limit on one file's size. */
const MAX_BYTES = 4096;

const names = readdirSync(EDITS, { withFileTypes: true })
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
	it("holds at least 15 cases, each its three files under the size limit", () => {
		expect(names.length).toBeGreaterThanOrEqual(15);
		const problems: string[] = [];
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
