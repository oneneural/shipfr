import { describe, expect, it } from "vitest";
import { firstRows, manyNew } from "../src/gradual.ts";

const keys = (count: number, from = 1): string[] =>
	Array.from({ length: count }, (_, n) => `LNG-${from + n}`);

describe("firstRows: the rows a long list draws first", () => {
	const at = { scrolled: 0, height: 900, rowHeight: 36, needed: -1 };

	it("fills the view and a few rows under it", () => {
		expect(firstRows(at)).toBe(30);
		expect(firstRows({ ...at, height: 2160 })).toBe(65);
	});

	it("reaches down to where the list is scrolled", () => {
		expect(firstRows({ ...at, scrolled: 18_000 })).toBe(530);
	});

	it("reaches down to a row that must be there", () => {
		expect(firstRows({ ...at, needed: 799 })).toBe(800);
	});
});

describe("manyNew: whether a list's rows come in steps", () => {
	it("is true for a list just loaded or a filter cleared", () => {
		expect(manyNew(new Set(), keys(800))).toBe(true);
		expect(manyNew(new Set(keys(100)), keys(800))).toBe(true);
	});

	it("is false for a filter applied, a new order and a few new issues", () => {
		const before = new Set(keys(800));
		expect(manyNew(before, keys(100, 300))).toBe(false);
		expect(manyNew(before, keys(800).reverse())).toBe(false);
		expect(manyNew(before, keys(803))).toBe(false);
	});
});
