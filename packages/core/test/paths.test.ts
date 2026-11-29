import { describe, expect, it } from "vitest";
import { baseName, isInside } from "../src/paths.ts";

describe("isInside", () => {
	it.each([
		["/a/b", "/a/b", true],
		["/a/b", "/a/b/c", true],
		["/a/b", "/a/bc", false],
		["/a/b", "/a", false],
		["/", "/a", true],
		["C:\\work", "C:\\work\\atlas", true],
		["C:\\work", "C:\\workshop", false],
	])("%s contains %s: %s", (root, path, expected) => {
		expect(isInside(root, path)).toBe(expected);
	});
});

describe("baseName", () => {
	it.each([
		["/home/dana/atlas", "atlas"],
		["/home/dana/atlas/", "atlas"],
		["C:\\work\\atlas", "atlas"],
		["/", ""],
		["C:\\", ""],
	])("%s is %j", (path, expected) => {
		expect(baseName(path)).toBe(expected);
	});
});
