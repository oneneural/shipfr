import { describe, expect, it } from "vitest";
import { firstNonAscii } from "../scripts/ascii.ts";

describe("firstNonAscii", () => {
	it("finds none in ASCII, control characters and escapes included", () => {
		expect(firstNonAscii("")).toBeUndefined();
		expect(firstNonAscii('const more = "\\u2026";\r\n\t\u0000\u007f')).toBeUndefined();
	});

	it("names the first one, where it is and the text around it", () => {
		expect(firstNonAscii('const a = 1;\n\tconst more = "wait…";\nconst b = "→";\n')).toEqual({
			line: 2,
			column: 20,
			character: "U+2026",
			around: 'const more = "wait\\u2026";',
		});
	});

	it("names a character past U+FFFF whole", () => {
		expect(firstNonAscii("`🚀`")).toEqual({
			line: 1,
			column: 2,
			character: "U+1F680",
			around: "`\\uD83D\\uDE80`",
		});
	});

	it("takes Latin-1 as non-ASCII too", () => {
		expect(firstNonAscii("// §")).toMatchObject({ line: 1, column: 4, character: "U+00A7" });
	});

	it("keeps the text around it short on a long line", () => {
		const found = firstNonAscii(`${"a".repeat(5000)}é${"b".repeat(5000)}`);
		expect(found).toMatchObject({ line: 1, column: 5001 });
		expect(found?.around).toBe(`${"a".repeat(40)}\\u00E9${"b".repeat(39)}`);
	});
});
