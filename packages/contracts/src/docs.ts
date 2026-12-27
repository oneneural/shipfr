import type { Scope } from "./api.ts";
import type { Diagnostic, LinkProblemReason } from "./diagnostic.ts";
import type { IssueStatus, ProjectRef } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

/**
 * The largest document ShipFR reads by default, in bytes (SHIP-13.2): `limits.document_bytes` sets it for every project
 * file (ADR 0033). A larger Markdown file is not a document; `doc list` reports it as skipped and `doc show` refuses it
 * (`too_large`).
 */
export const MAX_DOCUMENT_BYTES = 1024 * 1024;

/**
 * One mount of the descriptor's `documentation` list (ADR 0010): a folder, the project root (`.`) or one Markdown
 * file inside the project root. ShipFR creates and updates documents in it unless it says `editable: false` (ADR 0017).
 */
export interface DocMount {
	/** 2 to 32 characters: a lowercase letter, then lowercase letters, digits and hyphens. Unique in the project. */
	readonly key: string;
	/** Relative to the project root, `/`-separated, NFC; `.` for the root itself. */
	readonly path: string;
	/** Exclusion patterns relative to the mount; empty when none. */
	readonly exclude: readonly string[];
	/** A document path relative to the mount, opened first by the web app; null when none. */
	readonly landing: string | null;
	/**
	 * Whether ShipFR may create and update documents in it (ADR 0017): `editable: false` opts out, and a value other
	 * than `true` or `false` makes it read-only with a warning. Absent means true.
	 */
	readonly editable?: boolean;
}

/**
 * A record ID (ADR 0017): a series (a lowercase letter, then lowercase letters and digits), `-`, and a positive integer
 * without leading zeros: `decision-42`, `doc-1`, `rfc-3`.
 */
export const RECORD_ID_PATTERN = /^([a-z][a-z0-9]*)-([1-9][0-9]*)$/;

/** The statuses a `decision` record may have (ADR 0017); a record of any other series takes any single line. */
export const DECISION_STATUSES = ["proposed", "accepted", "rejected", "superseded"] as const;

/**
 * What a mount holds on disk now:
 * - `ok`: a folder or Markdown file inside the project root;
 * - `missing`: its path doesn't exist, or is a file that isn't Markdown (`documentation.missing`);
 * - `outside_root`: its real path leaves the project root (`documentation.outside_root`). It lists nothing.
 */
export type MountState = "ok" | "missing" | "outside_root";

export interface MountView extends DocMount {
	readonly state: MountState;
	/** The documents listed under this mount. */
	readonly document_count: number;
}

/**
 * Why a path is not a document (`not_found.document`, ADR 0010): its form is refused, it leaves the project root
 * or its mount, an exclusion matches it, it is not Markdown text, there is no such file, or it is too large. A record
 * ID (ADR 0017) that no document has is `no_record`, and one that more than one has is `duplicate`.
 */
export type DocumentRefusal =
	| "path_form"
	| "outside_root"
	| "outside_mount"
	| "excluded"
	| "not_markdown"
	| "missing"
	| "too_large"
	| "no_record"
	| "duplicate";

/** Where a document's title comes from: its frontmatter `title`, its first H1, or its file name. */
export type TitleSource = "frontmatter" | "heading" | "file_name";

export interface DocumentSummary {
	/** The document path: relative to the project root, `/`-separated, NFC, in its listed spelling. Its identity. */
	readonly path: string;
	/** The key of the mount it is listed under. */
	readonly mount: string;
	readonly title: string;
	readonly title_from: TitleSource;
	/** `sha256:` and the hex digest of its exact bytes. */
	readonly revision: string;
	/** In bytes. */
	readonly size: number;
	/** ISO 8601 in UTC. */
	readonly modified_at: string;
	/** Its record ID (`decision-42`, ADR 0017) when its frontmatter has a valid `id`; null otherwise. */
	readonly id: string | null;
	/**
	 * Its frontmatter `status` (ADR 0027): one of the four decision statuses for a decision record, any single line for
	 * any other document; null without one, or with one of the wrong form.
	 */
	readonly status: string | null;
	/** What kind of document it is (ADR 0027), null when unset or of the wrong form, as each lifecycle key: a slug, such as `spec`, `adr`, `guide`, `research`, `runbook` or `note`. */
	readonly type: string | null;
	/** Who looks after it: a person or an agent, one line. */
	readonly owner: string | null;
	/** When it was last reviewed: a date or an RFC 3339 timestamp. */
	readonly reviewed_at: string | null;
	/**
	 * Whether its body is the one reviewed: `current` while the body's SHA-256 is its `reviewed_revision`, `changed`
	 * after the body changed ("changed since review", a hint, never an error); null when it records no review.
	 */
	readonly review_state: ReviewState | null;
	/** The document that replaces it: a record ID (`decision-40`) or a document path from the project root. */
	readonly superseded_by: string | null;
	/**
	 * When it was archived (ADR 0027): a date or an RFC 3339 timestamp. An archived document stays where it is, readable
	 * and writable; `doc list` leaves it out unless asked, and search ranks it after active hits.
	 */
	readonly archived_at: string | null;
}

