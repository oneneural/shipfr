import type { Scope } from "./api.ts";
import type { ChangeOrigin } from "./events.ts";
import type { EvidenceOutcome, EvidenceProvenance } from "./evidence.ts";
import type { PullRequestState } from "./git-link.ts";
import type { ProjectRef } from "./issue.ts";
import type { ReviewDecision } from "./review.ts";
import type { WorkflowState } from "./workflow.ts";

/**
 * What an activity entry records (ADR 0024). Each comes from one change event (`ChangeKind`): an `issue.edited` that
 * changed `status` is `issue.moved`, `issue.claim_released` is `issue.released`, `issue.claim_revoked` is
 * `issue.revoked` and `document.changed` is `document.saved`. Claim renewals, execution progress, project relocations
 * and unregistrations are not recorded. `evidence.removed` and `execution.removed` are what `shipfr prune` removed
 * (ADR 0033), one entry per file.
 */
export type ActivityKind =
	| "issue.created"
	| "issue.edited"
	| "issue.moved"
	| "issue.renamed"
	| "issue.deleted"
	| "issue.claimed"
	| "issue.released"
	| "issue.revoked"
	| "comment.added"
	| "comment.changed"
	| "git_link.added"
	| "git_link.changed"
	| "review.added"
	| "review.changed"
	| "evidence.added"
	| "evidence.changed"
	| "evidence.removed"
	| "document.saved"
	| "execution.started"
	| "execution.ended"
	| "execution.removed"
	| "project.added"
	| "project.restored"
	| "project.edited"
	| "project.archived"
	| "project.unarchived"
	| "project.claims_reset";

export const ACTIVITY_KINDS: readonly ActivityKind[] = [
	"issue.created",
	"issue.edited",
	"issue.moved",
	"issue.renamed",
	"issue.deleted",
	"issue.claimed",
	"issue.released",
	"issue.revoked",
	"comment.added",
	"comment.changed",
	"git_link.added",
	"git_link.changed",
	"review.added",
	"review.changed",
	"evidence.added",
	"evidence.changed",
	"evidence.removed",
	"document.saved",
	"execution.started",
	"execution.ended",
	"execution.removed",
	"project.added",
	"project.restored",
	"project.edited",
	"project.archived",
	"project.unarchived",
	"project.claims_reset",
];

/**
 * How long activity is kept by default (ADR 0024): entries older than this are deleted. `retention.activity_days`
 * chooses another (ADR 0033).
 */
export const ACTIVITY_RETENTION_DAYS = 90;

/**
 * At most this many entries are kept in a data folder by default (ADR 0024); the oldest go first.
 * `retention.activity_entries` chooses another (ADR 0033).
 */
export const ACTIVITY_MAX_ENTRIES = 100_000;

