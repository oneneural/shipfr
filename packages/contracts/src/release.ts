import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssueState, IssueSummary, ProjectRef } from "./issue.ts";
import type { MilestoneProgress } from "./milestone.ts";
import type { PlanDiffLine } from "./review.ts";
import type { SecretAllowance } from "./secrets.ts";
import type { WorkflowState } from "./workflow.ts";

/** The folder of release files, relative to the project root (ADR 0001 reserved it, ADR 0031 defines it). */
export const RELEASES_FOLDER = ".shipfr/releases";

/**
 * A release's status (ADR 0031): `planned` until `release ship` makes it `released`, and `rolled_back` once a released
 * one is rolled back. Only those two moves change it.
 */
export type ReleaseStatus = "planned" | "released" | "rolled_back";

export const RELEASE_STATUSES: readonly ReleaseStatus[] = ["planned", "released", "rolled_back"];

/** Where a release was cut (ADR 0031): a repository of the descriptor's `repositories`, by key, and a full commit. */
export interface ReleaseSource {
	readonly repository: string;
	readonly commit: string;
}

/**
 * One file in `.shipfr/releases/` (ADR 0031). A value is null when the file doesn't have it or it breaks its rule; the
 * diagnostics say which.
 */
export interface ReleaseSummary {
	readonly uid: string | null;
	/** `release-` and a positive number, such as `release-4`. */
	readonly id: string | null;
	/** One line, unique in the project, compared as written: `0.12.0`. Commands take it beside the ID and UID. */
	readonly version: string | null;
	readonly title: string | null;
	readonly status: ReleaseStatus | null;
	/** A `YYYY-MM-DD` date. */
	readonly due: string | null;
	/** When it shipped, ISO 8601 in UTC: written by `release ship`. */
	readonly released_at: string | null;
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
	/**
	 * The issues whose `release_uid` names it, derived on each read as a milestone's progress (ADR 0017): `done` out of
	 * `total`, its issues not canceled.
	 */
	readonly progress: MilestoneProgress;
	/** How many issues it shipped: the length of its frozen `shipped` list; 0 before the ship. */
	readonly shipped_count: number;
}

export interface ReleaseDetail extends ReleaseSummary {
	readonly project_uid: string | null;
	readonly created_at: string | null;
	/** The repository and commit it was cut from, written at ship; null when none was recorded. */
	readonly source: ReleaseSource | null;
	/** A Git tag name, recorded and never created. */
	readonly tag: string | null;
	/** A URL, recorded. */
	readonly url: string | null;
	/** The UIDs of the issues it shipped, frozen at ship, in the order written; empty before. */
	readonly shipped: readonly string[];
	readonly rolled_back_at: string | null;
	readonly rollback_reason: string | null;
	/** The Markdown after the frontmatter (its notes), which ShipFR shows and never parses; null when unreadable. */
	readonly body: string | null;
}

/** A link from an issue to the release its `release_uid` names, with the release when there is one. */
export interface ReleaseLink {
	readonly uid: string;
	readonly resolved: boolean;
	readonly id: string | null;
	readonly version: string | null;
	readonly title: string | null;
	readonly status: ReleaseStatus | null;
}

/** A release whose frozen `shipped` list holds the issue (ADR 0031): it keeps the issue whatever happens to it later. */
export interface ShippedIn {
	readonly uid: string;
	readonly id: string | null;
	readonly version: string | null;
	readonly status: ReleaseStatus | null;
	readonly released_at: string | null;
}