/** Whether a document's body is still the one its review recorded (ADR 0027). */
export type ReviewState = "current" | "changed";

/** The document types the help and the web app suggest (ADR 0027); any slug is accepted. */
export const SUGGESTED_DOCUMENT_TYPES = [
	"spec",
	"adr",
	"guide",
	"research",
	"runbook",
	"note",
] as const;

/** The statuses suggested for a document outside the decision series (ADR 0027); any single line is accepted. */
export const SUGGESTED_DOCUMENT_STATUSES = [
	"draft",
	"proposed",
	"accepted",
	"deprecated",
	"superseded",
] as const;

export interface DocumentDetail extends DocumentSummary {
	/** The frontmatter as data; null when the file has none, or has one that can't be read. */
	readonly frontmatter: Readonly<Record<string, unknown>> | null;
	/** The text after the frontmatter, or the whole text when there is no readable frontmatter. */
	readonly body: string;
	/**
	 * The frontmatter as it is in the file, from the opening `---` to the end of the closing line, without a byte order
	 * mark; null when the file has none, or one that can't be read. `frontmatter_source` and `body` together are the
	 * document's source, its whole text (SHIP-305.5).
	 */
	readonly frontmatter_source: string | null;
	/** Problems with the document itself, such as `document.malformed_frontmatter`. */
	readonly diagnostics: readonly Diagnostic[];
}

/** A Markdown-named file in a mount that is not a document, and why; excluded files are not reported. */
export interface SkippedFile {
	readonly path: string;
	readonly mount: string;
	readonly reason: Extract<DocumentRefusal, "outside_mount" | "not_markdown" | "too_large">;
	/** For `too_large`: the limit it is over, `document_bytes`, and its value (ADR 0033). */
	readonly limit?: "document_bytes";
	readonly max?: number;
}

export interface DocList {
	readonly project: ProjectRef;
	/** The descriptor's valid mounts, in file order, with what each holds now. */
	readonly mounts: readonly MountView[];
	/** Sorted by path: this page's documents (every one when no limit was asked). */
	readonly documents: readonly DocumentSummary[];
	/** Every document the list holds (the mount filter applied), before paging. */
	readonly total: number;
	/** How many archived documents the filters matched but the list left out (ADR 0027); `archived` lists them. 0 when asked. */
	readonly archived_left_out: number;
	/** The cursor for the next page, or null on the last. */
	readonly next_cursor: string | null;
	readonly skipped: readonly SkippedFile[];
}

/**
 * An issue that links a document, through its `documents` list (ADR 0010) or a link in its body (ADR 0027): the reverse
 * side of a link, derived, never stored.
 */
export interface LinkedIssue {
	readonly uid: string | null;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	/** Relative to the project root. */
	readonly file: string;
}

/**
 * A document whose body links another with a relative Markdown link (ADR 0027): the reverse side of the link, derived
 * from the files, never stored.
 */
export interface DocumentBacklink {
	/** The linking document's path, relative to the project root, as `doc list` lists it. */
	readonly path: string;
	/** The key of the mount it is listed under. */
	readonly mount: string;
	readonly title: string;
}

export interface DocShow {
	readonly project: ProjectRef;
	readonly document: DocumentDetail;
	/** The project's other documents that link to it, by path (ADR 0027). */
	readonly linked_documents: readonly DocumentBacklink[];
	/**
	 * The project's issues that link to it, through their `documents` list or a link in their body (ADR 0027), by
	 * readable number.
	 */
	readonly linked_issues: readonly LinkedIssue[];
}

/** What `doc mount` or `doc unmount` did to the descriptor. */
export interface DocMountResult {
	readonly project: ProjectRef;
	readonly change: "mounted" | "unmounted";
	readonly mount: DocMount;
	/** The descriptor's revision before and after. */
	readonly previous_revision: string;
	readonly revision: string;
}

