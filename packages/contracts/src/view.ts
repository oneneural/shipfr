import type { ListIssuesInput, Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssueSortKey, IssueState, ProjectRef, SortDirection } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

/** The folder of saved views, relative to the project root (ADR 0001 reserved it, ADR 0031 defines it). */
export const VIEWS_FOLDER = ".shipfr/views";

/** How a view shows its issues in the web (ADR 0031): as a list or a board. The CLI and MCP list them either way. */
export type ViewLayout = "list" | "board";

export const VIEW_LAYOUTS: readonly ViewLayout[] = ["list", "board"];

/**
 * ADR 0031's one issue query: the filters of `ListIssuesInput`, the same in HTTP, MCP, the CLI, the web and a saved
 * view. The sort and direction are a view's own keys.
 */
export const ISSUE_QUERY_FIELDS = [
	"status",
	"blocked",
	"claimed",
	"parent",
	"milestone",
	"epic",
	"cycle",
	"release",
	"label",
	"priority",
	"assignee",
	"delegate",
	"type",
] as const;

export type IssueQueryField = (typeof ISSUE_QUERY_FIELDS)[number];

/** The query fields that hold a list of values; `blocked` and `claimed` hold true or false. */
export type IssueQueryListField = Exclude<IssueQueryField, "blocked" | "claimed">;

/**
 * A query (ADR 0031): any of `ListIssuesInput`'s filters, each as `issue list` reads it. Values are kept as written: a
 * value no issue has filters to nothing.
 */
export type IssueQuery = Pick<ListIssuesInput, IssueQueryField>;

/**
 * A view's query as read (ADR 0031): each list field as a list of texts, as written (a single value is a list of
 * one), `blocked` and `claimed` as true or false. Keys ShipFR doesn't know are left out, each a
 * `view.unknown_query_key` warning.
 */
export type ViewQuery = {
	readonly [K in IssueQueryListField]?: readonly string[];
} & {
	readonly blocked?: boolean;
	readonly claimed?: boolean;
};

/**
 * One file in `.shipfr/views/` (ADR 0031): a query, never issues. A value is null when the file doesn't have it or it
 * breaks its rule; the diagnostics say which.
 */
export interface ViewSummary {
	readonly uid: string | null;
	/** `view-` and a positive number, such as `view-2`. */
	readonly id: string | null;
	readonly name: string | null;
	/** The query's known keys; null when the file has none (every issue). */
	readonly query: ViewQuery | null;
	/** The order; null for the project's manual order. */
	readonly sort: IssueSortKey | null;
	/** Null for the sort's first direction. */
	readonly direction: SortDirection | null;
	/** Null when the view leaves it to the person's own choice. */
	readonly layout: ViewLayout | null;
	/** Relative to the project root, with `/` separators. */
	readonly file: string;
	/** As for issues: `ok`, `read_only` (a newer schema) or `invalid`. */
	readonly state: IssueState;
	/** True only when `state` is `ok`: ShipFR would write this file, and runs it. */
	readonly valid: boolean;
	readonly diagnostics: readonly Diagnostic[];
	/** The revision of the file's exact bytes; null when it can't be read. */
	readonly revision: string | null;
	/** The file's modification time, ISO 8601 in UTC; null when it can't be read. */
	readonly updated_at: string | null;
}

export interface ViewDetail extends ViewSummary {
	readonly project_uid: string | null;
	readonly created_at: string | null;
	/** The view's description: the Markdown after the frontmatter, never parsed; null when the file can't be parsed. */
	readonly body: string | null;
}

export interface ViewList {
	readonly project: ProjectRef;
	/** Every view file, by the number in its ID (files without one last, by name). */
	readonly views: readonly ViewSummary[];
	readonly total: number;
}

export interface ViewShow {
	readonly project: ProjectRef;
	readonly view: ViewDetail;
}

export interface ViewSave {
	readonly project: ProjectRef;
	readonly view: ViewDetail;
}

/** The view values `view edit` changes, in the order they are shown and inserted. */
export type ViewField = "name" | "query" | "sort" | "direction" | "layout" | "body";

export const VIEW_FIELDS: readonly ViewField[] = [
	"name",
	"query",
	"sort",
	"direction",
	"layout",
	"body",
];

/** One value `view edit` changed: before and after, null for none (the body is its full text). */
export interface ViewChange {
	readonly field: ViewField;
	readonly previous: string | ViewQuery | null;
	readonly value: string | ViewQuery | null;
}

