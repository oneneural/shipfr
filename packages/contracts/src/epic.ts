import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssueState, IssueSummary, ProjectRef } from "./issue.ts";
import type { MilestoneProgress } from "./milestone.ts";
import type { SecretAllowance } from "./secrets.ts";
import type { WorkflowState } from "./workflow.ts";

/** The folder of epic files, relative to the project root (ADR 0001 reserved it, ADR 0031 defines it). */
export const EPICS_FOLDER = ".shipfr/epics";

/** An epic's status (ADR 0031): set by a person; ShipFR never closes an epic because its issues are done. */
export type EpicStatus = "open" | "done" | "canceled";

export const EPIC_STATUSES: readonly EpicStatus[] = ["open", "done", "canceled"];

/**
 * How far an epic's issues are (ADR 0031), derived on each read and never stored, as a milestone's (ADR 0017): `done`
 * counts its issues in a state of the `done` category, out of `total`, every one of its issues not in the `canceled`
 * category.
 */
export type EpicProgress = MilestoneProgress;

/**
 * One file in `.shipfr/epics/` (ADR 0031). A value is null when the file doesn't have it or it breaks its rule; the
 * diagnostics say which.
 */
export interface EpicSummary {
	readonly uid: string | null;
	/** `epic-` and a positive number, such as `epic-3`. */
	readonly id: string | null;
	readonly title: string | null;
	readonly status: EpicStatus | null;
	/** A `YYYY-MM-DD` date. */
	readonly due: string | null;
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
	readonly progress: EpicProgress;
}

export interface EpicDetail extends EpicSummary {
	readonly project_uid: string | null;
	readonly created_at: string | null;
	/** The Markdown after the frontmatter, which ShipFR shows and never parses; null when the file can't be parsed. */
	readonly body: string | null;
}

/** A link from an issue to its epic, with the epic it names when there is one. */
export interface EpicLink {
	readonly uid: string;
	readonly resolved: boolean;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: EpicStatus | null;
}

export interface EpicList {
	readonly project: ProjectRef;
	/** Every epic file, by the number in its ID (files without one last, by name). */
	readonly epics: readonly EpicSummary[];
	readonly total: number;
	/** The project's workflow states, in workflow order, to show each status by its label; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

export interface EpicShow {
	readonly project: ProjectRef;
	readonly epic: EpicDetail;
	/** Its issues, by state in workflow order (statuses it doesn't have, then unreadable ones, last), then readable ID. */
	readonly issues: readonly IssueSummary[];
	/** The project's workflow states, in workflow order, to group the issues under their labels; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

export interface EpicCreate {
	readonly project: ProjectRef;
	readonly epic: EpicDetail;
}

/** The epic values `epic edit` changes, in the order they are shown and inserted. */
export type EpicField = "title" | "status" | "due" | "body";

export const EPIC_FIELDS: readonly EpicField[] = ["title", "status", "due", "body"];

/** One value `epic edit` changed: before and after, null for none (the body is its full text). */
export interface EpicChange {
	readonly field: EpicField;
	readonly previous: string | null;
	readonly value: string | null;
}

export interface EpicEdit {
	readonly project: ProjectRef;
	/** The epic as it is now. */
	readonly epic: EpicDetail;
	/** `unchanged` when it already had every value asked for: nothing was written. */
	readonly change: "replaced" | "unchanged";
	/** The values that changed, in `EPIC_FIELDS` order; empty when unchanged. */
	readonly changes: readonly EpicChange[];
	readonly previous_revision: string;
	/** The revision of the file's bytes now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
}

export interface ListEpicsInput {
	readonly scope: Scope;
}

export interface ShowEpicInput {
	readonly scope: Scope;
	/** The epic's ID (`epic-3`, any case) or UID. */
	readonly ref: string;
}

/**
 * Creates an epic file (ADR 0031): the next ID (`epic-<n+1>`, `epic-1` in a project without one), a new UID,
 * `created_at` now, and the values given.
 */
export interface CreateEpicInput extends SecretAllowance {
	readonly scope: Scope;
	/** A non-empty single line without control characters or surrounding spaces. */
	readonly title: string;
	/** `open` (the default), `done` or `canceled`, any case. */
	readonly status?: string;
	/** A real calendar date, `YYYY-MM-DD`. */
	readonly due?: string;
	/** Markdown that describes the epic, without NUL, at most 1 MiB in UTF-8; written with LF newlines. */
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
 * Changes an epic's values in one write, rewriting only them. Give at least one; one left out is not touched, and null
 * clears `due`.
 */
export interface EditEpicInput extends SecretAllowance {
	readonly scope: Scope;
	/** The epic's ID (`epic-3`, any case) or UID. */
	readonly ref: string;
	/** As for the title of `CreateEpicInput`. Never cleared. */
	readonly title?: string;
	/** `open`, `done` or `canceled`, any case. ShipFR never sets it by itself. */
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
