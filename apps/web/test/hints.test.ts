import { describe, expect, it } from "vitest";
import { fitHints, type HintSize, sameFit } from "../src/hints.ts";

// The list's bar beside an open issue: as measured in Chrome at 13 px Inter, keys about 20 to 40 px wide.
const hint = (id: string, full: number, keys: number, rank: number, keep = false): HintSize => ({
	id,
	full,
	keys,
	rank,
	keep,
});
const BAR = [
	hint("move", 78, 40, 5),
	hint("open", 92, 20, 6, true),
	hint("reorder", 106, 50, 1),
	hint("filter", 58, 20, 4),
	hint("create", 86, 20, 3),
	hint("close", 70, 30, 7, true),
	hint("reference", 92, 20, 8, true),
];
const GAP = 24;
/** All of them with their labels: 582 px of hints and 6 gaps. */
const ALL = 582 + 6 * GAP;

describe("fitting the shortcut bar on one line (SHIP-299.6, SHIP-303)", () => {
	it("shows every hint with its label when they fit", () => {
		expect(fitHints(ALL, BAR, GAP)).toStrictEqual({
			labels: true,
			shown: ["move", "open", "reorder", "filter", "create", "close", "reference"],
		});
	});

	it("drops the hints worth least first, one at a time, and keeps their order", () => {
		expect(fitHints(ALL - 1, BAR, GAP)).toStrictEqual({
			labels: true,
			shown: ["move", "open", "filter", "create", "close", "reference"],
		});
		// Then New issue, then Filter, then Move.
		expect(fitHints(ALL - 106 - GAP - 1, BAR, GAP).shown).toStrictEqual([
			"move",
			"open",
			"filter",
			"close",
			"reference",
		]);
		expect(fitHints(78 + 92 + 70 + 92 + 3 * GAP, BAR, GAP)).toStrictEqual({
			labels: true,
			shown: ["move", "open", "close", "reference"],
		});
	});

	it("never drops Open issue, Close or Shortcuts while their labels fit", () => {
		const kept = 92 + 70 + 92 + 2 * GAP;
		expect(fitHints(kept, BAR, GAP)).toStrictEqual({
			labels: true,
			shown: ["open", "close", "reference"],
		});
	});

	it("shows keys only, the most worth first, when even the kept hints don't fit with labels", () => {
		const kept = 92 + 70 + 92 + 2 * GAP;
		const narrow = fitHints(kept - 1, BAR, GAP);
		expect(narrow.labels).toBe(false);
		// Shortcuts, Close, Open issue, Move and Filter fit as keys (130 px and 4 gaps); New issue would not.
		expect(fitHints(130 + 4 * GAP, BAR, GAP)).toStrictEqual({
			labels: false,
			shown: ["move", "open", "filter", "close", "reference"],
		});
		expect(fitHints(20, BAR, GAP)).toStrictEqual({ labels: false, shown: ["reference"] });
		expect(fitHints(0, BAR, GAP)).toStrictEqual({ labels: false, shown: [] });
	});

	it("tells a fit that changes from one that doesn't", () => {
		const a = fitHints(ALL, BAR, GAP);
		expect(sameFit(a, fitHints(ALL + 50, BAR, GAP))).toBe(true);
		expect(sameFit(a, fitHints(ALL - 1, BAR, GAP))).toBe(false);
		expect(sameFit(a, { ...a, labels: false })).toBe(false);
	});
});
