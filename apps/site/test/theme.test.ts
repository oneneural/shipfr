import { expect, test } from "vitest";
import { fromStored, nextChoice, resolveTheme, THEME_KEY, toStored } from "../src/lib/theme.ts";

// The theme choice every page shares (SHIP-351): System, Light or Dark, stored as Starlight stores it, so the landing
// page and the docs read one value.

test("resolves System from the OS setting", () => {
	expect(resolveTheme("system", true)).toBe("dark");
	expect(resolveTheme("system", false)).toBe("light");
	expect(resolveTheme("light", true)).toBe("light");
	expect(resolveTheme("dark", false)).toBe("dark");
});

test("cycles System, Light, Dark", () => {
	expect([nextChoice("system"), nextChoice("light"), nextChoice("dark")]).toEqual([
		"light",
		"dark",
		"system",
	]);
});

test("round-trips through Starlight's stored value", () => {
	for (const choice of ["system", "light", "dark"] as const) {
		expect(fromStored(toStored(choice))).toBe(choice);
	}
	expect(fromStored(null)).toBe("system");
	expect(fromStored("nonsense")).toBe("system");
	// Starlight writes "" for System and reads "auto" as System.
	expect(toStored("system")).toBe("");
	expect(fromStored("auto")).toBe("system");
	expect(THEME_KEY).toBe("starlight-theme");
});
