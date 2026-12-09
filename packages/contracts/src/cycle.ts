import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssueState, IssueSummary, ProjectRef } from "./issue.ts";
import type { MilestoneProgress } from "./milestone.ts";
import type { SecretAllowance } from "./secrets.ts";
import type { WorkflowState } from "./workflow.ts";

/** The folder of cycle files, relative to the project root (ADR 0001 reserved it, ADR 0031 defines it). */
export const CYCLES_FOLDER = ".shipfr/cycles";

/**
 * Where a cycle is in time (ADR 0031), derived from its dates and the local date on each read, never stored:
 * `upcoming` before `starts`, `current` from `starts` to `ends` (both inclusive), `past` after `ends`.
 */
export type CyclePhase = "upcoming" | "current" | "past";

export const CYCLE_PHASES: readonly CyclePhase[] = ["upcoming", "current", "past"];

/** How far a cycle's issues are: as a milestone's and an epic's (ADR 0017, ADR 0031). */
export type CycleProgress = MilestoneProgress;

/**
 * One file in `.shipfr/cycles/` (ADR 0031). A value is null when the file doesn't have it or it breaks its rule; the
 * diagnostics say which. The derived values are null when the dates can't be read.
 */
export interface CycleSummary {
	readonly uid: string | null;
	/** `cycle-` and a positive number, such as `cycle-12`. */
	readonly id: string | null;
	/** As written; null when the cycle has none. */
	readonly title: string | null;
	/** What to call it: its title, or "Cycle 12" from its ID; null when it has neither. */
	readonly name: string | null;
	/** The first day, `YYYY-MM-DD`, inclusive. */
	readonly starts: string | null;
	/** The last day, `YYYY-MM-DD`, inclusive. */
	readonly ends: string | null;
	readonly phase: CyclePhase | null;
	/** Its length in days, both ends counted. */
	readonly days: number | null;
	/** For the current cycle, the days from today to `ends`, both counted (1 on its last day); null otherwise. */
	readonly days_left: number | null;
	/** For an upcoming cycle, the days until `starts` (1 the day before); null otherwise. */
	readonly starts_in: number | null;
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
	/** Its issues' progress; `open` counts the unfinished ones, which "Move unfinished" moves. */
	readonly progress: CycleProgress;
}

export interface CycleDetail extends CycleSummary {
	readonly project_uid: string | null;
	readonly created_at: string | null;
	/** The Markdown after the frontmatter, which ShipFR shows and never parses; null when the file can't be parsed. */
	readonly body: string | null;
}

/** A link from an issue to its cycle, with the cycle it names when there is one. */
export interface CycleLink {
	readonly uid: string;
	readonly resolved: boolean;
	readonly id: string | null;
	readonly name: string | null;
	readonly starts: string | null;
	readonly ends: string | null;
	readonly phase: CyclePhase | null;
}

