import { describe, expect, it } from "vitest";
import { oneLine } from "../src/index.ts";

// Text from a file in a line ShipFR writes: it stays on that line, whatever it holds.

const code = (n: number): string => String.fromCharCode(n);
const range = (from: number, to: number): string[] =>
	Array.from({ length: to - from + 1 }, (_, i) => code(from + i));

/** C0, DEL and C1; the Unicode line and paragraph separators; the embeddings, overrides and isolates. */
const ESCAPED = [
	...range(0x00, 0x1f),
	...range(0x7f, 0x9f),
	...range(0x2028, 0x2029),
	...range(0x202a, 0x202e),
	...range(0x2066, 0x2069),
];

describe("oneLine", () => {
	it("writes each line break, control character and direction override as an escape", () => {
		for (const character of ESCAPED) {
			const shown = `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
			expect(oneLine(`a${character}b${character}`)).toBe(`a${shown}b${shown}`);
		}
		expect(oneLine("a\r\nb")).toBe("a\\u000d\\u000ab");
	});

	it("escapes nothing else of the first 64K characters", () => {
		const escaped = range(0, 0xffff).filter((character) => oneLine(character) !== character);
		expect(new Set(escaped)).toStrictEqual(new Set(ESCAPED));
	});

	it("keeps ordinary text in any language as it is, and text already escaped", () => {
		for (const text of [
			"",
			"Email the owner: 50 % off, `code`, [x](y) \\ | # ok",
			"Größe, œuvre, coöperate, Ω, naïve",
			"نمی\u200cخواهم",
			"क्\u200dष और क्षेत्र",
			"שלום עולם",
			// The marks (RLM, LRM, ALM) that people writing Hebrew, Arabic and Persian type.
			"תמיכה ב-C++\u200f בגרסה 2",
			"دعم C++\u200e في الإصدار \u061c2",
			"ภาษา\u200bไทย",
			"日本語、中文、한국어",
			"\u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u{1f3f4}\u{e0067}\u{e007f} \u2764\ufe0f",
			"soft\u00adhyphen, no\u00a0break",
			"a\\u000ab",
		]) {
			expect(oneLine(text)).toBe(text);
		}
	});
});
