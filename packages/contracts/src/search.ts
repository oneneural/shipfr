import type { Scope } from "./api.ts";
import type { IssueStatus, ProjectRef } from "./issue.ts";
import type { WorkflowCategory } from "./workflow.ts";

/** How many hits a search returns when it isn't told, and the most it returns at once. */
export const SEARCH_LIMIT_DEFAULT = 20;
export const SEARCH_LIMIT_MAX = 100;

/** The most characters a query may have. */
export const SEARCH_QUERY_MAX = 500;

/** About how many characters a hit's snippet shows, before its ellipses. */
export const SEARCH_SNIPPET_CHARS = 160;

/**
 * Searches issues and documents (SHIP-31, SHIP-32). Words are all required, `"..."` makes a phrase, and the last word
 * also matches as the start of a longer word; there are no operators.
 */
export interface SearchInput {
	/**
	 * Where to search: the project `scope.project` names, or the one `scope.cwd` is in, and the whole workspace when
	 * the folder is in no project.
	 */
	readonly scope: Scope;
	/** At least one character, at most `SEARCH_QUERY_MAX`. */
	readonly query: string;
	/** Search every registered project, wherever the command runs. Not with `scope.project`. */
	readonly all?: boolean;
	/** A workspace search also searches archived projects (ADR 0013); they are left out unless asked. */
	readonly archived?: boolean;
	/** 1 to `SEARCH_LIMIT_MAX`; `SEARCH_LIMIT_DEFAULT` when left out. */
	readonly limit?: number;
	/** How many hits to skip, for the next page. */
	readonly offset?: number;
}

/**
 * Why a hit is where it is: the query is its readable ID or UID (`id`), its document path (`path`), or its text
 * matched (`text`). `id` and `path` hits come first; then text hits whose every word is in the ID, path or title, then
 * those whose every word is in the headings or labels, then the rest, more linked items first in each (SHIP-311.1).
 */
export type SearchMatch = "id" | "path" | "text";

interface HitBase {
	readonly project: ProjectRef;
	readonly match: SearchMatch;
	/** Null for an issue file whose title can't be read. */
	readonly title: string | null;
	/**
	 * Plain text, no Markdown syntax, on one line, at most about `SEARCH_SNIPPET_CHARS` characters with `…` where it was
	 * cut: the words around the best match, inside its section; the title when only the title matched; the start of
	 * the body for an `id` or `path` hit.
	 */
	readonly snippet: string;
	/** The matched words in `snippet`: `[start, end)` in UTF-16 code units, in order. */
	readonly highlights: readonly (readonly [number, number])[];
	/**
	 * The nearest heading above the match in the body (or the matched heading itself); null when the match is above
	 * every heading, is under the heading that is the title, or is not in the body.
	 */
	readonly heading: string | null;
	/** Whether its project is archived (ADR 0013): still found, and marked so. */
	readonly archived: boolean;
}

export interface IssueHit extends HitBase {
	readonly kind: "issue";
	readonly id: string | null;
	readonly uid: string | null;
	readonly status: IssueStatus | null;
	/**
	 * The label and category of its status in its project's workflow (`Backlog`, `backlog`); null when the status is
	 * none, isn't one of the workflow's states, or the workflow can't be read.
	 */
	readonly status_label: string | null;
	readonly status_category: WorkflowCategory | null;
	/** Relative to the project root, as in `IssueSummary`. */
	readonly file: string;
}

export interface DocumentHit extends HitBase {
	readonly kind: "document";
	/** The document path, relative to the project root. */
	readonly path: string;
	/** The key of the mount it is listed under. */
	readonly mount: string;
}

/** A comment whose text matched (ADR 0021); `title` is its issue's. */
export interface CommentHit extends HitBase {
	readonly kind: "comment";
	/** The comment's ID (`SHIP-9-c2`), from its file name when the frontmatter has no valid one. */
	readonly id: string;
	readonly uid: string | null;
	/** The issue it is on; `id` is null when no issue of the project has its `issue_uid` now. */
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly actor: string | null;
	readonly created_at: string | null;
	/** Relative to the project root. */
	readonly file: string;
}

