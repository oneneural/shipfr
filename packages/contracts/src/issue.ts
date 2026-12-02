import type { ClaimView } from "./claim.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { DocumentRefusal } from "./docs.ts";
import type { ProjectSummary } from "./records.ts";

/** The fixed M1 workflow (ADR 0001): stored as these slugs, shown with `STATUS_LABEL`. */
export type IssueStatus = "todo" | "in_progress" | "review" | "done";

/** In workflow order. */
export const ISSUE_STATUSES: readonly IssueStatus[] = ["todo", "in_progress", "review", "done"];

export const STATUS_LABEL: Readonly<Record<IssueStatus, string>> = {
	todo: "To Do",
	in_progress: "In Progress",
	review: "Review",
	done: "Done",
};

export type Priority = "urgent" | "high" | "medium" | "low";

/** Most urgent first. */
export const PRIORITIES: readonly Priority[] = ["urgent", "high", "medium", "low"];

/** How text output shows each priority; files and `--json` keep the slug. */
export const PRIORITY_LABEL: Readonly<Record<Priority, string>> = {
	urgent: "Urgent",
	high: "High",
	medium: "Medium",
	low: "Low",
};

export type EstimateUnit = "points" | "hours" | "days";

export const ESTIMATE_UNITS: readonly EstimateUnit[] = ["points", "hours", "days"];

/** How much work an issue is: a positive number of points, hours or days (ADR 0001). */
export interface Estimate {
	readonly value: number;
	readonly unit: EstimateUnit;
}

/**
 * - `ok`: the file is valid v1.
 * - `read_only`: the file has a newer schema; it is shown as far as v1 allows and never written.
 * - `invalid`: the file breaks v1 or can't be read; it is shown with its diagnostics and never written.
 */
export type IssueState = "ok" | "read_only" | "invalid";

/**
 * One file in `.shipfr/issues/`. A value is null (or empty, or false) when the file doesn't have it or it breaks
 * its rule; the diagnostics say which.
 */
export interface IssueSummary {
	readonly uid: string | null;
	/** The readable ID, such as `ATL-42`. */
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	readonly priority: Priority | null;
	readonly blocked: boolean;
	readonly assignee: string | null;
	readonly labels: readonly string[];
	/** Relative to the project root, with `/` separators. */
	readonly file: string;
	readonly state: IssueState;
	/** True only when `state` is `ok`: ShipFR would write this file. */
	readonly valid: boolean;
	readonly diagnostics: readonly Diagnostic[];
	/** The revision of the file's exact bytes (`sha256:` and the hex digest); null when it can't be read. */
	readonly revision: string | null;
	/**
	 * When the file last changed on this machine: its modification time, ISO 8601 in UTC; null when it can't be read.
	 * Derived on each read and never written to the file (ADR 0001 reserves `updated_at` for derivation). Anything
	 * that rewrites the file sets it, an editor or a `git checkout` as much as ShipFR, so it says when the file changed
	 * here, not when its content was last decided.
	 */
	readonly updated_at: string | null;
}

export interface IssueDetail extends IssueSummary {
	readonly project_uid: string | null;
	readonly created_at: string | null;
	readonly blocked_reason: string | null;
	readonly estimate: Estimate | null;
	/** A `YYYY-MM-DD` date. */
	readonly due: string | null;
	/** Issue UIDs, as stored. */
	readonly blocked_by: readonly string[];
	/**
	 * Linked documents (ADR 0010, decision-31): paths relative to the project root, as stored, in file order. Stored on
	 * the issue only; the document is never written.
	 */
	readonly documents: readonly string[];
	/** The text after the closing `---` line, as written; null when the file can't be parsed. */
	readonly body: string | null;
}

/** The project an issue command worked on. */
export type ProjectRef = Pick<ProjectSummary, "uid" | "key" | "name" | "path" | "state">;

export interface IssueList {
	readonly project: ProjectRef;
	/** The statuses asked for, in workflow order, or null for every issue. */
	readonly status_filter: readonly IssueStatus[] | null;
	/** Sorted by readable number. A file whose status can't be read is kept by any filter. */
	readonly issues: readonly IssueSummary[];
	/** Every issue file in the project, before the filter. */
	readonly total: number;
}

/** A `blocked_by` entry, with the issue it names when there is one. */
export interface Blocker {
	readonly uid: string;
	readonly resolved: boolean;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
}

/**
 * A `documents` entry, with the document it names when there is one. An entry resolves only when it is a document of
 * the issue's project in its listed spelling, case included (ADR 0010); otherwise `reason` says why, and the issue
 * carries a `link.document_unresolved` warning.
 */
export interface LinkedDocument {
	/** The entry as stored. */
	readonly path: string;
	readonly resolved: boolean;
	/** The key of the mount it is listed under; null when it doesn't resolve. */
	readonly mount: string | null;
	/** The document's title (ADR 0010); null when it doesn't resolve. */
	readonly title: string | null;
	/** Why it doesn't resolve; null when it does. */
	readonly reason: DocumentRefusal | null;
}

export interface IssueShow {
	readonly project: ProjectRef;
	readonly issue: IssueDetail;
	/** One per `blocked_by` entry, in file order. */
	readonly blockers: readonly Blocker[];
	/** One per `documents` entry, in file order. */
	readonly documents: readonly LinkedDocument[];
	/**
	 * The issue's live claim, from the runtime store; null when no one holds it, its lease has ended, or the runtime
	 * store can't be read (then with a `claims.unavailable` warning).
	 */
	readonly claim: ClaimView | null;
}

/** The fields `issue edit` changes, in the order they are shown and inserted. */
export type EditableField =
	| "title"
	| "status"
	| "priority"
	| "assignee"
	| "labels"
	| "estimate"
	| "due"
	| "documents"
	| "body";

export const EDITABLE_FIELDS: readonly EditableField[] = [
	"title",
	"status",
	"priority",
	"assignee",
	"labels",
	"estimate",
	"due",
	"documents",
	"body",
];

/** The fields that hold one string. */
export type TextField = "title" | "status" | "priority" | "assignee" | "due";

/**
 * One field `issue edit` changed: its value before and after. A text field or the estimate is null for no value;
 * labels and documents are `[]` for none; the body is its full text.
 */
export type FieldChange =
	| { readonly field: TextField; readonly previous: string | null; readonly value: string | null }
	| {
			readonly field: "labels" | "documents";
			readonly previous: readonly string[];
			readonly value: readonly string[];
	  }
	| {
			readonly field: "estimate";
			readonly previous: Estimate | null;
			readonly value: Estimate | null;
	  }
	| { readonly field: "body"; readonly previous: string; readonly value: string };

/** The result of `issue edit`: the issue after the edit, and what changed. */
export interface IssueEdit {
	readonly project: ProjectRef;
	/** The issue as it is now. */
	readonly issue: IssueSummary;
	/** `unchanged` when the issue already had every value asked for: nothing was written. */
	readonly change: "replaced" | "unchanged";
	/** The fields whose value changed, in `EDITABLE_FIELDS` order; empty when unchanged. */
	readonly changes: readonly FieldChange[];
	/** The status before the edit, whether or not it was edited. */
	readonly previous_status: IssueStatus;
	readonly previous_revision: string;
	/** The revision of the file's bytes now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
}

/** The result of `issue create`: the new issue as `issue show` reads it back, with its revision. */
export interface IssueCreate {
	readonly project: ProjectRef;
	readonly issue: IssueDetail;
}
