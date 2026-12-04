import type { Shortcut, ShortcutEntry } from "./commands.ts";

/**
 * Reading key presses against the shortcut map (SHIP-299.2): whether a press is a step of a shortcut, and the chords
 * (G then B) pressed in turn. Pure, so it is tested without a page; `shortcuts.ts` binds it to the window.
 */

/** A key press, as `KeyboardEvent` gives it. */
export interface KeyPress {
	readonly key: string;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly altKey: boolean;
	readonly shiftKey: boolean;
}

/** How long after a chord's first key its second counts (G then D). */
export const CHORD_MS = 1000;

const MODIFIERS = new Set(["Mod", "Shift", "Alt"]);

/**
 * Whether a press is one step of a shortcut (`["Mod", "K"]`, `["G"]`, `["?"]`). `Mod` is ⌘ or Ctrl, either on any
 * system, as the palette has always taken them. A letter is matched whatever its case (Caps Lock), with Shift only
 * when the step has it. A symbol (`?`, `/`) is matched by the character, whatever Shift took to type it on the
 * layout. Any other modifier held means another shortcut, never this one.
 */
export function pressMatches(step: readonly string[], press: KeyPress): boolean {
	const key = step.find((each) => !MODIFIERS.has(each));
	if (key === undefined) return false;
	const mod = step.includes("Mod");
	if ((press.metaKey || press.ctrlKey) !== mod) return false;
	if (press.metaKey && press.ctrlKey) return false;
	if (press.altKey !== step.includes("Alt")) return false;
	const letter = /^[A-Z]$/.test(key);
	const symbol = key.length === 1 && !letter;
	if (!symbol && press.shiftKey !== step.includes("Shift")) return false;
	// With Alt, a Mac types another character (⌥G is ©): the arrows are the only keys the map takes with Alt.
	return letter ? press.key.toLowerCase() === key.toLowerCase() : press.key === key;
}

/** What a press means, read with the presses before it. */
export type KeyReading =
	/** It completes this entry's shortcut. */
	| { readonly kind: "match"; readonly entry: ShortcutEntry }
	/** It starts a chord: nothing yet, the next key says. */
	| { readonly kind: "pending" }
	| { readonly kind: "none" };

/**
 * Reads presses against `entries` in turn, keeping a chord's first step for `CHORD_MS`. A chord's second key that
 * finishes no chord is read again on its own (G then J moves the selection).
 */
export function keyReader(entries: readonly ShortcutEntry[]): {
	read: (press: KeyPress, now: number) => KeyReading;
	reset: () => void;
} {
	let first: { readonly press: KeyPress; readonly at: number } | null = null;
	const steps = (shortcut: Shortcut): number => shortcut.length;
	const read = (press: KeyPress, now: number): KeyReading => {
		const before = first !== null && now - first.at <= CHORD_MS ? first.press : null;
		first = null;
		if (before !== null) {
			for (const entry of entries) {
				for (const shortcut of entry.keys) {
					const [a, b] = shortcut;
					if (steps(shortcut) === 2 && a !== undefined && b !== undefined) {
						if (pressMatches(a, before) && pressMatches(b, press)) return { kind: "match", entry };
					}
				}
			}
		}
		for (const entry of entries) {
			for (const shortcut of entry.keys) {
				const [a] = shortcut;
				if (a === undefined || !pressMatches(a, press)) continue;
				if (steps(shortcut) === 1) return { kind: "match", entry };
			}
		}
		const starts = entries.some((entry) =>
			entry.keys.some((shortcut) => {
				const [a] = shortcut;
				return steps(shortcut) === 2 && a !== undefined && pressMatches(a, press);
			}),
		);
		if (starts) {
			first = { press, at: now };
			return { kind: "pending" };
		}
		return { kind: "none" };
	};
	return {
		read,
		reset: () => {
			first = null;
		},
	};
}

/** Whether a press is any of the entry's shortcuts of one step (a handler of its own checking a key, `?` to close). */
export function isPress(entry: ShortcutEntry | undefined, press: KeyPress): boolean {
	return (
		entry?.keys.some((shortcut) => {
			const [a] = shortcut;
			return shortcut.length === 1 && a !== undefined && pressMatches(a, press);
		}) ?? false
	);
}
