import { readFileSync } from "node:fs";
import { NODE_RANGE, NODE_WORDS, nodeCheck } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { bundleTarget } from "../scripts/node-target.ts";
import { nodeWords } from "../src/node-version.ts";
import { SUPPORTED_NODES, UNSUPPORTED_NODES } from "./nodes.ts";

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

	it("takes the oldest of an older line and a minimum after it", () => {
		expect(bundleTarget("^24.16.0 || >=26.1.0")).toEqual({
			ok: true,
			target: "node24.16.0",
			minimum: "24.16.0",
		});
	});

	it.each([
		["a caret range alone, which refuses every newer Node", "^24.16.0"],
		["two bounds", ">=24.16.0 <27"],
		["two minimums", ">=22.16.0 || >=24.16.0"],
		["the newest first", ">=26.1.0 || ^24.16.0"],
		["a line newer than the minimum", "^26.1.0 || >=24.16.0"],
		["a line of the minimum's own major", "^26.1.0 || >=26.5.0"],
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
	it("is a range the bundle can target", () => {
		expect(bundleTarget(engines.node).ok).toBe(true);
	});

	it("is the range `shipfr doctor` judges by, in the words the entry says it in", () => {
		expect(NODE_RANGE).toBe(engines.node);
		expect(NODE_WORDS).toBe(nodeWords(engines.node));
	});

	it("is judged alike by `shipfr doctor` and the entry", () => {
		for (const node of UNSUPPORTED_NODES) expect(nodeCheck(node).status, node).toBe("fail");
		for (const node of SUPPORTED_NODES) expect(nodeCheck(node).status, node).toBe("ok");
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

describe("the pages", () => {
	// Each says which Nodes ShipFR runs on, in the program's own words. The changelog and the ADRs keep what was true
	// at their date.
	it.each([
		"README.md",
		"AGENTS.md",
		"CONTRIBUTING.md",
		"apps/shipfr/README.md",
		"apps/site/src/content/docs/docs/install.mdx",
		"apps/site/src/content/docs/docs/quickstart.mdx",
		"apps/site/src/data/site.ts",
		"docs/releasing.md",
		"packages/cli/docs/output.md",
		"packages/core/docs/doctor.md",
		"packages/markdown/docs/editing-profile.md",
	])("%s names the package's Nodes", (page) => {
		const text = read(`../../../${page}`);
		expect(text).toContain(nodeWords(engines.node));
		// No bare minimum beside them, which would let in the Nodes between the two lines.
		const rest = text.replaceAll(nodeWords(engines.node) ?? "", "");
		expect(rest).not.toMatch(/24\.16(\.0)?`? or (later|newer)/);
	});
});
