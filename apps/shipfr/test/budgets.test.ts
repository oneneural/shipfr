import { describe, expect, it } from "vitest";
import { budget, loadScale, MAX_SCALE } from "../../../test/budgets.ts";

// SHIP-325: a wall-clock speed budget holds as written on a machine with a core to spare, and is stretched by the
// machine's load per core on a busy one, never past MAX_SCALE or its ceiling (test/budgets.ts).

describe("a wall-clock budget", () => {
	it("is as written while the load is at most one per core", () => {
		expect(loadScale(0, 20)).toBe(1);
		expect(loadScale(19.5, 20)).toBe(1);
		expect(budget(2000, 4000, loadScale(20, 20))).toBe(2000);
	});

	it("stretches by the load per core on a busy machine, up to MAX_SCALE", () => {
		expect(loadScale(30, 20)).toBe(1.5);
		expect(budget(2000, Number.POSITIVE_INFINITY, loadScale(30, 20))).toBe(3000);
		expect(loadScale(400, 20)).toBe(MAX_SCALE);
		expect(loadScale(4, 0)).toBe(MAX_SCALE);
	});

	it("stays under its ceiling, the next slower way the result could come", () => {
		expect(budget(2000, 4000, MAX_SCALE)).toBe(4000);
		expect(budget(5000, 30_000, MAX_SCALE)).toBe(15_000);
	});
});
