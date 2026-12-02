import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { cookieText, cookieValue } from "../src/lib/cookies.ts";
import { isDark, THEME_COOKIE, themeCookie, themeFromCookie } from "../src/theme.ts";

describe("cookies", () => {
	it("finds one cookie among others, by its whole name", () => {
		expect(cookieValue("a=1; shipfr_theme=dark; b=2", "shipfr_theme")).toBe("dark");
		expect(cookieValue("shipfr_theme=light", "shipfr_theme")).toBe("light");
		expect(cookieValue("xshipfr_theme=dark", "shipfr_theme")).toBeUndefined();
		expect(cookieValue("shipfr_theme_x=dark", "shipfr_theme")).toBeUndefined();
		expect(cookieValue("", "shipfr_theme")).toBeUndefined();
	});

	it("is kept for every port of this host for 400 days, or cleared", () => {
		expect(cookieText("shipfr_detail_width", "512")).toBe(
			"shipfr_detail_width=512; Path=/; Max-Age=34560000; SameSite=Strict",
		);
		expect(cookieText("shipfr_detail_width", null)).toBe(
			"shipfr_detail_width=; Path=/; Max-Age=0; SameSite=Strict",
		);
	});
});

describe("theme", () => {
	it("reads Light or Dark from the cookie, and anything else as System", () => {
		expect(themeFromCookie("shipfr_theme=light")).toBe("light");
		expect(themeFromCookie("a=1; shipfr_theme=dark")).toBe("dark");
		expect(themeFromCookie("shipfr_theme=system")).toBe("system");
		expect(themeFromCookie("shipfr_theme=Dark")).toBe("system");
		expect(themeFromCookie("shipfr_theme=blue")).toBe("system");
		expect(themeFromCookie("")).toBe("system");
	});

	it("keeps Light and Dark in the cookie, and System by clearing it", () => {
		expect(themeCookie("dark")).toBe(
			`${THEME_COOKIE}=dark; Path=/; Max-Age=34560000; SameSite=Strict`,
		);
		expect(themeCookie("light")).toContain(`${THEME_COOKIE}=light;`);
		expect(themeCookie("system")).toBe(`${THEME_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`);
	});

	it("is dark when chosen, or when System and the OS is dark", () => {
		expect(isDark("dark", false)).toBe(true);
		expect(isDark("light", true)).toBe(false);
		expect(isDark("system", true)).toBe(true);
		expect(isDark("system", false)).toBe(false);
	});
});

/** Runs `public/theme.js` against a fake page, as the browser does before the first paint. */
function firstPaint(cookie: string, systemDark: boolean): { dark: boolean; scheme: string } {
	const classes = new Set<string>();
	let scheme = "light dark";
	const document = {
		cookie,
		documentElement: {
			classList: {
				toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
			},
		},
		querySelector: (selector: string) =>
			selector === 'meta[name="color-scheme"]'
				? { setAttribute: (_name: string, value: string) => (scheme = value) }
				: null,
	};
	const matchMedia = (query: string) => ({
		matches: query === "(prefers-color-scheme: dark)" && systemDark,
	});
	const script = readFileSync(new URL("../public/theme.js", import.meta.url), "utf8");
	runInNewContext(script, { document, matchMedia });
	return { dark: classes.has("dark"), scheme };
}

describe("the first-paint script (public/theme.js)", () => {
	const cookies = [
		"",
		"shipfr_theme=dark",
		"shipfr_theme=light",
		"a=1; shipfr_theme=dark; b=2",
		"a=1;shipfr_theme=light",
		"shipfr_theme=system",
		"shipfr_theme=Dark",
		"shipfr_theme=darker",
		"xshipfr_theme=dark",
		"shipfr_theme_x=dark",
		"shipfr_session_4300=abc; shipfr_theme=light",
	];

	it("sets the same theme as the app would, for every cookie and OS setting", () => {
		for (const cookie of cookies) {
			for (const systemDark of [false, true]) {
				const dark = isDark(themeFromCookie(cookie), systemDark);
				expect(firstPaint(cookie, systemDark), `${cookie} with a dark OS: ${systemDark}`).toEqual({
					dark,
					scheme: dark ? "dark" : "light",
				});
			}
		}
	});

	it("leaves no names behind on the page", () => {
		const context: Record<string, unknown> = {
			document: {
				cookie: "",
				documentElement: { classList: { toggle: () => true } },
				querySelector: () => null,
			},
			matchMedia: () => ({ matches: false }),
		};
		runInNewContext(readFileSync(new URL("../public/theme.js", import.meta.url), "utf8"), context);
		expect(Object.keys(context).sort()).toEqual(["document", "matchMedia"]);
	});
});
