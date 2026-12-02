import { useCallback, useState } from "react";
import { cookieText, cookieValue, writeCookie } from "./lib/cookies.ts";

/**
 * Light, Dark or System (the default). The choice is a cookie (see `lib/cookies.ts`); `public/theme.js` applies it
 * before the first paint, with the same rule as `themeFromCookie` and `isDark` (test/theme.test.ts keeps the two in
 * step), and the app applies changes from then on.
 */
export type Theme = "light" | "dark" | "system";

export const THEMES: readonly Theme[] = ["light", "dark", "system"];

export const THEME_COOKIE = "shipfr_theme";

const SYSTEM_DARK = "(prefers-color-scheme: dark)";

/** The chosen theme: Light or Dark when the cookie says so, otherwise System. */
export function themeFromCookie(cookies: string): Theme {
	const value = cookieValue(cookies, THEME_COOKIE);
	return value === "light" || value === "dark" ? value : "system";
}

/** The cookie that keeps a choice; System is kept by clearing it. */
export function themeCookie(theme: Theme): string {
	return cookieText(THEME_COOKIE, theme === "system" ? null : theme);
}

export function isDark(theme: Theme, systemDark: boolean): boolean {
	return theme === "dark" || (theme === "system" && systemDark);
}

/**
 * Shows the dark or the light tokens. Transitions are off for that one frame (`.theme-switching` in styles.css), so
 * every colour changes together instead of each fading at its own speed.
 */
function show(dark: boolean): void {
	const root = document.documentElement;
	if (root.classList.contains("dark") === dark) return;
	root.classList.add("theme-switching");
	root.classList.toggle("dark", dark);
	document
		.querySelector('meta[name="color-scheme"]')
		?.setAttribute("content", dark ? "dark" : "light");
	// Computes the new colours now, while transitions are still off.
	void getComputedStyle(root).color;
	requestAnimationFrame(() => root.classList.remove("theme-switching"));
}

/** Follows the OS setting while the choice is System, for the page's life: a change shows without a reload. */
export function followSystemTheme(): void {
	const media = matchMedia(SYSTEM_DARK);
	media.addEventListener("change", () => {
		if (themeFromCookie(document.cookie) === "system") show(media.matches);
	});
}

/** The current choice, and a function that keeps and applies a new one at once. */
export function useTheme(): readonly [Theme, (theme: Theme) => void] {
	const [theme, setTheme] = useState(() => themeFromCookie(document.cookie));
	const choose = useCallback((next: Theme) => {
		writeCookie(themeCookie(next));
		show(isDark(next, matchMedia(SYSTEM_DARK).matches));
		setTheme(next);
	}, []);
	return [theme, choose];
}
