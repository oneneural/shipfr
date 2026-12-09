/**
 * The theme choice every page of the site shares: System (the default), Light or Dark. It is stored where Starlight
 * stores its own (`localStorage["starlight-theme"]`, with Starlight's values), so the landing page and the docs read
 * one choice. `components/ThemeScript.astro` applies it before the first paint; `components/ThemeSwitch.astro`, one
 * button with a menu, changes it.
 */

/** What the person chose. System follows the operating system's setting. */
export type ThemeChoice = "system" | "light" | "dark";

/** The theme a page paints in: `data-theme` on `<html>`. */
export type Theme = "light" | "dark";

/** Starlight's `localStorage` key for the theme. */
export const THEME_KEY = "starlight-theme";

/** The theme to paint for a choice, given whether the operating system prefers dark. */
export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): Theme {
	if (choice === "system") return prefersDark ? "dark" : "light";
	return choice;
}

/** The choices, in the menu's order. */
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

/** What each choice is called, in the menu and in the button's name. */
export const THEME_LABELS: Readonly<Record<ThemeChoice, string>> = {
	system: "System",
	light: "Light",
	dark: "Dark",
};

/** The theme button's accessible name and title: what it sets and the current choice, as the web app says it. */
export function themeName(choice: ThemeChoice): string {
	return `Theme: ${THEME_LABELS[choice]}`;
}

/**
 * The row a key moves the menu's focus to, of `count` rows with `from` focused (-1 for none), as the menu-button
 * pattern has it: Down and Up step and wrap, Home and End jump. Undefined for any other key.
 */
export function menuTarget(key: string, from: number, count: number): number | undefined {
	if (key === "ArrowDown") return from < 0 ? 0 : (from + 1) % count;
	if (key === "ArrowUp") return from < 0 ? count - 1 : (from - 1 + count) % count;
	if (key === "Home") return 0;
	if (key === "End") return count - 1;
	return undefined;
}

/** The value stored for a choice. Starlight stores System as an empty string. */
export function toStored(choice: ThemeChoice): string {
	return choice === "system" ? "" : choice;
}

/** The choice a stored value means. Anything but "light" or "dark" is System, as Starlight reads it ("auto" too). */
export function fromStored(value: string | null): ThemeChoice {
	return value === "light" || value === "dark" ? value : "system";
}
