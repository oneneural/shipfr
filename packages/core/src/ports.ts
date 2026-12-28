import type {
	ActivityEntry,
	ActivityKind,
	AgentProfile,
	BacklogSkippedEntry,
	BackupRow,
	Change,
	ChangeOrigin,
	ControlKind,
	ControlOutcome,
	Diagnostic,
	DiagnosticsDataFolder,
	DiagnosticsSettings,
	DiagnosticsShipfr,
	EditableField,
	ExecutionOutcome,
	ExecutionRunner,
	ExportSkipReason,
	HealthRanIn,
	HomeGit,
	IndexFileView,
	IndexMode,
	LimitExceededDetails,
	LimitName,
	Limits,
	McpClientName,
	Outcome,
	ParsedSource,
	RecordedDecision,
	Retention,
	RetentionName,
	RetentionSet,
	ServiceStatus,
	ShipfrError,
	SiteRenderer,
	TrustRecord,
} from "@shipfr/contracts";
import type { BodyLineEdit, NestedMapping, NewExecutionEntry } from "@shipfr/markdown";
import type { SecretPolicy } from "./secret-writes.ts";
import type { FixShell } from "./shell-words.ts";

/**
 * The interfaces core needs from the outside world. Adapters implement them (the store for files, the app for the
 * clock and IDs); tests use in-memory versions. A port signals an expected failure by throwing `PortFailure`.
 */

/**
 * A symbolic link on the way to a project's file or folder whose text leads out of the project (SHIP-709): the link,
 * relative to the project root with `/`, and its text as written. Nothing is read through it.
 */
export interface LinkOut {
	readonly path: string;
	readonly target: string;
}

/** What a project file holds: nothing, bytes that can't be read (with the reason), or the parse result. */
export type SourceRead =
	| { readonly kind: "missing" }
	| {
			readonly kind: "unreadable";
			readonly message: string;
			/** When it is larger than `limits.document_bytes` (ADR 0033): the limit, its value and the file's size. */
			readonly limit?: LimitExceededDetails;
			/** When it is reached through a link out of the project: that link. */
			readonly link?: LinkOut;
	  }
	| {
			readonly kind: "read";
			readonly source: ParsedSource;
			/** The file's modification time when it was read, ISO 8601 in UTC; null when the adapter can't tell. */
			readonly modifiedAt: string | null;
			/** The bytes read, when the adapter gives them: what a pure edit (`editSource`) works from, as a plan does. */
			readonly bytes?: Uint8Array;
	  };

/** Why a record folder can't be listed; `link` when it is reached through a link out of the project. */
export interface FolderUnreadable {
	readonly kind: "unreadable";
	readonly message: string;
	readonly link?: LinkOut;
}

/** The entries of `.shipfr/issues/` that v1 reads, or why the folder can't be listed. A missing folder is empty. */
export type IssueFolderRead =
	| { readonly kind: "read"; readonly names: readonly string[] }
	| FolderUnreadable;

/** The unparsed texts of a project's execution files (ADR 0030), or why its folder can't be listed. */
export type ExecutionTextsRead =
	| {
			readonly kind: "read";
			readonly files: readonly { readonly name: string; readonly text: string | null }[];
	  }
	| FolderUnreadable;

/** What a mount's path holds on disk now (ADR 0010): a folder or a file inside the project root, or neither. */
export type MountRead =
	| { readonly kind: "folder" }
	| { readonly kind: "file" }
	| { readonly kind: "missing" }
	| { readonly kind: "outside_root" };

/** What a walk of a mount is told, so the rules stay in core and the walk only follows them. */
export interface MountFilter {
	/**
	 * True when a path relative to the mount, a file's or a folder's, is excluded: the walk neither lists nor enters
	 * it, nor follows a symbolic link whose target (relative to the mount's real path) it matches. Below a link it is
	 * also asked for each entry's real path, relative to the mount's.
	 */
	excluded(path: string): boolean;
	/** True for a file name the walk lists (a Markdown name). */
	wanted(name: string): boolean;
}

/**
 * How a hint of the project's folder watcher, and a reconcile's scope, name a comment file (ADR 0021, SHIP-300.5):
 * `comments/<name>`, which no issue file's name can be (they have no `/`); `comments/` alone names every comment file.
 */
export const COMMENTS_SCOPE = "comments/";

/** As `COMMENTS_SCOPE`, for a review file in `.shipfr/reviews/` (ADR 0026): `reviews/<name>`, or `reviews/` for all. */
export const REVIEWS_SCOPE = "reviews/";

/** As `COMMENTS_SCOPE`, for an evidence file in `.shipfr/evidence/` (ADR 0026): `evidence/<name>`, or `evidence/` for all. */
export const EVIDENCE_SCOPE = "evidence/";
/** As `COMMENTS_SCOPE`, for a Git link file in `.shipfr/git-links/` (ADR 0028): `git-links/<name>`, or `git-links/` for all. */
export const GIT_LINKS_SCOPE = "git-links/";
/** As `COMMENTS_SCOPE`, for a request or resolution file in `.shipfr/requests/` (ADR 0029): `requests/<name>`, or `requests/` for all. */
export const REQUESTS_SCOPE = "requests/";
/** As `COMMENTS_SCOPE`, for a control or acknowledgement file in `.shipfr/controls/` (ADR 0030): `controls/<name>`, or `controls/` for all. */
export const CONTROLS_SCOPE = "controls/";

/** A mount as the service's watching of its folders is given it: its path relative to the root, and its walk's filter. */
export interface WatchMount {
	readonly path: string;
	readonly filter: MountFilter;
}

/** A Markdown-named file found in a mount. */
export interface DocumentFile {
	/** Relative to the project root, `/`-separated, NFC: the listed spelling, built from the folder listings. */
	readonly path: string;
	/** Where the adapter reads it from; core passes it back as it is. */
	readonly location: string;
	readonly size: number;
	/** ISO 8601 in UTC. */
	readonly modifiedAt: string;
	/**
	 * What the file's stats say about its version, opaque to core: it differs after any write (the store uses inode,
	 * size, modification and change time). The search index compares it to know which files to read again.
	 */
	readonly stamp: string;
}

/** One file a walk found: a regular file inside the mount, or a symbolic link it didn't follow out of the mount. */
export type MountEntry =
	| { readonly kind: "file"; readonly file: DocumentFile }
	| { readonly kind: "outside_mount"; readonly path: string };

export type MountListing =
	| { readonly kind: "listed"; readonly entries: readonly MountEntry[] }
	| { readonly kind: "missing" }
	| { readonly kind: "outside_root" };

/**
 * Where a path inside a mount leads: a regular file (in its listed spelling), or why not. `near` is a listed path
 * that differs from the one asked only in case, on a volume that tells them apart.
 */
export type DocumentLocation =
	| { readonly kind: "found"; readonly file: DocumentFile }
	| {
			readonly kind: "refused";
			readonly reason: "outside_root" | "outside_mount" | "excluded" | "missing";
			readonly near?: string;
	  };

/** A document's bytes, read only after its real path was checked again; or why not. */
export type DocumentRead =
	| {
			readonly kind: "read";
			readonly bytes: Uint8Array;
			readonly size: number;
			readonly modifiedAt: string;
	  }
	| { readonly kind: "refused"; readonly reason: "outside_mount" | "missing" | "too_large" };

/** The entries `listIssueFiles` lists, each with its stamp (as `DocumentFile.stamp`), read without opening any. */
export type IssueStampsRead =
	| {
			readonly kind: "read";
			readonly files: readonly { readonly name: string; readonly stamp: string }[];
	  }
	| FolderUnreadable;

/**
 * The rules machine paths follow on this system (ADR 0036, call 7): the registry's project paths, checkouts, bindings,
 * the home and a command's folder. On Windows a path is native (`C:\work\atlas`, `\\server\share`) and two that
 * differ only in case or separator name the same place; on macOS and Linux a path is compared as it is. Project files
 * keep `/` on every system and never come through here.
 */
export interface MachinePaths {
	/** `ref` from `cwd` as an absolute path, worked out from the text alone: `.` and `..` resolved, no trailing separator. */
	resolve(cwd: string, ref: string): string;
	/** True when a path as text is absolute on this system: `C:\work`, `\\server` or `\work` only on Windows, `/work` on all. */
	absolute(path: string): boolean;
	/** True when two absolute paths name the same place. */
	same(a: string, b: string): boolean;
	/** True when `path` is `root` or inside it. */
	inside(root: string, path: string): boolean;
	/**
	 * The machine path of `parts` inside `folder`: each part a `/`-separated path such as `.shipfr/issues` or a file's
	 * name, joined with this system's separator (`C:\work\atlas\.shipfr\issues` on Windows), never with a literal `/`.
	 */
	join(folder: string, ...parts: readonly string[]): string;
}

/** Whether a folder is on the disk now: its real path, not there, or not told in time (or not allowed to look). */
export type FolderNow =
	| { readonly state: "there"; readonly path: string }
	| { readonly state: "gone" }
	| { readonly state: "unknown"; readonly why: string };

/** Reading project files. Read operations get only this, so they can't write (SHIP-45). */
export interface ContentReader {
	/**
	 * The limits the store reads and writes project files by (ADR 0033): the same source as `Ports.limits`. None: every
	 * limit at its default (tests).
	 */
	readonly limits?: LimitsSource;
	/**
	 * This system's rules for machine paths (ADR 0036, call 7), given from the platform `bin.ts` reads. None: paths are
	 * compared as text, `/` or `\` between folders (tests).
	 */
	readonly paths?: MachinePaths;
	/**
	 * Hears that core works on the text of `file`, in the project at `root`, from here on (SHIP-707): said before what
	 * grows with the text, so the service can name a file that keeps it busy. None: nobody asks.
	 */
	readonly workingOn?: ((root: string, file: string) => void) | undefined;
	/** The real path of the folder at `path` resolved against `base`, or null when there is no such folder. */
	resolveDirectory(base: string, path: string): Promise<string | null>;
	/**
	 * Whether a folder is at `path` against `base` now, for a read that only says so: it never fails, and answers
	 * `unknown` within a fixed time when the disk doesn't, as a network mount that went away (SHIP-418).
	 */
	folderNow(base: string, path: string): Promise<FolderNow>;
	/**
	 * True when a folder is at `path`, relative to the project root and `/`-separated, a link to one included: a write
	 * refuses only the folders it would make that Windows can't hold (ADR 0036).
	 */
	folderExists(root: string, path: string): Promise<boolean>;
	/**
	 * Why the folders on the way of a new document at `target` can't hold it as they are now, or null: what
	 * `createDocument` asks before it makes any, for a plan of many files. Makes nothing.
	 */
	documentFolder(root: string, target: DocumentTarget): Promise<DocumentFolderProblem | null>;
	/** The revision of the document at `path` (relative to the root) now; links are not followed. */
	documentRevision(root: string, path: string): Promise<DocumentRevisionRead>;
	/** The nearest folder at or above `start` (a real path) that holds `.shipfr/project.md`, or null. */
	findProjectRoot(start: string): Promise<string | null>;
	readDescriptor(root: string): Promise<SourceRead>;
	/**
	 * The exact bytes of `.shipfr/project.md`, for a splice core makes with the markdown package (the import's origin,
	 * ADR 0017); null when it is missing or not a regular file. Links are not followed.
	 */
	readDescriptorBytes(root: string): Promise<Uint8Array | null>;
	/**
	 * The names of the `*.md` entries directly in `.shipfr/issues/`, except names starting with `.`. An entry that is
	 * not a regular file is listed, and reads as `unreadable`.
	 */
	listIssueFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/issues/`, by name; symbolic links are not followed. */
	readIssueFile(root: string, name: string): Promise<SourceRead>;
	/**
	 * The issue files whose bytes contain `needle` (ASCII), sorted, read without parsing, under `readIssueFile`'s rules
	 * (regular files only, the size limit); one that can't be read is left out. A scan across projects (ADR 0013) reads
	 * only these whole.
	 */
	findIssueFiles(root: string, needle: string): Promise<IssueFolderRead>;
	/**
	 * One file directly in `.shipfr/workflows/`, by name (`delivery.md`); symbolic links are not followed. Read as data
	 * only: nothing it names is ever run, opened or fetched (ADR 0012).
	 */
	readWorkflowFile(root: string, name: string): Promise<SourceRead>;
	/**
	 * One import config file directly in `.shipfr/imports/`, by name (`linear.md`, ADR 0019 section 4, SHIP-293.5);
	 * symbolic links are not followed. Read as data, like a workflow file.
	 */
	readImportConfig(root: string, name: string): Promise<SourceRead>;
	/** The exact bytes of an import config file, for the origin's splice; null when missing or not a regular file. */
	readImportConfigBytes(root: string, name: string): Promise<Uint8Array | null>;
	/** The same entries as `listIssueFiles`, each with its stamp; nothing is opened. */
	stampIssueFiles(root: string): Promise<IssueStampsRead>;
	/** What the mount path `path` (relative to `root`, form-checked) holds on disk; symbolic links followed. */
	inspectMount(root: string, path: string): Promise<MountRead>;
	/**
	 * Every Markdown-named file under the mount at `mount`, following symbolic links that stay inside it (each folder
	 * once), never entering an excluded folder, never opening a file. A file mount lists itself.
	 */
	listMount(root: string, mount: string, filter: MountFilter): Promise<MountListing>;
	/**
	 * Finds `path` (relative to `root`, form-checked, inside the mount at `mount`) without opening it: each segment
	 * matched in its folder's listing, exactly (NFC) or, where the volume itself finds the name under another case
	 * or normalization, as the volume does. A path that passes through or ends at a place `excluded` matches (a real
	 * path relative to the mount's) is refused as `excluded`, so a link never reaches an excluded file.
	 */
	locateDocument(
		root: string,
		mount: string,
		path: string,
		excluded: (path: string) => boolean,
	): Promise<DocumentLocation>;
	/**
	 * Reads a file `listMount` or `locateDocument` found, at most `limit` bytes: its real path must still be inside
	 * the mount, and it must be a regular file no larger than `limit`, or nothing is read.
	 */
	readDocument(
		root: string,
		mount: string,
		file: DocumentFile,
		limit: number,
	): Promise<DocumentRead>;
	/** The names of the `*.md` entries directly in `.shipfr/executions/`, except names starting with `.` (ADR 0014). */
	listExecutionFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/executions/`, by name; symbolic links are not followed. */
	readExecutionFile(root: string, name: string): Promise<SourceRead>;
	/**
	 * Every entry `listExecutionFiles` names, as UTF-8 text and unparsed, for a quick look through them all (a dispatch
	 * key, ADR 0030); null for one that isn't a regular file it can read. A hint only: what a file holds is what
	 * `readExecutionFile` parses.
	 */
	readExecutionTexts(root: string): Promise<ExecutionTextsRead>;
	/** The names of the `*.md` entries directly in `.shipfr/comments/`, except names starting with `.` (ADR 0021). */
	listCommentFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/comments/`, by name; symbolic links are not followed. */
	readCommentFile(root: string, name: string): Promise<SourceRead>;
	/** The same entries as `listCommentFiles`, each with its stamp; nothing is opened (ADR 0021, for search). */
	stampCommentFiles(root: string): Promise<IssueStampsRead>;
	/** The names of the `*.md` entries directly in `.shipfr/git-links/`, except names starting with `.` (ADR 0028). */
	listGitLinkFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/git-links/`, by name; symbolic links are not followed. */
	readGitLinkFile(root: string, name: string): Promise<SourceRead>;
	/** The same entries as `listGitLinkFiles`, each with its stamp; nothing is opened (for the watcher's reconcile). */
	stampGitLinkFiles(root: string): Promise<IssueStampsRead>;
	/** The names of the `*.md` entries directly in `.shipfr/reviews/`, except names starting with `.` (ADR 0026). */
	listReviewFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/reviews/`, by name; symbolic links are not followed. */
	readReviewFile(root: string, name: string): Promise<SourceRead>;
	/** The same entries as `listReviewFiles`, each with its stamp; nothing is opened (for the watcher's reconcile). */
	stampReviewFiles(root: string): Promise<IssueStampsRead>;
	/** The names of the `*.md` entries directly in `.shipfr/evidence/`, except names starting with `.` (ADR 0026). */
	listEvidenceFiles(root: string): Promise<IssueFolderRead>;
	/**
	 * Hidden temporary files (`.<name>.md.<pid>.<8 hex>.tmp`) in `.shipfr/evidence/` and `.shipfr/executions/`, as
	 * project-relative paths: what a removal moved aside and left, for `shipfr diagnostics` (ADR 0033). None when a
	 * folder can't be read.
	 */
	listRemovalTemps(root: string): Promise<readonly string[]>;
	/** One entry of `.shipfr/evidence/`, by name; symbolic links are not followed. */
	readEvidenceFile(root: string, name: string): Promise<SourceRead>;
	/**
	 * The names of the `*.md` entries directly in `.shipfr/requests/`, except names starting with `.` (ADR 0029):
	 * requests and their resolutions alike.
	 */
	listRequestFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/requests/`, by name; symbolic links are not followed. */
	readRequestFile(root: string, name: string): Promise<SourceRead>;
	/** The same entries as `listRequestFiles`, each with its stamp; nothing is opened (for the watcher's reconcile). */
	stampRequestFiles(root: string): Promise<IssueStampsRead>;
	/**
	 * The names of the `*.md` entries directly in `.shipfr/controls/`, except names starting with `.` (ADR 0030):
	 * controls and their acknowledgements alike.
	 */
	listControlFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/controls/`, by name; symbolic links are not followed. */
	readControlFile(root: string, name: string): Promise<SourceRead>;
	/** The same entries as `listControlFiles`, each with its stamp; nothing is opened (for the watcher's reconcile). */
	stampControlFiles(root: string): Promise<IssueStampsRead>;
	/** The same entries as `listEvidenceFiles`, each with its stamp; nothing is opened (for the watcher's reconcile). */
	stampEvidenceFiles(root: string): Promise<IssueStampsRead>;
	/** The names of the `*.md` entries directly in `.shipfr/milestones/`, except names starting with `.` (ADR 0017). */
	listMilestoneFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/milestones/`, by name; symbolic links are not followed. */
	readMilestoneFile(root: string, name: string): Promise<SourceRead>;
	/** The names of the `*.md` entries directly in `.shipfr/epics/`, except names starting with `.` (ADR 0031). */
	listEpicFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/epics/`, by name; symbolic links are not followed. */
	readEpicFile(root: string, name: string): Promise<SourceRead>;
	/** The names of the `*.md` entries directly in `.shipfr/cycles/`, except names starting with `.` (ADR 0031). */
	listCycleFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/cycles/`, by name; symbolic links are not followed. */
	readCycleFile(root: string, name: string): Promise<SourceRead>;
	/** The names of the `*.md` entries directly in `.shipfr/releases/`, except names starting with `.` (ADR 0031). */
	listReleaseFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/releases/`, by name; symbolic links are not followed. */
	readReleaseFile(root: string, name: string): Promise<SourceRead>;
	/** The names of the `*.md` entries directly in `.shipfr/views/`, except names starting with `.` (ADR 0031). */
	listViewFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/views/`, by name; symbolic links are not followed. */
	readViewFile(root: string, name: string): Promise<SourceRead>;
}