export interface CycleList {
	readonly project: ProjectRef;
	/** Every cycle file, by `starts` (files without readable dates last, by ID). */
	readonly cycles: readonly CycleSummary[];
	readonly total: number;
	/** The local date the phases were derived from, `YYYY-MM-DD`. */
	readonly today: string;
	/** The project's workflow states, in workflow order; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

export interface CycleShow {
	readonly project: ProjectRef;
	readonly cycle: CycleDetail;
	/** Its issues, by state in workflow order (statuses it doesn't have, then unreadable ones, last), then readable ID. */
	readonly issues: readonly IssueSummary[];
	/** The local date the phase was derived from, `YYYY-MM-DD`. */
	readonly today: string;
	/** The project's workflow states, in workflow order; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

export interface CycleCreate {
	readonly project: ProjectRef;
	readonly cycle: CycleDetail;
}

/** The cycle values `cycle edit` changes, in the order they are shown and inserted. */
export type CycleField = "title" | "starts" | "ends" | "body";

export const CYCLE_FIELDS: readonly CycleField[] = ["title", "starts", "ends", "body"];

/** One value `cycle edit` changed: before and after, null for none (the body is its full text). */
export interface CycleChange {
	readonly field: CycleField;
	readonly previous: string | null;
	readonly value: string | null;
}

export interface CycleEdit {
	readonly project: ProjectRef;
	/** The cycle as it is now. */
	readonly cycle: CycleDetail;
	/** `unchanged` when it already had every value asked for: nothing was written. */
	readonly change: "replaced" | "unchanged";
	/** The values that changed, in `CYCLE_FIELDS` order; empty when unchanged. */
	readonly changes: readonly CycleChange[];
	readonly previous_revision: string;
	/** The revision of the file's bytes now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
}

export interface ListCyclesInput {
	readonly scope: Scope;
}

export interface ShowCycleInput {
	readonly scope: Scope;
	/** The cycle's ID (`cycle-12`, any case), its UID, or `current`. */
	readonly ref: string;
}

/**
 * Creates a cycle file (ADR 0031): the next ID (`cycle-<n+1>`), a new UID, `created_at` now, and the dates given. A
 * date left out follows the latest cycle: `starts` the day after it ends, `ends` with its length. The first cycle
 * needs both. Dates that overlap another cycle's are `cycle.overlap`, and nothing is written.
 */
export interface CreateCycleInput extends SecretAllowance {
	readonly scope: Scope;
	/** A real calendar date, `YYYY-MM-DD`. */
	readonly starts?: string;
	/** A real calendar date, `YYYY-MM-DD`, not before `starts`. */
	readonly ends?: string;
	/** A non-empty single line without control characters or surrounding spaces; the cycle is "Cycle <n>" without. */
	readonly title?: string;
	/** Markdown that describes the cycle, without NUL, at most 1 MiB in UTF-8; written with LF newlines. */
	readonly body?: string;
	/** As for `CreateIssueInput.idempotency_key`. */
	readonly idempotency_key?: string;
	/** Who creates it, named in its change event and the activity log (ADR 0024); never written to a file. */
	readonly actor?: string;
}

/**
 * Changes a cycle's values in one write, rewriting only them. Give at least one; one left out is not touched, and null
 * clears `title`. New dates that overlap another cycle's are `cycle.overlap`, and nothing is written.
 */
export interface EditCycleInput extends SecretAllowance {
	readonly scope: Scope;
	/** The cycle's ID (`cycle-12`, any case) or UID. */
	readonly ref: string;
	readonly title?: string | null;
	readonly starts?: string;
	readonly ends?: string;
	/** The new body: everything after the closing `---` line, as for `EditIssueInput.body`; needs `expected_revision`. */
	readonly body?: string;
	/** As for `EditIssueInput.expected_revision`. */
	readonly expected_revision?: string;
	/** As for `EditIssueInput.idempotency_key`. */
	readonly idempotency_key?: string;
	/** Who edits it, named in its change event and the activity log (ADR 0024); never written to a file. */
	readonly actor?: string;
}

/**
 * Moves a cycle's unfinished issues (in neither a `done` nor a `canceled` category) to another cycle (ADR 0031): each
 * issue is its own revision-checked `issue edit` of `cycle_uid`, and the answer reports each one. Nothing is rolled
 * back: an issue that fails stays where it was, and the others move.
 */
export interface MoveUnfinishedInput {
	readonly scope: Scope;
	/** The cycle to move them from: its ID (`cycle-12`, any case), its UID, or `current`. */
	readonly ref: string;
	/** The cycle to move them to: its ID, its UID, or `next` (the default): the first one starting after it ends. */
	readonly to?: string;
	/** True: report each issue as it would move, and write nothing. */
	readonly dry_run?: boolean;
	/** Each issue's edit is keyed `<key>:<issue UID>`, so a resend moves each at most once. */
	readonly idempotency_key?: string;
	/** Who moves them, named in each issue's change event and the activity log (ADR 0024). */
	readonly actor?: string;
}

/** What happened to one issue of a move (ADR 0031's bulk result for one item). */
export interface MovedIssue {
	readonly issue: IssueSummary;
	/** `changed` moved (or would, in a dry run); `unchanged` was already there; `failed` stayed, with why. */
	readonly result: "changed" | "unchanged" | "failed";
	/** The issue's revision now; null when it failed. */
	readonly revision: string | null;
	readonly error: { readonly code: string; readonly message: string } | null;
}

export interface CycleMoveUnfinished {
	readonly project: ProjectRef;
	readonly from: CycleLink;
	readonly to: CycleLink;
	readonly dry_run: boolean;
	/** Every unfinished issue of `from`, in readable-ID order. */
	readonly issues: readonly MovedIssue[];
	readonly counts: {
		readonly changed: number;
		readonly unchanged: number;
		readonly failed: number;
	};
}
