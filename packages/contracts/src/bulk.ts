import type { Scope } from "./api.ts";
import type { ClaimHolder } from "./claim.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssueSummary, ProjectRef } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

// Bulk edits (ADR 0031, SHIP-151): one change to many issues, each its own revision-checked write, with a result per
// issue and no rollback.

/**
 * The most issues one bulk edit takes by default: `limits.bulk_items` (ADR 0033) sets it, and more is `limit.exceeded`
 * with nothing written.
 */
export const BULK_MAX_ITEMS = 500;

/** The fields a bulk edit may change: `issue edit`'s, as ADR 0031 lists them. */
export const BULK_FIELDS = [
	"status",
	"priority",
	"assignee",
	"delegate",
	"labels",
	"add_labels",
	"remove_labels",
	"type",
	"milestone",
	"epic",
	"cycle",
	"release",
] as const;

export type BulkField = (typeof BULK_FIELDS)[number];

/** One change for every issue of a bulk edit: the same values and rules as `EditIssueInput`'s fields of that name. */
export interface BulkChange {
	readonly status?: string;
	readonly priority?: string | null;
	readonly assignee?: string | null;
	readonly delegate?: string | null;
	readonly labels?: readonly string[] | null;
	readonly add_labels?: readonly string[];
	readonly remove_labels?: readonly string[];
	readonly type?: string | null;
	/** A milestone, epic, cycle or release of each issue's own project, by its ID or UID; null clears it. */
	readonly milestone?: string | null;
	readonly epic?: string | null;
	readonly cycle?: string | null;
	readonly release?: string | null;
}

/** One issue of a bulk edit. */
export interface BulkItemInput {
	/** A readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	/**
	 * The issue's project: its key, UID or path. Left out, a readable ID whose key names a registered project is in
	 * that project, and anything else in the scope's. A dry run answers each item's project UID, so an apply can name
	 * a project whose key can't be read any more.
	 */
	readonly project?: string;
	/**
	 * The revision the scope showed (`sha256:` and the hex digest, or at least its first 12 digits): the item is
	 * written only if its file still has it, else it fails alone with `conflict.stale_revision`. Required on every item
	 * unless `dry_run`.
	 */
	readonly expected_revision?: string;
}

/**
 * Applies one change to 1 to `BULK_MAX_ITEMS` issues (ADR 0031). Each item is its own `issue edit` in its own project,
 * under that project's lock, journaled and revision-checked, so gates, claims and reopen rules apply per item. Items
 * are grouped by project, the projects in the order first named; each project's items apply in the given order. There
 * is no rollback.
 */
export interface BulkEditIssuesInput extends SecretAllowance {
	readonly scope: Scope;
	readonly items: readonly BulkItemInput[];
	/** At least one field. */
	readonly change: BulkChange;
	/** Only show what each item's edit would do, with its project and revision; write nothing. */
	readonly dry_run?: boolean;
	/**
	 * Makes the bulk safe to send again: each item's edit is keyed `<key>:<issue UID>` (a key over 90 characters gives
	 * its digest instead), so a resend applies each item at most once and answers the first result for those done.
	 */
	readonly idempotency_key?: string;
	/** Who edits, as a claim holder: a protected field of an issue someone holds needs the holder's live claim. */
	readonly holder?: ClaimHolder;
	/** Who edits, named in each change event and the activity log (ADR 0024). */
	readonly actor?: string;
	/**
	 * How a status change that reopens an item was made, for each reopen's review (ADR 0026), as `EditIssueInput`'s
	 * `reopen.via`; a page's is always `web`. Only with `change.status`.
	 */
	readonly reopen?: { readonly via?: string };
}

/**
 * What happened to one item: `changed` was written (or would be, in a dry run), `unchanged` already had the change,
 * `failed` was refused with `error`, and `not_reached` was never tried because the bulk stopped first.
 */
export type BulkItemResult = "changed" | "unchanged" | "failed" | "not_reached";

export interface BulkItem {
	/** The reference as given. */
	readonly ref: string;
	/** The item's project, when it could be named; null when its project couldn't be resolved. */
	readonly project: ProjectRef | null;
	/** The issue after the edit (as it is, for a failure that read it); null when it wasn't read. */
	readonly issue: IssueSummary | null;
	readonly result: BulkItemResult;
	/** The issue's revision now (or after a dry run's edit); null when it failed or wasn't reached. */
	readonly revision: string | null;
	/** Why it failed: the edit's error code, message and details. Null unless `failed`. */
	readonly error: {
		readonly code: string;
		readonly message: string;
		readonly details?: Readonly<Record<string, unknown>>;
	} | null;
	/**
	 * The item's own warnings, as its `issue edit` gave them: `idempotency.replayed` for an edit a resend answered from
	 * its receipt, a settled interrupted write's, and the rest. Empty when there are none.
	 */
	readonly warnings: readonly Diagnostic[];
}

export interface BulkCounts {
	readonly changed: number;
	readonly unchanged: number;
	readonly failed: number;
	readonly not_reached: number;
}

export interface IssueBulkEdit {
	readonly dry_run: boolean;
	/** The change as asked. */
	readonly change: BulkChange;
	/** Every item, in the order given. */
	readonly items: readonly BulkItem[];
	/**
	 * A count per project, in the order the projects applied; items whose project couldn't be resolved are under
	 * `project: null`.
	 */
	readonly projects: readonly ({ readonly project: ProjectRef | null } & BulkCounts)[];
	readonly counts: BulkCounts;
}
