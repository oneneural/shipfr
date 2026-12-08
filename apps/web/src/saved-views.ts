import { answerLost } from "@shipfr/client";
import type {
	EditViewInput,
	IssueQuery,
	Outcome,
	Priority,
	SaveViewInput,
	ViewEdit,
	ViewLayout,
	ViewList,
	ViewQuery,
	ViewRemove,
	ViewSave,
	ViewSummary,
	WorkflowState,
} from "@shipfr/contracts";
import { queryOptions } from "@tanstack/react-query";
import { NO_FOLDER, service } from "./api.ts";
import type { IssuesLayout } from "./board.ts";
import { newKey } from "./edits.ts";
import type { IssueFilter } from "./issues.ts";
import { unwrap } from "./state.ts";
import { type IssueSort, MANUAL, paramsOf, sortOn, type ViewParams } from "./view.ts";

// Saved views (ADR 0031): a named issue query, a file in the project's .shipfr/views/. The web shows one at
// /projects/$ref/views/$view with its query as the filter's chips, and saves the filter, sort and layout back.

/**
 * A project's saved views. Under the project's key, so a view change (`project.edited` with `fields: ["views"]`, from
 * any client or an editor) reads them again.
 */
export const viewsQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "views"],
		queryFn: (): Promise<ViewList> =>
			unwrap(service.listViews({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/** What the app names a view by in a URL and a write: its ID (`view-2`), else its UID; null for neither. */
export function viewRef(view: Pick<ViewSummary, "id" | "uid">): string | null {
	return view.id ?? view.uid;
}

/** The view a URL names: by ID, any case, or UID. */
export function findView(views: readonly ViewSummary[], ref: string): ViewSummary | undefined {
	const wanted = ref.toLowerCase();
	return views.find(
		(view) => view.id?.toLowerCase() === wanted || view.uid?.toLowerCase() === wanted,
	);
}

/** A view's name as the sidebar and palette show it. */
export function viewName(view: Pick<ViewSummary, "name" | "id" | "uid">): string {
	return view.name ?? view.id ?? view.uid ?? "Untitled view";
}

/** Whether a saved view's page shows the view as saved: no filter, sort or layout of its own in the URL. */
export function isEdited(params: ViewParams): boolean {
	return Object.keys(params).length > 0;
}

/**
 * The web's filter for a view's query (ADR 0031, call 4). A status is a state's slug or label, any case; one the
 * workflow lacks is kept as written, so it filters to nothing as `issue list --view` does, and so is a priority that
 * isn't one. `none` is the filter's "none" choice; references stay as written, and the issues screen names each record
 * by its ID and UID (a release by its version, a cycle by `current` or `next`), so they match as core resolves them.
 */
export function filterOfQuery(
	query: ViewQuery | null,
	states: readonly WorkflowState[],
): IssueFilter {
	const q = query ?? {};
	// Each value split at commas and trimmed, empty parts left out, as core reads a view's query (`lenientValues`), so
	// a hand-written `label: web, api` is two labels here too.
	const split = (values: readonly string[] | undefined): string[] =>
		(values ?? [])
			.flatMap((value) => value.split(","))
			.map((part) => part.trim())
			.filter((part) => part !== "");
	const list = (values: readonly string[] | undefined): (string | null)[] =>
		split(values).map((value) => (value.toLowerCase() === "none" ? null : value));
	const statuses = split(q.status).flatMap((value) => {
		const lower = value.toLowerCase();
		const state = states.find(
			(each) => each.slug.toLowerCase() === lower || each.label.toLowerCase() === lower,
		);
		return [state === undefined ? value : state.slug];
	});
	return {
		states: [...new Set(statuses)],
		blocked: q.blocked ?? null,
		claimed: q.claimed ?? null,
		labels: list(q.label),
		// A value that isn't a priority stays as written, so it keeps no issue, as `issue list --view` does.
		priorities: list(q.priority).map((value) =>
			value === null ? null : (value.toLowerCase() as Priority),
		),
		types: list(q.type),
		assignees: list(q.assignee),
		milestones: list(q.milestone),
		epics: list(q.epic),
		cycles: list(q.cycle),
		releases: list(q.release),
		parents: list(q.parent),
		delegates: list(q.delegate),
	};
}

/** The query a filter asks for, as a view stores it: each field that is on, "none" for its none choice. */
export function queryOfFilter(filter: IssueFilter): IssueQuery {
	const text = (values: readonly (string | null)[]): string[] =>
		values.map((value) => value ?? "none");
	const entries: [string, readonly string[] | boolean | null][] = [
		["status", filter.states],
		["blocked", filter.blocked],
		["claimed", filter.claimed],
		["parent", text(filter.parents)],
		["milestone", text(filter.milestones)],
		["epic", text(filter.epics)],
		["cycle", text(filter.cycles)],
		["release", text(filter.releases)],
		["label", text(filter.labels)],
		["priority", text(filter.priorities)],
		["assignee", text(filter.assignees)],
		["delegate", text(filter.delegates)],
		["type", text(filter.types)],
	];
	return Object.fromEntries(
		entries.filter(([, value]) => value !== null && (!Array.isArray(value) || value.length > 0)),
	) as IssueQuery;
}

/**
 * The URL of a saved view's page once its filter, sort or layout changes: the filter's values, and always the sort and
 * the layout, so a change back to no filter still reads as changed.
 */
export function editedParams(state: ViewState): ViewParams {
	return { ...paramsOf(state.filter, state.sort), sort: state.sort.key, layout: state.layout };
}

/** A view's order as the web's sort: the manual order when it names none. */
export function sortOfView(view: Pick<ViewSummary, "sort" | "direction">): IssueSort {
	if (view.sort === null || view.sort === "manual") return MANUAL;
	const first = sortOn(view.sort);
	return view.direction === null ? first : { key: view.sort, direction: view.direction };
}

/** The sort as a view stores it: nothing for the manual order. */
function orderOfSort(sort: IssueSort): Pick<SaveViewInput, "sort" | "direction"> {
	return sort.key === "manual" ? {} : { sort: sort.key, direction: sort.direction };
}

/** What the page saves: its filter, its sort and how it shows. */
export interface ViewState {
	readonly filter: IssueFilter;
	readonly sort: IssueSort;
	readonly layout: IssuesLayout;
}

/**
 * Saves the page's filter, sort and layout as a new view (ADR 0031, through ADR 0020's browser routes, as the local
 * user). The write has an idempotency key, so a lost answer is sent once more with the same key.
 */
export async function saveView(
	projectUid: string,
	name: string,
	state: ViewState,
): Promise<Outcome<ViewSave>> {
	const query = queryOfFilter(state.filter);
	const input: SaveViewInput = {
		scope: { cwd: NO_FOLDER, project: projectUid },
		name,
		...(Object.keys(query).length === 0 ? {} : { query }),
		...orderOfSort(state.sort),
		layout: state.layout as ViewLayout,
		idempotency_key: newKey(),
	};
	const outcome = await service.saveView(input);
	return answerLost(outcome) ? service.saveView(input) : outcome;
}

/** What a view's page changes: its query, sort and layout (Save changes), or its name (Rename). */
export type ViewChange =
	| { readonly kind: "state"; readonly state: ViewState }
	| { readonly kind: "name"; readonly name: string };

/**
 * Changes a view under the revision the page read (ADR 0020: a change since is a conflict, never overwritten); a lost
 * answer goes once more with the same key. Saving the state writes the whole query (keys ShipFR doesn't know stay).
 */
export async function editView(
	projectUid: string,
	ref: string,
	change: ViewChange,
	revision: string,
): Promise<Outcome<ViewEdit>> {
	const values: Partial<EditViewInput> =
		change.kind === "name"
			? { name: change.name }
			: (() => {
					const query = queryOfFilter(change.state.filter);
					const order = orderOfSort(change.state.sort);
					return {
						query: Object.keys(query).length === 0 ? null : query,
						sort: order.sort ?? null,
						direction: order.direction ?? null,
						layout: change.state.layout as ViewLayout,
					};
				})();
	const input: EditViewInput = {
		scope: { cwd: NO_FOLDER, project: projectUid },
		ref,
		...values,
		expected_revision: revision,
		idempotency_key: newKey(),
	};
	const outcome = await service.editView(input);
	return answerLost(outcome) ? service.editView(input) : outcome;
}

/** Removes a view's file, and only it, if it still has the revision the page read. */
export async function removeView(
	projectUid: string,
	ref: string,
	revision: string,
): Promise<Outcome<ViewRemove>> {
	const input = {
		scope: { cwd: NO_FOLDER, project: projectUid },
		ref,
		expected_revision: revision,
		idempotency_key: newKey(),
	};
	const outcome = await service.removeView(input);
	return answerLost(outcome) ? service.removeView(input) : outcome;
}
