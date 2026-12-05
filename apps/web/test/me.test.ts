import { describe, expect, it } from "vitest";
import { cleanNames, ME_COOKIE, meCookie, meFromCookie, nameSuggestions } from "../src/me.ts";

describe("the names you go by", () => {
	it("round-trips through the cookie, names with spaces, commas and semicolons included", () => {
		const names = ["Subodh", "ship-cl", "Kim Lee, PM; ops"];
		const cookie = meCookie(names);
		const value = cookie.slice(0, cookie.indexOf(";"));
		expect(value.slice(ME_COOKIE.length + 1)).not.toMatch(/[ ,;]/);
		expect(meFromCookie(`theme=dark; ${value}`)).toStrictEqual(names);
	});

	it("clears the cookie when no name is left", () => {
		expect(meCookie(["  "])).toBe(`${ME_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`);
	});

	it("keeps each name once, ignoring case, trimmed and on one line", () => {
		expect(cleanNames([" Kim ", "kim", "", "a\nb"])).toStrictEqual(["Kim", "a b"]);
	});

	it("reads no names from a missing or broken cookie", () => {
		expect(meFromCookie("theme=dark")).toStrictEqual([]);
		expect(meFromCookie(`${ME_COOKIE}=%E0%A4%A`)).toStrictEqual([]);
	});
});

describe("nameSuggestions", () => {
	it("suggests each name the projects use once, the most used first, leaving out those chosen", () => {
		expect(
			nameSuggestions(["ship-cl", "Kim", "ship-cl", null, " kim", "Lee", "Subodh"], ["subodh"]),
		).toStrictEqual(["Kim", "ship-cl", "Lee"]);
	});
});
