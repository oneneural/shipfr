import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssueStatus, ProjectRef } from "./issue.ts";

/**
 * The largest document ShipFR reads, in bytes (SHIP-13.2): the limit it already keeps for project files. A larger
 * Markdown file is not a document; `doc list` reports it as skipped and `doc show` refuses it (`too_large`).
 */
export const MAX_DOCUMENT_BYTES = 1024 * 1024;

/**
 * One mount of the descriptor's `documentation` list (ADR 0010): a folder, the project root (`.`) or one Markdown
 * file inside the project root, read-only in M1.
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
}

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
 * or its mount, an exclusion matches it, it is not Markdown text, there is no such file, or it is too large.
 */
export type DocumentRefusal =
	| "path_form"
	| "outside_root"
	| "outside_mount"
	| "excluded"
	| "not_markdown"
	| "missing"
	| "too_large";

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
}

export interface DocumentDetail extends DocumentSummary {
	/** The frontmatter as data; null when the file has none, or has one that can't be read. */
	readonly frontmatter: Readonly<Record<string, unknown>> | null;
	/** The text after the frontmatter, or the whole text when there is no readable frontmatter. */
	readonly body: string;
	/** Problems with the document itself, such as `document.malformed_frontmatter`. */
	readonly diagnostics: readonly Diagnostic[];
}

/** A Markdown-named file in a mount that is not a document, and why; excluded files are not reported. */
export interface SkippedFile {
	readonly path: string;
	readonly mount: string;
	readonly reason: Extract<DocumentRefusal, "outside_mount" | "not_markdown" | "too_large">;
}

export interface DocList {
	readonly project: ProjectRef;
	/** The descriptor's valid mounts, in file order, with what each holds now. */
	readonly mounts: readonly MountView[];
	/** Sorted by path: this page's documents (every one when no limit was asked). */
	readonly documents: readonly DocumentSummary[];
	/** Every document the list holds (the mount filter applied), before paging. */
	readonly total: number;
	/** The cursor for the next page, or null on the last. */
	readonly next_cursor: string | null;
	readonly skipped: readonly SkippedFile[];
}

/** An issue whose `documents` list names a document (ADR 0010): the reverse side of a link, derived, never stored. */
export interface LinkedIssue {
	readonly uid: string | null;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	/** Relative to the project root. */
	readonly file: string;
}

export interface DocShow {
	readonly project: ProjectRef;
	readonly document: DocumentDetail;
	/** The project's issues that link to it, by readable number. */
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
	/** How many documents to return, 1 to `LIST_PAGE_MAX`; every document from the cursor on when left out. */
	readonly limit?: number;
	/** `next_cursor` from the previous page of the same list (same project and mount); the start when left out. */
	readonly cursor?: string;
}

export interface ShowDocInput {
	readonly scope: Scope;
	/** A document path, relative to the project root. */
	readonly path: string;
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
}

/** Removes a mount, by key, from the descriptor's `documentation` list. */
export interface UnmountDocsInput {
	readonly scope: Scope;
	readonly key: string;
	readonly expected_revision?: string;
	readonly idempotency_key?: string;
}