/** One frontmatter key of a new descriptor, in the order core chose. */
export interface DescriptorField {
	readonly key: string;
	/** A scalar, or a list of mappings such as `documentation`'s mounts. */
	readonly value: string | number | readonly Readonly<Record<string, string>>[];
	readonly quote: boolean;
}

/**
 * One value core decided to write: a text field's new string, `blocked` as a boolean, the labels (at least one), the estimate as its value
 * and unit, or null to clear it.
 */
/** The keys only a release file has, which a release edit, ship or roll back writes (ADR 0031). */
export type ReleaseKey =
	| "version"
	| "tag"
	| "url"
	| "released_at"
	| "source"
	| "shipped"
	| "rolled_back_at"
	| "rollback_reason";

export interface FieldEdit {
	/**
	 * A field `issue edit` changes, the manual order's `rank` (ADR 0018), which only `issue rank` writes, a cycle's
	 * `starts` and `ends`, or a key only a release has (ADR 0031).
	 */
	readonly key:
		| Exclude<EditableField, "body">
		| "rank"
		| "starts"
		| "ends"
		| ReleaseKey
		/** A saved view's keys (ADR 0031). */
		| "name"
		| "query"
		| "sort"
		| "direction"
		| "layout";
	readonly value:
		| string
		| boolean
		| readonly string[]
		/** `blocked_by` with another project's entry (ADR 0013): UIDs and mappings of `project_uid` and `issue_uid`. */
		| readonly (string | Readonly<Record<string, string>>)[]
		| Readonly<Record<string, string | number>>
		/** A mapping replaced whole (`whole`): a saved view's `query` (ADR 0031). */
		| Readonly<Record<string, string | number | boolean | readonly string[]>>
		| null;
	/** Double-quote the value where the key is inserted or replaces a null (dates, ADR 0001). */
	readonly quote?: boolean;
	/** Let a single value replace a list or mapping the key holds (`duplicate_of`, ADR 0031). */
	readonly replaceCollection?: boolean;
	/** Let a mapping replace a single value the key holds (`duplicate_of`, ADR 0031). */
	readonly replaceScalar?: boolean;
	/**
	 * Write a list or mapping inserted new one entry per line (block style), as a release's `source` and `shipped` are
	 * shown in ADR 0031; left out, an inserted list or mapping is written in flow style.
	 */
	readonly block?: boolean;
	/** Replace the key's mapping whole, its values lists and booleans too (a saved view's `query`, ADR 0031). */
	readonly whole?: boolean;
}

/** An edit core decided on: the new values and body, and the exact revision the file must still have. */
export interface FieldsEdit {
	readonly fields: readonly FieldEdit[];
	/** The new body, written with the file's newline; left alone when omitted. Not with `lines`. */
	readonly body?: string;
	/** Line edits in the body (ADR 0012's criteria): every other byte of the body is kept. Not with `body`. */
	readonly lines?: readonly BodyLineEdit[];
	readonly expectedRevision: string;
	/**
	 * New entries of `.shipfr/reviews/` written with the edit, in the same journaled write (an override's review, a
	 * reopen's, or both in that order, ADR 0026): each is linked into place first, never over an existing file
	 * (`review_exists`, nothing written), and the issue file's replace commits them all. An issue changed meanwhile
	 * removes them again. The journal entry lists their temporary files after the issue's, each as `reviews/<name>`
	 * (`REVIEW_TEMP_PREFIX`). Only for an issue.
	 */
	readonly reviews?: readonly { readonly name: string; readonly file: NewIssueFile }[];
}

/** How a journal entry of an issue edit names a temporary file of the review written with it (ADR 0026). */
export const REVIEW_TEMP_PREFIX = "reviews/";

/** What happened to an issue file the writer was asked to edit. Nothing is written unless it is `written`. */
export type IssueWrite =
	| {
			readonly kind: "written";
			readonly revision: string;
			/** The keys whose bytes changed. */
			readonly edited: readonly string[];
			/** The body as written, when it changed; null otherwise. */
			readonly body: string | null;
			/** The new file's modification time, ISO 8601 in UTC; null when the adapter can't tell. */
			readonly modifiedAt: string | null;
			/** The revision of each review written with the edit (`FieldsEdit.reviews`), in order; absent without one. */
			readonly reviewRevisions?: readonly string[];
	  }
	| { readonly kind: "unchanged" }
	| { readonly kind: "stale"; readonly currentRevision: string }
	| { readonly kind: "refused"; readonly diagnostics: readonly Diagnostic[] }
	| { readonly kind: "missing" }
	/** A review written with the edit (`FieldsEdit.reviews`) has a name another file holds: nothing was written. */
	| { readonly kind: "review_exists" };

/** One frontmatter key of a new issue file, in the order core chose. */
export interface NewIssueField {
	readonly key: string;
	/**
	 * A scalar, null, the labels (at least one), the estimate as its value and unit, a nested mapping, or a list with
	 * mappings of plain keys to strings (an evidence record's criteria, an issue's link entries).
	 */
	readonly value:
		| string
		| number
		| boolean
		| null
		| readonly string[]
		| Readonly<Record<string, string | number>>
		/** A mapping that may hold lists, such as an execution's `runner` (ADR 0030). */
		| NestedMapping
		| readonly (string | Readonly<Record<string, string>>)[];
	/** Double-quote a string value (UIDs, IDs, text, timestamps and dates, as in ADR 0001's example). */
	readonly quote?: boolean;
	/** Inside a mapping, write each list on one line, as a saved view's `query` (ADR 0031). */
	readonly flowLists?: boolean;
}

/** A new issue file core decided on: its keys in order and its body. */
export interface NewIssueFile {
	readonly fields: readonly NewIssueField[];
	readonly body: string;
}

/**
 * A new file whose exact bytes core already made (the Backlog.md import, ADR 0017): written as they are, so the file
 * is byte for byte what the dry run planned.
 */
export interface PreparedFile {
	readonly bytes: Uint8Array;
	/** The modification time the file has from the moment it is there (ISO 8601); the time of the write when omitted. */
	readonly modifiedAt?: string;
}

/** The descriptor's new bytes core made (the import's origin, ADR 0017), and the revision it must still have. */
export interface DescriptorReplace {
	readonly bytes: Uint8Array;
	readonly expectedRevision: string;
}

/** A file the import wrote, by its path relative to the root, and the revision it wrote. */
export interface WrittenFile {
	readonly path: string;
	readonly revision: string;
}

/** A modification time to set on a file the import wrote (ADR 0017 call 3). */
export interface ModifiedTime {
	/** Relative to the project root. */
	readonly path: string;
	/** ISO 8601 in UTC. */
	readonly at: string;
}

/** One entry appended to an execution file (ADR 0014), and the revision the file must still have. */
export interface ExecutionAppend {
	readonly entry: NewExecutionEntry;
	/** Entries written just before `entry`, in the same write (ADR 0030: a Workspace entry). */
	readonly before?: readonly NewExecutionEntry[];
	/** Set once, with the last entry: `ended_at` and `outcome`, inserted before the closing `---`. */
	readonly end?: { readonly ended_at: string; readonly outcome: ExecutionOutcome };
	readonly expectedRevision: string;
}

/** What happened to an execution file an entry was appended to. Nothing is written unless it is `written`. */
export type ExecutionWrite =
	| { readonly kind: "written"; readonly revision: string }
	| { readonly kind: "stale"; readonly currentRevision: string }
	| { readonly kind: "missing" }
	/** The file would pass `limits.document_bytes` (ADR 0033), `max`. */
	| { readonly kind: "too_large"; readonly size: number; readonly max: number }
	| { readonly kind: "refused"; readonly message: string };

/**
 * A new document core decided on (ADR 0017): a record's frontmatter keys in order and its body, or, with no fields,
 * the whole text as given.
 */
export interface NewDocument {
	/** Null: the file is `body`'s text alone. */
	readonly fields: readonly NewIssueField[] | null;
	readonly body: string;
}

/** Where a document write goes: the mount that holds it and the document's path, both relative to the project root. */
export interface DocumentTarget {
	readonly mount: string;
	readonly path: string;
}

/** What happened to a new document. Nothing is written unless it is `created`. */
export type DocumentCreateWrite =
	| { readonly kind: "created"; readonly revision: string }
	/** Something (a file, a folder, a link) already has the name. */
	| { readonly kind: "exists" }
	/** The file would pass `limits.document_bytes` (ADR 0033), `max`. */
	| { readonly kind: "too_large"; readonly size: number; readonly max: number }
	/**
	 * Its folder can't hold it: a symbolic link along the way leads out of the mount (`outside_mount`) or the project
	 * root (`outside_root`), or a file stands where a folder must be (`not_folder`).
	 */
	| { readonly kind: "refused"; readonly reason: DocumentFolderProblem };

/** Why the folders on a document's way can't hold it (`DocumentCreateWrite`'s `refused`). */
export type DocumentFolderProblem = "outside_mount" | "outside_root" | "not_folder";

/** A document edit core decided on (ADR 0017): keys to splice, a new body, and the revision it must still have. */
export interface DocumentEdit {
	readonly fields: readonly {
		readonly key: string;
		readonly value: string | null;
		readonly quote?: boolean;
	}[];
	readonly body?: string;
	/** The whole new text, without a byte order mark, in place of `fields` and `body` (SHIP-305.5). */
	readonly source?: string;
	readonly expectedRevision: string;
	/** A document with no frontmatter at all gets a new block of the keys set (ADR 0027), rather than a refusal. */
	readonly insertFrontmatter?: boolean;
}

/** What happened to a document the writer was asked to edit. Nothing is written unless it is `written`. */
export type DocumentWrite =
	| { readonly kind: "written"; readonly revision: string }
	| { readonly kind: "unchanged" }
	| { readonly kind: "stale"; readonly currentRevision: string }
	/** The splice can't set a key there (no frontmatter, or one it can't edit). */
	| { readonly kind: "refused"; readonly diagnostics: readonly Diagnostic[] }
	/** Not a regular file inside its mount any more: gone, or a link out of it. */
	| { readonly kind: "missing" }
	/** The file would pass `limits.document_bytes` (ADR 0033), `max`. */
	| { readonly kind: "too_large"; readonly size: number; readonly max: number };

/** What happened to a document the writer was asked to remove. Nothing is removed unless it is `removed`. */
export type DocumentRemove =
	| { readonly kind: "removed" }
	| { readonly kind: "stale"; readonly currentRevision: string }
	/** Not a regular file inside its mount any more: gone, or a link out of it. */
	| { readonly kind: "missing" };

/**
 * A file's identity on its volume, and the name its folder lists for it: what tells a case-only rename (ADR 0027) on a
 * volume that finds a name under another case from a rename onto another file.
 */
export interface DocumentIdentity {
	/** The volume and file number (`dev` and `ino`), opaque to core: two paths with the same `id` are one file. */
	readonly id: string;
	/** The file's name as its folder lists it, which on such a volume may differ from the name asked in case. */
	readonly listed: string;
}

/** How a document's move to another name in its folder ended. Nothing moved unless it is `moved`. */
export type DocumentMove =
	| { readonly kind: "moved" }
	| { readonly kind: "stale"; readonly currentRevision: string }
	/** Not a regular file inside its mount any more: gone, or a link out of it. */
	| { readonly kind: "missing" }
	/** Something already has the new name, as the volume finds names. */
	| { readonly kind: "exists" };

/** How a removal by `shipfr prune` ended (ADR 0033). */
export type RecordRemove =
	| { readonly kind: "removed" }
	/** Its bytes weren't the listed ones; `keptAside` names the temporary file it was left under, when it was. */
	| {
			readonly kind: "changed";
			readonly currentRevision: string;
			readonly keptAside: string | null;
	  }
	/** No file at the name. */
	| { readonly kind: "gone" }
	/**
	 * A step after the move aside failed (`message`, with no path): the file was put back under its name, or, when it
	 * couldn't be, `keptAside` names the temporary file it is under. Never thrown, so the entry never hides it.
	 */
	| { readonly kind: "kept"; readonly message: string; readonly keptAside: string | null };

/** An interrupted removal's two names now: each one's revision, null when no regular file is there. */
export interface RemovalState {
	readonly file: string | null;
	readonly temp: string | null;
}

/** A document's revision now, for settling a write to it that stopped mid-way. */
export type DocumentRevisionRead =
	| { readonly kind: "read"; readonly revision: string }
	| { readonly kind: "missing" }
	| { readonly kind: "unreadable" };

/** What happened to a new issue file: created, with the revision of its bytes, or a file already had the name. */
export type IssueCreateWrite =
	| { readonly kind: "created"; readonly revision: string }
	| { readonly kind: "exists" };

/** One whole-item edit of a top-level list in the descriptor (ADR 0010): append an item, or remove one by index. */
export interface DescriptorListEdit {
	readonly key: string;
	readonly append?: Readonly<Record<string, string | readonly string[]>>;
	readonly removeAt?: number;
	/** With `removeAt`: the key's lines go with the last item, instead of `null` in its place (SHIP-305.1). */
	readonly removeKeyWhenEmpty?: boolean;
	readonly expectedRevision: string;
}

/** Top-level descriptor values core decided to write (ADR 0012: `workflow`), and the revision the file must have. */
export interface DescriptorFieldsEdit {
	/**
	 * `replaceCollection`: the value may replace a list or mapping the key holds, its entries' lines removed (the
	 * markdown package's `FieldValue`), as `workflow use` asks for `workflow` (SHIP-272).
	 */
	readonly fields: readonly {
		readonly key: string;
		readonly value: string | null;
		readonly replaceCollection?: boolean;
	}[];
	readonly expectedRevision: string;
}

/** What happened to the descriptor a field edit was asked to change. Nothing is written unless it is `written`. */
export type DescriptorFieldsWrite = DescriptorWrite | { readonly kind: "unchanged" };

/** What happened to the descriptor the writer was asked to edit. Nothing is written unless it is `written`. */
export type DescriptorWrite =
	| { readonly kind: "written"; readonly revision: string }
	| { readonly kind: "stale"; readonly currentRevision: string }
	| { readonly kind: "refused"; readonly diagnostics: readonly Diagnostic[] }
	| { readonly kind: "missing" };

