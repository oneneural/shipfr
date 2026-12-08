import {
	type IssueListItem,
	PRIORITIES,
	type Priority,
	type WorkflowState,
} from "@shipfr/contracts";
import type { IssueFilter } from "./issues.ts";

/**
 * What a project's issues are sorted by (SHIP-289.5): the project's manual order (the default, ADR 0018), or a field.
 * Under any but the manual order the list and the board offer no move in the order.
 */
export type SortKey = "manual" | "priority" | "created" | "updated" | "title" | "id";
export type SortDirection = "asc" | "desc";

export interface IssueSort {
	readonly key: SortKey;
	readonly direction: SortDirection;
}

export const SORT_KEYS: readonly SortKey[] = [
	"manual",
	"priority",
	"created",
	"updated",
	"title",
	"id",
];

export const SORT_LABEL: Readonly<Record<SortKey, string>> = {
	manual: "Manual order",
	priority: "Priority",
	created: "Created",
	updated: "Updated",
	title: "Title",
	id: "ID",
};

/** Each field's first direction: the highest priority, the newest times, titles and IDs from the start. */
const DEFAULT_DIRECTION: Readonly<Record<SortKey, SortDirection>> = {
	manual: "asc",
	priority: "desc",
	created: "desc",
	updated: "desc",
	title: "asc",
	id: "asc",
};

export const MANUAL: IssueSort = { key: "manual", direction: "asc" };

/** A sort on `key` in its first direction. */
export function sortOn(key: SortKey): IssueSort {
	return { key, direction: DEFAULT_DIRECTION[key] };
}

