import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// SHIP-149: the theme's text colours meet WCAG 2.2 AA (4.5:1) on every surface they sit on, in light and in dark
// (DESIGN.md, Colors). axe checks what the browser tests show; this checks the tokens themselves, so a colour only some
// data brings up (an amber warning, a green Done) can't fall below it unseen. SHIP-149.2: the bar that marks the item
// the arrows reach in a menu, picker or the palette is at least 3:1 (1.4.11) on what it sits on. SHIP-433.1: the same
// bar marks a list's selected row and the sidebar's current entry, and a text field's border is at least 3:1 too.

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

type Oklch = [number, number, number];

/** A block's `--name: oklch(L C H)` (without alpha) and `--name: var(--other)` declarations. */
function tokens(selector: string): Map<string, Oklch | string> {
	const start = css.indexOf(`${selector} {`);
	const block = css.slice(start, css.indexOf("\n}", start));
	const found = new Map<string, Oklch | string>();
	for (const [, name, l, c, h] of block.matchAll(
		/--([a-z-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\);/g,
	)) {
		found.set(name as string, [Number(l), Number(c), Number(h)]);
	}
	for (const [, name, other] of block.matchAll(/--([a-z-]+): var\(--([a-z-]+)\);/g)) {
		found.set(name as string, other as string);
	}
	return found;
}

/** The theme's tokens, `.dark` over `:root` as the browser does, each `var()` followed to its colour. */
function theme(which: "light" | "dark"): Map<string, Oklch> {
	const light = tokens(":root");
	const raw = which === "light" ? light : new Map([...light, ...tokens(":root.dark")]);
	const resolved = new Map<string, Oklch>();
	for (const name of raw.keys()) {
		let value = raw.get(name);
		for (let hops = 0; typeof value === "string" && hops < 8; hops++) value = raw.get(value);
		if (Array.isArray(value)) resolved.set(name, value);
	}
	return resolved;
}

/** OKLCH to linear sRGB, clipped to the gamut (the browser's own conversion). */
function linear([l, c, h]: Oklch): Oklch {
	const a = c * Math.cos((h * Math.PI) / 180);
	const b = c * Math.sin((h * Math.PI) / 180);
	const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const clip = (v: number): number => Math.min(1, Math.max(0, v));
	return [
		clip(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
		clip(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
		clip(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
	];
}

function contrast(fg: Oklch, bg: Oklch): number {
	const y = (c: Oklch): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
	const [hi, lo] = [y(linear(fg)), y(linear(bg))].sort((p, q) => q - p) as [number, number];
	return (hi + 0.05) / (lo + 0.05);
}

const TEXT = [
	"foreground",
	"muted-foreground",
	"primary",
	"destructive",
	"status-progress",
	"status-review",
	"status-done",
];
const SURFACES = ["background", "card", "sidebar", "muted"];

describe("the theme's text colours (SHIP-149)", () => {
	it.each(["light", "dark"] as const)("are at least 4.5:1 on every surface in %s", (which) => {
		const values = theme(which);
		const below: string[] = [];
		for (const text of TEXT) {
			for (const surface of SURFACES) {
				const fg = values.get(text);
				const bg = values.get(surface);
				if (fg === undefined || bg === undefined) {
					below.push(`${text} on ${surface}: not an oklch token`);
					continue;
				}
				const ratio = contrast(fg, bg);
				if (ratio < 4.5) below.push(`${text} on ${surface}: ${ratio.toFixed(2)}`);
			}
		}
		expect(below).toStrictEqual([]);
	});

	it.each(["light", "dark"] as const)(
		"leave the highlight bar at least 3:1 on what it sits on in %s",
		(which) => {
			const values = theme(which);
			const below: string[] = [];
			const bar = values.get("highlight");
			// The popover and the palette's dialog, the item's own muted fill, a list's background, and the sidebar's.
			for (const surface of ["popover", "muted", "background", "sidebar"]) {
				const bg = values.get(surface);
				if (bar === undefined || bg === undefined) {
					below.push(`highlight on ${surface}: not an oklch token`);
					continue;
				}
				const ratio = contrast(bar, bg);
				if (ratio < 3) below.push(`highlight on ${surface}: ${ratio.toFixed(2)}`);
			}
			expect(below).toStrictEqual([]);
		},
	);

	it.each(["light", "dark"] as const)(
		"leave a text field's border at least 3:1 on what it sits on in %s (SHIP-433.1)",
		(which) => {
			const values = theme(which);
			const below: string[] = [];
			const field = values.get("field");
			for (const surface of ["background", "card", "popover"]) {
				const bg = values.get(surface);
				if (field === undefined || bg === undefined) {
					below.push(`field on ${surface}: not an oklch token`);
					continue;
				}
				const ratio = contrast(field, bg);
				if (ratio < 3) below.push(`field on ${surface}: ${ratio.toFixed(2)}`);
			}
			expect(below).toStrictEqual([]);
		},
	);

	it("tells a failing pair from a passing one", () => {
		expect(contrast([0.8, 0.15, 80], [0.99, 0.003, 120])).toBeLessThan(2);
		expect(contrast([0.261, 0.025, 131], [0.99, 0.003, 120])).toBeGreaterThan(14);
	});
});
