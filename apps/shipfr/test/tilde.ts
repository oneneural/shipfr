import { join, sep } from "node:path";

// The paths ShipFR prints for a test's files, written as this system writes them (ADR 0036): with `\` on Windows, and
// there whole, not from `~`, in a command to paste, since cmd expands no `~` and PowerShell none in quotes. On macOS and
// Linux each is the text a person sees in the docs, `~/dev/atlas`.

/** A path under the test's HOME as ShipFR shows it: `~/dev/atlas`, or `~\dev\atlas` on Windows (SHIP-364.3). */
export function tilded(...parts: readonly string[]): string {
	return ["~", ...parts].join(sep);
}

/** `tilded` as a pattern that matches that text only, for a test's regular expression. */
export function tildedPattern(...parts: readonly string[]): string {
	return tilded(...parts).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A path under the test's `home` in a command the CLI prints to paste: `~/work/tickets.csv`, or the whole path on
 * Windows, bare, as a test's folders hold no space or sign PowerShell reads.
 */
export function pasted(home: string, ...parts: readonly string[]): string {
	return process.platform === "win32" ? join(home, ...parts) : tilded(...parts);
}

/**
 * A test's folder as core's and the web app's command hints show it, whole on every system: on Windows in single
 * quotes, which PowerShell (its default terminal) reads, since its `\` isn't a character a POSIX shell takes bare
 * (coordinator, 2026-12-12, SHIP-364.17); as it is elsewhere, where a test's folders hold only those characters.
 */
export function shellPath(path: string): string {
	return process.platform === "win32" ? `'${path}'` : path;
}

/** A path as JSON text holds it, without its quotes: as it is, or with each `\` doubled on Windows. */
export function inJson(path: string): string {
	return JSON.stringify(path).slice(1, -1);
}

/**
 * Output a docs page shows, with its `~/…` paths as ShipFR prints them here for the test's `home`: `pasted` after
 * `shipfr import <reader>`, `tilded` elsewhere. On macOS and Linux it is the page's text as it is.
 */
export function documented(output: string, home: string): string {
	return output.replace(
		/(\bshipfr import \S+ )?~\/([\w./-]+)/g,
		(_, command: string | undefined, path: string) => {
			const parts = path.split("/");
			return command === undefined ? tilded(...parts) : `${command}${pasted(home, ...parts)}`;
		},
	);
}
