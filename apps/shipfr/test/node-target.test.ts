import { readFileSync } from "node:fs";
import { NODE_MIN } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { bundleTarget } from "../scripts/node-target.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const { engines } = JSON.parse(read("../package.json")) as { engines: { node: string } };

describe("bundleTarget", () => {
	it("turns >=X.Y.Z into rolldown's nodeX.Y.Z", () => {
		expect(bundleTarget(">=24.16.0")).toEqual({
			ok: true,
			target: "node24.16.0",
			minimum: "24.16.0",
		});
		expect(bundleTarget(">=26.13.1")).toEqual({
			ok: true,
			target: "node26.13.1",
			minimum: "26.13.1",
		});
	});

	it.each([
		["a caret range", "^24.16.0"],
		["two bounds", ">=24.16.0 <27"],
		["an alternative", ">=22.16.0 || >=24.16.0"],
		["no patch", ">=24.16"],
		["a bare version", "24.16.0"],
		["a prerelease", ">=24.16.0-rc.1"],
		["spaces", ">= 24.16.0"],
		["nothing", ""],
	])("refuses %s", (_, range) => {
		expect(bundleTarget(range)).toMatchObject({
			ok: false,
			reason: expect.stringContaining(JSON.stringify(range)),
		});
	});
});

describe("the shipped package's Node", () => {
	it("is a minimum the bundle can target", () => {
		expect(bundleTarget(engines.node).ok).toBe(true);
	});

	it("is the minimum `shipfr doctor` judges by", () => {
		expect(engines.node).toBe(`>=${NODE_MIN}`);
	});

	it("is no newer than the contributor toolchain (.node-version), which builds and tests it", () => {
		const target = bundleTarget(engines.node);
		if (!target.ok) throw new Error(target.reason);
		const dev = read("../../../.node-version").trim().split(".").map(Number);
		const min = target.minimum.split(".").map(Number);
		const compare = dev.reduce((order, part, at) => order || part - (min[at] ?? 0), 0);
		expect(compare).toBeGreaterThanOrEqual(0);
	});
});