export interface ReleaseList {
	readonly project: ProjectRef;
	/** Every release file, by the number in its ID (files without one last, by name). */
	readonly releases: readonly ReleaseSummary[];
	readonly total: number;
	/** The project's workflow states, in workflow order, to show each status by its label; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

/** One shipped UID as the release shows it: the issue it names, or why it names none here now. */
export interface ShippedIssue {
	readonly uid: string;
	/** The issue as it is now; null when no issue of the project has the UID any more. */
	readonly issue: IssueSummary | null;
}

export interface ReleaseShow {
	readonly project: ProjectRef;
	readonly release: ReleaseDetail;
	/** The issues whose `release_uid` names it, by state in workflow order, then readable ID. */
	readonly issues: readonly IssueSummary[];
	/** Each UID of its frozen `shipped` list, in the order written, with the issue it names now. */
	readonly shipped: readonly ShippedIssue[];
	/** The project's workflow states, in workflow order, to group the issues under their labels; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

export interface ReleaseCreate {
	readonly project: ProjectRef;
	readonly release: ReleaseDetail;
}

/** The release values `release edit` changes, in the order they are shown and inserted. */
export type ReleaseField = "version" | "title" | "due" | "tag" | "url" | "body";

export const RELEASE_FIELDS: readonly ReleaseField[] = [
	"version",
	"title",
	"due",
	"tag",
	"url",
	"body",
];

/**
 * One value a release write changed: before and after, null for none (the body is its full text). A ship changes
 * `status`, `released_at`, `source` and `shipped`; a roll back `status`, `rolled_back_at` and `rollback_reason`.
 */
export interface ReleaseChange {
	readonly field:
		| ReleaseField
		| "status"
		| "released_at"
		| "source"
		| "shipped"
		| "rolled_back_at"
		| "rollback_reason";
	readonly previous: string | ReleaseSource | readonly string[] | null;
	readonly value: string | ReleaseSource | readonly string[] | null;
}

/** An issue named in a ship's answer: by ID, with its title and status. */
export interface ShipIssue {
	readonly uid: string;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: string | null;
}

/** What one open issue's edit did before a ship (`leave_out`, `move_open_to`): each its own write. */
export interface ShipIssueEdit extends ShipIssue {
	readonly result: "changed" | "unchanged" | "failed";
	/** The release it was moved to; null when it was left out of every release. */
	readonly moved_to: string | null;
	/** Why it failed: the error's code and message. */
	readonly error?: { readonly code: string; readonly message: string };
}

/** What a ship did (ADR 0031): what it froze, what it left out, and each open issue's edit. */
export interface ReleaseShip {
	/** The issues frozen in `shipped`, in its order. */
	readonly shipped: readonly ShipIssue[];
	/** Issues in a `canceled` state that pointed to it: left out of `shipped`, named here. */
	readonly canceled: readonly ShipIssue[];
	/** Each open issue's edit asked for by `leave_out` or `move_open_to`, in readable-number order. */
	readonly open: readonly ShipIssueEdit[];
	/** Where `source` came from: `given` (commit asked for), `checkout` (the bound checkout's HEAD) or `none`. */
	readonly source_from: "given" | "checkout" | "none";
}

export interface ReleaseEdit {
	readonly project: ProjectRef;
	/** The release as it is now. */
	readonly release: ReleaseDetail;
	/** `unchanged` when it already had every value asked for: nothing was written. */
	readonly change: "replaced" | "unchanged";
	/** The values that changed; empty when unchanged. */
	readonly changes: readonly ReleaseChange[];
	readonly previous_revision: string;
	/** The revision of the file's bytes now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
	/** A ship's facts; absent for any other edit. */
	readonly ship?: ReleaseShip;
}

export interface ListReleasesInput {
	readonly scope: Scope;
}

export interface ShowReleaseInput {
	readonly scope: Scope;
	/** The release's ID (`release-4`, any case), UID or version as written. */
	readonly ref: string;
}

/**
 * Creates a planned release file (ADR 0031): the next ID (`release-<n+1>`), a new UID, `created_at` now, and the values
 * given, in `release-<n>-<version slug>.md`.
 */
export interface CreateReleaseInput extends SecretAllowance {
	readonly scope: Scope;
	/** One line without control characters or surrounding spaces, unique in the project: `0.12.0`. */
	readonly version: string;
	/** A non-empty single line. */
	readonly title?: string;
	/** A real calendar date, `YYYY-MM-DD`. */
	readonly due?: string;
	/** A Git tag name, recorded and never created. */
	readonly tag?: string;
	/** A URL, recorded. */
	readonly url?: string;
	/** Markdown, the release's notes, without NUL, at most 1 MiB in UTF-8; written with LF newlines. */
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
 * Changes a release in one write, rewriting only what changes. `status` makes the two moves: `released` ships a
 * planned release (with `commit`, `repository`, `leave_out` and `move_open_to`), and `rolled_back` rolls back a released
 * one (with `reason`). Give at least one value; null clears `title`, `due`, `tag` or `url`.
 */
export interface EditReleaseInput extends SecretAllowance {
	readonly scope: Scope;
	/** The release's ID (`release-4`, any case), UID or version as written. */
	readonly ref: string;
	/** As for the version of `CreateReleaseInput`; another release's is `release.version_taken`. */
	readonly version?: string;
	readonly title?: string | null;
	/** A real calendar date, `YYYY-MM-DD`; null clears it. */
	readonly due?: string | null;
	readonly tag?: string | null;
	readonly url?: string | null;
	/** The new body: everything after the closing `---` line, as for `EditIssueInput.body`; needs `expected_revision`. */
	readonly body?: string;
	/** `released` (ship) or `rolled_back` (roll back), any case; `planned` is never set again. */
	readonly status?: string;
	/** Ship: the commit it was cut from, a full hash (or one the bound checkout can expand); else its HEAD is read. */
	readonly commit?: string;
	/** Ship: the repository of `commit`, a key of the descriptor's `repositories`; needed when there are several. */
	readonly repository?: string;
	/** Ship: first take every open issue out of the release, each its own write. Not with `move_open_to`. */
	readonly leave_out?: boolean;
	/** Ship: first move every open issue to this planned release (ID, UID or version), each its own write. */
	readonly move_open_to?: string;
	/** Roll back: why, one line. Required with `status: rolled_back`. */
	readonly reason?: string;
	/**
	 * Replace the body with the notes regenerated from the frozen `shipped` list (ADR 0031): only on a released or
	 * rolled-back release (else `release.wrong_status`), and not with `body` or `status`. Show `releaseNotes`' diff
	 * first, and pass its revision as `expected_revision`, which it needs (ADR 0035), as a new `body` does.
	 */
	readonly regenerate_notes?: boolean;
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

export interface ReleaseNotesInput {
	readonly scope: Scope;
	/** The release's ID (`release-4`, any case), UID or version as written. */
	readonly ref: string;
}

/**
 * A release's notes (ADR 0031): its body as written, and what `regenerate_notes` would write in its place, from the
 * issues it froze as shipped, grouped under Added, Fixed and Changed by their type as it is now.
 */
export interface ReleaseNotes {
	readonly project: ProjectRef;
	readonly release: ReleaseDetail;
	/** The body as written, people's text once the ship wrote it; empty when there is none. */
	readonly notes: string;
	/** The regenerated notes; null for a planned release, or one that shipped no issue: there is nothing to regenerate. */
	readonly generated: string | null;
	/** Line by line from `notes` to `generated`; empty when `generated` is null. */
	readonly diff: readonly PlanDiffLine[];
}

/** The first line of every changelog ShipFR writes (ADR 0031); `--output` replaces only a file that starts with it. */
export const CHANGELOG_MARKER = "<!-- shipfr release changelog -->";

/** Whether a file's text is a changelog ShipFR wrote: its first line, past a byte order mark, is the marker. */
export function isGeneratedChangelog(text: string): boolean {
	const first = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
	return first.trimEnd() === CHANGELOG_MARKER;
}

export interface ReleaseChangelogInput {
	readonly scope: Scope;
}

/** One release a changelog lists. */
export interface ChangelogEntry {
	readonly uid: string | null;
	readonly id: string | null;
	readonly version: string | null;
	readonly status: ReleaseStatus | null;
	readonly released_at: string | null;
}

/**
 * The project's changelog (ADR 0031), derived on every read: ShipFR's marker line, `# Changelog`, then each released
 * or rolled-back release newest first, `## <version> (<date>)`, ` (rolled back)` after a rolled-back one, and its
 * notes. Planned releases are left out.
 */
export interface ReleaseChangelog {
	readonly project: ProjectRef;
	/** The changelog as Markdown; its first line is `<!-- shipfr release changelog -->`. */
	readonly markdown: string;
	/** The releases it lists, in its order. */
	readonly releases: readonly ChangelogEntry[];
}