export interface ListDocsInput {
	readonly scope: Scope;
	/** Only this mount's documents. */
	readonly mount?: string;
	/** Only records of this series: documents whose record ID is `<series>-<n>` (ADR 0017). */
	readonly series?: string;
	/** Only records with this frontmatter `status`. */
	readonly status?: string;
	/** Also list archived documents (ADR 0027), which are left out unless asked. */
	readonly archived?: boolean;
	/** How many documents to return, 1 to `LIST_PAGE_MAX`; every document from the cursor on when left out. */
	readonly limit?: number;
	/** `next_cursor` from the previous page of the same list (same project and mount); the start when left out. */
	readonly cursor?: string;
}

export interface ShowDocInput {
	readonly scope: Scope;
	/**
	 * A document path, relative to the project root, or a record ID (`decision-42`, ADR 0017): a string of a record
	 * ID's form is looked up as one first.
	 */
	readonly path: string;
}

/**
 * Creates a document inside a writable mount (ADR 0017), never over an existing file. With `series`, `path` is the
 * folder and ShipFR numbers the record: `<path>/<series>-<n>-<slug>.md`, with frontmatter `id`, `title`, `date` and
 * `status`; without it, `path` is the new document's path and `body` its whole text.
 */
export interface CreateDocInput extends SecretAllowance {
	readonly scope: Scope;
	/** The new document's path, or the folder of a new record, relative to the project root. */
	readonly path: string;
	/** Number a new record of this series (`decision`, `doc`). */
	readonly series?: string;
	/** A new record's title; required with `series`, and only with it. */
	readonly title?: string;
	/** A new record's status; `proposed` for a decision when left out. Only with `series`. */
	readonly status?: string;
	/** The text: a new record's body after its frontmatter, else the whole file. Empty when left out. */
	readonly body?: string;
	/** As for `issue create`: a repeat with the same key and input creates once and answers the first result. */
	readonly idempotency_key?: string;
	/** Who creates it, for the activity log (ADR 0024); not part of the request a key compares. */
	readonly actor?: string;
}

/**
 * Updates a document (ADR 0017): replaces its body, keeping its frontmatter byte for byte, and sets or clears record
 * keys, each one value splice; or replaces its whole text with `source` (SHIP-305.5). Only if it still has the
 * revision the caller read.
 */
export interface UpdateDocInput extends SecretAllowance {
	readonly scope: Scope;
	/** The document's path relative to the project root, or its record ID. */
	readonly path: string;
	/** The revision the caller read (`sha256:` and at least 12 hex digits). */
	readonly expected_revision: string;
	/** The new body: the text after the frontmatter, or the whole text of a document without one. */
	readonly body?: string;
	/**
	 * The document's whole new text, frontmatter included, without a byte order mark (SHIP-305.5): written as given,
	 * keeping the file's byte order mark, and the line endings of the lines it leaves alone, new lines taking the
	 * file's newline, or this text's own in a file that has none. Only alone: not with `body` or a key.
	 */
	readonly source?: string;
	/** A single line; null clears the key. */
	readonly title?: string | null;
	/** Four values for a decision record; any single line for another document (ADR 0027). */
	readonly status?: string | null;
	/** A date (`2026-12-03`) or an RFC 3339 timestamp. */
	readonly date?: string | null;
	/** A record ID, or a document path from the project root (ADR 0027). */
	readonly superseded_by?: string | null;
	/** A slug (ADR 0027), such as `runbook`. */
	readonly type?: string | null;
	/** One line: a person or an agent. */
	readonly owner?: string | null;
	/**
	 * `true` records a review (ADR 0027): `reviewed_at` today (UTC) and `reviewed_revision` the body's SHA-256, in the same
	 * write; `false` clears both.
	 */
	readonly review?: boolean;
	/**
	 * `true` archives it (ADR 0027): `archived_at` today (UTC), the file staying where it is; `false` clears it.
	 */
	readonly archived?: boolean;
	readonly idempotency_key?: string;
	/** Who saves it, for the activity log (ADR 0024); a browser's is the local user. Not part of the request a key compares. */
	readonly actor?: string;
}

/** What `doc create` or `doc update` did. */
export interface DocWriteResult {
	readonly project: ProjectRef;
	/** `unchanged`: an update whose values and body the document already had; nothing was written. */
	readonly change: "created" | "updated" | "unchanged";
	readonly document: DocumentDetail;
	/** The document's revision before an update; null for a create. */
	readonly previous_revision: string | null;
}

