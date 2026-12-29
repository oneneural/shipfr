import { describe, expect, it } from "vitest";
import { oneLine, visibleText } from "../src/index.ts";

// What a person reads before they approve is what the text holds: nothing in it acts on the screen or goes unseen.

const written = (text: string): string =>
	Array.from(
		{ length: text.length },
		(_, i) => `\\u${text.charCodeAt(i).toString(16).padStart(4, "0")}`,
	).join("");

/** Characters that act on the screen or draw nothing, each a danger of its own kind. */
const UNSEEN = {
	"an escape sequence's start": "\u001b",
	"a carriage return that isn't a line's end": "\r",
	"a backspace": "\b",
	"a one-character CSI": "\u009b",
	"a next line": "\u0085",
	"a line separator": "\u2028",
	"a direction override": "\u202e",
	"an isolate": "\u2066",
	"a zero width space": "\u200b",
	"a word joiner": "\u2060",
	"a byte order mark": "\ufeff",
	"a soft hyphen": "\u00ad",
	"a grapheme joiner": "\u034f",
	"a Hangul filler": "\u3164",
	"a variation selector": "\ufe0f",
	"a tag letter": "\u{e0041}",
	"a supplementary variation selector": "\u{e0120}",
	"half of a character": "\ud800",
	"a joiner": "\u200d",
	"a direction mark": "\u200e",
};

describe("visibleText", () => {
	it.each(Object.entries(UNSEEN))("shows %s in plain text", (_name, character) => {
		const shown = written(character);
		expect(visibleText(`a${character}b\n${character}.\nc ${character}`)).toBe(
			`a${shown}b\n${shown}.\nc ${shown}`,
		);
	});

	it("shows whatever else draws nothing, and everything oneLine escapes but line breaks and tabs", () => {
		const nothing = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Zl}\p{Zp}\p{Cs}\ufff9-\ufffb]/u;
		const wrong: string[] = [];
		for (let code = 0; code <= 0x10ffff; code += 1) {
			const character = String.fromCodePoint(code);
			const kept = character === "\n" || character === "\t";
			const expected = !kept && nothing.test(character) ? written(character) : character;
			if (visibleText(`a${character}b`) !== `a${expected}b`) wrong.push(code.toString(16));
			if (!kept && oneLine(character) !== character && expected === character)
				wrong.push(`oneLine ${code.toString(16)}`);
		}
		expect(wrong).toStrictEqual([]);
	});

	it("keeps ordinary text of any language as it is", () => {
		for (const text of [
			"",
			"One\n\tTwo\r\nThree\n",
			"Größe, œuvre, e\u0301, naïve, no\u00a0break",
			"نمی\u200cخواهم",
			"क्\u200dष और क्षेत्र",
			"ර්\u200dය",
			"שלום עולם",
			"תמיכה ב-C++\u200f בגרסה 2",
			"دعم C++\u200e في الإصدار \u061c2",
			"ภาษา\u200bไทย",
			"日本語、葛\u{e0100}城、한국어",
			"\u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u2764\ufe0f 1\ufe0f\u20e3 \u{1f9d1}\u{1f3fd}\u200d\u{1f4bb}",
			"\u{1f3f3}\ufe0f\u200d\u{1f308} \u{1f1ee}\u{1f1f3}",
			"\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
			"a\\u000ab",
		]) {
			expect(visibleText(text)).toBe(text);
		}
	});

	it("shows them where they do no work, even beside text where they could", () => {
		// A second one after the first, a direction mark on a line without right-to-left letters, letters in tags.
		expect(visibleText("می\u200c\u200c\u200dخ")).toBe("می\u200c\\u200c\\u200dخ");
		expect(visibleText("שלום\nC++\u200e 2")).toBe("שלום\nC++\\u200e 2");
		expect(visibleText("שלום\u200f\u200f")).toBe("שלום\u200f\\u200f");
		expect(visibleText("1\ufe0f 2")).toBe("1\\ufe0f 2");
		expect(visibleText("\u2764\ufe0f\ufe0f")).toBe("\u2764\ufe0f\\ufe0f");
		expect(visibleText("\u{1f600}\u200d no")).toBe("\u{1f600}\\u200d no");
		expect(visibleText("\u{1f3f4}\u{e0064}\u{e0072}")).toBe(
			"\u{1f3f4}\\udb40\\udc64\\udb40\\udc72",
		);
		expect(visibleText("葛\u{e0100}\u{e0101}")).toBe("葛\u{e0100}\\udb40\\udd01");
	});

	it("changes nothing the second time, and reads a long line of them in one pass", () => {
		const text = `${Object.values(UNSEEN).join("x")}שלום\u200f`;
		expect(visibleText(visibleText(text))).toBe(visibleText(text));
		const many = `${"\u200e".repeat(200_000)}ש`;
		expect(visibleText(many)).toHaveLength(1 + 199_999 * 6 + 1);
	});
});
