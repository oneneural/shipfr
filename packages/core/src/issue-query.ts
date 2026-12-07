import {
	ISSUE_SORT_KEYS,
	type IssueDetail,
	type IssueSortKey,
	type Outcome,
	PRIORITIES,
	type RefFilter,
	type SortDirection,
} from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";

// ADR 0031's one issue query: the parts `issue list` adds to its filters (reference lists, priority, claimed and the
// sort), each read and matched the way the web's filter does, so every client lists the same issues.

export type RefField = "parent" | "milestone" | "epic" | "cycle" | "release";

/**
 * A reference filter's values as given: one text or a list, each entry possibly comma-separated; trimmed, each once
 * (case ignored), in the order given. Null when not asked; an empty entry is `invalid_input`.
 */
export function parseRefValues(field: RefField, given: unknown): Outcome<readonly string[] | null> {
	if (given === undefined) return success(null);
	const entries = typeof given === "string" ? [given] : given;
	if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string")) {
		return failure("invalid_input", `The ${field} filter must be a text or a list of texts.`, {
			details: { field },
		});
	}
	const values: string[] = [];
	for (const entry of entries as readonly string[]) {
		const parts = entry.split(",").map((part) => part.trim());
		if (parts.some((part) => part === "")) {
			return failure(
				"invalid_input",
				`${JSON.stringify(entry)} is not a ${field} filter: give one or more references, separated with commas, or none.`,
				{ details: { field, value: entry } },
			);
		}
		for (const part of parts) {
			if (!values.some((value) => value.toLowerCase() === part.toLowerCase())) values.push(part);
		}
	}
	return success(values.length === 0 ? null : values);
}

export function isNone(value: string): boolean {
	return value.trim().toLowerCase() === "none";
}

/** Whether a key's value (a UID, or null for none) is one the filter keeps; no filter keeps every value. */
export function keepsRef(
	wanted: readonly RefFilter[] | null,
	value: string | null | undefined,
): boolean {
	if (wanted === null) return true;
	const held = value ?? null;
	return wanted.some((each) => (each === "none" ? held === null : each.uid === held));
}

/** The one value of a filter given one, for its singular `*_filter`; undefined for none or several. */
export function oneRef(wanted: readonly RefFilter[] | null): RefFilter | undefined {
	return wanted?.length === 1 ? wanted[0] : undefined;
}

/** As `oneRef`, for `parent` and `milestone`, whose singular filter names an issue or milestone, never `none`. */
export function oneNamed(
	wanted: readonly RefFilter[] | null,
): { readonly uid: string; readonly id: string } | undefined {
	const one = oneRef(wanted);
	return one === "none" ? undefined : one;
}

/** A reference filter's part of the cursor's key: as before for one value, the list for several. */
export function refCursor(field: string, wanted: readonly RefFilter[] | null): unknown[] {
	if (wanted === null) return [];
	const one = wanted.length === 1 ? wanted[0] : undefined;
	if (one !== undefined) {
		const value = one === "none" ? "none" : one.uid;
		return [field === "parent" ? value : `${field}:${value}`];
	}
	return [{ [field]: wanted.map((each) => (each === "none" ? "none" : each.uid)) }];
}

/**
 * The priorities asked for, in lowercase, `none` for no priority, each once in the order given; null when not asked.
 * Each entry may hold several, comma-separated; anything but a priority or `none` is `invalid_input`.
 */
export function parsePriorityFilter(given: unknown): Outcome<readonly string[] | null> {
	if (given === undefined) return success(null);
	if (!Array.isArray(given) || given.some((value) => typeof value !== "string")) {
		return failure("invalid_input", "The priority filter must be a list of texts.", {
			details: { field: "priority" },
		});
	}
	const values: string[] = [];
	for (const entry of given as readonly string[]) {
		for (const part of entry.split(",")) {
			const value = part.trim().toLowerCase();
			if (value !== "none" && !(PRIORITIES as readonly string[]).includes(value)) {
				return failure(
					"invalid_input",
					`${JSON.stringify(part.trim())} is not a priority filter: give urgent, high, medium, low or none, separated with commas.`,
					{ details: { field: "priority", value: entry } },
				);
			}
			if (!values.includes(value)) values.push(value);
		}
	}
	return success(values.length === 0 ? null : values);
}

/** Whether the filter keeps an issue's priority; a priority that can't be read is kept, so a problem never hides. */
export function keepsPriority(wanted: readonly string[] | null, detail: IssueDetail): boolean {
	if (wanted === null) return true;
	if (detail.body === null || detail.diagnostics.some((d) => d.key === "priority")) return true;
	return wanted.includes(detail.priority ?? "none");
}

export interface IssueOrder {
	readonly key: IssueSortKey;
	readonly direction: SortDirection;
}

/** Each field's first direction, as the web's: the highest priority, the newest times, titles and IDs from the start. */
const DEFAULT_DIRECTION: Readonly<Record<IssueSortKey, SortDirection>> = {
	manual: "asc",
	priority: "desc",
	created: "desc",
	updated: "desc",
	title: "asc",
	id: "asc",
};

/** The order asked for: the manual order unless `sort` names a field; `direction` defaults to the field's first. */
export function parseOrder(sort: unknown, direction: unknown): Outcome<IssueOrder> {
	if (sort !== undefined && !(ISSUE_SORT_KEYS as readonly unknown[]).includes(sort)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(sort)} is not a sort: give ${ISSUE_SORT_KEYS.join(", ")}.`,
			{ details: { field: "sort", value: sort } },
		);
	}
	if (direction !== undefined && direction !== "asc" && direction !== "desc") {
		return failure(
			"invalid_input",
			`${JSON.stringify(direction)} is not a direction: give asc or desc.`,
			{
				details: { field: "direction", value: direction },
			},
		);
	}
	const key = (sort ?? "manual") as IssueSortKey;
	return success({
		key,
		direction: key === "manual" ? "asc" : (direction ?? DEFAULT_DIRECTION[key]),
	});
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

type Sorted = Pick<IssueDetail, "id" | "title" | "priority" | "updated_at" | "created_at">;

function sortValue(issue: Sorted, key: Exclude<IssueSortKey, "manual">): string | number | null {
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
 * Items in an order (the web's `sortIssues` rule): as given for the manual order; otherwise by the field in its
 * direction, items without a value last, and items with the same value in the order given. Titles and IDs compare as
 * people read them: `ATL-9` before `ATL-10`, case ignored.
 */
export function sortBy<T>(
	items: readonly T[],
	order: IssueOrder,
	of: (item: T) => Sorted,
): readonly T[] {
	const { key } = order;
	if (key === "manual") return items;
	const sign = order.direction === "asc" ? 1 : -1;
	return items
		.map((item, index) => ({ item, index, value: sortValue(of(item), key) }))
		.sort((a, b) => {
			if (a.value === null || b.value === null) {
				return a.value === b.value ? a.index - b.index : a.value === null ? 1 : -1;
			}
			const compared =
				typeof a.value === "number" && typeof b.value === "number"
					? a.value - b.value
					: collator.compare(String(a.value), String(b.value));
			return compared === 0 ? a.index - b.index : sign * compared;
		})
		.map(({ item }) => item);
}
