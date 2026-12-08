/**
 * The theme choice every page of the site shares: System (the default), Light or Dark. It is stored where Starlight
 * stores its own (`localStorage["starlight-theme"]`, with Starlight's values), so the landing page and the docs read
 * one choice. `components/ThemeScript.astro` applies it before the first paint; `components/ThemeSwitch.astro` changes
 * it.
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

/** The choice after this one, as the phone's single theme button cycles: System, Light, Dark, then System again. */
export function nextChoice(choice: ThemeChoice): ThemeChoice {
	if (choice === "system") return "light";
	if (choice === "light") return "dark";
	return "system";
}

/** The value stored for a choice. Starlight stores System as an empty string. */
export function toStored(choice: ThemeChoice): string {
	return choice === "system" ? "" : choice;
}

/** The choice a stored value means. Anything but "light" or "dark" is System, as Starlight reads it ("auto" too). */
export function fromStored(value: string | null): ThemeChoice {
	return value === "light" || value === "dark" ? value : "system";
}