export interface ContentWriter {
	/** Writes `.shipfr/project.md` atomically, never over an existing file: `exists` if one is already there. */
	createDescriptor(root: string, fields: readonly DescriptorField[]): Promise<"created" | "exists">;
	/**
	 * Replaces only the given values (and the body, if given) of one entry of `.shipfr/issues/`, inserting a line for
	 * a missing key, in one atomic write, and only if its bytes still have `expectedRevision`: checked against the
	 * bytes it reads, and again just before the file is replaced. A file the splice can't edit is `refused`; a failure to write throws
	 * `PortFailure` (`io.failure`) and leaves the file as it was.
	 */
	editIssueFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite>;
	/**
	 * Writes a new entry of `.shipfr/issues/` (creating the folder when it is missing) atomically, never over an
	 * existing file: `exists` if one already has the name. A failure to write throws `PortFailure` (`io.failure`)
	 * and leaves neither the file nor a temporary file behind.
	 */
	createIssueFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/**
	 * Settles what a write that stopped mid-way left in `.shipfr/issues/` (SHIP-67): `back` removes its temporary
	 * files; `forward` first lets a temporary file with the same bytes as `write.file` but another inode replace it,
	 * as a create would have (the bytes, so the revision, stay the same), then removes the rest. Only names that are
	 * the writer's own temporary files for `write.file` and regular files are ever touched; anything else is left.
	 */
	settleWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Splices one item edit into `.shipfr/project.md` (`editListItems`) in one atomic write, only if its bytes still
	 * have `expectedRevision` (checked against the bytes read and again just before the rename). The journal gets
	 * the plan first, with `file` set to `project.md`. A descriptor the splice can't edit is `refused`.
	 */
	editDescriptorList(
		root: string,
		edit: DescriptorListEdit,
		journal?: WriteJournal,
	): Promise<DescriptorWrite>;
	/**
	 * Replaces top-level values of `.shipfr/project.md` (inserting a line before the closing `---` for a missing key) in
	 * one atomic write, only if its bytes still have `expectedRevision` (checked against the bytes read and again just
	 * before the rename). The journal gets the plan first, with `file` set to `project.md`.
	 */
	editDescriptorFields(
		root: string,
		edit: DescriptorFieldsEdit,
		journal?: WriteJournal,
	): Promise<DescriptorFieldsWrite>;
	/** Removes the temporary files a descriptor write that stopped mid-way left in `.shipfr/`; only its own. */
	settleDescriptorWrite(root: string, temps: readonly string[]): Promise<void>;
	/**
	 * Writes a new entry of `.shipfr/executions/` (creating the folder when missing) as `createIssueFile` writes an issue:
	 * atomically, never over an existing file.
	 */
	createExecutionFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/**
	 * Appends one entry to an entry of `.shipfr/executions/` (and, with `end`, inserts the end keys) in one atomic write,
	 * only if its bytes still have `expectedRevision`: checked against the bytes read, and again just before the rename.
	 */
	appendExecutionFile(
		root: string,
		name: string,
		append: ExecutionAppend,
		journal?: WriteJournal,
	): Promise<ExecutionWrite>;
	/** `settleWrite` for a write to `.shipfr/executions/`. */
	settleExecutionWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Writes a new entry of `.shipfr/comments/` (creating the folder when missing) as `createIssueFile` writes an issue:
	 * atomically, never over an existing file (ADR 0021). An import gives the bytes it planned (SHIP-293.6).
	 */
	createCommentFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** `settleWrite` for a write to `.shipfr/comments/`. */
	settleCommentWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Writes a new entry of `.shipfr/git-links/` (creating the folder when missing) as `createCommentFile` writes a
	 * comment: atomically, never over an existing file (ADR 0028).
	 */
	createGitLinkFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/**
	 * Writes a new entry of `.shipfr/reviews/` (creating the folder when missing) as `createCommentFile` writes a
	 * comment: atomically, never over an existing file (ADR 0026).
	 */
	createReviewFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** Writes a new entry of `.shipfr/evidence/` (creating the folder when missing) as `createReviewFile` writes a review. */
	createEvidenceFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/**
	 * Writes a new entry of `.shipfr/requests/` (creating the folder when missing), a request or a resolution, as
	 * `createReviewFile` writes a review: atomically, never over an existing file (ADR 0029). For a resolution, the
	 * name taken is the first answer winning.
	 */
	createRequestFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** `settleWrite` for a write to `.shipfr/requests/`. */
	settleRequestWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Writes a new entry of `.shipfr/controls/` (creating the folder when missing), a control or an acknowledgement, as
	 * `createRequestFile` writes a request: atomically, never over an existing file (ADR 0030). For an acknowledgement,
	 * the name taken is the first answer winning.
	 */
	createControlFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** `settleWrite` for a write to `.shipfr/controls/`. */
	settleControlWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** `settleWrite` for a write to `.shipfr/git-links/`. */
	settleGitLinkWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** `settleWrite` for a write to `.shipfr/reviews/`. */
	settleReviewWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** `settleWrite` for a write to `.shipfr/evidence/`. */
	settleEvidenceWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Undoes a review written with an issue edit that never landed (`FieldsEdit.reviews`, ADR 0026): the review file
	 * is removed when one of the write's temporary files still holds its bytes, which proves ShipFR placed it, and the
	 * temporary files go. Best effort, as settling is.
	 */
	undoReviewWrite(root: string, write: Pick<WritePlan, "file" | "temps">): Promise<void>;
	/** Writes a new entry of `.shipfr/milestones/` (ADR 0017) as `createIssueFile` writes an issue. */
	createMilestoneFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** Edits an entry of `.shipfr/milestones/` as `editIssueFields` edits an issue. */
	editMilestoneFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite>;
	/** `settleWrite` for a write to `.shipfr/milestones/`. */
	settleMilestoneWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** Writes a new entry of `.shipfr/epics/` (ADR 0031) as `createIssueFile` writes an issue; makes the folder first. */
	createEpicFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** Edits an entry of `.shipfr/epics/` as `editIssueFields` edits an issue. */
	editEpicFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite>;
	/** `settleWrite` for a write to `.shipfr/epics/`. */
	settleEpicWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** Writes a new entry of `.shipfr/cycles/` (ADR 0031) as `createIssueFile` writes an issue; makes the folder first. */
	createCycleFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** Edits an entry of `.shipfr/cycles/` as `editIssueFields` edits an issue. */
	editCycleFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite>;
	/** `settleWrite` for a write to `.shipfr/cycles/`. */
	settleCycleWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** Writes a new entry of `.shipfr/releases/` (ADR 0031) as `createIssueFile` writes an issue; makes the folder first. */
	createReleaseFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** Edits an entry of `.shipfr/releases/` as `editIssueFields` edits an issue. */
	editReleaseFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite>;
	/** `settleWrite` for a write to `.shipfr/releases/`. */
	settleReleaseWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Writes a new entry of `.shipfr/views/` (ADR 0031) as `createIssueFile` writes an issue: atomically, never over an
	 * existing file, making the folder when it is missing.
	 */
	createViewFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/** Edits an entry of `.shipfr/views/` as `editIssueFields` edits an issue. */
	editViewFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite>;
	/** `settleWrite` for a write to `.shipfr/views/`. */
	settleViewWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Removes an entry of `.shipfr/views/` (ADR 0031: `view remove`), and nothing else, only if it is still a regular
	 * file with `expectedRevision`, read again just before it goes. One unlink, so there is nothing to settle: the file
	 * is there or it is gone.
	 */
	removeViewFile(root: string, name: string, expectedRevision: string): Promise<DocumentRemove>;
	/**
	 * Removes one file `shipfr prune` listed (ADR 0033), `path` relative to the root (`.shipfr/evidence/<name>.md` or
	 * `.shipfr/executions/<name>.md`, nothing else), under the project lock the caller holds:
	 * 1. reads it and compares its digest with `expectedRevision` (another: `changed`, nothing recorded);
	 * 2. records the journal entry (`journal.begin`) with one temporary name in the same folder;
	 * 3. renames the file to it;
	 * 4. hashes the temporary file: another digest (an edit outside ShipFR's lock landed meanwhile) renames it back if the
	 *    name is still free, else leaves it under the temporary name (`kept_aside`), and answers `changed`;
	 * 5. deletes the temporary file.
	 */
	removeRecordFile(
		root: string,
		path: string,
		expectedRevision: string,
		journal: WriteJournal,
	): Promise<RecordRemove>;
	/** What an interrupted removal left (ADR 0033's settle table): the revision at the name and at its temporary name. */
	readRemoval(root: string, write: WriteEntry): Promise<RemovalState>;
	/**
	 * Deletes an interrupted removal's temporary file, and only when it is a regular file with the entry's expected
	 * revision; anything else is left as it is, and its name answered (null when no temporary file is left).
	 */
	dropRemovalTemp(root: string, write: WriteEntry): Promise<string | null>;
	/**
	 * Creates a document (ADR 0017) atomically, never over anything that has the name: the mount's real path must be
	 * inside the root and the new file's folder inside the mount's real path; the missing folders between them, the
	 * mount's own included, are made one by one. The journal gets the plan first, with `file` set to the path.
	 */
	createDocument(
		root: string,
		target: DocumentTarget,
		document: NewDocument | PreparedFile,
		journal?: WriteJournal,
	): Promise<DocumentCreateWrite>;
	/**
	 * Splices an edit into a document (`editDocument`) in one atomic write, only if its real path is still inside its
	 * mount and its bytes still have `expectedRevision` (checked against the bytes read and again just before the
	 * rename). The journal gets the plan first, with `file` set to the path.
	 */
	editDocument(
		root: string,
		target: DocumentTarget,
		edit: DocumentEdit,
		journal?: WriteJournal,
	): Promise<DocumentWrite>;
	/**
	 * Removes a document (a rename's last step, ADR 0027), only if its real path is still inside its mount and its bytes
	 * still have `expectedRevision`: a regular file, never a link, read again just before it goes. One unlink, so there
	 * is nothing to settle: the file is there or it is gone.
	 */
	removeDocument(
		root: string,
		target: DocumentTarget,
		expectedRevision: string,
	): Promise<DocumentRemove>;
	/**
	 * The identity of the regular file at `path` (relative to the root, links not followed) and the name its folder
	 * lists for it, or null when there is none.
	 */
	documentIdentity(root: string, path: string): Promise<DocumentIdentity | null>;
	/**
	 * Moves a document to `to` in the same folder (a case-only rename's two steps, ADR 0027) by one rename, never over
	 * anything: only if its real path is still inside its mount, its bytes still have `expectedRevision` and nothing
	 * the volume finds has the name `to`, each read again just before the rename.
	 */
	moveDocument(
		root: string,
		target: DocumentTarget,
		to: string,
		expectedRevision: string,
	): Promise<DocumentMove>;
	/** `settleWrite` for a write to a document: `write.file` is its path relative to the root. */
	settleDocumentWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Writes a new entry of `.shipfr/workflows/` (the Backlog.md import's workflow file, ADR 0017 call 7) as
	 * `createIssueFile` writes an issue: atomically, never over an existing file.
	 */
	createWorkflowFile(
		root: string,
		name: string,
		file: PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/**
	 * Writes a new import config file in `.shipfr/imports/` (`import bundle --init`, SHIP-293.5) as `createIssueFile`
	 * writes an issue: atomically, never over an existing file, making the folder when it is missing.
	 */
	createImportConfig(
		root: string,
		name: string,
		file: PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/**
	 * Replaces an import config file with the bytes given in one atomic write (the import's origin), only if it still has
	 * `expectedRevision`, as `replaceDescriptor` replaces the descriptor. The journal's `file` is its name.
	 */
	replaceImportConfig(
		root: string,
		name: string,
		replace: DescriptorReplace,
		journal?: WriteJournal,
	): Promise<DescriptorWrite>;
	/**
	 * Replaces one ShipFR file (`project upgrade`, ADR 0032): `file` is relative to `.shipfr/`, `project.md` or
	 * `<folder>/<name>.md` of one record folder, never a name starting with `.`. One atomic write of the bytes given,
	 * only while the file still has `expectedRevision` (checked against the bytes read and again just before the
	 * rename), keeping its mode. The journal gets the plan first, with `file` and each temporary file named relative to
	 * `.shipfr/` (`issues/.ATL-1-x.md.<pid>.<hex>.tmp`).
	 */
	replaceShipfrFile(
		root: string,
		file: string,
		replace: DescriptorReplace,
		journal?: WriteJournal,
	): Promise<DescriptorWrite>;
	/** The revision of a file `replaceShipfrFile` writes (`file` relative to `.shipfr/`), never following a link. */
	shipfrFileRevision(root: string, file: string): Promise<DocumentRevisionRead>;
	/**
	 * Why `replaceShipfrFile` would refuse `file` as it is now, as a phrase after its name ("is read-only for this
	 * user"), or null when it would replace it (a missing file included: the write finds it gone). Reads only.
	 */
	shipfrFileRefusal(root: string, file: string): Promise<string | null>;
	/** `settleWrite` for `replaceShipfrFile`: only its temporary files remain to settle. */
	settleShipfrWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** `settleWrite` for a write to `.shipfr/imports/`: only its temporary files remain to settle. */
	settleImportConfigWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/** `settleWrite` for a write to `.shipfr/workflows/`. */
	settleWorkflowWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Replaces `.shipfr/project.md` with the bytes given in one atomic write, only if it still has `expectedRevision`
	 * (checked against the bytes read and again just before the rename). The journal gets the plan first, with `file`
	 * set to `project.md`.
	 */
	replaceDescriptor(
		root: string,
		replace: DescriptorReplace,
		journal?: WriteJournal,
	): Promise<DescriptorWrite>;
	/**
	 * Sets the modification time of files the import wrote (ADR 0017 call 3), never through a symbolic link. A file that
	 * is gone is left; any other failure throws `PortFailure` (`io.failure`).
	 */
	setModifiedTimes(root: string, times: readonly ModifiedTime[]): Promise<void>;
	/**
	 * Undoes the files an import wrote (ADR 0017, all or nothing): removes each regular file that still has the revision
	 * written, then each folder of `folders` (relative to the root) that is empty, deepest first. Returns the paths it
	 * left because they changed or could not be removed: one it can't take back never stops the others. Nothing else is
	 * ever touched.
	 */
	discardFiles(
		root: string,
		files: readonly WrittenFile[],
		folders: readonly string[],
	): Promise<readonly string[]>;
}

/** What a write is about to do to an issue file: what the writer tells the journal before it touches anything. */
export interface WritePlan {
	/**
	 * The entry of `.shipfr/issues/` it writes; `project.md` for a descriptor write (`doc.mount`, `doc.unmount`); the
	 * path relative to the root for a document write (`doc.create`, `doc.update`).
	 */
	readonly file: string;
	/** The revision of the bytes it will write. */
	readonly newRevision: string;
	/** The temporary files it will make, by name in `.shipfr/issues/`. */
	readonly temps: readonly string[];
	/** An edit: the keys whose bytes change. A create: every key. */
	readonly edited: readonly string[];
	/** An edit: the body as it will be written, when it changes; null otherwise. */
	readonly body: string | null;
	/**
	 * The file's bytes before (null for a new file) and as the write will leave them, with its path relative to the root,
	 * so the journal checks for a secret the write would add before anything is written (ADR 0033). Never recorded.
	 */
	readonly text: WrittenText;
	/**
	 * Every other file the write makes with it (an edit's override or reopen review, ADR 0026), checked the same way
	 * (ADR 0033). Never recorded.
	 */
	readonly also?: readonly WrittenText[];
}

/** What a write does to one file's bytes (`WritePlan.text`, `WritePlan.also`). */
export interface WrittenText {
	/** Relative to the project root, with `/` (`.shipfr/issues/ATL-1-x.md`). */
	readonly path: string;
	readonly before: Uint8Array | null;
	readonly after: Uint8Array;
}

/** Where a writer records its plan (doc-3 write path step 4). A failure to record stops the write untouched. */
export interface WriteJournal {
	begin(plan: WritePlan): Promise<void>;
	/**
	 * Runs once the new bytes are on disk under a temporary name, right before the file is put in place (or moved
	 * aside, by a removal): what it throws stops the write with the file untouched (SHIP-714).
	 */
	ready?(): Promise<void>;
}

export type ContentStore = ContentReader & ContentWriter;

/** What the registry records about a registered checkout in Git (ADR 0008). */
export interface RegistryGit {
	/** The real absolute path of the repository's common Git directory. */
	readonly common_dir: string;
	/** The full ref of the home branch, such as `refs/heads/main`. */
	readonly branch: string;
}

/** One registered project: only facts local to this machine. Key and name live in the descriptor. */
export interface RegistryEntry {
	readonly uid: string;
	readonly path: string;
	readonly added_at: string;
	/** None: the registry records no repository for the checkout (outside Git, or registered before ADR 0008). */
	readonly git?: RegistryGit;
	/** This machine's halves of the project's repository bindings (ADR 0016); none when it binds nothing here. */
	readonly bindings?: readonly RegistryBinding[];
	/** When the project was archived on this machine (ADR 0013), a UTC timestamp; none when it isn't archived. */
	readonly archived_at?: string;
	/** Other folders attached as checkouts of the project (ADR 0034), sorted by path; none when it has none. */
	readonly checkouts?: readonly RegistryCheckout[];
}

/** A folder attached as another checkout of a registered project (ADR 0034). */
export interface RegistryCheckout {
	/** The real absolute path of the folder. */
	readonly path: string;
	/** When it was attached, a UTC timestamp. */
	readonly added_at: string;
}

/** The most checkouts one registry entry holds (ADR 0034). */
export const MAX_CHECKOUTS = 32;

/** Where a bound repository is on this machine (ADR 0016): the machine-local half of a binding. */
export interface RegistryBinding {
	/** The key of the descriptor's `repositories` item. */
	readonly key: string;
	/** The real absolute path of the repository's common Git directory. */
	readonly common_dir: string;
	/** The real absolute path of the work tree root `project bind` ran in. */
	readonly path: string;
}

export interface RegistrySnapshot {
	/** False when the registry file doesn't exist yet (an empty registry). */
	readonly exists: boolean;
	readonly entries: readonly RegistryEntry[];
	/** The home `shipfr home set` recorded (ADR 0016), an absolute path; none when it was never set. */
	readonly home?: string;
}

export interface RegistryLocation {
	readonly dataFolder: string;
	readonly registryPath: string;
}

export interface RegistryReader {
	readonly location: RegistryLocation;
	/** Never creates the data folder or the registry. */
	read(): Promise<RegistrySnapshot>;
}

/** What core decided to do with the registry, given its current entries. */
export type RegistryDecision =
	| { readonly kind: "add"; readonly entry: RegistryEntry }
	| { readonly kind: "keep"; readonly entry: RegistryEntry }
	/**
	 * Point the entry with this UID at `entry.path` and set its `git` to `entry.git` (removed when that is absent);
	 * its other facts stay as they are in the file. Also used with the same path, to record or change `git` only.
	 */
	| { readonly kind: "move"; readonly entry: RegistryEntry }
	/**
	 * Set the `bindings` of the entry with this UID to `entry.bindings` (removed when absent or empty); everything else
	 * in it stays as it is in the file, as do unknown keys of bindings it keeps (ADR 0016).
	 */
	| { readonly kind: "bind"; readonly entry: RegistryEntry }
	/**
	 * Set the `archived_at` of the entry with this UID to `entry.archived_at`, or remove the key when that is absent
	 * (ADR 0013); everything else in it and the other entries stay as they are in the file.
	 */
	| { readonly kind: "archive"; readonly entry: RegistryEntry }
	/** Delete the entry with this UID (ADR 0013); the other entries stay exactly as they are in the file. */
	| { readonly kind: "unregister"; readonly entry: RegistryEntry }
	/**
	 * Set the `checkouts` of the entry with this UID to `entry.checkouts` (removed when absent or empty), and its `path`
	 * and `git` as `move` does when `move` is true (a relocation into an attached checkout, ADR 0034); everything else
	 * in it stays as it is in the file, as do unknown keys of checkouts it keeps.
	 */
	| { readonly kind: "checkouts"; readonly entry: RegistryEntry; readonly move?: boolean }
	| { readonly kind: "refuse"; readonly error: ShipfrError };

export interface RegistryWriter {
	/**
	 * Takes the registry lock, reads the current entries, asks `decide`, and on `add`, `move`, `bind`, `archive`,
	 * `unregister` or `checkouts` writes the new
	 * registry atomically. Returns the decision. The rule is core's; the adapter only provides the transaction.
	 */
	update(decide: (current: RegistrySnapshot) => RegistryDecision): Promise<RegistryDecision>;
	/**
	 * Records `path` as the home (ADR 0016) under the registry lock, every entry and unknown key kept, and returns the
	 * home recorded before (none when there was none).
	 */
	setHome(path: string): Promise<{ readonly previous: string | undefined }>;
}

export type Registry = RegistryReader & RegistryWriter;

/**
 * What the home folder holds (ADR 0016), with its real path (the path as given when it doesn't exist): nothing, a
 * file or something else that is not a folder, a folder that can't be listed, or the names of the folders directly
 * in it, sorted, without those starting with `.`.
 */
export type HomeListing =
	| { readonly kind: "missing"; readonly real: string }
	| { readonly kind: "not_a_folder"; readonly real: string }
	| { readonly kind: "unreadable"; readonly real: string; readonly message: string }
	| { readonly kind: "read"; readonly real: string; readonly folders: readonly string[] };

/** A path `shipfr home set` was given, made absolute with its parent's real path, and what is there now. */
export interface HomeTarget {
	readonly path: string;
	readonly kind: "folder" | "not_a_folder" | "missing";
}

/**
 * The home on this machine (ADR 0016): the inputs of its path, which core decides between, and the few filesystem
 * and Git calls only the home needs. Reads never create it; only `makeProjectFolder` does.
 */
export interface HomeFolders {
	/** `SHIPFR_PROJECTS_HOME` as the app was started with it; null when unset or empty. Core checks it. */
	readonly override: string | null;
	/** The default home, `~/ShipFR`. */
	readonly fallback: string;
	list(home: string): Promise<HomeListing>;
	/** The home's Git state: one read-only `git status` in it. `none` when the home is missing or outside Git. */
	status(home: string): Promise<HomeGit>;
	/** `path` resolved against `cwd`, for `home set`. */
	locate(cwd: string, path: string): Promise<HomeTarget>;
	/**
	 * Makes `<home>/<folder>` and the folders `inside` it, the home first when it is missing, with the person's umask.
	 * `exists`, having made nothing, when `<home>/<folder>` is already there, whatever it is.
	 */
	makeProjectFolder(
		home: string,
		folder: string,
		inside: readonly string[],
	): Promise<"created" | "exists">;
	/** Removes what `makeProjectFolder` made, as far as it is still empty: after a descriptor that failed to write. */
	discardProjectFolder(home: string, folder: string, inside: readonly string[]): Promise<void>;
}

/** The user's agent profiles as read (ADR 0014): `agents.json` in the data folder, in the order they were added. */
export interface AgentsSnapshot {
	/** False when the file doesn't exist yet (no profiles). */
	readonly exists: boolean;
	readonly agents: readonly AgentProfile[];
}

/** What core decided to do with the profiles, given the current ones. */
export type AgentsDecision =
	| { readonly kind: "add"; readonly agent: AgentProfile }
	| { readonly kind: "remove"; readonly agent: AgentProfile }
	| { readonly kind: "refuse"; readonly error: ShipfrError };

/**
 * The user's agent profiles, `agents.json` in the data folder (ADR 0014). Reads never create the folder or the file;
 * a file that can't be read, is malformed or is newer throws `PortFailure` (`store.agents_invalid`) and is never
 * overwritten.
 */
export interface AgentStore {
	/** The file, whether or not it exists. */
	readonly path: string;
	read(): Promise<AgentsSnapshot>;
	/**
	 * Takes the profiles' lock, reads them, asks `decide`, and on `add` or `remove` writes the file atomically, keeping
	 * keys this version doesn't know. Returns the decision. The rule is core's; the adapter only provides the
	 * transaction.
	 */
	update(decide: (current: AgentsSnapshot) => AgentsDecision): Promise<AgentsDecision>;
}

/**
 * What Git says about a folder (ADR 0008):
 * - `none`: the folder is not in a Git work tree (or Git says it is a bare repository);
 * - `unavailable`: Git couldn't be asked: no `git` binary, a timeout, or another failure (the message says);
 * - `worktree`: the folder is in a work tree: its repository's common Git directory and the work tree's root, both
 *   real paths, and its HEAD: the full ref of the branch it is on (null when detached), and the detached commit
 *   (null when on a branch).
 */
export type GitRead =
	| { readonly kind: "none" }
	| { readonly kind: "unavailable"; readonly message: string }
	| {
			readonly kind: "worktree";
			readonly commonDir: string;
			readonly root: string;
			readonly branch: string | null;
			readonly head: string | null;
	  };

/** What a checkout capture read from the work tree holding a folder (ADR 0028, SHIP-331.2). */
export type CheckoutRead =
	| { readonly kind: "none" }
	| { readonly kind: "unavailable"; readonly message: string }
	/** The base given names no commit in the repository. */
	| { readonly kind: "no_such_base"; readonly base: string }
	| {
			readonly kind: "checkout";
			readonly commonDir: string;
			/** The work tree's own Git directory: the common one for the main work tree, `<common>/worktrees/<name>` for a linked one. */
			readonly gitDir: string;
			readonly root: string;
			/** The branch's short name; null on a detached HEAD. */
			readonly branch: string | null;
			/** HEAD's commit; null on an unborn branch. */
			readonly head: string | null;
			/** `origin`'s URL as configured; null without one. */
			readonly origin: string | null;
			/** What the paths were compared with: the base given, else `origin`'s HEAD (`origin/main`); null when none. */
			readonly base: string | null;
			/**
			 * The paths changed between the base's merge base and HEAD, as Git prints them; null with no base or no commit
			 * on the branch, and on a detached HEAD.
			 */
			readonly paths: readonly string[] | null;
			/** Whether the work tree has uncommitted changes, untracked files included. */
			readonly dirty: boolean;
			/**
			 * Set when the diff with the base failed without timing out (a stale `origin/HEAD`, no merge base in a shallow
			 * clone): `base` and `paths` are then null, and the rest was read (ADR 0030).
			 */
			readonly diffFailed?: string;
	  };

/** A commit as the repository holding a folder has it; none outside a work tree, without Git, or without the commit. */
export type CommitRead =
	| { readonly kind: "none" }
	| {
			readonly kind: "commit";
			/** The full commit ID. */
			readonly commit: string;
			/** The message's first line; null when it is empty. */
			readonly subject: string | null;
			/** The paths the commit changed against its first parent (all of them for a root commit). */
			readonly paths: readonly string[];
	  };

/** Asking Git about a folder. Read-only: it never changes the repository, and never reaches a remote. */
/** One commit to place in local Git (ADR 0028, call C): compared with `base`, else origin's HEAD, else HEAD's branch. */
export interface PlaceAsk {
	/** 7 to 64 hex digits. */
	readonly commit: string;
	readonly base: string | null;
}

/** Where one asked commit is in local Git. */
export type Place =
	/** An ancestor of `base`, or not. */
	| { readonly status: "in_base" | "not_in_base"; readonly base: string }
	/** Not in the repository. */
	| { readonly status: "not_found" }
	/** In the repository, with no base to compare with. */
	| { readonly status: "no_base" }
	/** In the repository; `base` isn't. */
	| { readonly status: "base_not_found"; readonly base: string };

export type PlacesRead =
	| { readonly kind: "none" }
	| { readonly kind: "unavailable"; readonly message: string }
	/** One place per asked commit, in the order asked. */
	| { readonly kind: "places"; readonly places: readonly Place[] };

/**
 * What a folder's HEAD looked like at one moment (SHIP-401): two equal marks mean no branch switch, rename or detach came
 * between them, so what Git said between them still holds. It never says which branch that is: only Git does (ADR 0008).
 */
export interface HeadMark {
	/** The real path of the work tree the folder is in, as its files show it; null outside Git. */
	readonly root: string | null;
	/** Compared only with another mark's. */
	readonly state: string;
	/** The lock file of a Git command that may be changing the work tree's files or HEAD now; null when there is none. */
	readonly lock: GitLock | null;
	/**
	 * Whether Git replaced its index a moment ago: a `git switch` that has just changed the files moves HEAD right after.
	 * Worth a short wait, never a refusal: every commit and `git add` replaces it too.
	 */
	readonly recent: boolean;
}

/** A Git command at work in a work tree, as its lock file shows it (SHIP-714). */
export interface GitLock {
	/** The lock file's path. */
	readonly path: string;
	/** How long it has been there; null when its time lies in the future, so nobody can say. */
	readonly ageMs: number | null;
}

export interface GitReader {
	inspect(folder: string): Promise<GitRead>;
	/**
	 * The mark of `folder`'s HEAD, from files alone: no process runs, so it is quick enough to read under a lock. Null
	 * when the files can't be read or aren't laid out as expected.
	 */
	headMark(folder: string): Promise<HeadMark | null>;
	/**
	 * `headMark` once no Git command is at work there, or as it is when one still is after `patienceMs`. A lock that has
	 * been there for longer than that already isn't waited for.
	 */
	settled(folder: string, patienceMs: number): Promise<HeadMark | null>;
	/**
	 * The URL of the `origin` remote of the repository holding `folder`, as Git's configuration says it; null when
	 * there is none, the folder is in no repository, or Git can't be asked (ADR 0016).
	 */
	origin(folder: string): Promise<string | null>;
	/** The checkout holding `folder`, for `issue link --checkout`; the changed paths against `base`, or origin's HEAD. */
	checkout(folder: string, base: string | null): Promise<CheckoutRead>;
	/** A commit by its full or abbreviated ID, from the repository holding `folder`. */
	commit(folder: string, commit: string): Promise<CommitRead>;
	/**
	 * Where commits are in the repository holding `folder` (ADR 0028, call C): which it has, and which of those are
	 * ancestors of their base. Read-only; nothing is fetched.
	 */
	places(folder: string, asks: readonly PlaceAsk[]): Promise<PlacesRead>;
}

/** One lock per project, held while a write reads, decides and writes, so ShipFR writers never interleave. */
export interface ProjectLocks {
	/** Runs `work` holding the project's lock; a lock another process holds too long is `store.locked`. */
	withProjectLock<T>(projectUid: string, work: () => Promise<T>): Promise<T>;
}

/** The writes an idempotency key can name. */
export type KeyedOperation =
	| "issue.create"
	| "issue.edit"
	/**
	 * A move in the manual order (ADR 0018): its key, and the journal entry of each file whose `rank` it writes. Settling
	 * frees its key, so the same move runs again from the order as it is then.
	 */
	| "issue.rank"
	| "issue.next"
	/**
	 * Moving a cycle's unfinished issues (ADR 0031): its key only, whose receipt is the whole result. Each issue's move is
	 * an `issue.edit` with a key and journal entry of its own.
	 */
	| "cycle.move-unfinished"
	| "doc.mount"
	| "doc.unmount"
	/** A document created or updated (ADR 0017), or text appended under a heading (ADR 0027): its key, and the journal entry of its file. */
	| "doc.create"
	| "doc.update"
	| "doc.append"
	/**
	 * A document renamed with its links (ADR 0027): the rename's own journal entry, for `from`, whose new revision is
	 * the moved document's at `to`; each step is a `doc.create`, `doc.update` or `issue.edit` entry of its own.
	 */
	| "doc.rename"
	| "workflow.use"
	/** The descriptor's half of a repository binding (ADR 0016): added, or removed. Journal entries only. */
	| "project.bind"
	| "project.unbind"
	/** Opening an execution (ADR 0014): its key, and the journal entry of its new file. */
	| "execution.start"
	/** An entry appended to an execution file: a journal entry only. */
	| "execution.append"
	/**
	 * A submit for review (ADR 0014): its key, and the journal entry of the issue file's status. Its execution writes
	 * are journaled as `execution.start` and `execution.append`.
	 */
	| "issue.submit"
	/** A comment file made (ADR 0021): its key, and the journal entry of the new file. */
	| "comment.add"
	/** A Git link file made (ADR 0028): its key, and the journal entry of the new file. */
	| "git_link.add"
	/** A review file made (ADR 0026): its key, and the journal entry of the new file. */
	| "review.add"
	/** An evidence file made (ADR 0026): its key, and the journal entry of the new file. */
	| "evidence.add"
	/** A request file made (ADR 0029): its key, and the journal entry of the new file. */
	| "request.ask"
	/** A request's resolution file made, an answer or a withdrawal (ADR 0029): its key, and the journal entry. */
	| "request.resolve"
	/** A control file made, a cancel or a retry (ADR 0030): its key, and the journal entry of the new file. */
	| "control.create"
	/** A control's acknowledgement file made (ADR 0030): its key, and the journal entry of the new file. */
	| "control.ack"
	/** A milestone file made or edited (ADR 0017): its key, and the journal entry of the file. */
	| "milestone.create"
	| "milestone.edit"
	/** A milestone moved in the project's order of them (ADR 0018): as `issue.rank`, for milestone files. */
	| "milestone.rank"
	/** An epic file made or edited (ADR 0031): its key, and the journal entry of the file. */
	| "epic.create"
	| "epic.edit"
	/** A cycle file made or edited (ADR 0031): its key, and the journal entry of the file. */
	| "cycle.create"
	| "cycle.edit"
	/** A release file made or edited, a ship and a roll back included (ADR 0031): its key, and the journal entry. */
	| "release.create"
	| "release.edit"
	/**
	 * A saved view's file made, edited or removed (ADR 0031): its key, and the journal entry of the file. A remove's
	 * entry has an empty `newRevision`: it landed when the file is gone.
	 */
	| "view.save"
	| "view.edit"
	| "view.remove"
	/**
	 * A file `shipfr prune` removes (ADR 0033): `file` is its path relative to the root (`.shipfr/evidence/ATL-42-ev3.md`),
	 * `expectedRevision` the listed digest, `newRevision` empty (the file is to be gone), one temporary name, no key.
	 */
	| "evidence.remove"
	| "execution.remove"
	/** The Backlog.md import's writes to the descriptor (its origin, ADR 0017): journal entries only. */
	| "import.backlog"
	/**
	 * `project add --fork` (ADR 0034): the journal entry of the copy's descriptor, under the fork's new UID, its `planned`
	 * `{ folder }` naming the copy's root, so `openForks` finds it while that folder still holds the old UID. No key.
	 */
	| "project.fork"
	/**
	 * `project upgrade --apply` (ADR 0032): the journal entry of each file it replaces, its `file` relative to `.shipfr/`
	 * (`issues/ATL-1-x.md`, `project.md`). No key.
	 */
	| "project.upgrade"
	/** `import bundle --apply` (SHIP-293.5): a journal entry only; each of its writes names its own operation. */
	| "import.bundle"
	/** `import bundle --init` writing a new import config file in `.shipfr/imports/`. */
	| "import.init"
	/** The bundle import writing its origin into its config file. */
	| "import.config"
	/** The Backlog.md import's workflow file in `.shipfr/workflows/` (ADR 0017 call 7): a journal entry only. */
	| "workflow.create";

/** A write asking to take an idempotency key. */
export interface KeyRequest {
	readonly key: string;
	readonly operation: KeyedOperation;
	readonly projectUid: string;
	/**
	 * The write's input as canonical JSON (the operation, the project and every value given), compared with the
	 * request that took the key first. The adapter may keep only a digest of it.
	 */
	readonly request: string;
	readonly now: Date;
}

/**
 * What a key held when a write asked for it:
 * - `new`: no one had it; it is now held as pending for this write, which must complete or release it.
 * - `done`: the same request finished with this key, and this is its result.
 * - `pending`: the same request took the key and never finished (its process stopped mid-write).
 * - `reused`: another request (operation, project or values) has the key.
 */
export type KeyState =
	| { readonly kind: "new" }
	| { readonly kind: "done"; readonly receipt: Outcome<unknown> }
	| { readonly kind: "pending"; readonly createdAt: string }
	| { readonly kind: "reused"; readonly operation: string; readonly createdAt: string };

/** One write to an issue file, recorded before the file is touched (SHIP-67, doc-3's write journal). */
export interface WriteEntry {
	readonly projectUid: string;
	readonly operation: KeyedOperation;
	/** The write's idempotency key; null when it has none. */
	readonly key: string | null;
	readonly issueUid: string | null;
	readonly issueId: string | null;
	/** The entry of `.shipfr/issues/` it writes; `project.md` (in `.shipfr/`) for `doc.mount` and `doc.unmount`. */
	readonly file: string;
	/** The revision the file must have for an edit; null for a create (the name must be free). */
	readonly expectedRevision: string | null;
	readonly newRevision: string;
	/** The writer's temporary files, by name in `.shipfr/issues/`. */
	readonly temps: readonly string[];
	/** A keyed edit: its result as far as it is known before the write, to answer the key if it is finished later. */
	readonly planned: unknown;
	readonly startedAt: string;
}

/** A journal entry left by a write that never finished: still to settle (`open`), or settled as `blocked`. */
export interface InterruptedWrite extends WriteEntry {
	/** The entry's id, as `beginWrite` returned it. */
	readonly id: string;
	readonly state: "open" | "blocked";
	/** `blocked`: the revision the file had instead (null: it was gone). */
	readonly currentRevision: string | null;
	readonly blockedAt: string | null;
}

/** How a journaled write ended: the key (if any) gets `receipt`, or is freed when it is null. */
export interface WriteEnd {
	readonly key: string | null;
	readonly receipt: Outcome<unknown> | null;
	/** The decisions whose review files the write put in place (ADR 0026); none when left out. */
	readonly decided?: readonly DecisionRecord[];
	/** What the write put in place about a control (ADR 0030); nothing when left out. */
	readonly controlled?: ControlWritten;
	/** The attempt whose new file the write put in place (ADR 0014); none when left out. */
	readonly started?: StartWritten;
}

/** An attempt whose file ShipFR put in place here: what its row keeps, and which attempt it is. */
export interface StartWritten extends ExecutionStartRecord {
	readonly projectUid: string;
	readonly issueUid: string;
	/** The attempt's UID. */
	readonly uid: string;
}

/** What a write that reached its file tells the runtime store of a control (ADR 0030). */
export type ControlWritten =
	/** A cancel or a retry given here. */
	| { readonly kind: "control"; readonly control: ControlRow }
	/** The answer to one, given here. */
	| { readonly kind: "answer"; readonly answer: ControlAnswerRow };

/**
 * A cancel or a retry given on this machine, as the runtime store keeps it (ADR 0030): one row per control ShipFR sealed
 * here, so one whose file is gone or altered still asks. Never its reason.
 */
export interface ControlRow {
	readonly projectUid: string;
	/** The control's UID. */
	readonly uid: string;
	readonly issueUid: string;
	readonly executionUid: string;
	/** `<execution ID>-c<n>`, as the control was named. */
	readonly id: string;
	readonly kind: ControlKind;
	readonly actor: string;
	readonly agent: string | null;
	readonly via: string;
	readonly createdAt: string;
}

/** A recorded control as it is read: for a retry, with the attempt that was started with its ID as dispatch key. */
export interface ControlRead extends ControlRow {
	/**
	 * The ID of the attempt a start made after this retry opened with its key: it never starts again. Null until then,
	 * also when an attempt from before the retry has the same key.
	 */
	readonly startedAs: string | null;
}

/**
 * An acknowledgement given on this machine, as the runtime store keeps it (ADR 0030). It answers the control with both
 * this UID and this ID: a copy has the first one's UID under an ID of its own. Never its reason.
 */
export interface ControlAnswerRow {
	readonly projectUid: string;
	/** The acknowledgement's UID. */
	readonly uid: string;
	readonly issueUid: string;
	readonly controlUid: string;
	readonly controlId: string;
	readonly outcome: ControlOutcome;
	readonly runner: string | null;
	readonly actor: string;
	readonly agent: string | null;
	readonly via: string;
	readonly createdAt: string;
}

/** What reading the recorded controls and answers found, each oldest first; or why the store can't say. */
export type ControlsRead =
	| {
			readonly kind: "read";
			readonly controls: readonly ControlRead[];
			readonly answers: readonly ControlAnswerRow[];
	  }
	| { readonly kind: "unavailable"; readonly message: string };

/** Reading the controls given on this machine, read-only: a store from before them has none. */
export interface ControlReader {
	/** A project's, or one issue's when it is given. */
	readControls(key: {
		readonly projectUid: string;
		readonly issueUid?: string;
	}): Promise<ControlsRead>;
}

/**
 * A person's decision given on this machine, as the runtime store keeps it (ADR 0026): one row per review ShipFR sealed
 * here that a gate reads, so a review file that is gone or altered is still known. Never its reason or the plan's text.
 */
export interface DecisionRecord {
	readonly projectUid: string;
	/** The review's UID. */
	readonly uid: string;
	readonly issueUid: string;
	/** `<issue ID>-r<n>`, as the review was named. */
	readonly id: string;
	readonly decision: RecordedDecision;
	/** The plan revision it was given on; null only for a reopen of an issue without a plan. */
	readonly planRevision: string | null;
	readonly actor: string;
	readonly createdAt: string;
}

/** What reading an issue's recorded decisions found, oldest first; or why the store can't say. */
export type DecisionsRead =
	| { readonly kind: "read"; readonly decisions: readonly DecisionRecord[] }
	| { readonly kind: "unavailable"; readonly message: string };

/** Reading the decisions given on this machine, read-only: a store from before them has none. */
export interface DecisionReader {
	readDecisions(key: ClaimKey): Promise<DecisionsRead>;
}

/** Which issue a claim is on: claims key on UIDs, so moving or renaming the file keeps them. */
export interface ClaimKey {
	readonly projectUid: string;
	readonly issueUid: string;
}

/** An issue's claim as the runtime store keeps it (SHIP-37): never the token, only who and until when. */
export interface ClaimRecord {
	/** Counts the claims ever granted on the issue; a renewal keeps it. The fencing generation (SHIP-39). */
	readonly generation: number;
	/** The project's claim epoch it was granted in; a claim from an earlier epoch is over (SHIP-40). */
	readonly epoch: number;
	/** `held` until released or revoked; a held claim whose lease has ended is expired, not rewritten. */
	readonly state: "held" | "released" | "revoked";
	readonly actor: string;
	readonly via: string;
	/** The holder's agent profile and MCP session (ADR 0014); null without them or from before schema 5. */
	readonly agent: string | null;
	readonly session: string | null;
	/** The lease's length, used again by a renewal that gives none. */
	readonly leaseMs: number;
	readonly claimedAt: string;
	readonly renewedAt: string;
	readonly expiresAt: string;
	/** When it was released or revoked, and by whom. */
	readonly endedAt: string | null;
	readonly endedBy: string | null;
}

/** Why a project's claim epoch last moved on: a recovery of interrupted writes, or `project reset-claims`. */
export type EpochReason = "recovery" | "reset";

/** A project's claim epoch (SHIP-40): 1 until it first moves on. */
export interface ClaimEpoch {
	readonly epoch: number;
	/** When, why and by whom it last moved on; null while it is 1. */
	readonly rotatedAt: string | null;
	readonly reason: EpochReason | null;
	readonly by: string | null;
}

/** What a claim call or a fenced edit finds, inside one transaction of the runtime store. */
export interface ClaimState {
	readonly record: ClaimRecord | null;
	/** True when the token given is the one the claim was granted to. */
	readonly holds: boolean;
	/** The latest time a claim call saw, ISO 8601; null before the first (the clock rule, ADR 0009). */
	readonly highWater: string | null;
	/** The project's current claim epoch. */
	readonly epoch: ClaimEpoch;
	/** The last generation the token given was granted on this issue; null if never (or no token). */
	readonly heldGeneration: number | null;
	/** The issue's executions this machine started (ADR 0014), every one, ended or not. */
	readonly executions: readonly ExecutionRecord[];
}

/** An execution as the runtime store keeps it (ADR 0014): one row per execution started on this machine. */
export interface ExecutionRecord {
	readonly uid: string;
	readonly issueUid: string;
	/** `<issue id>-e<n>`. */
	readonly id: string;
	/** Relative to the project root. */
	readonly file: string;
	/** The claim generation it holds now. */
	readonly generation: number;
	readonly agent: string | null;
	readonly session: string | null;
	readonly startedAt: string;
	/** The holding session's last call on the issue. */
	readonly lastSeenAt: string;
	readonly endedAt: string | null;
	readonly outcome: ExecutionOutcome | null;
	/**
	 * Where it works on this machine (ADR 0030): the absolute path of the work tree its latest Workspace entry was read
	 * from, and that tree's common Git directory. Null when told, never read, or recorded by an older ShipFR.
	 */
	readonly worktreePath: string | null;
	readonly commonDir: string | null;
	/**
	 * What it was started with, recorded once its file was in place. Absent for one an older ShipFR started, and for a
	 * start killed before its file landed.
	 */
	readonly started?: ExecutionStartRecord;
}

/**
 * What an attempt was started with on this machine, as the runtime store keeps it (ADR 0014): with the attempt's row it
 * says who runs it and for which dispatch key when a pull, a prune or another branch took its file. Never its reports.
 */
export interface ExecutionStartRecord {
	readonly actor: string;
	readonly via: string;
	readonly runner: ExecutionRunner | null;
	/** The dispatch key, used for good (ADR 0030). */
	readonly dispatchKey: string | null;
	/** The attempt it retries, by ID. */
	readonly retryOf: string | null;
}

/** Where an execution works on this machine, as the runtime store keeps it (ADR 0030); never written to a file. */
export interface ExecutionMachinePlace {
	readonly worktreePath: string;
	readonly commonDir: string;
}

/** What a claim call decided about the issue's executions, kept in the same transaction as the claim. */
export interface ExecutionDecision {
	/** A new execution to record. */
	readonly start: ExecutionRecord | null;
	/** Executions that ended, by UID. */
	readonly end: readonly {
		readonly uid: string;
		readonly endedAt: string;
		readonly outcome: ExecutionOutcome;
	}[];
	/** Executions whose `lastSeenAt` becomes the decision's `seen`. */
	readonly touch: readonly string[];
	/**
	 * A live execution a new session resumed (ADR 0014): its row takes the claim's new generation, the session's profile
	 * and ID, and `seen` as its last call. Left out: none.
	 */
	readonly resume?: {
		readonly uid: string;
		readonly generation: number;
		readonly agent: string | null;
		readonly session: string | null;
	};
}

/** Why and when a project moves to its next claim epoch, and the claims that go with it. */
export interface EpochRotationAsk {
	readonly reason: EpochReason;
	readonly by: string | null;
	readonly at: string;
	/**
	 * Claims to take along, one per interrupted write (ADR 0014): the claim on `issueUid`, if it is held in the epoch that
	 * ends, its lease runs at `at` and it was granted no later than `writeBegan`. A claim is granted under the project
	 * lock, which the write held, so that claim is the one it was made under.
	 */
	readonly keep?: readonly { readonly issueUid: string; readonly writeBegan: string }[];
	/**
	 * Takes out, in the same transaction, the project's claim, epoch and execution rows this store can't read back, and
	 * then moves on past every epoch left. Without it such a row stops the call.
	 */
	readonly mend?: boolean;
}

/** A claim, epoch or execution row the store can't read back, or couldn't count on from. */
export interface RefusedRow {
	readonly table: "claim_epochs" | "claims" | "executions";
	/** The claim's issue UID, or the execution's UID; null for the project's epoch. */
	readonly uid: string | null;
	/** Which value, and what it is. */
	readonly why: string;
}

/** A row `mend` took out, with what this machine knew beside it. */
export interface RemovedRow extends RefusedRow {
	/** An execution's ID and file, as the row had them. */
	readonly id?: string;
	readonly file?: string;
	/** The dispatch key the execution was started with here: the same key now finds it by its file alone. */
	readonly dispatchKey?: string;
}

/** What moving a project to its next claim epoch did. */
export interface EpochRotation {
	/** The epoch from now on. */
	readonly epoch: number;
	/** How many claims were held in the old epoch with their lease running at `at`. */
	readonly ended: number;
	/** The rows `mend` took out; none without it. */
	readonly removed?: readonly RemovedRow[];
}

/** What core decided a claim call does: the record to keep, if it changes, and the answer. */
export interface ClaimDecision<T> {
	/** The issue's claim from now on; null leaves it as it is. */
	readonly put: ClaimRecord | null;
	/** `put` is a new grant: the token given becomes its holder. Otherwise the holder stays. */
	readonly grant: boolean;
	/** The time to keep as the latest seen. */
	readonly seen: string;
	/** The clock stepped back: every lease still running ends at this instant, before `put`. */
	readonly endLeasesAt: string | null;
	/** What changes for the issue's executions; none when left out. */
	readonly executions?: ExecutionDecision;
	readonly result: T;
}

/** What reading an issue's claim found: the record and the latest time seen, or why the store can't say. */
export type ClaimRead =
	| {
			readonly kind: "read";
			readonly record: ClaimRecord | null;
			readonly highWater: string | null;
			/** The project's current claim epoch: a record from an earlier one is over. */
			readonly epoch: number;
			/** The issue's executions, ended or not; none in a store from before them. */
			readonly executions: readonly ExecutionRecord[];
			/** The project's appends to execution files that the journal has open, as `ExecutionsRead` gives them. */
			readonly appending: ReadonlyMap<string, string>;
			/** Only when a token was given: whether it is the claim's holder's. */
			readonly holds?: boolean;
	  }
	| { readonly kind: "unavailable"; readonly message: string };

/**
 * What reading a project's claims at once found: its held claims by issue UID (live or not: core decides), the latest
 * time seen and the project's epoch, or why the store can't say.
 */
export type ClaimsRead =
	| {
			readonly kind: "read";
			readonly records: ReadonlyMap<string, ClaimRecord>;
			readonly highWater: string | null;
			readonly epoch: number;
	  }
	| { readonly kind: "unavailable"; readonly message: string };

/**
 * Every held claim of several projects, read in one snapshot (ADR 0031, active agents across projects): by project UID
 * each project's held claims by issue UID and its epoch, and the latest time seen; or why the store can't say.
 */
export type AllClaimsRead =
	| {
			readonly kind: "read";
			readonly projects: ReadonlyMap<
				string,
				{ readonly records: ReadonlyMap<string, ClaimRecord>; readonly epoch: number }
			>;
			readonly highWater: string | null;
	  }
	| { readonly kind: "unavailable"; readonly message: string };

/**
 * What reading a project's executions found (ADR 0014): every execution row and every claim row (any state) of the
 * project, the latest time seen and the project's epoch, read in one snapshot; or why the store can't say.
 */
export type ExecutionsRead =
	| {
			readonly kind: "read";
			readonly executions: readonly ExecutionRecord[];
			/** By issue UID. */
			readonly claims: ReadonlyMap<string, ClaimRecord>;
			/**
			 * The appends to execution files that the journal has open (`execution.append`), by file name: the revision each
			 * puts in place. A submit's stays open until its execution's row has the end (ADR 0014), so a reader knows an end
			 * in a file of that revision as ShipFR's own.
			 */
			readonly appending: ReadonlyMap<string, string>;
			readonly highWater: string | null;
			readonly epoch: ClaimEpoch;
	  }
	| { readonly kind: "unavailable"; readonly message: string };

/** Reading claims. Reads get only this: it never creates, migrates or writes the runtime store (SHIP-45). */
export interface ClaimReader extends DecisionReader, ControlReader {
	/**
	 * One issue's claim, read-only. With `token`, also whether it is the token the claim was granted to (`holds`), so a
	 * read can tell its caller the claim is theirs (ADR 0015); only a digest is compared.
	 */
	readClaim(key: ClaimKey, token?: string): Promise<ClaimRead>;
	/** Every held claim of a project in one read (SHIP-273.2): one transaction, on one handle. */
	readClaims(projectUid: string): Promise<ClaimsRead>;
	/**
	 * Every held claim of these projects in one read (ADR 0031): one transaction, on one handle, whatever the number of
	 * projects. A project with none is in the answer with no records.
	 */
	readAllClaims(projectUids: readonly string[]): Promise<AllClaimsRead>;
	/** Every execution of a project and the claims they run under, in one read. */
	readExecutions(projectUid: string): Promise<ExecutionsRead>;
	/**
	 * Every runner check-in of a project (ADR 0030): when each runner, by name and instance, last listed its controls.
	 * Read-only, as every read here; a store from before check-ins has none.
	 */
	readRunnerCheckins(projectUid: string): Promise<RunnerCheckinsRead>;
}

/** One runner's latest check-in (ADR 0030): `instance` is empty when the runner named none. */
export interface RunnerCheckin {
	readonly runner: string;
	readonly instance: string;
	readonly seenAt: string;
}

export type RunnerCheckinsRead =
	| { readonly kind: "read"; readonly checkins: readonly RunnerCheckin[] }
	| { readonly kind: "unavailable"; readonly message: string };

/**
 * ShipFR's own operational records, which are not project content (doc-3's `runtime.sqlite`): the receipts of keyed
 * writes, the write journal and claims. Writes call it under the project lock. So do the claim calls that can change
 * who holds an issue (claim, revoke, reset), so a fenced write's check and its rename never interleave with a new
 * owner (SHIP-39); renew and release don't need it. A store that can't be used throws
 * `PortFailure` (`store.runtime_invalid`, or `store.locked` when another process holds it too long).
 */
export interface RuntimeStore extends ClaimReader {
	/** Takes `key` for this request, or says who has it; expired receipts are dropped first. */
	reserveKey(request: KeyRequest): Promise<KeyState>;
	/** Records the result of the write that took `key`, so the same request gets it again. */
	completeKey(key: string, receipt: Outcome<unknown>, now: Date): Promise<void>;
	/** Frees a key whose write wrote nothing, so the caller can try again with it. */
	releaseKey(key: string): Promise<void>;
	/** Records a write before it touches the file; returns the entry's id. */
	beginWrite(entry: WriteEntry): Promise<string>;
	/**
	 * Removes a write's entry and, in the same transaction, records the decisions it put in place and completes its key
	 * with the receipt (or frees the key when the receipt is null). A key that is no longer pending is left as it is.
	 */
	endWrite(id: string, end: WriteEnd, now: Date): Promise<void>;
	/** The entries of a project's writes that never finished, oldest first. */
	interruptedWrites(projectUid: string): Promise<readonly InterruptedWrite[]>;
	/**
	 * The projects with an `open` entry, a write a process left when it died, for settling them when the service
	 * starts (SHIP-262). Reads only: it never creates, migrates or writes the store, so asking costs nothing when
	 * nothing was ever written.
	 */
	projectsWithOpenWrites(): Promise<readonly string[]>;
	/**
	 * `interruptedWrites` for a dry run (SHIP-300.6): reads only, never creating, migrating or writing the store; none
	 * when it doesn't exist.
	 */
	peekInterruptedWrites(projectUid: string): Promise<readonly InterruptedWrite[]>;
	/**
	 * The open `project.fork` entries (ADR 0034) whose `planned.folder` is `folder`, oldest first: forks a process left
	 * part-way in that folder. Reads only, never creating, migrating or writing the store; none when it doesn't exist.
	 */
	openForks(folder: string): Promise<readonly InterruptedWrite[]>;
	/** Marks an entry `blocked`: its file changed to `currentRevision` meanwhile, so ShipFR leaves it alone. */
	blockWrite(id: string, currentRevision: string | null, now: Date): Promise<void>;
	/** Removes a blocked entry once someone has seen the file as it is; its key stays as it was. */
	dropWrite(id: string): Promise<void>;
	/**
	 * One claim call, in one transaction: reads the issue's claim, whether `token` is its holder's and the latest time
	 * seen, asks `decide` (synchronous, so it reads the clock inside the transaction), and keeps what it decided. Only
	 * a digest of the token is ever stored.
	 */
	updateClaim<T>(
		key: ClaimKey,
		token: string | null,
		decide: (state: ClaimState) => ClaimDecision<T>,
	): Promise<T>;
	/**
	 * What a fenced edit checks, under the project lock: the issue's claim, whether `token` holds it, the last
	 * generation `token` was granted on it, and the project's epoch, read in one snapshot. Writes nothing.
	 */
	readFence(key: ClaimKey, token: string | null): Promise<ClaimState>;
	/**
	 * `readFence` for a dry run (SHIP-300.6): the same state, read only, never creating, migrating or writing the
	 * store; no claim when it doesn't exist.
	 */
	peekFence(key: ClaimKey, token: string | null): Promise<ClaimState>;
	/**
	 * Moves a project to its next claim epoch, under the project lock, ending every claim from before (SHIP-40) but the
	 * ones in `keep`. `at` is the time leases are judged by, to count the ones it ended.
	 */
	rotateEpoch(projectUid: string, rotation: EpochRotationAsk): Promise<EpochRotation>;
	/** Records the holding session's latest call on an execution's issue (ADR 0014's `last_update`). */
	touchExecution(uid: string, at: string): Promise<void>;
	/** Records where a live execution works on this machine (ADR 0030), or clears it for a told place. */
	placeExecution(uid: string, place: ExecutionMachinePlace | null): Promise<void>;
	/**
	 * Records a runner's check-in (ADR 0030): it listed its controls at `at`. Returns its check-in before this one,
	 * null on its first; `instance` is empty when the runner named none.
	 */
	checkInRunner(
		projectUid: string,
		runner: string,
		instance: string,
		at: string,
	): Promise<string | null>;
}

/** One file as the search index keeps it (ADR 0011): what is searched, and what a hit shows. */
export interface IndexEntry {
	readonly kind: "issue" | "document" | "comment";
	/** The issue file's name in `.shipfr/issues/`, the comment file's in `.shipfr/comments/`, or the document path. */
	readonly path: string;
	readonly stamp: string;
	/** The readable ID, as written; null for a document or an issue without one. */
	readonly id: string | null;
	/** `KEY-n` (upper case, no leading zeros) for comparing a typed ID; null without an ID. */
	readonly idKey: string | null;
	readonly uid: string | null;
	readonly status: string | null;
	/** A document's mount key; null for an issue. */
	readonly mount: string | null;
	readonly title: string | null;
	/** False for a file that is remembered (its stamp) but has nothing to search: unreadable, too large. */
	readonly searchable: boolean;
	/** An issue's `documents`, in NFC (ADR 0010): the reverse links `doc show` reads; empty for a document. */
	readonly links: readonly string[];
	/**
	 * The document paths an issue's or a document's body links to (ADR 0027, `bodyDocumentLinks`): each once, with the
	 * first line naming it; empty for a comment. Derived from the body alone, so true until the file changes.
	 */
	readonly bodyLinks: readonly IndexBodyLink[];
	/**
	 * The wiki links an issue's or a document's body writes (ADR 0027, `bodyWikiTargets`): each target once, as written
	 * (NFC), with the first line naming it; empty for a comment. Kept raw and resolved when read, since which document
	 * a name or a record ID means changes with the other files.
	 */
	readonly wikiLinks: readonly IndexWikiLink[];
	/** An issue's `blocked_by` as its file holds it, for the lookup by UID (SHIP-300.3); empty for a document. */
	readonly blockedBy: readonly string[];
	/**
	 * An issue's `parent_uid`, or a comment's `issue_uid` (ADR 0021); null for a document or an issue without one.
	 */
	readonly parentUid: string | null;
	/** A comment's `actor` and `created_at` (ADR 0021); absent for an issue or a document. */
	readonly actor?: string | null;
	readonly createdAt?: string | null;
	/** A document's `archived_at` (ADR 0027), read as `doc show` reads it; absent or null for anything else. */
	readonly archivedAt?: string | null;
	/**
	 * The searched text: the ID or the path, the title, the labels, the body's headings (one per line) and the body, all
	 * plain text (SHIP-311.1): the body without its Markdown syntax, in NFC, each block on its own line.
	 */
	readonly text: {
		readonly ref: string;
		readonly title: string;
		readonly labels: string;
		readonly headings: string;
		readonly body: string;
	};
	/** Where each heading is in `text.body`, for naming the section a match is in. */
	readonly headings: readonly IndexHeading[];
	/**
	 * The issue values search filters compare (SHIP-311.2): its type in lower case, its assignee as written, its labels
	 * as written; null or empty for a document or a comment.
	 */
	readonly issueType: string | null;
	readonly assignee: string | null;
	readonly labels: readonly string[];
	/** Where the issue sorts in its project's manual order (ADR 0018): its rank, else its ID's number key; else null. */
	readonly place: string | null;
	/** Fields the issue's file breaks (all of them when it can't be parsed): a filter on one keeps the issue. */
	readonly unread: readonly IndexFilterField[];
}

/** A body's link to a document path, as the index keeps it (ADR 0027). */
export interface IndexBodyLink {
	/** Relative to the project root, NFC; not checked against the project's documents. */
	readonly path: string;
	/** The first line of the file that links it, from 1, frontmatter counted (index schema 10). */
	readonly line: number;
}

/** A wiki link's target as a body writes it (ADR 0027), not yet resolved. */
interface IndexWikiLink {
	/** Trimmed, NFC; never empty. */
	readonly target: string;
	/** The first line of the file that writes it, from 1, frontmatter counted (index schema 10). */
	readonly line: number;
}

/** The issue fields a search filter compares; a file that breaks one is kept by that filter, so a problem never hides. */
export type IndexFilterField = "status" | "type" | "labels" | "assignee";

/** A heading of an indexed body: its text, at `[at, end)` of the plain body in UTF-16 code units. */
export interface IndexHeading {
	readonly at: number;
	readonly end: number;
	readonly text: string;
}

/** A key for one file of a project in the index: its kind and its path. */
export type IndexKey = `${IndexEntry["kind"]}:${string}`;

/**
 * One project's changes, applied only where the index still has what the search saw (`expected`, a stamp, or null
 * for none), so a slower search never overwrites what a faster one wrote.
 */
export interface IndexUpdate {
	readonly projectUid: string;
	/** ISO 8601 in UTC: when the project was last brought up to date. */
	readonly indexedAt: string;
	readonly put: readonly { readonly entry: IndexEntry; readonly expected: string | null }[];
	readonly drop: readonly { readonly key: IndexKey; readonly expected: string }[];
}

/** One word or phrase of a query; the store passes it to FTS5 as a quoted string, never as syntax. */
export interface QueryTerm {
	readonly text: string;
	/** Also matches as the start of a longer word. */
	readonly prefix: boolean;
}

export interface IndexQuery {
	readonly projectUids: readonly string[];
	/** All must match; none: only the exact matches are looked up. */
	readonly terms: readonly QueryTerm[];
	/** The query as an ID key, a UID and a folded path, compared exactly. */
	readonly exact: {
		readonly idKey: string | null;
		readonly uid: string | null;
		readonly pathFold: string;
	};
	/**
	 * The page of the whole answer, the exact rows first and then the text matches in order (SHIP-311.1): the store
	 * returns every exact row and the text matches that fall in `[offset, offset + limit)` of it.
	 */
	readonly limit: number;
	readonly offset: number;
	/**
	 * Narrows the answer, exact rows included (SHIP-311.2). With `list` and no terms, the answer is every row the filter
	 * keeps: issues in their project's manual order (`place`, none last), then documents and comments by path.
	 */
	readonly filter?: IndexFilter;
	/** With no terms: answer every row the filter keeps, rather than the exact rows only. */
	readonly list?: boolean;
}

/**
 * What a search keeps (SHIP-311.2); null or empty: no filter on that field. Any issue filter (statuses, type, labels,
 * assignee, uids) keeps issues only. An issue that breaks a field (`unread`) is kept by that field's filter, and one
 * without a status by the status filter, as `issue list` does.
 */
export interface IndexFilter {
	readonly kinds: readonly IndexEntry["kind"][] | null;
	/** The slugs each project keeps; a project not listed keeps none of its issues. */
	readonly statuses:
		| readonly { readonly projectUid: string; readonly slugs: readonly string[] }[]
		| null;
	/** In lower case. */
	readonly type: string | null;
	/** In lower case (`toLowerCase`); an issue must have every one. */
	readonly labels: readonly string[];
	/** In lower case. */
	readonly assignee: string | null;
	/** Only these issues (the live claims of `claimed_by`). */
	readonly uids: readonly string[] | null;
	/** Count each filter's values among the matches; `holders` are the claim holders and the issues each holds. */
	readonly facets: {
		readonly holders: readonly { readonly name: string; readonly uids: readonly string[] }[];
	} | null;
}

/** A value and how many matches have it. */
export interface IndexCount {
	readonly value: string;
	readonly count: number;
}

/** Some text and the matched words in it, `[start, end)` in UTF-16 code units. */
export interface MarkedText {
	readonly text: string;
	readonly highlights: readonly (readonly [number, number])[];
}

export interface IndexRow {
	readonly projectUid: string;
	readonly kind: IndexEntry["kind"];
	readonly path: string;
	readonly id: string | null;
	readonly uid: string | null;
	readonly status: string | null;
	readonly mount: string | null;
	readonly title: string | null;
	/** A document's `archived_at` (ADR 0027); null for one not archived, an issue or a comment. */
	readonly archivedAt: string | null;
	/**
	 * For a comment (ADR 0021): its `issue_uid`, its `actor` and `created_at`, and the ID and title of the indexed issue
	 * with that UID now; absent for an issue or a document.
	 */
	readonly comment?: {
		readonly issueUid: string | null;
		readonly issueId: string | null;
		readonly issueTitle: string | null;
		readonly actor: string | null;
		readonly createdAt: string | null;
	};
	/**
	 * For a text match, the whole plain body and the title with every matched word marked, for core to cut the snippet
	 * from (SHIP-311.1); null for an exact one.
	 */
	readonly matches: { readonly body: MarkedText; readonly title: MarkedText } | null;
	/** The first few hundred characters of the plain body. */
	readonly head: string;
	/** The body's headings, as indexed. */
	readonly headings: readonly IndexHeading[];
}

export interface IndexAnswer {
	/** Rows the query names exactly (by ID, UID or path), every one. */
	readonly exact: readonly IndexRow[];
	/**
	 * The text matches other than the exact ones that fall in the query's page, best first (SHIP-311.1): those whose
	 * every word is in the ID or path or the title, then those whose every word is in the headings or the labels, then
	 * the rest; in each, more links first (an issue's linked documents, its `blocked_by` and the issues it blocks; the
	 * issues that link a document; none for a comment), then bm25 (ID or path 5, title 10, labels 3, headings 4, body
	 * 1), then the project and the path.
	 */
	readonly rows: readonly IndexRow[];
	/** Every text match other than the exact ones (with no terms and a filter: every row it keeps). */
	readonly total: number;
	/** With a filter: the matches of each kind under every filter but the kinds, exact rows included. */
	readonly kinds?: Readonly<Record<IndexEntry["kind"], number>>;
	/** With a type filter: every type the issues of the projects searched have, in lower case, sorted. */
	readonly types?: readonly string[];
	/**
	 * With `facets`: each filter's values among the matches, counted under every other filter (labels under their own
	 * too); statuses by slug, labels and assignees folded to lower case, holders by name. Most first, then by value.
	 */
	readonly facets?: {
		readonly status: readonly IndexCount[];
		readonly type: readonly IndexCount[];
		readonly label: readonly IndexCount[];
		readonly assignee: readonly IndexCount[];
		readonly holder: readonly IndexCount[];
	};
}

/** What one search or rebuild writes in one transaction, and the question it then answers. */
export interface IndexBatch {
	/** Empty the whole index, or these projects' part, first. */
	readonly clear?: "all" | readonly string[];
	/** Drop every project not in this list (no longer registered). */
	readonly keepOnly?: readonly string[];
	readonly updates: readonly IndexUpdate[];
	readonly query?: IndexQuery;
}

/** Why the index is used as it is: `rebuilt` from a damaged or older file, or `bypassed` in memory. */
export interface IndexNote {
	readonly kind: "rebuilt" | "bypassed";
	readonly reason: string;
	readonly message: string;
}

/** The index opened for a search or a rebuild. */
export interface IndexSession {
	readonly mode: IndexMode;
	readonly notes: readonly IndexNote[];
	/** Each indexed file's stamp for one project, by key. */
	stamps(projectUid: string): Promise<ReadonlyMap<IndexKey, string>>;
	/** Applies the batch in one transaction and answers its query, if it has one. */
	commit(batch: IndexBatch): Promise<IndexAnswer | null>;
	/** Counts the indexed issues and documents of a project. */
	count(projectUid: string): Promise<{ readonly issues: number; readonly documents: number }>;
}

/**
 * An issue as the index holds it: for the reverse side of its document links (`doc show`) and for finding issues by
 * UID without reading every file (SHIP-300.3). Each value is as `viewIssue` reads the file with no workflow: the
 * status is checked for its form only.
 */
export interface IndexedIssue {
	/** The stamp the issue file had when it was indexed. */
	readonly stamp: string;
	readonly id: string | null;
	readonly uid: string | null;
	readonly title: string | null;
	readonly status: string | null;
	/** Its `documents`, in NFC. */
	readonly links: readonly string[];
	/** The document paths its body links to (ADR 0027), in NFC. */
	readonly bodyLinks: readonly string[];
	/** The wiki targets its body writes, raw (ADR 0027), in NFC. */
	readonly wikiLinks: readonly string[];
	/** The first line naming each of `bodyLinks`, in the same order; null when the row has none. */
	readonly bodyLinkLines: readonly (number | null)[];
	/** The first line writing each of `wikiLinks`, in the same order; null when the row has none. */
	readonly wikiLinkLines: readonly (number | null)[];
	readonly blockedBy: readonly string[];
	readonly parentUid: string | null;
}

/** A document as the index holds it, for the documents that link to another (ADR 0027). */
export interface IndexedDocument {
	/** The stamp the document had when it was indexed. */
	readonly stamp: string;
	/** Null for a document that was remembered but not read (too large, not text). */
	readonly title: string | null;
	/** The document paths its body links to, in NFC. */
	readonly bodyLinks: readonly string[];
	/** The wiki targets its body writes, raw, in NFC. */
	readonly wikiLinks: readonly string[];
	/** The first line naming each of `bodyLinks`, in the same order; null when the row has none. */
	readonly bodyLinkLines: readonly (number | null)[];
	/** The first line writing each of `wikiLinks`, in the same order; null when the row has none. */
	readonly wikiLinkLines: readonly (number | null)[];
}

/** What `inspect` finds: the file's state and, when it can be read, each project's stamps and time. */
export interface IndexInspection {
	readonly file: IndexFileView;
	readonly fts5: boolean;
	/** By project UID; empty when the file can't be read. */
	readonly projects: ReadonlyMap<
		string,
		{ readonly stamps: ReadonlyMap<IndexKey, string>; readonly indexedAt: string | null }
	>;
}

/**
 * The search index, `index.sqlite` in the data folder (ADR 0011): derived from the files, so it can be deleted at any
 * time. Search and rebuild write it, and so do `issue show` and the context pack, only to bring a project's issue rows
 * up to date with files they read anyway (SHIP-300.3); it never touches a project file or the runtime store. A failure is
 * `PortFailure`: `store.index_unavailable` (no FTS5, or a file `index rebuild` must not replace) or `store.locked`
 * (another process held it too long).
 */
export interface SearchIndex {
	/**
	 * Opens it for writing: makes a missing file, replaces a damaged one, empties an older one, and uses an index in
	 * memory when the file can't be used (newer, foreign, not a regular file, unwritable, busy) or when `memory` is
	 * set. With `rebuild`, a newer file is replaced too, and one that must not be is refused.
	 */
	open(options?: { readonly rebuild?: boolean; readonly memory?: boolean }): Promise<IndexSession>;
	/** Reads what is there without creating, changing or repairing anything (`index status`). */
	inspect(): Promise<IndexInspection>;
	/**
	 * A project's indexed issues by file name, read like `inspect`: nothing is created, changed or repaired. Null when
	 * there is no usable index file (missing, damaged, older, newer, foreign, busy).
	 */
	issueLinks(projectUid: string): Promise<ReadonlyMap<string, IndexedIssue> | null>;
	/**
	 * A project's indexed documents by path, each with the document paths its body links to, read like `issueLinks`:
	 * nothing is created, changed or repaired. Null when there is no usable index file.
	 */
	documentLinks(projectUid: string): Promise<ReadonlyMap<string, IndexedDocument> | null>;
}

export interface Clock {
	now(): Date;
}

/** One file of a Backlog.md folder, as read for the import (ADR 0017). */
export interface BacklogFile {
	/**
	 * Relative to the folder, `/`-separated: `config.yml` (or `../backlog.config.yml`, beside it), `tasks/ship-1 -
	 * Title.md`, `archive/tasks/...`.
	 */
	readonly path: string;
	readonly bytes: Uint8Array;
	/** The file's modification time, ISO 8601 in UTC. */
	readonly modifiedAt: string;
}

/** A Backlog.md folder read whole, or why it can't be. */
export type BacklogFolderRead =
	| {
			readonly kind: "read";
			/** The folder's real path. */
			readonly folder: string;
			/**
			 * Which file holds the settings, as its path in `files`: `../backlog.config.yml` when the folder's parent has
			 * one (Backlog.md 1.57, which takes it over `config.yml` inside), `config.yml` otherwise (SHIP-290). It is
			 * missing from `files` when it was skipped.
			 */
			readonly config: string;
			/** The config, then every `.md` file of the folders the import reads, sorted by path. */
			readonly files: readonly BacklogFile[];
			/** Entries left out: a symbolic link, or anything that is not a regular file or folder. */
			readonly skipped: readonly { readonly path: string; readonly reason: string }[];
			/**
			 * Everything else in the folder, sorted by path: a file of another kind or place, or a folder the import has no
			 * use for, which stands for all it holds (SHIP-582). An empty folder and an empty hidden file are left out.
			 */
			readonly unread: readonly BacklogSkippedEntry[];
			/** `sha256:` over each file's path and SHA-256, sorted by path (ADR 0017, Repeat rules). */
			readonly revision: string;
			/**
			 * The revision as it was before the import read `completed/` (SHIP-582), which an earlier import recorded; null
			 * when `completed/` holds no Markdown file, and the two are the same.
			 */
			readonly revisionWithoutCompleted: string | null;
	  }
	| { readonly kind: "missing" }
	| { readonly kind: "not_backlog" }
	/**
	 * A Backlog.md 1.57 project's root: the folder holds `backlog.config.yml` (`config`, with the path
	 * `backlog.config.yml`) and no `config.yml`. Its records are in the folder `backlog_directory` names (SHIP-290).
	 */
	| { readonly kind: "root"; readonly folder: string; readonly config: BacklogFile }
	| { readonly kind: "unreadable"; readonly message: string };

/**
 * Reads a Backlog.md folder for the import (ADR 0017): its config (`backlog.config.yml` beside it, or `config.yml`
 * inside) and the Markdown files of `tasks/`, `completed/`,
 * `archive/tasks/`, `drafts/`, `archive/drafts/`, `milestones/`, `archive/milestones/`, `docs/` (with its subfolders)
 * and `decisions/`, and names whatever else the folder holds. Opens every file read-only, follows no symbolic link and
 * writes nothing.
 */
export interface BacklogReader {
	/**
	 * The folder at `path` resolved against `base`. `not_backlog` when neither it holds `config.yml` nor its parent
	 * `backlog.config.yml`; `root` when it holds `backlog.config.yml` instead. With `within`, `path` comes from a file in
	 * `base`, not from the person: a place outside `base` is `missing`, and a link that leads there `unreadable`.
	 */
	readBacklogFolder(
		base: string,
		path: string,
		options?: { readonly within?: boolean },
	): Promise<BacklogFolderRead>;
}

/**
 * An import bundle as the import reads it (ADR 0019, SHIP-293.2): `bundle.jsonl`'s bytes, and the revision over it and
 * the files under `files/` beside it.
 */
export type BundleRead =
	| {
			readonly kind: "read";
			/** The bundle file's real path. */
			readonly path: string;
			readonly bytes: Uint8Array;
			/** How many files `files/` holds (read for the revision only). */
			readonly files: number;
			/** Entries of `files/` left out of the revision: a symbolic link, or anything that is not a file or folder. */
			readonly skipped: readonly { readonly path: string; readonly reason: string }[];
			/**
			 * `sha256:` over the bundle file and each file under `files/`: for each, sorted by path, its path, a line feed,
			 * its hexadecimal SHA-256 and a line feed.
			 */
			readonly revision: string;
	  }
	| { readonly kind: "missing" }
	/** A folder that holds no `bundle.jsonl`. */
	| { readonly kind: "no_bundle"; readonly folder: string }
	/** Larger than `limits.import_bytes` (ADR 0033), `max`: never read. */
	| {
			readonly kind: "too_large";
			readonly path: string;
			readonly size: number;
			readonly max: number;
	  }
	| { readonly kind: "unreadable"; readonly message: string };

/** Reads import bundles, read-only, never creating, changing or locking anything (ADR 0019). */
export interface BundleReader {
	/**
	 * The bundle at `path` resolved against `base`: a file, or a folder holding `bundle.jsonl`. `files/` is the folder
	 * beside the bundle file. Larger than `limits.import_bytes` is `too_large`.
	 */
	readBundle(base: string, path: string): Promise<BundleRead>;
	/**
	 * One regular file at `path` resolved against `base`, for the `csv` and `json` readers (SHIP-293.4): its revision is
	 * over that file alone, in the bundle's form; `files` is 0. A folder is `unreadable`.
	 */
	readFile(base: string, path: string): Promise<BundleRead>;
	/**
	 * The `markdown` reader's source (ADR 0034): one Markdown file at `path` resolved against `base`, or every Markdown
	 * file under that folder, sorted by path; a Markdown file's name ends in `.md` or `.markdown`, in any case. Names starting with `.` and what is under them are skipped; a symbolic link inside
	 * the folder (to a file or a folder, of any name) is never followed, and goes in `skipped` with any entry that is
	 * neither a file nor a folder. More than `MARKDOWN_MAX_FILES` files is `too_many_files`, and more than
	 * `limits.import_bytes` together is `too_large`, both found while listing, before any file is read.
	 */
	readMarkdown(base: string, path: string): Promise<MarkdownRead>;
}

/** The most Markdown files one folder may give the `markdown` reader (ADR 0034). */
export const MARKDOWN_MAX_FILES = 10_000;

/** One Markdown file of the source: its path relative to the folder (for one file, its name), and its bytes. */
export interface MarkdownFile {
	readonly path: string;
	readonly bytes: Uint8Array;
}

export type MarkdownRead =
	| {
			readonly kind: "read";
			/** The folder's or the file's real path. */
			readonly path: string;
			readonly folder: boolean;
			readonly files: readonly MarkdownFile[];
			/** Entries left out: a symbolic link, or anything that is not a file or folder. */
			readonly skipped: readonly { readonly path: string; readonly reason: string }[];
			/** `sha256:` over each file, sorted by path: its path, a line feed, its hexadecimal SHA-256 and a line feed. */
			readonly revision: string;
	  }
	| { readonly kind: "missing" }
	/** Together larger than `limits.import_bytes` (ADR 0033), `max`: never read. */
	| {
			readonly kind: "too_large";
			readonly path: string;
			readonly size: number;
			readonly max: number;
	  }
	/** A folder holding more than `max` Markdown files: never read. */
	| {
			readonly kind: "too_many_files";
			readonly path: string;
			readonly files: number;
			readonly max: number;
	  }
	| { readonly kind: "unreadable"; readonly message: string };

export interface IdGenerator {
	/** A new UUIDv7 in lowercase canonical form. */
	uuid(): string;
}

/**
 * Where core reports each write that changed something (doc-3: the event that refreshes every connected client). The
 * service passes one; in-process there is none. Called after the write has landed, under the project lock where the
 * write holds one, so one project's changes arrive in write order. It must return at once; core ignores anything it
 * throws, since the write has already happened.
 */
export interface EventSink {
	publish(change: Change): void;
}

/**
 * One activity entry as the log keeps it (ADR 0024): an `ActivityEntry` without its cursor, and with the issue's file
 * name instead of its title, which a read looks up then.
 */
export interface ActivityRecord {
	readonly at: string;
	readonly kind: ActivityKind;
	readonly origin: ChangeOrigin;
	readonly project: { readonly uid: string; readonly key: string | null };
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly issue: {
		readonly uid: string | null;
		readonly id: string | null;
		readonly file: string;
	} | null;
	readonly document: ActivityEntry["document"];
	readonly comment: ActivityEntry["comment"];
	readonly git_link: ActivityEntry["git_link"];
	readonly review: ActivityEntry["review"];
	readonly evidence: ActivityEntry["evidence"];
	readonly execution: ActivityEntry["execution"];
	readonly fields: readonly string[] | null;
	readonly move: ActivityEntry["move"];
	readonly allow_secret: boolean;
}

/** What a page of the log asks for: newest first, before `before` when given. */
export interface ActivityQuery {
	/** Only these projects' entries. */
	readonly projects: readonly string[];
	/** Only entries whose actor or agent profile is this, ignoring case. */
	readonly actor?: string;
	readonly kinds?: readonly ActivityKind[];
	/** Only entries with a smaller sequence number. */
	readonly before?: number;
	readonly limit: number;
}

/** A page of the log, or why there is none: `missing` (no file yet) reads as empty; `unavailable` is warned about. */
export type ActivityRead =
	| {
			readonly kind: "read";
			readonly records: readonly (ActivityRecord & { readonly seq: number })[];
			/** Whether older entries match too. */
			readonly more: boolean;
	  }
	| { readonly kind: "missing" }
	| { readonly kind: "unavailable"; readonly message: string };

/** Whether an entry was kept; a skipped one says why, for the service log. Recording never fails a write. */
export type ActivityRecorded =
	| { readonly kind: "recorded" }
	| { readonly kind: "skipped"; readonly reason: string; readonly message: string };

/**
 * The activity log, `activity.sqlite` in the data folder (ADR 0024): attributed changes, kept 90 days and at most
 * 100,000 entries. Machine-local, never committed. `record` is synchronous, so it runs inside the write's project
 * lock, and never throws; a read never creates the file.
 */
export interface ActivityStore {
	record(record: ActivityRecord): ActivityRecorded;
	read(query: ActivityQuery): Promise<ActivityRead>;
}

/** How a seal checks against this data folder's review key (ADR 0026). */
export type SealCheck = "verified" | "bad_seal" | "no_key";

/**
 * Sealing reviews, resolutions, controls and acknowledgements with the data folder's review key (ADR 0026): 32 random
 * bytes in `review.key`, mode 0600, made with the first file this data folder seals. The key never leaves the adapter: it is never returned, printed or logged.
 */
export interface ReviewSeals {
	/**
	 * `hmac-sha256:` and the hex HMAC-SHA256 of the message under the key, made first when there is none. Throws a
	 * `PortFailure` when the key can't be read or made; a key file that isn't 32 bytes is never replaced.
	 */
	seal(message: string): Promise<string>;
	/**
	 * Whether `seal` is the message's seal under the key here, or, for a `subject` a trusted key's record lists, under
	 * that key (ADR 0032's amendment to ADR 0026): `verified` if a key verifies it, `bad_seal` if a key could check it and
	 * none does, `no_key` if none could. Never makes a key; a key it can't read is `no_key`.
	 */
	check(message: string, seal: string, subject?: SealSubject): Promise<SealCheck>;
}

/** The file a seal is checked for: a trusted key verifies only the reviews its record lists, by these. */
export interface SealSubject {
	/** The registered project the file is read in: never the file's own `project_uid`. */
	readonly projectUid: string;
	/** Relative to the project root (`.shipfr/reviews/ATL-1-r1.md`). */
	readonly path: string;
	/** The hexadecimal SHA-256 of the file's bytes. */
	readonly sha256: string;
}

export interface Ports {
	readonly content: ContentStore;
	/** The review key's seals (ADR 0026), for writing a review and for showing whether one is verified. */
	readonly seals: ReviewSeals;
	readonly registry: Registry;
	/** The user's agent profiles (ADR 0014). */
	readonly agents: AgentStore;
	/** Which worktree and branch a folder is in, so every worktree reaches the registered checkout (ADR 0008). */
	readonly git: GitReader;
	/** The home, where `project create` makes projects (ADR 0016). */
	readonly home: HomeFolders;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	/** Receipts of keyed writes, the write journal and claims; opened by the first write or claim call. */
	readonly runtime: RuntimeStore;
	/** The search index; only search and rebuild open it. */
	readonly index: SearchIndex;
	/** Backlog.md folders, read for the import (ADR 0017). */
	readonly backlog: BacklogReader;
	/** Reads import bundles for `import check` (ADR 0019). */
	readonly bundle: BundleReader;
	/**
	 * Who is told of each change: the service's event log, and the activity log (ADR 0024). The CLI in-process gets
	 * only the activity log's recorder.
	 */
	readonly events?: EventSink;
	/** The activity log, read by `listActivity`; none reads as an empty log (tests). */
	readonly activity?: ActivityStore;
	/** Writing archives (ADR 0025): only the CLI's in-process ShipFR has it; `export archive` needs it. */
	readonly archive?: ArchivePorts;
	/** Writing static sites (ADR 0034): only the CLI's in-process ShipFR has it; `export site` needs it. */
	readonly site?: SitePorts;
	/** ShipFR's own live credentials, for the secret detector (ADR 0033); none: only the patterns are looked for. */
	readonly credentials?: CredentialSource;
	/** One call's secret policy (ADR 0033), set by the API for each write; none: a secret refuses, unallowed. */
	readonly secrets?: SecretPolicy;
	/** Backups (ADR 0032): the service's and the CLI's ShipFR have it; `createBackup` and `listBackups` need it. */
	readonly backup?: BackupPorts;
	/** The limits in effect (ADR 0033), read by each rule that keeps one; none: every limit at its default (tests). */
	readonly limits?: LimitsSource;
	/**
	 * The retention settings in effect (ADR 0033): what activity records, `shipfr prune`'s default ages and whether a
	 * transcript reference may be written. None: every setting at its default (tests).
	 */
	readonly retention?: RetentionSource;
	/** The settings in `config.json` (ADR 0033), for `showSettings` and `setSettings`; none: both are refused. */
	readonly settings?: SettingsStore;
	/**
	 * The service this ShipFR runs in, or one running beside it: the request body limit it read when it started (null
	 * when unknown). None, or an answer of null: no service runs. `setSettings` says from it whether a restart is needed.
	 */
	readonly runningService?: () => Promise<{ readonly request_bytes: number | null } | null>;
	/** This machine's facts for `collectDiagnostics` (ADR 0033): the service's and the CLI's ShipFR have it. */
	readonly diagnostics?: DiagnosticsPorts;
	/**
	 * Format upgrades (ADR 0032, call 8): the steps `project upgrade` runs, in order. Production has none; tests give a
	 * test-only step. None: no step.
	 */
	readonly upgrade?: UpgradePorts;
	/** What `checkHealth` reads beyond the other ports (ADR 0034); none: `checkHealth` is refused. */
	readonly health?: HealthPorts;
}

/**
 * What `shipfr doctor` reads beyond the other ports (ADR 0034): where it runs, and the data folder's own facts. Every
 * read here creates, changes and removes nothing, not even a SQLite store's `-wal` or `-shm` file.
 */
export interface HealthPorts {
	/** The process the report is made in, which decides the `install` checks. */
	readonly ranIn: HealthRanIn;
	/**
	 * The shell a fix is written for, as a person pastes it: PowerShell on Windows, its default shell (ADR 0036), from
	 * the platform `bin.ts` reads. None: sh.
	 */
	readonly shell?: FixShell;
	/** The data folder itself, looked at without following it. */
	inspectFolder(): Promise<HealthFolder>;
	/** The schema version this ShipFR writes in each SQLite store: a file with a higher one is newer. */
	readonly schemas: { readonly runtime: number; readonly index: number; readonly activity: number };
	/** The write journal's entries in `runtime.sqlite`, read without opening the store for writing or adding a file. */
	readJournal(): Promise<HealthJournal>;
	/** The install's readers; none in the service's process, whose environment isn't the caller's. */
	readonly install?: HealthInstall;
	/**
	 * Review seals checked as `ReviewSeals.check` does, without its repair: a looser `review.key` keeps its mode, so
	 * `project/reviews` changes nothing.
	 */
	readonly seals: Pick<ReviewSeals, "check">;
}

/** The data folder as `lstat` sees it: `owned` null where the system has no UID (Windows). */
export interface HealthFolder {
	readonly path: string;
	readonly kind: "folder" | "link" | "file" | "other" | null;
	/** The permission bits in octal, such as `0700`; null when absent or a link. */
	readonly mode: string | null;
	readonly owned: boolean | null;
	/** On Windows, for a folder, who its access list lets in (ADR 0036); absent where privacy is a POSIX mode. */
	readonly acl?: HealthFolderAcl;
}

/**
 * A Windows folder's access list: only the user, SYSTEM and Administrators (`private`), or others too, by SID, with
 * the `icacls` command that makes it private, or why it couldn't be read.
 */
export type HealthFolderAcl =
	| { readonly kind: "private" }
	| { readonly kind: "open"; readonly others: readonly string[]; readonly fix: string }
	| { readonly kind: "unreadable"; readonly cause: string };

/** The journal's entries, each a write a process began and never ended. */
export type HealthJournal =
	| { readonly kind: "read"; readonly entries: readonly HealthJournalEntry[] }
	| { readonly kind: "unreadable"; readonly message: string };

export interface HealthJournalEntry {
	readonly projectUid: string;
	readonly operation: string;
	/** Relative to the project root. */
	readonly file: string;
	readonly state: "open" | "blocked";
	readonly startedAt: string;
	/** A `project.fork` entry's copy (ADR 0034): the folder forked, and the UID it held. Null for any other entry. */
	readonly fork: { readonly folder: string; readonly from: string } | null;
}

/** The process's install: its Node, its `shipfr` and the MCP clients' entries. */
export interface HealthInstall {
	/** `process.version`, such as `v26.13.1`; null when unknown (in-process in tests). */
	readonly node: string | null;
	/** This `shipfr`, and the first one on PATH. */
	findShipfr(): Promise<ShipfrOnPath>;
	/** The MCP clients' entries for ShipFR, read only: Codex's, and Claude Code's for `project` when there is one. */
	readMcpClients(input: McpClientsAsk): Promise<readonly McpClientRead[]>;
}

/** Where `shipfr` is, as `mcp doctor`'s `shipfr` check and `doctor`'s `install/path` judge it. */
export interface ShipfrOnPath {
	readonly version: string;
	/** This `shipfr`'s script, symlinks resolved; null when unknown (in-process in tests). */
	readonly self: string | null;
	/** The first executable `shipfr` on PATH; null when there is none. */
	readonly onPath: string | null;
	/** Whether the one on PATH runs this one: the same file, or a wrapper script that names it. */
	readonly same: boolean;
}

/** The folder a client starts in, and the project it resolves to there, for Claude Code's `.mcp.json` files. */
export interface McpClientsAsk {
	readonly cwd: string;
	readonly project: {
		/** The root of the work tree it runs in: a binding's root, another worktree's root, or the project folder. */
		readonly root: string;
		/** Where `mcp setup` writes `.mcp.json`: the bound or registered checkout. */
		readonly written: string;
		readonly checkout: "bound" | "registered";
	} | null;
}

/** One client's entry for ShipFR, judged: ok, or a warning with its code, message and the command that fixes it. */
export interface McpClientRead {
	readonly client: McpClientName;
	readonly status: "ok" | "warn";
	readonly code: "mcp.client_not_configured" | "mcp.client_entry_differs" | null;
	readonly message: string;
	readonly hint: string | null;
	readonly details: Readonly<Record<string, unknown>>;
}

/**
 * The limits in effect now (ADR 0033): `config.json`'s `limits` over the defaults. Synchronous, as the content store's
 * reads are; it re-reads the file only when it changed. A bad `limits` throws `store.registry_invalid`.
 */
export interface LimitsSource {
	current(): Limits;
}

/**
 * The retention settings in effect now (ADR 0033): `config.json`'s `retention` over the defaults, read as
 * `LimitsSource` reads the limits. A bad `retention` throws `store.registry_invalid`.
 */
export interface RetentionSource {
	current(): Retention;
}

/** What a retention setting is set to: a number of days or entries, a list of kinds or a word. */
export type RetentionValue = number | string | readonly string[];

/** `limits` and `retention` in the data folder's `config.json` (ADR 0033). */
export interface SettingsStore {
	/** The file, `config.json` in the data folder. */
	readonly path: string;
	/** The limits and retention settings the file sets; the others are at their defaults. Never creates anything. */
	read(): Promise<{ readonly limits: Partial<Limits>; readonly retention: RetentionSet }>;
	/**
	 * Sets one limit, or removes it (`value` null, or its default), under the registry lock with every other key kept;
	 * `limits` goes once empty. Answers the limits the file set before and after.
	 */
	setLimit(
		name: LimitName,
		value: number | null,
	): Promise<{ readonly previous: Partial<Limits>; readonly next: Partial<Limits> }>;
	/**
	 * Sets one retention setting, or removes it (`value` null, or its default), as `setLimit` does; `retention` goes once
	 * empty. Core checks the value first.
	 */
	setRetention(
		name: RetentionName,
		value: RetentionValue | null,
	): Promise<{ readonly previous: RetentionSet; readonly next: RetentionSet }>;
}

/** What `project upgrade` runs: core's steps, and in tests a hook after each file written. */
export interface UpgradePorts {
	readonly steps: readonly UpgradeStep[];
	/** Tests only: called after each file the upgrade wrote, with how many it has written, to stop the process there. */
	readonly afterFile?: (written: number) => void;
}

/**
 * One step of a format upgrade (ADR 0032): from one `schema_version` to the next, over the files it names. It turns a
 * file into edits of the closed vocabulary `@shipfr/markdown` splices (a top-level key set, inserted before the closing
 * `---` or set to null), and the engine adds `schema_version: to`. It never sees or changes a body.
 */
export interface UpgradeStep {
	/** Stable and unique, such as `test.1-to-2`: part of the plan revision. */
	readonly id: string;
	readonly from: number;
	/** Always `from + 1`. */
	readonly to: number;
	/** Whether it applies to a file, by its path relative to the project root (`.shipfr/issues/ATL-1-x.md`). */
	applies(path: string): boolean;
	/** The edits for one file at `from`, given its frontmatter as parsed. None: only `schema_version` moves. */
	edits(data: Readonly<Record<string, unknown>>, path: string): readonly UpgradeEdit[];
}

/** One edit of a step: a top-level key set to a single value, inserted when missing, or set to null. */
export interface UpgradeEdit {
	readonly key: string;
	readonly value: string | number | boolean | null;
}

/**
 * What `collectDiagnostics` reads beyond the projects (ADR 0033, SHIP-346.6). Every read is of the machine, never of
 * a project's text, and none writes or creates anything: a credential file is looked at, never opened.
 */
export interface DiagnosticsPorts {
	/** This ShipFR and the Node it runs on. */
	readonly shipfr: DiagnosticsShipfr;
	/** The user's home folder, as given and as its real path: written `~` in the bundle. */
	readonly homes: readonly string[];
	/** The data folder's known files (presence, size, mode, owner) and its SQLite files' schema versions. */
	inspectDataFolder(): Promise<DiagnosticsDataFolder>;
	/** `config.json`'s `service` with its defaults, and its `limits` and `retention` as written. */
	readSettings(): Promise<DiagnosticsSettings>;
	/** The local service, as `shipfr service status` finds it; null when it can't be told. */
	serviceStatus(): Promise<ServiceStatus | null>;
	/** `service.log`'s last `lines` lines, and how many came before them; null when there is no log. */
	readLog(
		lines: number,
	): Promise<{ readonly lines: readonly string[]; readonly omitted: number } | null>;
	/** Lists each project's `.shipfr/` files, for the count of each record kind. */
	readonly files: ShipfrFilesReader;
}

/** Where the detector learns ShipFR's own live credentials: the running service's token (ADR 0033). */
export interface CredentialSource {
	/** The credentials live now; never logged or shown. */
	live(): readonly string[];
}

/**
 * One entry under `.shipfr/` that `export archive` found (ADR 0025): a regular file, a symbolic link (never followed
 * or entered), anything else, such as a pipe, or an entry that couldn't be read. `path` is relative to the project root (`.shipfr/issues/ATL-1-x.md`).
 */
export interface ShipfrEntry {
	readonly path: string;
	/** `unreadable`: it, or the folder it names, couldn't be read (such as for want of permission). */
	readonly kind: "file" | "symlink" | "other" | "unreadable";
	readonly size: number;
	/** ISO 8601 in UTC. */
	readonly modifiedAt: string;
}

export type ShipfrListing =
	| { readonly kind: "listed"; readonly entries: readonly ShipfrEntry[] }
	| FolderUnreadable;

/** One file's bytes under `.shipfr/`, read without following a link; or why not. */
export type ShipfrFileRead =
	| { readonly kind: "read"; readonly bytes: Uint8Array; readonly modifiedAt: string }
	| { readonly kind: "refused"; readonly reason: "missing" | ExportSkipReason };

/** Reading every file under `.shipfr/` for an archive (ADR 0025). Reads never write, create or touch anything. */
export interface ShipfrFilesReader {
	/**
	 * Every entry under `.shipfr/`, in every folder, sorted by path: folders are entered, never listed, and a symbolic
	 * link is listed and never followed. Names starting with `.` (editor locks, ShipFR's temporary files) are left
	 * out, as are their folders. A missing `.shipfr/` lists as empty.
	 */
	listShipfrFiles(root: string): Promise<ShipfrListing>;
	/** One listed file, opened without following a link, at most `limit` bytes; a regular file only. */
	readShipfrFile(root: string, path: string, limit: number): Promise<ShipfrFileRead>;
}

/** One entry an archive gets: a file's bytes, or a folder (`bytes` null). `path` is the full name in the archive. */
export interface ArchiveEntry {
	readonly path: string;
	readonly bytes: Uint8Array | null;
	/** ISO 8601 in UTC: the entry's modification time. */
	readonly modifiedAt: string;
	/** A file's Unix mode; 0644 when omitted. A backup's `review.key` is 0600. */
	readonly mode?: number;
}

/** An archive being written to a temporary file; nothing is at the target until `commit`. */
export interface ArchiveSink {
	add(entry: ArchiveEntry): Promise<void>;
	/** Finishes the archive and puts it at the target, never over a file there (`exists`, the temporary file removed). */
	commit(): Promise<
		{ readonly kind: "written"; readonly bytes: number } | { readonly kind: "exists" }
	>;
	/** Removes the temporary file; nothing is left behind. */
	abort(): Promise<void>;
}

export type ArchiveOpen =
	| {
			readonly kind: "opened";
			readonly sink: ArchiveSink;
			/** The target with its folder's real path, to check it is not inside the project's `.shipfr/`. */
			readonly real: string;
	  }
	| { readonly kind: "exists" };

/** Writes zip archives (ADR 0025): a folder that can't be written throws `io.failure`. */
export interface ArchiveWriter {
	open(target: string, options?: ArchiveOpenOptions): Promise<ArchiveOpen>;
}

/** What `export archive` needs beyond the content reader; only the process that asked has it, never the service. */
export interface ArchivePorts {
	readonly files: ShipfrFilesReader;
	readonly writer: ArchiveWriter;
	/** The ShipFR version the manifest names. */
	readonly version: string;
}

/** A static site being written into a hidden folder beside its target; nothing is at the target until `commit`. */
export interface SiteSink {
	/** One file, by its path in the site (`issues/ATL-1.html`); its folders are made as needed. */
	add(path: string, bytes: Uint8Array): Promise<void>;
	/**
	 * Gives every file and folder `modifiedAt` (ISO 8601), then renames the folder into place, never over anything there
	 * (`exists`, the temporary folder removed).
	 */
	commit(modifiedAt: string): Promise<{ readonly kind: "written" } | { readonly kind: "exists" }>;
	/** Removes the temporary folder and the target's placeholder; nothing is left behind. */
	abort(): Promise<void>;
}

export type SiteOpen =
	| { readonly kind: "opened"; readonly sink: SiteSink }
	| { readonly kind: "exists" };

/** Writes a static site's folder (ADR 0034): a parent folder that can't be read or written throws `io.failure`. */
export interface SiteWriter {
	/** The target with its parent's real path, to check it is not inside the project's `.shipfr/`; touches nothing. */
	locate(target: string): Promise<string>;
	open(target: string): Promise<SiteOpen>;
}

/** What `export site` needs beyond the reads: only the process that asked has it, never the service. */
export interface SitePorts {
	readonly files: ShipfrFilesReader;
	readonly writer: SiteWriter;
	/** The web app's static renderer, loaded only when a site is exported. */
	renderer(): Promise<SiteRenderer>;
	/** The ShipFR version the manifest names. */
	readonly version: string;
}

/** How an archive's file is created. */
export interface ArchiveOpenOptions {
	/** Creates the file at mode 0600 instead of 0644: a backup, which may hold the review key. */
	readonly private?: boolean;
}

/**
 * A project's runtime rows for a backup (ADR 0032), read in one read transaction, as `runtime.sqlite` stores them,
 * sorted by primary key; `worktree_path` and `common_dir` already null. Never creates or migrates the store: without
 * one there are no rows, at this ShipFR's schema.
 */
export type BackupRowsRead =
	| {
			readonly kind: "read";
			/** The store's `user_version`. */
			readonly schema: number;
			readonly claimEpochs: readonly BackupRow[];
			readonly claims: readonly BackupRow[];
			readonly executions: readonly BackupRow[];
	  }
	| { readonly kind: "unavailable"; readonly message: string };

export interface BackupRowsReader {
	readBackupRows(projectUid: string): Promise<BackupRowsRead>;
}

/**
 * The review key for a backup (ADR 0032): its bytes go only into the backup's `review.key` entry, and only its
 * fingerprint anywhere else. No file is `none`; one that isn't a 32-byte regular file throws `PortFailure`, whose
 * message never holds the bytes.
 */
export interface BackupKeyReader {
	readKey(): Promise<
		| { readonly kind: "none" }
		| { readonly kind: "read"; readonly bytes: Uint8Array; readonly keyId: string }
	>;
}

/** A file of `backups/`, as `backup list` reads it. */
export interface BackupFileRead {
	readonly name: string;
	readonly path: string;
	readonly size: number;
	/** `backup.json`'s bytes, or why they can't be read. */
	readonly manifest:
		| { readonly kind: "read"; readonly bytes: Uint8Array }
		| { readonly kind: "unreadable"; readonly why: string };
}

/** The data folder's `backups/` (ADR 0032). */
export interface BackupFolder {
	/** The folder, absolute, whether or not it exists. */
	readonly path: string;
	/**
	 * Makes the folder at mode 0700 when it is missing, sets an existing one to 0700, and answers its real path; throws
	 * `io.failure` when it can't, or when it isn't a folder.
	 */
	ensure(): Promise<string>;
	/** Every `*.zip` regular file in it with its `backup.json`; a missing folder lists as none. Reads only. */
	list(): Promise<readonly BackupFileRead[]>;
}

/** What backups need beyond the usual ports. */
export interface BackupPorts {
	readonly files: ShipfrFilesReader;
	readonly writer: ArchiveWriter;
	readonly folder: BackupFolder;
	readonly rows: BackupRowsReader;
	readonly key: BackupKeyReader;
	/** The ShipFR version the manifests name. */
	readonly version: string;
	/** Restores (ADR 0032, SHIP-345.4): reading a backup, writing its folder, importing its rows, trusting its key. */
	readonly archive?: BackupArchiveReader;
	readonly restore?: RestoreFolders;
	readonly importer?: BackupRowsImporter;
	readonly trusted?: TrustedKeys;
	/** Tests only: called after each step of a restore, to stop the process there (the crash tests). */
	readonly restoreStep?: (step: RestoreStep) => void;
}

/** The steps a restore can be stopped after, in order (ADR 0032): `key` is the terminal's trust, in the CLI. */
export type RestoreStep = "files" | "rename" | "runtime" | "registry" | "key";

/** One entry of a backup, as the safe zip reader gives it (SHIP-345.2). */
export interface BackupArchiveEntry {
	/** The name as stored, `/`-separated; a folder's ends in `/`. */
	readonly path: string;
	readonly kind: "file" | "folder";
	/** The size it declares, which a read never inflates beyond. */
	readonly size: number;
	/** ISO 8601 in UTC, to the second. */
	readonly modifiedAt: string;
}

/** A backup opened read-only, every header and name checked; no entry's data held. */
export interface BackupArchive {
	/** The backup's absolute path. */
	readonly path: string;
	readonly entries: readonly BackupArchiveEntry[];
	/** The top folders, in the order they first appear. */
	readonly topFolders: readonly string[];
	/** Names a case-insensitive or normalising volume can't tell apart, judged against the target (step 4). */
	readonly collisions: readonly {
		readonly paths: readonly [string, string];
		readonly kind: "normalization" | "case";
	}[];
	/**
	 * One entry's bytes, checked against its size and CRC-32, never more than `limit`; throws `PortFailure`
	 * (`restore.invalid_backup`) otherwise.
	 */
	read(entry: BackupArchiveEntry, limit: number): Promise<Uint8Array>;
	close(): Promise<void>;
}

/**
 * Opens a backup with the safe zip reader: at most two top folders, colliding names listed. An unsafe or damaged zip
 * throws `PortFailure` (`restore.invalid_backup`); a file that can't be opened, `io.failure`.
 */
export interface BackupArchiveReader {
	/** The backup at `path` resolved against `base`. */
	open(base: string, path: string): Promise<BackupArchive>;
}

/** What is at a restore's target. `files` lists every entry but folders, `/`-separated, relative to it. */
export type RestoreTargetState =
	| { readonly kind: "missing" }
	| {
			readonly kind: "folder";
			readonly entries: readonly {
				readonly path: string;
				/** `other`: a link, a pipe or anything but a regular file. */
				readonly kind: "file" | "other";
				readonly size: number;
			}[];
	  }
	/** A file, a link or anything but a folder. */
	| { readonly kind: "other" };

/** A hidden temporary folder beside the target, `.<name>.restore-<8 hex>`, that becomes it by one rename. */
export interface RestoreStaging {
	readonly path: string;
	/** Makes a folder (and its parents) inside it. */
	folder(path: string): Promise<void>;
	/**
	 * Creates the file exclusively, writes and flushes it, gives it `modifiedAt`, reads it back and answers the
	 * hexadecimal SHA-256 of what is on disk.
	 */
	file(path: string, bytes: Uint8Array, modifiedAt: string): Promise<string>;
	/** Whether the volume tells two names apart that differ only in case (`case`) or Unicode normalisation. */
	tellsApart(kind: "case" | "normalization"): Promise<boolean>;
	/** Renames it to the target, never over a folder or file there: `exists` then, and it is removed. */
	commit(): Promise<"committed" | "exists">;
	/** Removes it and everything in it. */
	discard(): Promise<void>;
}

/** How the disk a restore writes to holds names (SHIP-498), found out without writing. */
export interface HeldNames {
	/** Windows' rules for names (ADR 0036). */
	readonly windows: boolean;
	/** Whether it tells two names apart that differ only so; null when only writing there would tell. */
	readonly tellsApart: Readonly<Record<"case" | "normalization", boolean | null>>;
}

/** A restore's folders (ADR 0032, step 4). Paths are absolute. */
export interface RestoreFolders {
	/** How names are held where `target` is, or would be made. Reads only. */
	names(target: string): Promise<HeldNames>;
	inspect(target: string): Promise<RestoreTargetState>;
	/** The hexadecimal SHA-256 of a regular file in the target, read without following a link; null when it isn't one. */
	hash(target: string, path: string): Promise<string | null>;
	/**
	 * A regular file's bytes in the target, read without following a link at any segment of `path`: `missing` when it
	 * isn't one, `too_large` (unread) when it is larger than `limit` (SHIP-345.5's `verify`).
	 */
	read(target: string, path: string, limit: number): Promise<RestoreFileRead>;
	/** Removes every `.<name>.restore-<8 hex>` folder an earlier run left beside the target; answers how many. */
	clearLeftovers(target: string): Promise<number>;
	/** Makes the temporary folder, and the target's parents when missing. */
	stage(target: string): Promise<RestoreStaging>;
	/** Runs `work` holding this target's restore lock, so two restores of one target never run at once. */
	withTargetLock<T>(target: string, work: () => Promise<T>): Promise<T>;
}

/** One file of a restore's target, as `RestoreFolders.read` finds it. */
export type RestoreFileRead =
	| { readonly kind: "file"; readonly bytes: Uint8Array }
	| { readonly kind: "missing" }
	| { readonly kind: "too_large"; readonly size: number };

/** A backup's rows of one project, as `runtime.json` holds them. */
export interface BackupRowsImport {
	readonly claimEpochs: readonly BackupRow[];
	readonly claims: readonly BackupRow[];
	readonly executions: readonly BackupRow[];
}

/** What a restore's runtime transaction did (ADR 0032, step 5). */
export interface BackupRowsImported {
	/** False when the store had rows of the project: they were kept and the backup's not inserted. */
	readonly inserted: boolean;
	readonly epoch: { readonly before: number; readonly after: number };
}

/** Imports a backup's runtime rows into `runtime.sqlite` (ADR 0032, step 5). */
export interface BackupRowsImporter {
	/** The schema this store is at, which a backup's `runtime_schema` may not exceed. */
	readonly schema: number;
	/**
	 * In one `BEGIN IMMEDIATE` transaction: inserts the rows only when the store has no claim, execution or epoch row
	 * of the project, a claim's holder digest and an execution's machine paths this machine's (none), then moves its
	 * claim epoch past the epoch row and every claim's, with `reason: reset` and `rotated_by`.
	 */
	importBackupRows(
		projectUid: string,
		rows: BackupRowsImport,
		rotation: { readonly at: string; readonly by: string },
	): Promise<BackupRowsImported>;
	/**
	 * The rows this store couldn't hold or read back after an import, asked before anything is written: they are inserted
	 * into an empty database in memory as `importBackupRows` inserts them, and read as every call reads them.
	 */
	refusedRows(projectUid: string, rows: BackupRowsImport): Promise<readonly RefusedRow[]>;
	/** Of these execution UIDs, the ones this store holds for another project: an import of them would collide. */
	takenExecutions(
		projectUid: string,
		uids: readonly string[],
	): Promise<readonly { readonly uid: string; readonly project_uid: string }[]>;
}

/**
 * The data folder's trusted review keys (ADR 0032's amendment to ADR 0026): `review-keys/<key_id>.key`, the 32 bytes
 * at 0400, and `<key_id>.json`, its trust record. Only the CLI's process at a person's terminal writes them.
 */
export interface TrustedKeys {
	/** The trust record of a key; null when there is none, or it can't be used. */
	read(keyId: string): Promise<TrustRecord | null>;
	/** Whether `key` makes `seal` of `message`: a backup's key, before it is trusted. */
	verifies(key: Uint8Array, message: string, seal: string): Promise<boolean>;
	/**
	 * Under `review-keys.lock`: creates the key file exclusively (an existing one must hold the same bytes) and writes
	 * the record with this project's entry in place of any earlier one, keeping entries and keys it doesn't know.
	 */
	trust(key: Uint8Array, keyId: string, project: TrustRecord["projects"][number]): Promise<void>;
}

/** An expected failure inside a port, such as an unreadable registry or a held lock. */
export class PortFailure extends Error {
	readonly error: ShipfrError;

	/** `cause`: what failed underneath, such as a parser's error, which a log line names by class only (ADR 0033). */
	constructor(error: ShipfrError, options?: { readonly cause?: unknown }) {
		super(error.message, options);
		this.name = "PortFailure";
		this.error = error;
	}
}
