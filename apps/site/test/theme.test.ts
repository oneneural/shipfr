import { expect, test } from "vitest";
import {
	fromStored,
	menuTarget,
	resolveTheme,
	THEME_CHOICES,
	THEME_KEY,
	THEME_LABELS,
	themeName,
	toStored,
} from "../src/lib/theme.ts";

// The theme choice every page shares (SHIP-351): System, Light or Dark, stored as Starlight stores it, so the landing
// page and the docs read one value. SHIP-361: one button with a menu sets it.

test("resolves System from the OS setting", () => {
	expect(resolveTheme("system", true)).toBe("dark");
	expect(resolveTheme("system", false)).toBe("light");
	expect(resolveTheme("light", true)).toBe("light");
	expect(resolveTheme("dark", false)).toBe("dark");
});

test("offers System, Light and Dark, in that order, and names the button by the choice", () => {
	expect(THEME_CHOICES).toEqual(["system", "light", "dark"]);
	expect(THEME_CHOICES.map((choice) => THEME_LABELS[choice])).toEqual(["System", "Light", "Dark"]);
	expect(themeName("system")).toBe("Theme: System");
	expect(themeName("dark")).toBe("Theme: Dark");
});

test("moves through the menu's rows as the menu-button pattern does", () => {
	// Down and Up wrap; Home and End jump; any other key moves nothing.
	expect(menuTarget("ArrowDown", 0, 3)).toBe(1);
	expect(menuTarget("ArrowDown", 2, 3)).toBe(0);
	expect(menuTarget("ArrowUp", 0, 3)).toBe(2);
	expect(menuTarget("ArrowUp", 2, 3)).toBe(1);
	expect(menuTarget("Home", 2, 3)).toBe(0);
	expect(menuTarget("End", 0, 3)).toBe(2);
	expect(menuTarget("a", 1, 3)).toBeUndefined();
	expect(menuTarget("Enter", 1, 3)).toBeUndefined();
	// Focus outside the rows (-1): Down starts at the first, Up at the last.
	expect(menuTarget("ArrowDown", -1, 3)).toBe(0);
	expect(menuTarget("ArrowUp", -1, 3)).toBe(2);
});

test("round-trips through Starlight's stored value", () => {
	for (const choice of THEME_CHOICES) {
		expect(fromStored(toStored(choice))).toBe(choice);
	}
	expect(fromStored(null)).toBe("system");
	expect(fromStored("nonsense")).toBe("system");
	// Starlight writes "" for System and reads "auto" as System.
	expect(toStored("system")).toBe("");
	expect(fromStored("auto")).toBe("system");
	expect(THEME_KEY).toBe("starlight-theme");
});
