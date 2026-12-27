import type { IssueList, MilestoneSummary } from "@shipfr/contracts";
import { SIMPLE_WORKFLOW } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { findIssues, findMilestones, otherProjectOf } from "../src/finding.ts";

// SHIP-430.1: what the Parent, Waits on and Milestone pickers offer for what is typed, tested without a page.

const list = (
	rows: readonly (readonly [id: string, title: string, status?: string])[],
): IssueList =>
	({
		states: SIMPLE_WORKFLOW.states,
		issues: rows.map(([id, title, status = "todo"]) => ({
			uid: `u-${id}`,
			id,
			title,
			status,
			updated_at: null,
		})),
	}) as unknown as IssueList;

const atlas = list([
	["ATL-1", "Show trip dates"],
	["ATL-2", "Share a trip by link"],
	["ATL-3", "Revoke a shared link", "done"],
	["ATL-10", "Print the itinerary"],
]);

const keys = (found: { readonly options: readonly { readonly key: string }[] }): string[] =>
	found.options.map(({ key }) => key);

describe("finding an issue", () => {
	it("by its ID, its number or words of its title, an open one before a done one", () => {
		expect(keys(findIssues(atlas, "atl-2", []))).toStrictEqual(["u-ATL-2"]);
		expect(keys(findIssues(atlas, "1", []))).toStrictEqual(["u-ATL-1", "u-ATL-10"]);
		expect(keys(findIssues(atlas, "link", []))).toStrictEqual(["u-ATL-2", "u-ATL-3"]);
		expect(keys(findIssues(atlas, "trip share", []))).toStrictEqual(["u-ATL-2"]);
	});

	it("never offers the ones left out: itself, and those named already", () => {
		expect(keys(findIssues(atlas, "", ["u-ATL-1", "u-ATL-3"]))).toStrictEqual([
			"u-ATL-2",
			"u-ATL-10",
		]);
	});

	it("offers an ID the list doesn't have as it was typed, for core to judge", () => {
		const found = findIssues(atlas, "web-7", []);
		expect(found.options).toStrictEqual([
			{ key: "WEB-7", id: "WEB-7", title: "Use this ID", detail: null, status: null },
		]);
		// One it leaves out is named too, first, so that Enter takes it and not ATL-10: core says why it can't be.
		expect(keys(findIssues(atlas, "ATL-1", ["u-ATL-1"]))).toStrictEqual(["ATL-1", "u-ATL-10"]);
		expect(keys(findIssues(atlas, "nothing here", []))).toStrictEqual([]);
	});

	it("says a list that isn't read yet is being read", () => {
		expect(findIssues(undefined, "", []).note).toBe("Loading issues…");
		expect(keys(findIssues(undefined, "ATL-2", []))).toStrictEqual(["ATL-2"]);
	});
});

describe("whose issues are looked in", () => {
	const projects = [
		{ uid: "a", key: "ATL", name: "Atlas" },
		{ uid: "w", key: "WEB", name: "Atlas web" },
	];
	it("is another project once its key is typed", () => {
		expect(otherProjectOf("web-", projects, "a")?.uid).toBe("w");
		expect(otherProjectOf("WEB-7", projects, "a")?.uid).toBe("w");
		expect(otherProjectOf("web", projects, "a")).toBeNull();
		expect(otherProjectOf("ATL-1", projects, "a")).toBeNull();
		expect(otherProjectOf("OPS-1", projects, "a")).toBeNull();
	});
});

describe("finding a milestone", () => {
	const milestone = (id: string, title: string, status: string): MilestoneSummary =>
		({ uid: `u-${id}`, id, title, status }) as unknown as MilestoneSummary;
	const all = [
		milestone("m-1", "Alpha", "done"),
		milestone("m-2", "Public beta", "open"),
		milestone("m-10", "Launch", "open"),
	];
	it("puts the open ones first, in the project's order, and finds by ID or words", () => {
		expect(keys(findMilestones(all, ""))).toStrictEqual(["u-m-2", "u-m-10", "u-m-1"]);
		expect(keys(findMilestones(all, "beta pub"))).toStrictEqual(["u-m-2"]);
		expect(keys(findMilestones(all, "M-1"))).toStrictEqual(["u-m-1", "u-m-10"]);
		expect(findMilestones(all, "alpha").options[0]?.detail).toBe("Done");
	});
});