export interface ViewEdit {
	readonly project: ProjectRef;
	/** The view as it is now. */
	readonly view: ViewDetail;
	/** `unchanged` when it already had every value asked for: nothing was written. */
	readonly change: "replaced" | "unchanged";
	/** The values that changed, in `VIEW_FIELDS` order; empty when unchanged. */
	readonly changes: readonly ViewChange[];
	readonly previous_revision: string;
	/** The revision of the file's bytes now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
}

export interface ViewRemove {
	readonly project: ProjectRef;
	/** The view as it was just before its file went. */
	readonly view: ViewDetail;
	readonly change: "removed";
}

/** The saved view `issue list --view` ran (ADR 0031): the flags' filters apply on top of its query. */
export interface IssueListView {
	readonly uid: string | null;
	readonly id: string | null;
	readonly name: string | null;
	/** The query as it ran: its known keys, as written. */
	readonly query: ViewQuery;
	readonly revision: string | null;
}

export interface ListViewsInput {
	readonly scope: Scope;
}

export interface ShowViewInput {
	readonly scope: Scope;
	/** The view's ID (`view-2`, any case) or UID. */
	readonly ref: string;
}

/**
 * Saves a view (ADR 0031): a new file in `.shipfr/views/` with the next ID (`view-<n+1>`, `view-1` in a project without
 * one), a new UID, `created_at` now, and the values given.
 */
export interface SaveViewInput extends SecretAllowance {
	readonly scope: Scope;
	/** A non-empty single line without control characters or surrounding spaces; the file's slug comes from it. */
	readonly name: string;
	/** The query, as `issue list` takes it; left out or empty, the view holds every issue. */
	readonly query?: IssueQuery;
	/** As `ListIssuesInput.sort`; `manual` or left out is the manual order. */
	readonly sort?: IssueSortKey;
	/** As `ListIssuesInput.direction`. */
	readonly direction?: SortDirection;
	/** `list` or `board`. */
	readonly layout?: ViewLayout;
	/** Markdown that describes the view, without NUL, at most 1 MiB in UTF-8; written with LF newlines. */
	readonly body?: string;
	/** As for `CreateIssueInput.idempotency_key`. */
	readonly idempotency_key?: string;
	/** Who saves it, named in its change event. Never written to a file, and not part of the idempotency comparison. */
	readonly actor?: string;
}

/**
 * Changes a view's values in one write, rewriting only them. Give at least one; one left out is not touched, and null
 * clears an optional one.
 */
export interface EditViewInput extends SecretAllowance {
	readonly scope: Scope;
	/** The view's ID (`view-2`, any case) or UID. */
	readonly ref: string;
	/** As for the name of `SaveViewInput`. Never cleared. */
	readonly name?: string;
	/**
	 * The whole new query, replacing the old one (keys ShipFR doesn't know stay as they are); null or empty for every
	 * issue.
	 */
	readonly query?: IssueQuery | null;
	readonly sort?: IssueSortKey | null;
	readonly direction?: SortDirection | null;
	readonly layout?: ViewLayout | null;
	/** The new body: everything after the closing `---` line, as for `EditIssueInput.body`; needs `expected_revision`. */
	readonly body?: string;
	/** As for `EditIssueInput.expected_revision`. */
	readonly expected_revision?: string;
	/** As for `EditIssueInput.idempotency_key`. */
	readonly idempotency_key?: string;
	/** Who edits it, named in its change event. Never written to a file, and not part of the idempotency comparison. */
	readonly actor?: string;
}

/** Removes a view's file, and only it (ADR 0031). */
export interface RemoveViewInput {
	readonly scope: Scope;
	/** The view's ID (`view-2`, any case) or UID. */
	readonly ref: string;
	/**
	 * The revision read: the file goes only if it still has it. Needed (ADR 0035): without it the call is
	 * `invalid_input` with `details.reason: "revision_required"`. Optional in the type so that the refusal, not a schema
	 * error, answers a caller that leaves it out.
	 */
	readonly expected_revision?: string;
	/** As for `EditIssueInput.idempotency_key`: a resend after a lost answer returns the first answer. */
	readonly idempotency_key?: string;
	/** Who removes it, named in its change event. Not part of the idempotency comparison. */
	readonly actor?: string;
}
