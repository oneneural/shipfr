import { describe, expect, it } from "vitest";
import { cleanNames, meFromValue, meValue, nameSuggestions } from "../src/me.ts";

describe("the names you go by", () => {
	it("round-trips through the cookie's text, names with spaces, commas and semicolons included", () => {
		const names = ["Subodh", "ship-cl", "Kim Lee, PM; ops"];
		const value = meValue(names);
		expect(value).not.toMatch(/[ ,;]/);
		expect(meFromValue(value ?? undefined)).toStrictEqual(names);
	});

	it("clears the cookie when no name is left", () => {
		expect(meValue(["  "])).toBeNull();
	});

	it("keeps each name once, ignoring case, trimmed and on one line", () => {
		expect(cleanNames([" Kim ", "kim", "", "a\nb"])).toStrictEqual(["Kim", "a b"]);
	});

	it("reads no names from a missing or broken cookie", () => {
		expect(meFromValue(undefined)).toStrictEqual([]);
		expect(meFromValue("%E0%A4%A")).toStrictEqual([]);
	});
});

describe("nameSuggestions", () => {
	it("suggests each name the projects use once, the most used first, leaving out those chosen", () => {
		expect(
			nameSuggestions(["ship-cl", "Kim", "ship-cl", null, " kim", "Lee", "Subodh"], ["subodh"]),
		).toStrictEqual(["Kim", "ship-cl", "Lee"]);
	});
});
