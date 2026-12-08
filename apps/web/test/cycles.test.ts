import type { CycleSummary } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	cycleChoices,
	cycleNames,
	cycleSections,
	datesText,
	nextDates,
	relativeCycles,
	whenText,
} from "../src/cycles.ts";

// ADR 0031, "Cycles": how the app words a cycle's dates and phase, orders them and fills in a new one's dates.

const cycle = (n: number, over: Partial<CycleSummary> = {}): CycleSummary => ({
	uid: `c-${n}`,
	id: `cycle-${n}`,
	title: null,
	name: `Cycle ${n}`,
	starts: "2026-12-01",
	ends: "2026-12-14",
	phase: "current",
	days: 14,
	days_left: null,
	starts_in: null,
	file: `.shipfr/cycles/cycle-${n}.md`,
	state: "ok",
	valid: true,
	diagnostics: [],
	revision: "sha256:aaa",
	updated_at: null,
	progress: { done: 0, total: 0, open: 0, canceled: 0, by_status: [] },
	...over,
});

describe("cycles in the app", () => {
	it("words where a cycle is in time", () => {
		expect(whenText({ phase: "current", days_left: 1, starts_in: null })).toBe("1 day left");
		expect(whenText({ phase: "current", days_left: 14, starts_in: null })).toBe("14 days left");
		expect(whenText({ phase: "upcoming", days_left: null, starts_in: 3 })).toBe("Starts in 3 days");
		expect(whenText({ phase: "past", days_left: null, starts_in: null })).toBe("Ended");
		expect(whenText({ phase: null, days_left: null, starts_in: null })).toBe("");
		expect(datesText({ starts: "2026-12-01", ends: "nope" })).toMatch(/ to nope$/);
		expect(datesText({ starts: null, ends: null })).toBe("? to ?");
	});

	it("orders current, then upcoming by start, then past latest first, then unreadable dates", () => {
		const list = [
			cycle(1, { phase: "past", starts: "2026-11-01", ends: "2026-11-14" }),
			cycle(2, { phase: "past", starts: "2026-11-15", ends: "2026-11-30" }),
			cycle(3, { phase: "current" }),
			cycle(4, { phase: "upcoming", starts: "2026-12-15", ends: "2026-12-28" }),
			cycle(5, { phase: null, starts: null, ends: null, uid: null }),
		];
		expect(cycleSections(list).map((s) => [s.phase, s.cycles.map((c) => c.id)])).toStrictEqual([
			["current", ["cycle-3"]],
			["upcoming", ["cycle-4"]],
			["past", ["cycle-2", "cycle-1"]],
			[null, ["cycle-5"]],
		]);
		// A cycle without a UID can't be chosen for an issue.
		expect(cycleChoices(list).map((c) => c.id)).toStrictEqual([
			"cycle-3",
			"cycle-4",
			"cycle-2",
			"cycle-1",
		]);
		// One the service would refuse says why.
		expect(
			cycleChoices([
				cycle(1),
				cycle(2, { valid: false, state: "invalid", phase: null, starts: null }),
				cycle(3, { valid: false, state: "read_only", phase: "upcoming", starts: "2026-12-15" }),
			]).map((c) => [c.id, c.unusable]),
		).toStrictEqual([
			["cycle-1", null],
			["cycle-3", "Read-only: a newer ShipFR wrote it"],
			["cycle-2", "Its file has problems to fix first"],
		]);
		expect(cycleSections([])).toStrictEqual([]);
	});

	it("fills in a new cycle's dates to follow the latest one, as long as it", () => {
		expect(nextDates([])).toBeNull();
		expect(nextDates([cycle(1, { phase: null, starts: null, ends: null })])).toBeNull();
		expect(
			nextDates([
				cycle(1, { starts: "2026-12-01", ends: "2026-12-14" }),
				cycle(2, { phase: "past", starts: "2026-11-24", ends: "2026-11-30" }),
			]),
		).toStrictEqual({ starts: "2026-12-15", ends: "2026-12-28" });
		// Across a month and a year end.
		expect(nextDates([cycle(1, { starts: "2026-12-25", ends: "2026-12-31" })])).toStrictEqual({
			starts: "2027-01-01",
			ends: "2027-01-07",
		});
	});
});

describe("current and next in a filter, as issue list --cycle resolves them (ADR 0031)", () => {
	const at = (uid: string | null, phase: CycleSummary["phase"], starts: string | null) => ({
		uid,
		phase,
		starts,
	});

	it("names the one current cycle and the first upcoming one", () => {
		const when = relativeCycles([
			at("past", "past", "2026-11-01"),
			at("later", "upcoming", "2026-12-21"),
			at("now", "current", "2026-11-23"),
			at("soon", "upcoming", "2026-12-07"),
			at("undated", null, null),
		]);
		expect(when).toStrictEqual({ current: "now", next: "soon" });
		expect(cycleNames("now", when)).toStrictEqual(["now", "current"]);
		expect(cycleNames("soon", when)).toStrictEqual(["soon", "next"]);
		expect(cycleNames("later", when)).toStrictEqual(["later"]);
	});

	it("names no cycle current when two overlap, and none next when none is upcoming", () => {
		expect(
			relativeCycles([at("a", "current", "2026-11-20"), at("b", "current", "2026-11-25")]),
		).toStrictEqual({ current: null, next: null });
		// A next cycle whose UID can't be read is still the one `next` names: a filter by it keeps nothing.
		expect(
			relativeCycles([at(null, "upcoming", "2026-12-07"), at("x", "upcoming", "2026-12-21")]),
		).toStrictEqual({ current: null, next: null });
	});
});