/**
 * Appends text at the end of a named heading's section of a document (ADR 0027), as one source-preserving,
 * revision-checked write: every other byte stays.
 */
export interface AppendDocInput extends SecretAllowance {
	readonly scope: Scope;
	/** The document's path relative to the project root, or its record ID. */
	readonly path: string;
	/** The revision the caller read (`sha256:` and at least 12 hex digits). */
	readonly expected_revision: string;
	/**
	 * The heading's text, matched trimmed, closing `#`s dropped, inline markup as plain text, ignoring case; `## Install`
	 * also fixes the level.
	 */
	readonly heading: string;
	/**
	 * The heading's line in the file (from 1, frontmatter counted), to pick one of several that match; the expected
	 * revision pins the lines.
	 */
	readonly heading_line?: number;
	/** The Markdown to append: no heading at the section's level or higher, no fence left open, no NUL. */
	readonly text: string;
	readonly idempotency_key?: string;
	/** Who appends it, for the activity log (ADR 0024); a browser's is the local user. Not part of the request a key compares. */
	readonly actor?: string;
}

/**
 * Renames a document (ADR 0027) with a plan of every file it touches: the document moved, and the links to it
 * rewritten. Without `plan` and `dry_run` it plans and applies in one call; with `dry_run` it only plans; with `plan` it
 * applies only if planning again gives that digest.
 */
export interface RenameDocInput extends SecretAllowance {
	readonly scope: Scope;
	/** The document's path relative to the project root, or its record ID. */
	readonly from: string;
	/** Its new path relative to the project root: a Markdown name in a writable mount, where no file is. */
	readonly to: string;
	/** The digest of the plan the caller saw (`DocRenamePlan.digest`): any file changed since refuses the rename. */
	readonly plan?: string;
	/** Plan only: nothing is written. */
	readonly dry_run?: boolean;
	/** Apply even though links in read-only files will break (`will_break`). */
	readonly allow_broken?: boolean;
	/** Who renames it, for the activity log (ADR 0024); a browser's is the local user. */
	readonly actor?: string;
}

/** One line a rename changes in a file: its number in the file (from 1) and its text before and after. */
export interface RenameLineChange {
	readonly line: number;
	readonly before: string;
	readonly after: string;
}

/** A file a rename touches: the document it moves, or a document or issue whose links it rewrites. */
export interface RenamePlanFile {
	/** Relative to the project root: the document's path, or the issue file (`.shipfr/issues/<name>`). */
	readonly path: string;
	readonly kind: "document" | "issue";
	/** `move`: the renamed document, written at `to` with its own links rewritten; `edit`: a file whose links change. */
	readonly action: "move" | "edit";
	/** An issue's readable ID; null for a document. */
	readonly id: string | null;
	/** Its revision now, which it must still have when the rename is applied. */
	readonly revision: string;
	/** Its revision after the rename: known ahead for a document, null for an issue (its file is edited in place). */
	readonly new_revision: string | null;
	/** Its changed lines; a moved document without link changes has none. */
	readonly changes: readonly RenameLineChange[];
}

/** A link a rename can't update: in a read-only mount, or written so ShipFR can't rewrite it in place. */
export interface RenameBrokenLink {
	readonly path: string;
	/** Its line in the file, from 1. */
	readonly line: number;
	readonly why: string;
}

/** What a rename will do (ADR 0027): every file, its revision and each changed line, and a digest of all of it. */
export interface DocRenamePlan {
	/** The document's path now, and its new path. */
	readonly from: string;
	readonly to: string;
	/** `sha256:` of the plan: from, to, each file's path, revision and changed lines, and the links that will break. */
	readonly digest: string;
	/** The moved document first, then the files whose links change, by path. */
	readonly files: readonly RenamePlanFile[];
	/** Links the rename leaves pointing at the old path; applying needs `allow_broken` when there are any. */
	readonly will_break: readonly RenameBrokenLink[];
}

/** What `doc rename` did: `planned` (a dry run) or `renamed`, with the plan, and the document read back at `to`. */
export interface DocRenameResult {
	readonly project: ProjectRef;
	readonly change: "planned" | "renamed";
	readonly plan: DocRenamePlan;
	/** The document at its new path; null for a dry run. */
	readonly document: DocumentDetail | null;
}