export type SearchHit = IssueHit | DocumentHit | CommentHit;

/**
 * Where the answer came from: `index.sqlite` (`file`), or an index built in memory for this process because the file
 * can't be used now (`memory`, with the warning `index.bypassed`).
 */
export type IndexMode = "file" | "memory";

export interface SearchResult {
	readonly query: string;
	readonly scope: "project" | "workspace";
	/** The projects searched. */
	readonly projects: readonly ProjectRef[];
	readonly hits: readonly SearchHit[];
	/** Every hit, before `offset` and `limit`. */
	readonly total: number;
	readonly offset: number;
	readonly index: IndexMode;
	/**
	 * Registered projects a workspace search couldn't search because their folder can't be read (ADR 0013), listed
	 * rather than left out; none for a project search.
	 */
	readonly unavailable: readonly UnavailableProject[];
	/** How many archived projects a workspace search left out (`archived` searches them); 0 for a project search. */
	readonly archived_left_out: number;
}

/** A registered project whose folder can't be read as that project: its UID and registered path. */
export interface UnavailableProject {
	readonly uid: string;
	readonly path: string;
}

/**
 * What `index.sqlite` is now:
 * - `ok`: ShipFR's index of this version;
 * - `missing`: none yet, made by the next search;
 * - `older`: an earlier version's, rebuilt by the next search;
 * - `newer`: a later ShipFR's, left alone: searches use an index in memory;
 * - `damaged`: not a database or not sound, replaced by the next search;
 * - `foreign`: another program's SQLite database, never touched: searches use an index in memory, and
 *   `index rebuild` refuses until it is moved away;
 * - `not_a_file`: a link, a folder or another kind of entry, never touched;
 * - `unreadable`: this user can't open it.
 */
export type IndexFileState =
	| "ok"
	| "missing"
	| "older"
	| "newer"
	| "damaged"
	| "foreign"
	| "not_a_file"
	| "unreadable";

export interface IndexFileView {
	/** The absolute path of `index.sqlite`. */
	readonly path: string;
	readonly state: IndexFileState;
	/** Its `user_version` when it can be read; null otherwise. */
	readonly schema_version: number | null;
	/** In bytes; null when there is no file. */
	readonly size: number | null;
}

/**
 * How current a project's part of the index is:
 * - `fresh`: every file is indexed as it is now;
 * - `stale`: some files changed, appeared or went since (the next search reads them);
 * - `empty`: never indexed (or the file can't be read);
 * - `unavailable`: the project's folder can't be read, so nothing is searched there.
 */
export type IndexProjectState = "fresh" | "stale" | "empty" | "unavailable";

export interface IndexProjectView {
	readonly project: ProjectRef;
	readonly state: IndexProjectState;
	readonly issues: number;
	readonly documents: number;
	/** Files that differ from the index now: changed, new or gone. */
	readonly out_of_date: number;
	/** When a search or rebuild last brought it up to date, ISO 8601 in UTC; null if never. */
	readonly indexed_at: string | null;
}

export interface IndexStatus {
	readonly file: IndexFileView;
	/** Whether this Node's SQLite has FTS5, which search needs. */
	readonly fts5: boolean;
	readonly projects: readonly IndexProjectView[];
}

export interface IndexStatusInput {
	/** Only `scope.project` counts: that project; every registered project when it is left out. */
	readonly scope: Scope;
}

export interface RebuildIndexInput {
	/** Only `scope.project` counts: that project's part; the whole index when it is left out. */
	readonly scope: Scope;
}

export interface IndexRebuild {
	readonly file: IndexFileView;
	readonly index: IndexMode;
	readonly projects: readonly {
		readonly project: ProjectRef;
		readonly issues: number;
		readonly documents: number;
	}[];
	/** How long it took, in milliseconds. */
	readonly took_ms: number;
}