/** One attributed change, as recorded when it happened (ADR 0024). */
export interface ActivityEntry {
	/** Its place in the log: a later entry has a larger one. Pass it as `cursor` to page past it. */
	readonly cursor: string;
	/** When it happened, ISO 8601 in UTC to the second. */
	readonly at: string;
	readonly kind: ActivityKind;
	/** `external`: a file changed outside ShipFR (an editor, Git), seen while the service ran; it names no actor. */
	readonly origin: ChangeOrigin;
	readonly project: {
		readonly uid: string;
		/** The project's key when the change happened; null when it had none readable. */
		readonly key: string | null;
	};
	/** Who made it: a person or an agent, as they named themselves; null when the change named no one. */
	readonly actor: string | null;
	/** The agent profile the change was made under (ADR 0014); null when none. */
	readonly agent: string | null;
	/** Where it was made, when the write said: `web` for a page's edit of an issue or its comment (SHIP-427); null when it didn't. */
	readonly via: string | null;
	/** The issue it is about; null for a document or project change. */
	readonly issue: {
		readonly uid: string | null;
		/** The issue's ID when the change happened; null when its file had none readable. */
		readonly id: string | null;
		/** Its title now, from the index or its file; null when it can't be read (deleted, renamed away). */
		readonly title: string | null;
	} | null;
	/** The document a `document.saved` is about, relative to the project root. */
	readonly document: {
		readonly path: string;
		readonly mount: string;
		readonly previous_path: string | null;
	} | null;
	/** The comment a `comment.*` entry is about. */
	readonly comment: { readonly id: string } | null;
	/**
	 * The Git link a `git_link.*` entry is about: its ID, kind and what it names, as shown, what the record did,
	 * and a pull request's state as told (ADR 0028). An entry from before SHIP-331.3 reads as `added` with no state.
	 * A `git_link.changed` entry (a file changed outside ShipFR) has `change` null, and `kind` and `target` null when
	 * the file was gone or had errors.
	 */
	readonly git_link: {
		readonly id: string;
		readonly kind: string | null;
		readonly target: string | null;
		readonly change: "added" | "changed" | "removed" | null;
		readonly state: PullRequestState | null;
	} | null;
	/**
	 * The review a `review.*` entry is about (ADR 0026), with its decision for `review.added`; for an `issue.moved`, the
	 * review written with the move (a reopen's `reopened` review, else an override's).
	 */
	readonly review: { readonly id: string; readonly decision: ReviewDecision | null } | null;
	/**
	 * The evidence an `evidence.*` entry is about (ADR 0026): its ID, and for `evidence.added` its outcome, provenance
	 * and the criteria it covers.
	 */
	readonly evidence: {
		readonly id: string;
		readonly outcome: EvidenceOutcome | null;
		readonly provenance: EvidenceProvenance | null;
		readonly criteria: readonly string[];
	} | null;
	/** The execution an `execution.*` entry is about; `outcome` for `execution.ended`. */
	readonly execution: { readonly id: string; readonly outcome: string | null } | null;
	/**
	 * The fields an edit changed, in `EDITABLE_FIELDS` order (a project edit's area); null when not known. For
	 * `evidence.removed` and `execution.removed`, the removed file's path relative to the project root; for
	 * `project.restored`, the backup's `created_at` and the ShipFR that wrote it.
	 */
	readonly fields: readonly string[] | null;
	/**
	 * For `issue.moved`: the status it had and has, as the workflow's state slugs, and the override it was made by
	 * (ADR 0026): its reason and the `override` review written with it (null when nothing was skipped). `override` is
	 * null for a move made by the workflow's rules, and in entries from before SHIP-329.5.
	 */
	readonly move: {
		readonly from: string | null;
		readonly to: string | null;
		readonly override: { readonly reason: string; readonly review: string | null } | null;
	} | null;
	/**
	 * The write added a secret because it said `allow_secret` (ADR 0033). False for every other entry, and for entries
	 * from before activity schema 6.
	 */
	readonly allow_secret: boolean;
}

export interface ListActivityInput {
	/** The project `scope.project` names, or the one `scope.cwd` is in. */
	readonly scope: Scope;
	/** Every registered project's activity instead, archived ones included. Not with `scope.project`. */
	readonly all?: boolean;
	/** Only changes this person or agent made (their actor, or the agent profile), compared ignoring case. */
	readonly actor?: string;
	/** Only these kinds; every kind when left out. */
	readonly kind?: readonly ActivityKind[];
	/** 1 to `ACTIVITY_LIST_MAX` entries; `ACTIVITY_LIST_DEFAULT` when left out. */
	readonly limit?: number;
	/** The previous page's `next_cursor`: entries older than it. */
	readonly cursor?: string;
}

export const ACTIVITY_LIST_DEFAULT = 50;
export const ACTIVITY_LIST_MAX = 200;

/** A page of activity, newest first. */
export interface ActivityList {
	/** `project` for one project's activity, `workspace` for every registered project's. */
	readonly scope: "project" | "workspace";
	/** The project, for a project's activity; null for the workspace. */
	readonly project: ProjectRef | null;
	/** For the workspace: every registered project, so a client names each entry's project. */
	readonly projects: readonly ProjectRef[];
	readonly entries: readonly ActivityEntry[];
	/**
	 * The workflow states of each project the entries name, by project UID, in workflow order: a move's `from` and `to`
	 * are shown by their labels ("from To Do to In Progress"). Empty for a project whose workflow is invalid or can't be
	 * read; then a status is shown by its preset label, else its slug.
	 */
	readonly workflow_states: Readonly<Record<string, readonly WorkflowState[]>>;
	/** Pass as `cursor` for the next, older page; null on the last page. */
	readonly next_cursor: string | null;
	/** What this machine keeps and records, as `config.json`'s `retention` chooses (ADR 0033). */
	readonly retention: ActivityRetention;
}

/** How activity is kept on this machine (ADR 0024, ADR 0033). */
export interface ActivityRetention {
	/** How long entries are kept, in days; 0 when recording is off. */
	readonly days: number;
	/** At most how many entries are kept. */
	readonly entries: number;
	/** False when `retention.activity_days` is 0: nothing is recorded, and the entries already kept stay. */
	readonly recording: boolean;
	/** The kinds recorded; null for every kind. */
	readonly kinds: readonly ActivityKind[] | null;
}
