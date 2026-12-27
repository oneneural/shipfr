import { describe, expect, it } from "vitest";
import { ENTER_SETTLES_MS, ListPlace, rowAfter } from "../src/list-place.ts";

// SHIP-433.3: the rules of the one hook behind every list's J, K and Enter (`list-keys.ts`), without a page.

const place = (keys: readonly string[], selected: string | null = null): ListPlace => {
	const list = new ListPlace(selected);
	list.show(keys, "", 0);
	return list;
};

describe("where the selection goes when its row leaves", () => {
	it("goes to the row that followed, else the one before", () => {
		expect(rowAfter(["a", "b", "c", "d"], ["a", "c", "d"], "b")).toBe("c");
		expect(rowAfter(["a", "b", "c", "d"], ["a", "d"], "b")).toBe("d");
		expect(rowAfter(["a", "b", "c"], ["a", "b"], "c")).toBe("b");
		// Among rows that moved too, the one that followed it is still found.
		expect(rowAfter(["a", "b", "c", "d"], ["d", "c", "a"], "b")).toBe("c");
	});

	it("keeps a row that is there, one that never was, and any while the list is empty", () => {
		expect(rowAfter(["a", "b"], ["b", "a"], "b")).toBe("b");
		expect(rowAfter(["a", "b"], ["a"], "z")).toBe("z");
		expect(rowAfter(["a", "b"], [], "b")).toBe("b");
		expect(rowAfter(["a"], ["x"], "a")).toBe("a");
		expect(rowAfter(["a"], ["b"], null)).toBeNull();
	});
});

describe("a list's place", () => {
	it("starts at the first row, steps from the last key pressed and stops at the ends", () => {
		const list = place(["a", "b", "c"]);
		expect(list.step("j")).toBe("a");
		// No render in between: each press moves from the one before.
		expect(list.step("J")).toBe("b");
		expect(list.step("ArrowDown")).toBe("c");
		expect(list.step("j")).toBe("c");
		expect(list.step("k")).toBe("b");
		expect(list.step("Home")).toBe("a");
		expect(list.step("k")).toBe("a");
		expect(list.step("End")).toBe("c");
		expect(place([]).step("j")).toBeNull();
	});

	it("follows its row through rows added, taken and reordered around it", () => {
		const list = place(["a", "b", "c"], "b");
		expect(list.show(["n", "c", "b"], "", 0)).toBeNull();
		expect(list.selected).toBe("b");
		expect(list.step("k")).toBe("c");
	});

	it("takes the next row when a live update removes the selected one, and holds Enter until it has been seen", () => {
		const list = place(["a", "b", "c"], "b");
		expect(list.show(["a", "c"], "", 1000)).toBe("c");
		expect(list.selected).toBe("c");
		expect(list.opens(1000)).toBeNull();
		expect(list.opens(1000 + ENTER_SETTLES_MS - 1)).toBeNull();
		expect(list.opens(1000 + ENTER_SETTLES_MS)).toBe("c");
	});

	it("opens at once after the person moves, and not because focus followed the selection", () => {
		const list = place(["a", "b", "c"], "b");
		list.show(["a", "c"], "", 1000);
		list.focused("c");
		expect(list.opens(1001)).toBeNull();
		list.step("k");
		expect(list.opens(1002)).toBe("a");
	});

	it("leaves the selection when the person changes what the list shows", () => {
		const list = place(["a", "b", "c"], "b");
		expect(list.show(["a", "c"], "state=todo", 1000)).toBeNull();
		expect(list.selected).toBe("b");
		// The row isn't there, so nothing opens, and the next key starts at the first.
		expect(list.opens(1001)).toBeNull();
		expect(list.step("j")).toBe("a");
	});

	it("keeps its row while a list is read again", () => {
		const list = place(["a", "b", "c"], "b");
		expect(list.show([], "", 0)).toBeNull();
		expect(list.show(["a", "b", "c"], "", 0)).toBeNull();
		expect(list.selected).toBe("b");
		list.show([], "", 0);
		expect(list.show(["a", "c"], "", 0)).toBe("c");
	});

	it("opens nothing with nothing selected", () => {
		expect(place(["a"]).opens(0)).toBeNull();
	});
});
