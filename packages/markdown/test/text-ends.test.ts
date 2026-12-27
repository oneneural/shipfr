import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { madeUpTexts } from "../../../test/random.ts";
import { readExecutionBody } from "../src/execution-entries.ts";
import { plainText } from "../src/plain-text.ts";
import { sectionKey } from "../src/sections.ts";
import {
	atxHeading,
	trimBlankLines,
	withoutClosingHashes,
	withoutEnding,
} from "../src/text-ends.ts";

/** The first text the two read differently, or null. */
function differing(
	pieces: readonly string[],
	read: (text: string) => unknown,
	before: (text: string) => unknown,
): string | null {
	for (const text of madeUpTexts(pieces, 40_000)) {
		if (JSON.stringify(read(text)) !== JSON.stringify(before(text))) return text;
	}
	return null;
}

describe("the end of a text", () => {
	it("is trimmed exactly as the patterns before did", () => {
		const blanks = ["a", " ", "\t", "\n", "\n\n", "\r", "b c"];
		expect(
			differing(blanks, trimBlankLines, (text) =>
				text.replace(/^(?:[ \t]*\n)+/, "").replace(/(?:\n[ \t]*)+$/, ""),
			),
		).toBeNull();
		expect(
			differing(
				["a", "/", "//", " "],
				(text) => withoutEnding(text, "/"),
				(text) => text.replace(/\/+$/, ""),
			),
		).toBeNull();
	});

	it("gives a heading's text exactly as the patterns before did", () => {
		const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
		const pieces = ["#", "##", " ", "  ", "\t", "a", "b#", "\\#", "\r", "\u2028", "\u00a0"];
		expect(
			differing(pieces, atxHeading, (line) => {
				const found = ATX.exec(line);
				return found === null ? null : { level: found[1]?.length, text: found[2] ?? "" };
			}),
		).toBeNull();
		expect(
			differing(pieces, withoutClosingHashes, (text) => text.replace(/(?:^|[ \t]+)#+[ \t]*$/, "")),
		).toBeNull();
	});
});

describe("a long run of blanks inside a line", () => {
	const size = 60_000;
	const run = `# a${" ".repeat(size)}b`;
	const words = `# a${" b".repeat(size / 2)}b`;

	it.each([
		["an execution file's body", (text: string) => readExecutionBody(text)],
		["a section's name", (text: string) => sectionKey(text)],
		["the text search indexes", (text: string) => plainText(text)],
		["a table row in it", (text: string) => plainText(text.replace("# a", "| -"))],
	])("doesn't hold up %s", (_, read) => {
		const plain = Math.max(
			2,
			cpuOf(() => read(words)),
		);
		expect(cpuOf(() => read(run), 1)).toBeLessThan(plain * 30);
	});
});
