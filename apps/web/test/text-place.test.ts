import { describe, expect, it } from "vitest";
import { placeInSource } from "../src/text-place.ts";

const SOURCE =
	"Anyone with **the link** can open [a view](https://example.com/the/view) of ATL-5.\n\n## Why\n\n1. The owner presses Share.\n2. The owner revokes it.\n";
const at = (before: string): string => {
	const place = placeInSource(SOURCE, before);
	return `${SOURCE.slice(Math.max(0, place - 6), place)}|${SOURCE.slice(place, place + 6)}`;
};

describe("the place in the source a click points at (SHIP-427)", () => {
	it("is after the words drawn before it, past the marks and addresses that aren't drawn", () => {
		expect(placeInSource(SOURCE, "")).toBe(0);
		expect(at("Any")).toBe("Any|one wi");
		expect(at("Anyone with the li")).toBe("the li|nk** c");
		expect(at("Anyone with the link can open a view of ")).toBe("w) of |ATL-5.");
	});

	it("passes over what the page adds, and goes on in the next blocks", () => {
		expect(at("Anyone with the link can open a view of To Do ATL-5.\n\nWhy\n\nThe owner pre")).toBe(
			"er pre|sses S",
		);
		expect(
			at(
				"Anyone with the link can open a view of ATL-5. Why The owner presses Share. The owner rev",
			),
		).toBe("er rev|okes i");
	});

	it("never leaves the text", () => {
		expect(placeInSource("", "words")).toBe(0);
		expect(placeInSource("One", "One Two Three")).toBeLessThanOrEqual(3);
	});
});
