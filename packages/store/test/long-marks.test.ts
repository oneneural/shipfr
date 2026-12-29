import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { highlightLong, MARKED_WHOLE_CHARS } from "../src/long-marks.ts";

// SHIP-622: a long text's matches are marked piece by piece, in time in step with its length, and the marks are the
// ones that FTS5's highlight() gives for the text as a whole.

const TOKENIZER = "unicode61 remove_diacritics 2";
const long = (text: string, phrases: readonly string[]): string =>
	highlightLong(text, {
		open: () => new DatabaseSync(":memory:"),
		tokenizer: TOKENIZER,
		phrases,
		openMark: "\u{e000}",
		closeMark: "\u{e001}",
	});

/** What `highlight()` gives for the whole text; the text as it is when nothing matches. */
function whole(text: string, phrases: readonly string[]): string {
	const db = new DatabaseSync(":memory:");
	try {
		db.exec(`CREATE VIRTUAL TABLE t USING fts5(body, tokenize = '${TOKENIZER}')`);
		db.prepare("INSERT INTO t VALUES (?)").run(text);
		const row = db
			.prepare("SELECT highlight(t, 0, '\u{e000}', '\u{e001}') AS h FROM t WHERE t MATCH ?")
			.get(phrases.join(" OR ")) as { h: string } | undefined;
		return row?.h ?? text;
	} finally {
		db.close();
	}
}

function randomly(start: number): (below: number) => number {
	let seed = start;
	return (below) => {
		seed = (seed * 48_271) % 2_147_483_647;
		return seed % below;
	};
}

describe("highlightLong", () => {
	it("marks what highlight() marks, in every mix of words, phrases and blanks", () => {
		const next = randomly(9);
		const words = ["a", "ab", "b", "é", "e\u0301", "Ünder", "日本", "1", "x".repeat(300)];
		const between = [
			" ",
			" ",
			"\n",
			"-",
			", ",
			"、",
			"\u00A0",
			"\t\t",
			"🚀",
			"\u00AD",
			" ".repeat(5_000),
		];
		const asked = [
			['"a"'],
			['"a"*'],
			['"a-b"'],
			['"b a b"'],
			['"a b"', '"b a"*'],
			['"e"*', '"日本"'],
			['"a a a a"'],
		];
		for (let round = 0; round < 60; round += 1) {
			const few = 1 + next(words.length);
			const text = Array.from(
				{ length: 9_000 },
				() =>
					`${words[next(few)]}${between[next(round % 6 === 0 ? between.length : between.length - 1)]}`,
			)
				.join("")
				.slice(0, 40_000 + next(20_000))
				.toWellFormed();
			const phrases = asked[round % asked.length] ?? [];
			if (long(text, phrases) !== whole(text, phrases))
				expect.fail(`round ${round}, ${phrases.join(" ")}: the marks differ`);
		}
	});

	it("gives a text without a match as it is", () => {
		const text = "word ".repeat(MARKED_WHOLE_CHARS);
		expect(long(text, ['"none"'])).toBe(text);
	});

	it("takes as long for a text of 16 times the length as for 16 short ones", () => {
		const text = (size: number): string => "a ".repeat(size);
		const plain = cpuOf(() => {
			for (let i = 0; i < 16; i += 1) long(text(10_000), ['"a"']);
		});
		expect(cpuOf(() => long(text(160_000), ['"a"']), 1)).toBeLessThan(plain * 4);
	});
});