/** How a direction reads for a field: `Urgent first`, `Newest first`, `A to Z`, `Lowest first`. */
export function directionLabel(key: SortKey, direction: SortDirection): string {
	const desc = direction === "desc";
	switch (key) {
		case "priority":
			return desc ? "Urgent first" : "Low first";
		case "created":
		case "updated":
			return desc ? "Newest first" : "Oldest first";
		case "title":
			return desc ? "Z to A" : "A to Z";
		case "id":
			return desc ? "Highest first" : "Lowest first";
		case "manual":
			return "As placed";
	}
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

type Sorted = Pick<IssueListItem, "id" | "title" | "priority" | "updated_at" | "created_at">;

/** An issue's value for a sort, null when it has none: missing values go last in either direction. */
function sortValue(issue: Sorted, key: Exclude<SortKey, "manual">): string | number | null {
	switch (key) {
		case "priority":
			// Urgent is the highest: 4 down to 1.
			return issue.priority === null
				? null
				: PRIORITIES.length - PRIORITIES.indexOf(issue.priority);
		case "created":
			return timeOf(issue.created_at ?? null);
		case "updated":
			return timeOf(issue.updated_at);
		case "title":
			return issue.title;
		case "id":
			return issue.id;
	}
}

function timeOf(iso: string | null): number | null {
	if (iso === null) return null;
	const at = Date.parse(iso);
	return Number.isNaN(at) ? null : at;
}

/**
 * The issues in a sort's order: as given for the manual order; otherwise by the field in its direction, issues without
 * a value last, and issues with the same value in the order given (the manual order). Titles and IDs compare as people
 * read them: `ATL-9` before `ATL-10`, case ignored.
 */
export function sortIssues<T extends Sorted>(issues: readonly T[], sort: IssueSort): readonly T[] {
	const { key } = sort;
	if (key === "manual") return issues;
	const sign = sort.direction === "asc" ? 1 : -1;
	return issues
		.map((issue, index) => ({ issue, index, value: sortValue(issue, key) }))
		.sort((a, b) => {
			if (a.value === null || b.value === null) {
				return a.value === b.value ? a.index - b.index : a.value === null ? 1 : -1;
			}
			const order =
				typeof a.value === "number" && typeof b.value === "number"
					? a.value - b.value
					: collator.compare(String(a.value), String(b.value));
			return order === 0 ? a.index - b.index : sign * order;
		})
		.map(({ issue }) => issue);
}

/**
 * The view's part of a project's URL (SHIP-289.5): the filter and the sort as plain text, each list comma-separated,
 * each left out when empty or the default. `none` is a field's "none" choice; milestones, epics and cycles go by
 * ID, a release by its ID, UID or version (ADR 0031).
 *
 * `?state=todo,in_progress&blocked=yes&claimed=yes&label=web,none&priority=urgent,high&type=bug&assignee=dana&milestone=m-2&epic=epic-1&cycle=cycle-3&release=release-4&parent=ATL-3&delegate=claude&sort=priority&dir=asc`
 *
 * On a saved view's page (ADR 0031) any of them means the view was changed here: `sort` is then always there, `manual`
 * too, and `layout` (list or board) says how it shows.
 */
export interface ViewParams {
	readonly state?: string;
	readonly blocked?: string;
	readonly claimed?: string;
	readonly label?: string;
	readonly priority?: string;
	readonly type?: string;
	readonly assignee?: string;
	readonly milestone?: string;
	readonly epic?: string;
	readonly cycle?: string;
	readonly release?: string;
	readonly parent?: string;
	readonly delegate?: string;
	readonly sort?: string;
	readonly dir?: string;
	readonly layout?: string;
}

const PARAM_KEYS = [
	"state",
	"blocked",
	"claimed",
	"label",
	"priority",
	"type",
	"assignee",
	"milestone",
	"epic",
	"cycle",
	"release",
	"parent",
	"delegate",
	"sort",
	"dir",
	"layout",
] as const;

const NONE = "none";

/** The URL's view values, whatever the address bar holds: anything else is dropped. */
export function viewParams(raw: Record<string, unknown>): ViewParams {
	const params: Record<string, string> = {};
	for (const key of PARAM_KEYS) {
		const value = raw[key];
		if (typeof value === "string" && value.trim() !== "") params[key] = value;
	}
	return params;
}

function valuesOf(text: string | undefined): (string | null)[] {
	if (text === undefined) return [];
	const values: (string | null)[] = [];
	for (const part of text.split(",")) {
		const value = part.trim();
		if (value === "") continue;
		const each = value.toLowerCase() === NONE ? null : value;
		if (
			!values.some((held) =>
				held === null || each === null ? held === each : held.toLowerCase() === each.toLowerCase(),
			)
		) {
			values.push(each);
		}
	}
	return values;
}

function textOf(values: readonly (string | null)[]): string | undefined {
	return values.length === 0 ? undefined : values.map((value) => value ?? NONE).join(",");
}

/**
 * The filter and sort a URL names. Values are kept as written (a label no issue has still filters, to nothing);
 * priorities that aren't one are dropped, and so are an unknown blocked or claimed choice, sort or direction.
 */
export function viewFromParams(params: ViewParams): { filter: IssueFilter; sort: IssueSort } {
	const blocked = yesNo(params.blocked);
	const claimed = yesNo(params.claimed);
	const key = SORT_KEYS.find((each) => each === params.sort) ?? "manual";
	const direction =
		params.dir === "asc" || params.dir === "desc" ? params.dir : DEFAULT_DIRECTION[key];
	return {
		filter: {
			states: valuesOf(params.state).filter((value): value is string => value !== null),
			blocked,
			claimed,
			labels: valuesOf(params.label),
			priorities: valuesOf(params.priority)
				.map((value) => (value === null ? null : value.toLowerCase()))
				.filter(
					(value): value is Priority | null =>
						value === null || PRIORITIES.includes(value as Priority),
				),
			types: valuesOf(params.type),
			assignees: valuesOf(params.assignee),
			milestones: valuesOf(params.milestone),
			epics: valuesOf(params.epic),
			cycles: valuesOf(params.cycle),
			releases: valuesOf(params.release),
			parents: valuesOf(params.parent),
			delegates: valuesOf(params.delegate),
		},
		sort: key === "manual" ? MANUAL : { key, direction },
	};
}

/** `yes` or `no` as true or false; anything else is no filter. */
function yesNo(text: string | undefined): boolean | null {
	return text === "yes" ? true : text === "no" ? false : null;
}

/** The URL values for a filter and sort: only what isn't the default. */
export function paramsOf(filter: IssueFilter, sort: IssueSort): ViewParams {
	const entries: [keyof ViewParams, string | undefined][] = [
		["state", textOf(filter.states)],
		["blocked", filter.blocked === null ? undefined : filter.blocked ? "yes" : "no"],
		["claimed", filter.claimed === null ? undefined : filter.claimed ? "yes" : "no"],
		["label", textOf(filter.labels)],
		["priority", textOf(filter.priorities)],
		["type", textOf(filter.types)],
		["assignee", textOf(filter.assignees)],
		["milestone", textOf(filter.milestones)],
		["epic", textOf(filter.epics)],
		["cycle", textOf(filter.cycles)],
		["release", textOf(filter.releases)],
		["parent", textOf(filter.parents)],
		["delegate", textOf(filter.delegates)],
		["sort", sort.key === "manual" ? undefined : sort.key],
		[
			"dir",
			sort.key === "manual" || sort.direction === DEFAULT_DIRECTION[sort.key]
				? undefined
				: sort.direction,
		],
	];
	return Object.fromEntries(entries.filter((entry) => entry[1] !== undefined));
}

/** What the page says when a move in the order is asked for under another sort. */
export function reorderOffText(sort: IssueSort): string {
	return `Reordering is off while sorted by ${SORT_LABEL[sort.key]}. Choose Manual order to reorder.`;
}

/**
 * Which of a project's issues a view holds (SHIP-289.6): all of them (Issues), those in the workflow's backlog-category
 * states (Backlog), or every blocked one whatever its status (Blocked). The view's own condition, never a filter:
 * SHIP-289.5's filter and sort apply on top of it.
 */
export type IssueScope = "all" | "backlog" | "blocked";

export const SCOPE_LABEL: Readonly<Record<IssueScope, string>> = {
	all: "Issues",
	backlog: "Backlog",
	blocked: "Blocked",
};

/** The workflow's backlog-category states, in its order: none on the simple preset, so it has no backlog. */
export function backlogStates(states: readonly WorkflowState[]): readonly WorkflowState[] {
	return states.filter((state) => state.category === "backlog");
}

/**
 * The issues a view holds, in their order. Backlog keeps the issues whose status is one of the workflow's backlog
 * states (`states`, the project's own); a file whose status can't be read is in none. Blocked keeps every blocked issue.
 */
export function scopeIssues<T extends Pick<IssueListItem, "status" | "blocked">>(
	issues: readonly T[],
	scope: IssueScope,
	states: readonly WorkflowState[],
): readonly T[] {
	if (scope === "all") return issues;
	if (scope === "blocked") return issues.filter((issue) => issue.blocked);
	const backlog = new Set(backlogStates(states).map((state) => state.slug));
	return issues.filter((issue) => issue.status !== null && backlog.has(issue.status));
}

/** How many issues each view holds; `backlog` is null when the workflow has no backlog state. */
export function scopeCounts(
	issues: readonly Pick<IssueListItem, "status" | "blocked">[],
	states: readonly WorkflowState[],
): { readonly all: number; readonly backlog: number | null; readonly blocked: number } {
	return {
		all: issues.length,
		backlog:
			backlogStates(states).length === 0 ? null : scopeIssues(issues, "backlog", states).length,
		blocked: scopeIssues(issues, "blocked", states).length,
	};
}

/** The filter a view applies on top of its condition: Blocked is the blocked filter already, so it drops its own. */
export function scopeFilter(filter: IssueFilter, scope: IssueScope): IssueFilter {
	return scope === "blocked" && filter.blocked !== null ? { ...filter, blocked: null } : filter;
}

/** A view's list path under its project: `/projects/$ref`, `/projects/$ref/backlog`, `/projects/$ref/blocked`. */
export const SCOPE_LIST = {
	all: "/projects/$ref",
	backlog: "/projects/$ref/backlog",
	blocked: "/projects/$ref/blocked",
} as const satisfies Readonly<Record<IssueScope, string>>;

/** An issue opened from a view: under the view's path, so the view stays under it and Esc goes back to it. */
export const SCOPE_ISSUE = {
	all: "/projects/$ref/issues/$issue",
	backlog: "/projects/$ref/backlog/issues/$issue",
	blocked: "/projects/$ref/blocked/issues/$issue",
} as const satisfies Readonly<Record<IssueScope, string>>;

/** A saved view's page (ADR 0031), by the view's ID or UID, and an issue opened over it. */
export const VIEW_LIST = "/projects/$ref/views/$view";
export const VIEW_ISSUE = "/projects/$ref/views/$view/issues/$issue";

/**
 * Where a list's row opens an issue: under its view's path (a saved view's when `saved` names one), so the view stays
 * under it and Esc goes back to it.
 */
export function issueTarget(
	project: string,
	scope: IssueScope,
	issue: string,
	saved?: string,
):
	| { to: (typeof SCOPE_ISSUE)[IssueScope]; params: { ref: string; issue: string } }
	| { to: typeof VIEW_ISSUE; params: { ref: string; view: string; issue: string } } {
	return saved === undefined
		? { to: SCOPE_ISSUE[scope], params: { ref: project, issue } }
		: { to: VIEW_ISSUE, params: { ref: project, view: saved, issue } };
}

/**
 * What a view's list goes by in a history entry's `fromList` (`issue-view.ts`): `ATL`, `ATL/backlog`, `ATL/blocked`,
 * or `ATL/views/view-2` for a saved view.
 */
export function listKey(project: string, scope: IssueScope, saved?: string): string {
	if (saved !== undefined) return `${project}/views/${saved}`;
	return scope === "all" ? project : `${project}/${scope}`;
}
