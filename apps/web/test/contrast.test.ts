import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// SHIP-149: the theme's text colours meet WCAG 2.2 AA (4.5:1) on every surface they sit on, in light and in dark
// (DESIGN.md, Colors). axe checks what the browser tests show; this checks the tokens themselves, so a colour only some
// data brings up (an amber warning, a green Done) can't fall below it unseen.

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

/** A block's `--name: oklch(L C H)` declarations, without alpha. */
function tokens(selector: string): Map<string, [number, number, number]> {
	const start = css.indexOf(`${selector} {`);
	const block = css.slice(start, css.indexOf("\n}", start));
	const found = new Map<string, [number, number, number]>();
	for (const [, name, l, c, h] of block.matchAll(
		/--([a-z-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\);/g,
	)) {
		found.set(name as string, [Number(l), Number(c), Number(h)]);
	}
	return found;
}

/** OKLCH to linear sRGB, clipped to the gamut (the browser's own conversion). */
function linear([l, c, h]: [number, number, number]): [number, number, number] {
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

function contrast(fg: [number, number, number], bg: [number, number, number]): number {
	const y = (c: [number, number, number]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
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
	it.each(["light", "dark"] as const)("are at least 4.5:1 on every surface in %s", (theme) => {
		const light = tokens(":root");
		const values = theme === "light" ? light : new Map([...light, ...tokens(":root.dark")]);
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

	it("tells a failing pair from a passing one", () => {
		expect(contrast([0.8, 0.15, 80], [0.99, 0.003, 120])).toBeLessThan(2);
		expect(contrast([0.261, 0.025, 131], [0.99, 0.003, 120])).toBeGreaterThan(14);
	});
});