/** A heading of a document, as an append names it: in `not_found.heading` and an `ambiguous_heading` refusal. */
export interface DocumentHeading {
	/** Its line in the file, from 1, frontmatter counted. */
	readonly line: number;
	readonly level: number;
	/** Its text as plain text. */
	readonly text: string;
	/** The text of the headings it is under, outermost first: `["Setup", "Linux"]`. */
	readonly parents: readonly string[];
}

/**
 * What `doc append` did: the write, the heading it appended under, and where the text went. Both are null only in the
 * receipt of an append that was interrupted after its file was written and finished by the next write: the journal
 * keeps the file, not where in it the text went.
 */
export interface DocAppendResult extends DocWriteResult {
	readonly heading: DocumentHeading | null;
	/** The first line of the appended text in the file, from 1. */
	readonly line: number | null;
}

/** Adds a mount to the descriptor's `documentation` list, as one source-preserving, revision-checked write. */
export interface MountDocsInput {
	readonly scope: Scope;
	/** A folder, `.` or one Markdown file, relative to the project root. */
	readonly path: string;
	/** The mount's key; derived from the path's last segment when left out (`docs`, `readme`, `root` for `.`). */
	readonly key?: string;
	readonly exclude?: readonly string[];
	/** A document of the new mount, relative to it. */
	readonly landing?: string;
	/** The descriptor's revision the caller read (`sha256:` and at least 12 hex digits). */
	readonly expected_revision?: string;
	/** As for `issue edit`: a repeat with the same key and input applies once and answers the first result. */
	readonly idempotency_key?: string;
	/**
	 * Who mounts it, named in its change event and the activity log (ADR 0024). Never written to a file, and not
	 * part of the idempotency comparison.
	 */
	readonly actor?: string;
}

/** Removes a mount, by key, from the descriptor's `documentation` list. */
export interface UnmountDocsInput {
	readonly scope: Scope;
	readonly key: string;
	readonly expected_revision?: string;
	readonly idempotency_key?: string;
	/** Who unmounts it, named in its change event and the activity log, never written to a file (ADR 0024). */
	readonly actor?: string;
}

/** A body's link to a document, as `listDocLinks` checks it (ADR 0027). */
export interface DocLink {
	/** The linking file, relative to the project root: a document's path, or `.shipfr/issues/<name>` for an issue. */
	readonly file: string;
	/** What the file is. */
	readonly source: "document" | "issue";
	/** The issue's readable ID, for an issue; null otherwise. */
	readonly issue: string | null;
	/** The first line, in the file, that links this target; null when the index row has none. */
	readonly line: number | null;
	readonly form: "relative" | "wiki";
	/** A relative link's path from the project root, or a wiki link's target as written. */
	readonly target: string;
	/** `resolved` (one document), `unresolved` (none) or `ambiguous` (more than one). */
	readonly state: "resolved" | "unresolved" | "ambiguous";
	/** The document it names, when resolved; null otherwise. */
	readonly path: string | null;
	/** Why it is unresolved; null otherwise. */
	readonly reason: LinkProblemReason | null;
	/** The listed path, for `case_mismatch`; null otherwise. */
	readonly listed_path: string | null;
	/** Every document it may name, for an ambiguous link; empty otherwise. */
	readonly candidates: readonly string[];
}

/** The links of a project's documents and issue bodies, checked against its documents now (ADR 0027). */
export interface DocLinks {
	readonly project: ProjectRef;
	/**
	 * Every link checked, or with `problems` only the unresolved and ambiguous ones; by file, then line. This page's,
	 * when a limit was asked (every one from the cursor on otherwise).
	 */
	readonly links: readonly DocLink[];
	/** Every link the list holds (`problems` applied), before paging. */
	readonly total: number;
	/** The cursor for the next page, or null on the last. */
	readonly next_cursor: string | null;
	/** How many files and links were checked, and how many links are unresolved or ambiguous. */
	readonly checked: {
		readonly documents: number;
		readonly issues: number;
		readonly links: number;
		readonly unresolved: number;
		readonly ambiguous: number;
	};
}

/**
 * Every relative and wiki link to a document in the project's document bodies and issue bodies, each target once per
 * file (ADR 0027). Reads only: never stale, never writes.
 */
export interface ListDocLinksInput {
	readonly scope: Scope;
	/** Only the links that are unresolved or ambiguous. */
	readonly problems?: boolean;
	/** How many links to return, 1 to `LIST_PAGE_MAX`; every link from the cursor on when left out. */
	readonly limit?: number;
	/** `next_cursor` from the previous page of the same list (same project and `problems`); the start when left out. */
	readonly cursor?: string;
}
