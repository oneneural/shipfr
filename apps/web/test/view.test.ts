import type { IssueListItem } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { NO_FILTER } from "../src/issues.ts";
import {
	directionLabel,
	MANUAL,
	paramsOf,
	reorderOffText,
	sortIssues,
	sortOn,
	viewFromParams,
	viewParams,
} from "../src/view.ts";

type Row = Pick<IssueListItem, "id" | "title" | "priority" | "updated_at" | "created_at">;

const row = (id: string, more: Partial<Row> = {}): Row => ({
	id,
	title: `Issue ${id}`,
	priority: null,
	updated_at: null,
	created_at: null,
	...more,
});

// SHIP-289.5: sorting a project's issues, and the view's URL.
describe("sortIssues", () => {
	const rows = [
		row("ATL-10", {
			title: "banana",
			priority: "low",
			created_at: "2026-11-02T00:00:00Z",
			updated_at: "2026-12-01T00:00:00.000Z",
		}),
		row("ATL-9", { title: "Apple", priority: "urgent", created_at: "2026-11-03T00:00:00Z" }),
		row("ATL-2", {
			title: "cherry",
			priority: "high",
			created_at: "2026-11-01T00:00:00Z",
			updated_at: "2026-12-03T00:00:00.000Z",
		}),
		row("ATL-11", { title: null, priority: "high" }),
	];
	const ids = (sorted: readonly Row[]): (string | null)[] => sorted.map((each) => each.id);

	it("keeps the manual order as given", () => {
		expect(sortIssues(rows, MANUAL)).toBe(rows);
	});

	it("sorts by priority, urgent first or low first, equal ones in the manual order", () => {
		expect(ids(sortIssues(rows, sortOn("priority")))).toStrictEqual([
			"ATL-9",
			"ATL-2",
			"ATL-11",
			"ATL-10",
		]);
		expect(ids(sortIssues(rows, { key: "priority", direction: "asc" }))).toStrictEqual([
			"ATL-10",
			"ATL-2",
			"ATL-11",
			"ATL-9",
		]);
	});

	it("sorts by created and updated, newest first, and puts issues without the time last either way", () => {
		expect(ids(sortIssues(rows, sortOn("created")))).toStrictEqual([
			"ATL-9",
			"ATL-10",
			"ATL-2",
			"ATL-11",
		]);
		expect(ids(sortIssues(rows, { key: "created", direction: "asc" }))).toStrictEqual([
			"ATL-2",
			"ATL-10",
			"ATL-9",
			"ATL-11",
		]);
		expect(ids(sortIssues(rows, sortOn("updated")))).toStrictEqual([
			"ATL-2",
			"ATL-10",
			"ATL-9",
			"ATL-11",
		]);
	});

	it("sorts titles ignoring case and IDs by their numbers", () => {
		expect(ids(sortIssues(rows, sortOn("title")))).toStrictEqual([
			"ATL-9",
			"ATL-10",
			"ATL-2",
			"ATL-11",
		]);
		expect(ids(sortIssues(rows, { key: "title", direction: "desc" }))).toStrictEqual([
			"ATL-2",
			"ATL-10",
			"ATL-9",
			"ATL-11",
		]);
		expect(ids(sortIssues(rows, sortOn("id")))).toStrictEqual([
			"ATL-2",
			"ATL-9",
			"ATL-10",
			"ATL-11",
		]);
		expect(
			ids(sortIssues([row("SHIP-289.10"), row("SHIP-289.5"), row("SHIP-29")], sortOn("id"))),
		).toStrictEqual(["SHIP-29", "SHIP-289.5", "SHIP-289.10"]);
	});

	it("words each direction for its field", () => {
		expect(directionLabel("priority", "desc")).toBe("Urgent first");
		expect(directionLabel("created", "asc")).toBe("Oldest first");
		expect(reorderOffText(sortOn("title"))).toBe(
			"Reordering is off while sorted by Title. Choose Manual order to reorder.",
		);
	});
});

describe("the view's URL", () => {
	it("keeps only the view's values that are text, dropping the rest", () => {
		expect(viewParams({ label: "web", q: "x", sort: "", type: 3 })).toStrictEqual({ label: "web" });
	});

	it("reads each filter and the sort, with none for a field's none choice", () => {
		const { filter, sort } = viewFromParams({
			state: "todo,in_progress",
			blocked: "yes",
			label: "web, none,WEB",
			priority: "Urgent,someday,none",
			type: "bug",
			assignee: "dana",
			milestone: "m-2",
			sort: "priority",
			dir: "asc",
		});
		expect(filter).toStrictEqual({
			states: ["todo", "in_progress"],
			blocked: true,
			labels: ["web", null],
			priorities: ["urgent", null],
			types: ["bug"],
			assignees: ["dana"],
			milestones: ["m-2"],
		});
		expect(sort).toStrictEqual({ key: "priority", direction: "asc" });
	});

	it("falls back to no filter and the manual order for anything it doesn't know", () => {
		expect(viewFromParams({ blocked: "maybe", sort: "size", dir: "up" })).toStrictEqual({
			filter: NO_FILTER,
			sort: MANUAL,
		});
		expect(viewFromParams({ sort: "created" }).sort).toStrictEqual({
			key: "created",
			direction: "desc",
		});
	});

	it("writes only what isn't the default, and reads back what it wrote", () => {
		expect(paramsOf(NO_FILTER, MANUAL)).toStrictEqual({});
		const filter = { ...NO_FILTER, blocked: false, labels: ["web", null], milestones: ["m-1"] };
		const params = paramsOf(filter, sortOn("updated"));
		expect(params).toStrictEqual({
			blocked: "no",
			label: "web,none",
			milestone: "m-1",
			sort: "updated",
		});
		expect(viewFromParams(params)).toStrictEqual({ filter, sort: sortOn("updated") });
		expect(paramsOf(NO_FILTER, { key: "title", direction: "desc" })).toStrictEqual({
			sort: "title",
			dir: "desc",
		});
	});
});
