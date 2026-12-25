import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssueState, IssueStatus, IssueSummary, ProjectRef } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";
import type { WorkflowState } from "./workflow.ts";

/** The folder of milestone files, relative to the project root (ADR 0001 reserved it, ADR 0017 defines it). */
export const MILESTONES_FOLDER = ".shipfr/milestones";

/** A milestone's status (ADR 0017): set by a person, never derived from its issues. */
export type MilestoneStatus = "open" | "done";

export const MILESTONE_STATUSES: readonly MilestoneStatus[] = ["open", "done"];

/**
 * How far a milestone's issues are (ADR 0017), derived on each read and never stored: `done` counts its issues in a
 * state of the `done` category, out of `total`, every one of its issues not in the `canceled` category; `open` is the
 * rest of `total`. An issue whose status can't be read counts as open.
 */
export interface MilestoneProgress {
	readonly done: number;
	readonly open: number;
	readonly total: number;
	/** Its issues in the `canceled` category, left out of `total`. */
	readonly canceled: number;
	/**
	 * How many of its issues are in each status, in workflow order, then any status the workflow doesn't have; a status
	 * no issue has is left out. Issues whose status can't be read are under `null`.
	 */
	readonly by_status: readonly { readonly status: IssueStatus | null; readonly count: number }[];
}

/**
 * One file in `.shipfr/milestones/` (ADR 0017). A value is null when the file doesn't have it or it breaks its rule;
 * the diagnostics say which.
 */
export interface MilestoneSummary {
	readonly uid: string | null;
	/** `m-` and a number, such as `m-1`. */
	readonly id: string | null;
	readonly title: string | null;
	readonly status: MilestoneStatus | null;
	/** A `YYYY-MM-DD` date. */
	readonly due: string | null;
	/** Its place in the project's order of milestones (ADR 0018); null when it sorts at the number in its ID. */
	readonly rank: string | null;
	/** Relative to the project root, with `/` separators. */
	readonly file: string;
	/** As for issues: `ok`, `read_only` (a newer schema) or `invalid`. */
	readonly state: IssueState;
	/** True only when `state` is `ok`: ShipFR would write this file. */
	readonly valid: boolean;
	readonly diagnostics: readonly Diagnostic[];
	/** The revision of the file's exact bytes; null when it can't be read. */
	readonly revision: string | null;
	/** The file's modification time, ISO 8601 in UTC; null when it can't be read. */
	readonly updated_at: string | null;
	readonly progress: MilestoneProgress;
}

export interface MilestoneDetail extends MilestoneSummary {
	readonly project_uid: string | null;
	readonly created_at: string | null;
	/** The Markdown after the frontmatter, which ShipFR shows and never parses; null when the file can't be parsed. */
	readonly body: string | null;
}

/** A link from an issue to its milestone, with the milestone it names when there is one. */
export interface MilestoneLink {
	readonly uid: string;
	readonly resolved: boolean;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: MilestoneStatus | null;
}

export interface MilestoneList {
	readonly project: ProjectRef;
	/**
	 * Every milestone file, in the project's order (ADR 0018, `milestone rank`): one never ranked at the number in its
	 * ID, files without one last, by name.
	 */
	readonly milestones: readonly MilestoneSummary[];
	readonly total: number;
	/** The project's workflow states, in workflow order, to show each status by its label; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

export interface MilestoneShow {
	readonly project: ProjectRef;
	readonly milestone: MilestoneDetail;
	/** Its issues, by state in workflow order (statuses it doesn't have, then unreadable ones, last), then readable ID. */
	readonly issues: readonly IssueSummary[];
	/** The project's workflow states, in workflow order, to group the issues under their labels; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

export interface MilestoneCreate {
	readonly project: ProjectRef;
	readonly milestone: MilestoneDetail;
}

/** The milestone values `milestone edit` changes, in the order they are shown and inserted. */
export type MilestoneField = "title" | "status" | "due" | "body";

export const MILESTONE_FIELDS: readonly MilestoneField[] = ["title", "status", "due", "body"];

/** One value `milestone edit` changed: before and after, null for none (the body is its full text). */
export interface MilestoneChange {
	readonly field: MilestoneField;
	readonly previous: string | null;
	readonly value: string | null;
}

export interface MilestoneEdit {
	readonly project: ProjectRef;
	/** The milestone as it is now. */
	readonly milestone: MilestoneDetail;
	/** `unchanged` when it already had every value asked for: nothing was written. */
	readonly change: "replaced" | "unchanged";
	/** The values that changed, in `MILESTONE_FIELDS` order; empty when unchanged. */
	readonly changes: readonly MilestoneChange[];
	readonly previous_revision: string;
	/** The revision of the file's bytes now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
}

export interface ListMilestonesInput {
	readonly scope: Scope;
}

export interface ShowMilestoneInput {
	readonly scope: Scope;
	/** The milestone's ID (`m-1`, any case) or UID. */
	readonly ref: string;
}

/**
 * Creates a milestone file (ADR 0017): the next ID (`m-<n+1>`, `m-1` in a project without one), a new UID,
 * `created_at` now, and the values given.
 */
export interface CreateMilestoneInput extends SecretAllowance {
	readonly scope: Scope;
	/** A non-empty single line without control characters or surrounding spaces. */
	readonly title: string;
	/** `open` (the default) or `done`, any case. */
	readonly status?: string;
	/** A real calendar date, `YYYY-MM-DD`. */
	readonly due?: string;
	/** Markdown that describes the milestone, without NUL, at most 1 MiB in UTF-8; written with LF newlines. */
	readonly body?: string;
	/** As for `CreateIssueInput.idempotency_key`. */
	readonly idempotency_key?: string;
	/**
	 * Who creates it, named in its change event and the activity log (ADR 0024). Never written to a file, and not
	 * part of the idempotency comparison.
	 */
	readonly actor?: string;
}

/**
 * Changes a milestone's values in one write, rewriting only them. Give at least one; one left out is not touched, and
 * null clears `due`.
 */
export interface EditMilestoneInput extends SecretAllowance {
	readonly scope: Scope;
	/** The milestone's ID (`m-1`, any case) or UID. */
	readonly ref: string;
	/** As for the title of `CreateMilestoneInput`. Never cleared. */
	readonly title?: string;
	/** `open` or `done`, any case. A milestone may be done with open issues; ShipFR never sets it by itself. */
	readonly status?: string;
	/** A real calendar date, `YYYY-MM-DD`; null clears it. */
	readonly due?: string | null;
	/** The new body: everything after the closing `---` line, as for `EditIssueInput.body`; needs `expected_revision`. */
	readonly body?: string;
	/** As for `EditIssueInput.expected_revision`. */
	readonly expected_revision?: string;
	/** As for `EditIssueInput.idempotency_key`. */
	readonly idempotency_key?: string;
	/**
	 * Who edits it, named in its change event and the activity log (ADR 0024). Never written to a file, and not
	 * part of the idempotency comparison.
	 */
	readonly actor?: string;
}
