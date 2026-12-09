import { describe, expect, test } from "vitest";
import { docsRegionsPlugin, type HastNode, planDocsRegions } from "../src/lib/docs-regions.ts";
import { regionLabels } from "../src/lib/regions.ts";

// SHIP-353: a docs table that scrolls on a phone takes the keyboard's focus, and every landmark on a page has its own
// name (axe's scrollable-region-focusable and landmark-unique). The docs' HTML step wraps each table in a named,
// focusable region and tells each <ComingSoon /> its section; regionLabels keeps the names apart.

const text = (value: string): HastNode => ({ type: "text", value });
const element = (tagName: string, children: HastNode[] = []): HastNode => ({
	type: "element",
	tagName,
	children,
});
const table = (caption?: string): HastNode =>
	element("table", [
		...(caption === undefined ? [] : [element("caption", [text(caption)])]),
		element("tbody"),
	]);
const comingSoon = (): HastNode => ({
	type: "mdxJsxFlowElement",
	name: "ComingSoon",
	attributes: [],
	children: [],
});

describe("regionLabels", () => {
	test("names each region by its text and kind", () => {
		expect(regionLabels(["Size limits", "Linear"], "table")).toEqual([
			"Size limits, table",
			"Linear, table",
		]);
	});

	test("numbers the regions that share a text", () => {
		expect(regionLabels(["Keys", "Limits", "Keys"], "code")).toEqual([
			"Keys, code 1 of 2",
			"Limits, code",
			"Keys, code 2 of 2",
		]);
	});
});

describe("planDocsRegions", () => {
	test("names each table after its caption or the heading above, nested or wrapped as Starlight wraps headings", () => {
		const first = table();
		const second = table("Exit codes");
		const nested = table();
		const plan = planDocsRegions(
			element("root", [
				element("div", [element("h2", [text("Size "), element("code", [text("limits")])])]),
				first,
				element("h3", [text("Codes")]),
				second,
				element("ul", [element("li", [nested])]),
			]),
		);
		expect(plan.tables).toEqual([
			{ node: first, label: "Size limits, table" },
			{ node: second, label: "Exit codes, table" },
			{ node: nested, label: "Codes, table" },
		]);
	});

	test("numbers two tables under one heading, and names one before any heading after the page", () => {
		const tables = [table(), table(), table()];
		const plan = planDocsRegions(
			element("root", [tables[0] as HastNode, element("h2", [text("Jira")]), ...tables.slice(1)]),
		);
		expect(plan.tables.map(({ label }) => label)).toEqual([
			"This page, table",
			"Jira, table 1 of 2",
			"Jira, table 2 of 2",
		]);
	});

	test("finds each ComingSoon with the section it marks", () => {
		const first = comingSoon();
		const second = comingSoon();
		const plan = planDocsRegions(
			element("root", [
				element("h2", [text("Size limits")]),
				first,
				element("h3", [text("Prune old evidence")]),
				second,
			]),
		);
		expect(plan.notes).toEqual([
			{ node: first, section: "Size limits" },
			{ node: second, section: "Prune old evidence" },
		]);
	});
});

describe("docsRegionsPlugin", () => {
	test("wraps each table in a focusable, named region and passes each ComingSoon its section", () => {
		const wide = table();
		const note = comingSoon();
		const calls: unknown[] = [];
		docsRegionsPlugin().before(element("root", [element("h2", [text("Limits")]), note, wide]), {
			wrapNode: (node, parent) => calls.push(["wrap", node, parent]),
			replaceNode: (node, replacement) => calls.push(["replace", node, replacement]),
		});
		expect(calls).toEqual([
			[
				"wrap",
				wide,
				{
					type: "element",
					tagName: "div",
					properties: {
						class: "docs-table",
						role: "region",
						tabindex: "0",
						"aria-label": "Limits, table",
					},
					children: [],
				},
			],
			[
				"replace",
				note,
				{
					...note,
					attributes: [{ type: "mdxJsxAttribute", name: "section", value: "Limits" }],
				},
			],
		]);
	});
});
