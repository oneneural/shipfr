import { SIMPLE_WORKFLOW, type ViewSummary } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { NO_FILTER } from "../src/issues.ts";
import {
	editedParams,
	filterOfQuery,
	findView,
	isEdited,
	queryOfFilter,
	sortOfView,
	viewName,
	viewRef,
} from "../src/saved-views.ts";
import { MANUAL, viewFromParams, viewParams } from "../src/view.ts";

// ADR 0031: a saved view in the web. Its query is the filter's chips, its order the sort, and a change to either (or
// to the layout) is in the URL until it is saved.

function view(overrides: Partial<ViewSummary> = {}): ViewSummary {
	return {
		uid: "019b3fa1-2ce8-7000-8000-00000000f001",
		id: "view-1",
		name: "Open bugs",
		query: null,
		sort: null,
		direction: null,
		layout: null,
		file: ".shipfr/views/view-1-open-bugs.md",
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: "sha256:abc",
		updated_at: null,
		...overrides,
	};
}

describe("saved views in the web", () => {
	it("finds a view by its ID, any case, or its UID, and names it", () => {
		const views = [view(), view({ uid: "u-2", id: "view-2", name: null })];
		expect(findView(views, "VIEW-1")?.name).toBe("Open bugs");
		expect(findView(views, "u-2")?.id).toBe("view-2");
		expect(findView(views, "view-3")).toBeUndefined();
		expect(viewName(views[1] as ViewSummary)).toBe("view-2");
		expect(viewRef({ id: null, uid: "u-9" })).toBe("u-9");
	});

	it("reads a query as the filter: a status by its slug or label, a value it lacks as written, none as each field's none choice", () => {
		const filter = filterOfQuery(
			{
				status: ["To Do", "review", "someday"],
				blocked: false,
				claimed: true,
				label: ["web", "none"],
				priority: ["High", "later", "none"],
				parent: ["ATL-3"],
				delegate: ["none"],
				release: ["0.1.0"],
			},
			SIMPLE_WORKFLOW.states,
		);
		expect(filter).toStrictEqual({
			...NO_FILTER,
			states: ["todo", "review", "someday"],
			blocked: false,
			claimed: true,
			labels: ["web", null],
			// "later" isn't a priority: kept as written, it keeps no issue, as issue list --view does.
			priorities: ["high", "later", null],
			parents: ["ATL-3"],
			delegates: [null],
			releases: ["0.1.0"],
		});
		expect(filterOfQuery(null, SIMPLE_WORKFLOW.states)).toStrictEqual(NO_FILTER);
	});

	it("writes the filter back as a query, each field that is on, and reads it again the same", () => {
		const filter = {
			...NO_FILTER,
			states: ["todo"],
			blocked: true,
			types: ["bug"],
			epics: ["epic-1", null],
			parents: [null],
		};
		const query = queryOfFilter(filter);
		expect(query).toStrictEqual({
			status: ["todo"],
			blocked: true,
			parent: ["none"],
			epic: ["epic-1", "none"],
			type: ["bug"],
		});
		expect(filterOfQuery(query as never, SIMPLE_WORKFLOW.states)).toStrictEqual(filter);
		expect(queryOfFilter(NO_FILTER)).toStrictEqual({});
	});

	it("takes a view's order, the manual one when it has none", () => {
		expect(sortOfView(view())).toStrictEqual(MANUAL);
		expect(sortOfView(view({ sort: "priority" }))).toStrictEqual({
			key: "priority",
			direction: "desc",
		});
		expect(sortOfView(view({ sort: "title", direction: "desc" }))).toStrictEqual({
			key: "title",
			direction: "desc",
		});
	});

	it("puts an edited view in the URL with its sort and layout, so clearing every filter still reads as edited", () => {
		expect(isEdited(viewParams({}))).toBe(false);
		const params = editedParams({ filter: NO_FILTER, sort: MANUAL, layout: "list" });
		expect(params).toStrictEqual({ sort: "manual", layout: "list" });
		expect(isEdited(viewParams(params as Record<string, unknown>))).toBe(true);
		const back = viewFromParams(
			editedParams({
				filter: { ...NO_FILTER, labels: ["web"] },
				sort: { key: "created", direction: "asc" },
				layout: "board",
			}),
		);
		expect(back.filter.labels).toStrictEqual(["web"]);
		expect(back.sort).toStrictEqual({ key: "created", direction: "asc" });
	});
});
