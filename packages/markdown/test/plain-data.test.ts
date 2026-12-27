import { describe, expect, it } from "vitest";
import { editSource, parseDocument, parseSource, parseYamlFile, revisionOf } from "../src/index.ts";

// SHIP-619: both YAML parsers give plain data only. A value that contains itself is `malformed.yaml` where its alias is.

const encoder = new TextEncoder();
const file = (yaml: string): Uint8Array => encoder.encode(`---\n${yaml}\n---\nThe body.\n`);

/** Each shape, with the line and column of the alias in the YAML alone. */
const LOOPS: readonly (readonly [name: string, yaml: string, line: number, column: number])[] = [
	["a list", "ref: &x [*x]", 1, 10],
	["a block list", "title: A\nref: &x\n  - one\n  - *x", 4, 5],
	["a mapping", "ref: &x {a: *x}", 1, 13],
	["a mapping's key", "ref: &x {? *x : 1}", 1, 12],
	["a merge key", "ref: &x {<<: *x}", 1, 14],
	["deep inside", "ref: &x [[{b: [*x]}]]", 1, 16],
	["the outer of two anchors", "ref: &x [&y [*x]]", 1, 14],
	["an anchor name used again", "a: &x [1]\nb: &x [*x]", 2, 8],
	["a tagged set", "ref: &x !!set {? *x}", 1, 18],
	["a tagged ordered mapping", "ref: &x !!omap [a: *x]", 1, 20],
	["the whole mapping", "&x\na: *x", 2, 4],
];

describe("a YAML value that contains itself", () => {
	it.each(LOOPS)("%s is malformed.yaml at the alias", (_, yaml, line, column) => {
		const parsed = parseSource(file(yaml));
		expect(parsed.ok).toBe(false);
		if (parsed.ok) return;
		expect(parsed.diagnostics).toStrictEqual([
			{
				code: "malformed.yaml",
				severity: "error",
				message:
					"Frontmatter YAML: A value contains itself: this alias is inside the value its anchor names. Remove the alias, or write the value out.",
				line: line + 1,
				column,
			},
		]);

		const whole = parseYamlFile(encoder.encode(`${yaml}\n`));
		expect(whole.ok ? null : whole.diagnostics).toMatchObject([
			{ code: "malformed.yaml", line, column },
		]);
	});

	it("is a warning in a document, whose text still shows", () => {
		const parsed = parseDocument(file("title: Plan\nref: &x [*x]"), "plan.md");
		expect(parsed).toMatchObject({
			ok: true,
			frontmatter: null,
			title: "plan",
			diagnostics: [{ code: "document.malformed_frontmatter", severity: "warning", line: 3 }],
		});
		expect(parsed.ok ? parsed.body : "").toContain("The body.");
	});

	it("is not edited", () => {
		const bytes = file("title: Plan\nref: &x [*x]");
		const edited = editSource(bytes, {
			expectedRevision: revisionOf(bytes),
			fields: [{ key: "title", value: "Trip" }],
		});
		expect(edited).toMatchObject({ ok: false, error: { code: "malformed" } });
	});
});

describe("other aliases still read", () => {
	it.each([
		["one used twice", "a: &x [1]\nb: *x\nc: [*x, *x]", { a: [1], b: [1], c: [[1], [1]] }],
		["one inside a later anchor", "a: &x [1]\nb: &y [*x]\nc: *y", { a: [1], b: [[1]], c: [[1]] }],
		[
			"a name used again after its value",
			"a: &x [1]\nb: [*x, &x 2, *x]",
			{ a: [1], b: [[1], 2, 2] },
		],
		["a text", "a: &x one\nb: *x", { a: "one", b: "one" }],
	])("%s", (_, yaml, data) => {
		expect(parseSource(file(yaml))).toMatchObject({ ok: true, data });
		expect(parseYamlFile(encoder.encode(yaml))).toStrictEqual({ ok: true, data });
	});
});
