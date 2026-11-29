import { describe, expect, it } from "vitest";
import {
	editSource,
	type FieldValue,
	formatNewFile,
	parseSource,
	revisionOf,
} from "../src/index.ts";

// YAML 1.2 reads `yes` as a string, but YAML 1.1 tools read it, and the other words here, as a boolean. ShipFR
// writes such a value double-quoted wherever it writes a new plain string, and leaves values in the file alone.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function attempt(text: string, fields: readonly FieldValue[]) {
	const bytes = encoder.encode(text);
	return editSource(bytes, { fields, expectedRevision: revisionOf(bytes) });
}

function edit(text: string, fields: readonly FieldValue[]): string {
	const result = attempt(text, fields);
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return decoder.decode(result.bytes);
}

function dataOf(text: string): Readonly<Record<string, unknown>> {
	const parsed = parseSource(encoder.encode(text));
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
	return parsed.data;
}

const file = (...lines: string[]): string => ["---", ...lines, "---", "", "Body.", ""].join("\n");

/** `yes` in lower case, Title case, UPPER case and an alternating mix (`yEs`). */
function spellings(word: string): string[] {
	const mixed = [...word].map((c, i) => (i % 2 === 1 ? c.toUpperCase() : c)).join("");
	const title = word.charAt(0).toUpperCase() + word.slice(1);
	return [...new Set([word, title, word.toUpperCase(), mixed])];
}

const WORDS = ["y", "yes", "n", "no", "on", "off", "true", "false"];
const BOOLEANS = WORDS.flatMap(spellings);
const NEAR_MISSES = ["yess", "none", "onion", "offset", "nope", "yeah", "truthy", "o n", "ye"];

describe("a value YAML 1.1 reads as a boolean is written double-quoted", () => {
	it("covers each word in lower, Title, UPPER and mixed case", () => {
		expect(BOOLEANS).toEqual(expect.arrayContaining(["y", "Y", "yEs", "No", "OFF", "fAlSe"]));
		expect(BOOLEANS).toHaveLength(28);
	});

	it.each(BOOLEANS)("%s replacing a plain value", (word) => {
		const original = file("title: Old", "assignee: dana");
		const edited = edit(original, [
			{ key: "title", value: word },
			{ key: "assignee", value: word },
		]);
		expect(edited).toBe(
			original
				.replace("title: Old", `title: "${word}"`)
				.replace("assignee: dana", `assignee: "${word}"`),
		);
		expect(dataOf(edited)).toMatchObject({ title: word, assignee: word });
	});

	it.each(BOOLEANS)("%s inserted for a missing key or in place of null", (word) => {
		const original = file("title: T", "priority: null");
		const edited = edit(original, [
			{ key: "priority", value: word },
			{ key: "assignee", value: word },
		]);
		expect(edited).toBe(file("title: T", `priority: "${word}"`, `assignee: "${word}"`));
		expect(dataOf(edited)).toMatchObject({ priority: word, assignee: word });
	});

	it.each(BOOLEANS)("%s as a new block list item", (word) => {
		const edited = edit(file("labels:", "  - a"), [{ key: "labels", value: ["a", word] }]);
		expect(edited).toBe(file("labels:", "  - a", `  - "${word}"`));
		expect(dataOf(edited).labels).toStrictEqual(["a", word]);
	});

	it.each(BOOLEANS)("%s as a new flow list item and in a new list line", (word) => {
		const flow = edit(file("labels: [a]"), [{ key: "labels", value: ["a", word] }]);
		expect(flow).toBe(file(`labels: [a, "${word}"]`));
		expect(dataOf(flow).labels).toStrictEqual(["a", word]);

		const created = edit(file("title: T"), [{ key: "labels", value: [word, "b"] }]);
		expect(created).toBe(file("title: T", `labels: ["${word}", b]`));
		expect(dataOf(created).labels).toStrictEqual([word, "b"]);
	});

	it.each(BOOLEANS)("%s in a new file", (word) => {
		const text = decoder.decode(formatNewFile([{ key: "name", value: word }]));
		expect(text).toBe(`---\nname: "${word}"\n---\n`);
	});

	it.each(NEAR_MISSES)("leaves %s plain, as it reads the same in YAML 1.1", (word) => {
		expect(edit(file("title: Old"), [{ key: "title", value: word }])).toBe(file(`title: ${word}`));
		expect(edit(file("labels: [a]"), [{ key: "labels", value: ["a", word] }])).toBe(
			file(`labels: [a, ${word}]`),
		);
	});
});

describe("values already in the file keep their style", () => {
	it("keeps a single- or double-quoted style when the new value is a boolean word", () => {
		expect(edit(file("title: 'Old'"), [{ key: "title", value: "yes" }])).toBe(file("title: 'yes'"));
		expect(edit(file('title: "Old"'), [{ key: "title", value: "No" }])).toBe(file('title: "No"'));
	});

	it("leaves a plain boolean word byte for byte when another key changes", () => {
		const original = file("title: Old", "assignee: yes", "labels:", "  - on", "  - b");
		expect(edit(original, [{ key: "title", value: "New" }])).toBe(
			original.replace("title: Old", "title: New"),
		);
	});

	it("treats the same value, written plain, as unchanged", () => {
		expect(attempt(file("assignee: yes"), [{ key: "assignee", value: "yes" }])).toMatchObject({
			ok: true,
			change: "unchanged",
		});
	});

	it("keeps a kept or reordered list item's own text", () => {
		const block = file("labels:", "  - on", "  - b");
		expect(edit(block, [{ key: "labels", value: ["b", "on"] }])).toBe(
			file("labels:", "  - b", "  - on"),
		);
		expect(edit(file("labels: [on, b]"), [{ key: "labels", value: ["on", "b", "c"] }])).toBe(
			file("labels: [on, b, c]"),
		);
	});
});
