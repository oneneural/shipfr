import { describe, expect, it } from "vitest";
import { findFrontmatter } from "../src/frontmatter.ts";
import { isSafePlain, renderScalar } from "../src/scalar.ts";

describe("findFrontmatter", () => {
	it.each([
		["---\na: 1\n---\nbody", { start: 4, end: 9, newlineBeforeEnd: "\n" }],
		["---\r\na: 1\r\n---\r\n", { start: 5, end: 11, newlineBeforeEnd: "\r\n" }],
		["---\n---", { start: 4, end: 4, newlineBeforeEnd: "\n" }],
		["--- \na: 1\n---\t\n", { start: 5, end: 10, newlineBeforeEnd: "\n" }],
		["---\na: |\n  ----\n---\n", { start: 4, end: 16, newlineBeforeEnd: "\n" }],
	])("finds the block in %j", (text, block) => {
		expect(findFrontmatter(text, 0)).toStrictEqual({ kind: "found", block });
	});

	it.each(["# title\n---\na: 1\n---\n", "----\na: 1\n----\n", "--- a\n", " ---\n---\n", ""])(
		"finds none in %j",
		(text) => {
			expect(findFrontmatter(text, 0)).toStrictEqual({ kind: "absent" });
		},
	);

	it.each(["---", "---\n", "---\na: 1\n", "---\na: 1\n--- x\n"])(
		"reports %j as unterminated",
		(text) => {
			expect(findFrontmatter(text, 0)).toStrictEqual({ kind: "unterminated" });
		},
	);

	it("skips a byte order mark", () => {
		expect(findFrontmatter("﻿---\n---\n", 1)).toMatchObject({ kind: "found", block: { start: 5 } });
	});
});

describe("scalars", () => {
	it.each(["ready", "In Progress", "won't fix", "レビュー 👀", "a-b_c.d", "50%"])(
		"writes %j plain",
		(value) => {
			expect(isSafePlain(value)).toBe(true);
			expect(renderScalar(value, "PLAIN")).toBe(value);
		},
	);

	it.each([
		"true",
		"null",
		"~",
		"42",
		"1e3",
		"a: b",
		"x #y",
		"#x",
		"- x",
		"[x]",
		"{x}",
		"*x",
		"&x",
		"!x",
		"'x",
		'"x',
		"@x",
		"`x",
		"|",
		">",
		"%x",
		"? x",
	])("quotes %j that would not read back plain", (value) => {
		expect(isSafePlain(value)).toBe(false);
		expect(renderScalar(value, "PLAIN")).toBe(JSON.stringify(value));
	});

	it("keeps quote styles", () => {
		expect(renderScalar('say "hi"', "QUOTE_DOUBLE")).toBe('"say \\"hi\\""');
		expect(renderScalar("it's", "QUOTE_SINGLE")).toBe("'it''s'");
	});
});
