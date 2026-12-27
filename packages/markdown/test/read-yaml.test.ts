import { describe, expect, it } from "vitest";
import { parseDocument as parseYaml } from "yaml";
import { cpuOf } from "../../../test/cpu.ts";
import { madeUpTexts, numbers } from "../../../test/random.ts";
import { parseDocument, parseSource, parseYamlFile } from "../src/index.ts";
import { readYaml, YAML_OPTIONS } from "../src/read-yaml.ts";

const encoder = new TextEncoder();
const file = (yaml: string): Uint8Array => encoder.encode(`---\n${yaml}\n---\nThe body.\n`);

/** The problems the library itself reports, its own check for duplicate keys included. */
function byLibrary(text: string): { code: string; at: string }[] {
	const { errors } = parseYaml(text, { ...YAML_OPTIONS, uniqueKeys: true });
	return errors.map(({ code, message, pos }) => ({ code, at: `${pos[0]}: ${message}` }));
}

const KEYS = ["a", "b", "'a'", '"a"', "1", '"1"', "0x1", "null", "~", "", ".nan", "true", "a b"];
const VALUES = ["1", "a", "", "# c", "{a: 1, a: 2}", "[a: 1, a: 1]", "[b, {c: , c}]", "{? a, ? a}"];

/** Made-up mappings and lists inside each other, with keys that are often the same. */
function madeUpYaml(next: (below: number) => number, depth: number, indent: string): string {
	const pick = (list: readonly string[]): string => list[next(list.length)] ?? "";
	const list = next(4) === 0;
	const lines = Array.from({ length: 1 + next(5) }, () => {
		const start = list ? "-" : next(5) === 0 ? `? ${pick(KEYS)}\n${indent}:` : `${pick(KEYS)}:`;
		if (depth === 0 || next(3) > 0) return `${indent}${start} ${pick(VALUES)}`;
		return `${indent}${start}\n${madeUpYaml(next, depth - 1, `${indent}  `)}`;
	});
	return lines.join("\n");
}

describe("duplicate keys", () => {
	it("are found where the library found them, at every depth", () => {
		const next = numbers(707);
		let files = 0;
		for (let i = 0; i < 1200; i += 1) {
			const text = madeUpYaml(next, 3, "");
			const read = readYaml(text);
			const got = read.ok ? [] : read.problems.map((one) => `${one.offset}: ${one.message}`);
			const want = byLibrary(text);
			if (want.every(({ code }) => code === "DUPLICATE_KEY")) {
				if (want.length > 0) files += 1;
			} else {
				// Among other problems, one at the same key may come before or after.
				got.sort();
				want.sort((a, b) => (a.at < b.at ? -1 : 1));
			}
			if (got.join("\n") !== want.map(({ at }) => at).join("\n")) {
				expect({ text, got }).toStrictEqual({ text, got: want.map(({ at }) => at) });
			}
		}
		expect(files).toBeGreaterThan(200);
	});

	it("are found in text that is no YAML, without a throw", () => {
		const pieces = [
			"a",
			":",
			" ",
			"\n",
			"-",
			"?",
			"[",
			"]",
			"{",
			"}",
			",",
			"'",
			"&x",
			"*x",
			"!!omap",
		];
		for (const text of madeUpTexts(pieces, 3000, { longest: 16 })) {
			const { ok } = readYaml(text);
			if (ok !== (byLibrary(text).length === 0)) expect({ text, ok }).toBeNull();
		}
	});
});

describe("frontmatter nested deep", () => {
	const nested: [string, (levels: number) => string][] = [
		["lists on one line", (levels) => `a: ${"[".repeat(levels - 1)}${"]".repeat(levels - 1)}`],
		["lists in lists", (levels) => `a:\n ${"- ".repeat(levels - 1)}x`],
		["keys of keys", (levels) => `? ${"? ".repeat(levels - 1)}`],
		[
			"mappings line by line",
			(levels) => Array.from({ length: levels }, (_, i) => `${" ".repeat(i)}a:`).join("\n"),
		],
	];

	it.each(nested)("is read to 100 levels and refused beyond: %s", (name, yaml) => {
		if (name !== "keys of keys") expect(parseSource(file(yaml(100)))).toMatchObject({ ok: true });
		const line = { "lists in lists": 3, "mappings line by line": 102 }[name] ?? 2;
		expect(parseSource(file(yaml(101)))).toMatchObject({
			ok: false,
			diagnostics: [
				{
					code: "malformed.yaml",
					line,
					message: "Frontmatter YAML: Mappings and lists are nested more than 100 levels deep.",
				},
			],
		});
		expect(parseYamlFile(encoder.encode(yaml(101)))).toMatchObject({ ok: false });
	});

	it("says first what is wrong before that place", () => {
		// The library takes each such line for one level more.
		const read = parseSource(file(Array.from({ length: 200 }, () => "a: b: c").join("\n")));
		if (read.ok) throw new Error("read");
		expect(read.diagnostics[0]).toMatchObject({
			line: 2,
			message: "Frontmatter YAML: Nested mappings are not allowed in compact mappings",
		});
		expect(read.diagnostics.at(-1)?.message).toContain("more than 100 levels deep");
	});

	it("leaves a document readable as text", () => {
		const read = parseDocument(file(`a: ${"[".repeat(400_000)}`), "notes.md");
		expect(read).toMatchObject({
			ok: true,
			frontmatter: null,
			title: "notes",
			diagnostics: [{ code: "document.malformed_frontmatter", severity: "warning", line: 2 }],
		});
	});
});

describe("the time to read frontmatter", () => {
	const lines = (count: number, line: (i: number) => string): string =>
		Array.from({ length: count }, (_, i) => line(i)).join("\n");
	const count = 16_000;

	const manyAliases = `a:\n${lines(count, (i) => (i % 2 ? `  - *a${i - 1}` : `  - &a${i} x`))}`;
	let plain = 0;

	it.each([
		["many keys", lines(count, (i) => `k${i}: 1`)],
		["many keys in a mapping in it", `a:\n${lines(count, (i) => `  k${i}: 1`)}`],
		["many keys that are there twice", lines(count, (i) => `k${i >> 1}: 1`)],
		["one key many times", lines(count, () => "a: 1")],
		["a set of many", `a: !!set\n${lines(count, (i) => `  ? k${i}`)}`],
		["many aliases of many anchors", manyAliases],
		["many lines that are wrong", lines(count, () => "- a")],
	])("is in proportion to its size: %s", (_, yaml) => {
		plain ||= cpuOf(() => parseSource(file(`a:\n${lines(count, (i) => `  - k${i}`)}`)));
		expect(cpuOf(() => parseSource(file(yaml)), 1)).toBeLessThan(plain * 5);
	});
});
