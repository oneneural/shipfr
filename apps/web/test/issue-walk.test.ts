import { describe, expect, it } from "vitest";
import { keptOrder, placeText, walkSteps, walkText } from "../src/issue-walk.ts";

const all = (): boolean => true;

describe("the walk through a list (SHIP-433.2)", () => {
	it("keeps references only, each once, and reads them back", () => {
		const steps = [
			{ project: "ATL", issue: "ATL-2" },
			{ project: "WEB/1", issue: "WEB-7" },
			{ project: "ATL", issue: "ATL-2" },
			{ project: "ATL", issue: "" },
		];
		const text = walkText(steps);
		expect(text).toBe("ATL/ATL-2\nWEB%2F1/WEB-7");
		expect(walkSteps(text)).toStrictEqual(steps.slice(0, 2));
		expect(walkText([])).toBeUndefined();
	});

	it("reads nothing from what isn't a walk", () => {
		for (const value of [undefined, null, 7, {}, "", "ATL", "a/b/c", "%E0%A4%A/x"]) {
			expect(walkSteps(value)).toStrictEqual([]);
		}
	});

	it("keeps 800 issues in a few KB", () => {
		const text = walkText(
			Array.from({ length: 800 }, (_, i) => ({ project: "ATL", issue: `ATL-${i + 1}` })),
		);
		expect(text?.length).toBeLessThan(12_000);
		expect(walkSteps(text)).toHaveLength(800);
	});

	it("keeps the place of an issue that left the filter or moved in the list", () => {
		expect(keptOrder(["a", "b", "c"], ["a", "c"], all)).toStrictEqual(["a", "b", "c"]);
		expect(keptOrder(["a", "b", "c"], ["c", "b", "a"], all)).toStrictEqual(["a", "b", "c"]);
	});

	it("drops an issue that is gone and takes a new one where the list has it", () => {
		expect(keptOrder(["a", "b", "c"], ["a", "c"], (ref) => ref !== "b")).toStrictEqual(["a", "c"]);
		expect(keptOrder(["a", "b"], ["new", "a", "x", "y", "b", "z"], all)).toStrictEqual([
			"new",
			"a",
			"x",
			"y",
			"b",
			"z",
		]);
		const same = ["a", "b"];
		expect(keptOrder(same, same, all)).toBe(same);
	});

	it("says the place as people count", () => {
		expect(placeText({ index: 30, total: 48 })).toBe("31 of 48");
	});
});
