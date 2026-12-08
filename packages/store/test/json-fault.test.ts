import { describe, expect, it } from "vitest";
import { jsonFault } from "../src/json-fault.ts";

/** The parser's error for `text`, as a wrapper would catch it. */
function parseError(text: string): unknown {
	try {
		JSON.parse(text);
	} catch (error) {
		return error;
	}
	throw new Error(`${text} parsed`);
}

const fault = (text: string): string => jsonFault(text, parseError(text));

// SHIP-346.5 review r2: a message about broken JSON names where it broke, never the parser's quote of the text.
describe("jsonFault", () => {
	it("finds the position when the parser's message gives none", () => {
		// V8: `Unexpected token 'p', ..."note": private"... is not valid JSON`.
		expect(fault('{"home": "/h", "note": private words}')).toBe(" at line 1, column 24");
		expect(fault('{"a": 1,\n  "b": }')).toBe(" at line 2, column 8");
		expect(fault("[1,]")).toBe(" at line 1, column 4");
		expect(fault('{"a": tx}')).toBe(" at line 1, column 8");
	});

	it("uses the parser's position when it gives one", () => {
		expect(fault('{"home": "/h" "x": 1}')).toBe(" at line 1, column 15");
		expect(fault('{"a": 1}\nx')).toBe(" at line 2, column 1");
		expect(fault('{"a": "\u0001"}')).toBe(" at line 1, column 8");
	});

	it("says nothing it can't tell, and never quotes the text", () => {
		expect(fault("")).toBe("");
		expect(fault('{"a": "private words')).toBe(" at line 1, column 21");
		expect(fault('{"a": "private')).not.toContain("private");
		expect(jsonFault("{", new TypeError("not a parser's"))).toBe("");
		expect(jsonFault("[1,]", new TypeError("not a parser's"))).toBe(" at line 1, column 4");
	});
});
