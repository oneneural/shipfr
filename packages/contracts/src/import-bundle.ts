import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type {
	BacklogImportApplied,
	BacklogImportCheck,
	ImportLossy,
	ImportProject,
	ImportReport,
} from "./import.ts";
import type { SecretAllowance } from "./secrets.ts";
import type { WorkflowCategory } from "./workflow.ts";

/**
 * The import bundle (ADR 0019, "The interchange form"): what every import source turns into before ShipFR maps, plans,
 * applies and verifies it. As a file it is UTF-8 JSON Lines, `bundle.jsonl`: line 1 the header, every other line one
 * record with a `kind`. Values are in the source's own words (its statuses, its people, its keys); the import's mapping
 * turns them into ShipFR's. `id` is a record's stable ID in the source, unique per kind; every other key is optional
 * unless named.
 */

/** The bundle format's version, the header's `shipfr_import`. */
export const IMPORT_BUNDLE_VERSION = 1;

/** Line 1 of a bundle: which source it is, and the source's statuses and priorities. */
export interface ImportBundleHeader {
	readonly shipfr_import: typeof IMPORT_BUNDLE_VERSION;
	readonly source: {
		/** Required: the source's namespace, lowercase letters, digits, hyphens and dots (`linear`, `backlog-md`). */
		readonly name: string;
		readonly title?: string;
		/** When the source was exported, RFC 3339. */
		readonly exported_at?: string;
		/** The program that wrote the bundle, and its version (`linear-csv 1`). */
		readonly converter?: string;
	};
	/** Every status the source holds, in its order, each with ADR 0012's category when the source says it. */
	readonly statuses?: readonly ImportBundleStatus[];
	readonly priorities?: readonly string[];
	/** The source's own revision, when it has one. */
	readonly revision?: string;
}

export interface ImportBundleStatus {
	readonly name: string;
	readonly category?: WorkflowCategory;
}

/** A text body: Markdown, or plain text. A converter turns HTML or a rich-text tree into Markdown. */
export interface BundleBody {
	readonly format: "markdown" | "text";
	readonly text: string;
}

/**
 * A link from an issue. `type` is the source's own name for the link (`blocked_by`, `related`, Backlog.md's
 * `dependencies`); the mapping says which become `blocked_by`, `parent` or `documents` and which stay in the extension.
 * `target` is a record `id` of the bundle; for a link the mapping makes `documents`, it may instead be a path in the
 * project, which links when it names a document of the project (ADR 0019, 2026-12-05 amendment).
 */
export interface BundleRelation {
	readonly type: string;
	readonly target: string;
}

/** One item of acceptance criteria or a Definition of Done. */
export interface BundleCriterion {
	readonly text: string;
	readonly checked: boolean;
}

export interface BundleIssue {
	readonly kind: "issue";
	readonly id: string;
	readonly title: string;
	/** The status as the source names it. */
	readonly status: string;
	/** The readable ID (`ENG-123`). */
	readonly key?: string;
	readonly priority?: string;
	readonly type?: string;
	readonly labels?: readonly string[];
	/** A person's `id`, or the source's handle when the bundle holds no person records. */
	readonly assignee?: string;
	/** The agent profile the work is delegated to (ADR 0029), by name; any other value is kept in the extension. */
	readonly delegate?: string;
	readonly created_at?: string;
	/** The last change, RFC 3339: the file's modification time until its first edit in ShipFR. */
	readonly updated_at?: string;
	readonly due?: string;
	readonly estimate?: { readonly value: number; readonly unit: string };
	/** The parent issue's `id`. */
	readonly parent?: string | null;
	/** The milestone's `id`. */
	readonly milestone?: string;
	readonly relations?: readonly BundleRelation[];
	readonly body?: BundleBody;
	readonly criteria?: readonly BundleCriterion[];
	readonly done_criteria?: readonly BundleCriterion[];
	/** Anything else, by the source's field name. */
	readonly fields?: Readonly<Record<string, unknown>>;
	readonly url?: string;
	readonly archived?: boolean;
}

export interface BundleMilestone {
	readonly kind: "milestone";
	readonly id: string;
	readonly title: string;
	readonly status?: string;
	readonly due?: string;
	readonly body?: BundleBody;
	/** Anything else, by the source's field name. */
	readonly fields?: Readonly<Record<string, unknown>>;
}

export interface BundleDocument {
	readonly kind: "document";
	readonly id: string;
	readonly title: string;
	/** Where in the project: the first segment names the mount by its key (`docs/guides/doc-4-auth.md`). */
	readonly path?: string;
	/** The record ID it keeps (`doc-4`, `decision-9`). */
	readonly series_id?: string;
	readonly status?: string;
	readonly date?: string;
	/** The last change, RFC 3339: the file's modification time (ADR 0019, 2026-12-05 amendment). */
	readonly updated_at?: string;
	readonly body?: BundleBody;
	/** Anything else, by the source's field name. */
	readonly fields?: Readonly<Record<string, unknown>>;
}

/** A person as the source shows them. No email key: the mapping decides what reaches the project. */
export interface BundlePerson {
	readonly kind: "person";
	readonly id: string;
	readonly name?: string;
	readonly handle?: string;
}

export interface BundleComment {
	readonly kind: "comment";
	readonly id: string;
	/** The issue's `id`. */
	readonly issue: string;
	readonly author?: string;
	readonly created_at?: string;
	readonly body?: BundleBody;
	/** The comment it answers, for threads. */
	readonly parent?: string;
}

export interface BundleAttachment {
	readonly kind: "attachment";
	readonly id: string;
	readonly issue: string;
	readonly title?: string;
	readonly url?: string;
	/** A path inside the bundle's folder, with its SHA-256. */
	readonly file?: string;
	readonly sha256?: string;
}

export type BundleRecord =
	| BundleIssue
	| BundleMilestone
	| BundleDocument
	| BundlePerson
	| BundleComment
	| BundleAttachment;

export type BundleRecordKind = BundleRecord["kind"];

/**
 * Every key each record kind may hold, the required ones first (ADR 0019's table, with the 2026-12-05 amendment's
 * `updated_at` on documents). A key outside these is refused, so a typo is caught instead of dropped.
 */
export const BUNDLE_RECORD_KEYS: Readonly<
	Record<
		BundleRecordKind,
		{ readonly required: readonly string[]; readonly optional: readonly string[] }
	>
> = {
	issue: {
		required: ["kind", "id", "title", "status"],
		optional: [
			"key",
			"priority",
			"type",
			"labels",
			"assignee",
			"delegate",
			"created_at",
			"updated_at",
			"due",
			"estimate",
			"parent",
			"milestone",
			"relations",
			"body",
			"criteria",
			"done_criteria",
			"fields",
			"url",
			"archived",
		],
	},
	milestone: {
		required: ["kind", "id", "title"],
		optional: ["status", "due", "body", "fields"],
	},
	document: {
		required: ["kind", "id", "title"],
		optional: ["path", "series_id", "status", "date", "updated_at", "body", "fields"],
	},
	person: { required: ["kind", "id"], optional: ["name", "handle"] },
	comment: {
		required: ["kind", "id", "issue"],
		optional: ["author", "created_at", "body", "parent"],
	},
	attachment: {
		required: ["kind", "id", "issue"],
		optional: ["title", "url", "file", "sha256"],
	},
};

/**
 * `shipfr import check <bundle>` (ADR 0019, SHIP-293.2): reads a bundle and checks every line against the published
 * schema (`IMPORT_BUNDLE_SCHEMA`) and the rules one line can't say, writing nothing.
 */
export interface CheckImportBundleInput {
	readonly scope: Scope;
	/** The bundle: a `.jsonl` file, or a folder holding `bundle.jsonl`, relative to `scope.cwd`. */
	readonly bundle: string;
}

/** One problem of a bundle, at its 1-based line. */
export interface BundleProblem extends Diagnostic {
	readonly line: number;
	/** What the line is, when that much could be read: the header or a record kind. */
	readonly kind: BundleRecordKind | "header" | null;
	/** The record's `id`, when it has a string one. */
	readonly record: string | null;
	/** The key the problem is about, as a path into the line (`source.name`, `relations[1].target`). */
	readonly key?: string;
}

/** The bundle file a check or an import read. */
export interface ImportBundleSummary {
	/** The bundle file's real path. */
	readonly path: string;
	/**
	 * `sha256:` over `bundle.jsonl` and each file under `files/` beside it: for each, sorted by path, its path, a line
	 * feed, its hexadecimal SHA-256 and a line feed (ADR 0019, as the Backlog.md source's revision).
	 */
	readonly revision: string;
	/** How many lines the bundle has, blank ones included. */
	readonly lines: number;
	/** How many files `files/` holds. */
	readonly files: number;
}

/** What `import check` found. */
export interface BundleCheck {
	readonly bundle: ImportBundleSummary;
	/** The header's `source`, when line 1 is a valid header. */
	readonly source: ImportBundleHeader["source"] | null;
	/** How many records of each kind the bundle holds, valid or not, in the schema's order. */
	readonly counts: readonly { readonly kind: BundleRecordKind; readonly records: number }[];
	/** Every problem in line order, at most `BUNDLE_PROBLEMS_SHOWN`; `errors` and `warnings` count them all. */
	readonly problems: readonly BundleProblem[];
	readonly errors: number;
	readonly warnings: number;
	/** True when there were more problems than `problems` lists. */
	readonly truncated: boolean;
	/** True when there is no error; warnings don't count. */
	readonly valid: boolean;
}

/** The most problems a check lists. */
export const BUNDLE_PROBLEMS_SHOWN = 1000;

/** The largest `bundle.jsonl` ShipFR reads by default, in bytes: `limits.import_bytes` sets it (ADR 0033). */
export const BUNDLE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * `shipfr import bundle <bundle>` (ADR 0019, SHIP-293.5): a converter's bundle into a project, through the config file
 * `.shipfr/imports/<name>.md` and the pipeline `import backlog-md` uses. `init` writes the config file pre-filled and
 * never over one; `dry_run` plans and writes nothing; `apply` writes the plan once, only while the bundle and the config
 * file still have the revisions the dry run printed; `verify` compares the project with the plan.
 */
export interface ImportBundleInput extends SecretAllowance {
	readonly scope: Scope;
	/** A bundle file, or a folder holding `bundle.jsonl`, relative to `scope.cwd`. */
	readonly bundle: string;
	readonly mode: BundleImportMode;
	/** The config file's name, `.shipfr/imports/<name>.md`; the header's `source.name` when absent. */
	readonly name?: string;
	/** For `apply`, required: the bundle's revision the dry run printed (`conflict.source_changed` otherwise). */
	readonly source_revision?: string;
	/** For `apply`, required: the config file's revision the dry run printed (`conflict.config_changed` otherwise). */
	readonly config_revision?: string;
	/** For `apply` into a project in use, required: the plan's revision the dry run printed (`conflict.target_changed`). */
	readonly plan_revision?: string;
}

export type BundleImportMode = "init" | "dry_run" | "apply" | "verify";

/** The readers `importFile` has: a CSV or JSON file (SHIP-293.4), or Markdown (ADR 0034). */
export const IMPORT_FILE_READERS = ["csv", "json", "markdown"] as const;
export type ImportFileReader = (typeof IMPORT_FILE_READERS)[number];

/**
 * `importFile` (ADR 0019 section 3, SHIP-293.4; ADR 0034 for `markdown`): a CSV or JSON file, or Markdown, into a
 * project through `.shipfr/imports/<name>.md` and its `columns`, `paths` or `keys`, on the bundle's pipeline. Its modes,
 * revisions and answers are `importBundle`'s.
 */
export interface ImportFileInput extends SecretAllowance {
	readonly scope: Scope;
	readonly reader: ImportFileReader;
	/** The file, or for `markdown` the folder or file, to read, relative to `scope.cwd`. */
	readonly file: string;
	readonly mode: BundleImportMode;
	/** The config file's name, `.shipfr/imports/<name>.md`; the reader's (`csv`, `json`, `markdown`) when absent. */
	readonly name?: string;
	readonly source_revision?: string;
	readonly config_revision?: string;
	readonly plan_revision?: string;
}

/** A column (CSV) or path (JSON) of the file as `--init` lists it (SHIP-293.4). */
export interface ImportFileColumn {
	readonly name: string;
	/** What the config file maps it to: a target, or `"?"`. */
	readonly target: string;
	/** How many records give it a value. */
	readonly records: number;
	/** Up to three sample values, shortened: shown, never written into the config file. */
	readonly samples: readonly string[];
}

/** A bundle as an import result summarises it. */
export interface BundleImportSource extends ImportBundleSummary {
	/** The header's `source.name`, `title`, `converter` and `exported_at`. */
	readonly name: string;
	readonly title: string | null;
	readonly converter: string | null;
	readonly exported_at: string | null;
	/** For `markdown`: each entry under the source the reader did not read (a symbolic link), by path, with why. */
	readonly skipped?: readonly ImportSkippedEntry[];
}

/** An entry of a Markdown source left unread, relative to the source folder, and why. */
export interface ImportSkippedEntry {
	readonly path: string;
	readonly reason: string;
}

/** A value the config leaves undecided (`"?"`) or doesn't place, and how many records hold it. */
export interface ImportConfigGap {
	/** The config key: `statuses`, `priorities` or `types`, or another key a `"?"` is under. */
	readonly key: string;
	/** The source's value; null for a `"?"` of a key that takes one value (`ids: "?"`). */
	readonly value: string | null;
	readonly records: number;
}

/** The config file as an import result names it. */
export interface ImportConfigFile {
	/** Relative to the project root: `.shipfr/imports/<name>.md`. */
	readonly path: string;
	readonly revision: string;
}

/** What `--init` did: wrote the config file, or found one and compared it with the bundle, writing nothing. */
export interface BundleImportInit {
	readonly mode: "init";
	readonly project: ImportProject;
	readonly source: BundleImportSource;
	readonly config: ImportConfigFile;
	/** True when this run wrote the file; false when it was there and was left as it is. */
	readonly created: boolean;
	/** Values written as `"?"` (or, for a file that was there, still `"?"`) for a person to decide. */
	readonly undecided: readonly ImportConfigGap[];
	/** For a file that was there: values the bundle holds that the config doesn't place. */
	readonly unmapped: readonly ImportConfigGap[];
	/** For a file that was there: values the config maps that the bundle no longer holds. */
	readonly stale: readonly ImportConfigGap[];
	/** CSV or JSON (SHIP-293.4): every column or path of the file, with what the config maps it to. */
	readonly columns?: readonly ImportFileColumn[];
}

/** What a bundle's dry run found: the plan's report, with the config file it was made from. */
export interface BundleImportReport extends ImportReport<BundleImportSource> {
	readonly config: ImportConfigFile & {
		readonly undecided: readonly ImportConfigGap[];
		readonly unmapped: readonly ImportConfigGap[];
	};
	/** True when an import from this config started and never finished: `--apply` resumes it. */
	readonly resumes: boolean;
}

/** What a bundle's `--apply` did. */
export interface BundleImportApplied extends Omit<BacklogImportApplied, "source"> {
	readonly source: BundleImportSource;
	/** The config file after the import, which holds the origin. */
	readonly config: ImportConfigFile;
}

/** What a bundle's `--verify` found: level 1 only, since a bundle is its own source. */
export interface BundleImportCheck extends Omit<BacklogImportCheck, "source"> {
	readonly source: BundleImportSource;
	readonly config: ImportConfigFile;
	/** For `markdown`: what of the source the check can't compare because it was never read (`unread`). */
	readonly lossy?: readonly ImportLossy[];
}

/** What `importBundle` answers, told apart by `mode`. */
export type BundleImportResult =
	| BundleImportInit
	| BundleImportReport
	| BundleImportApplied
	| BundleImportCheck;

/**
 * `shipfr export bundle` (SHIP-315.1, decision-48 9-A): a project written as an import bundle, so other tools read its
 * records and a ShipFR import of it round-trips. Reads only: nothing in the project is written.
 */
export interface ExportBundleInput {
	readonly scope: Scope;
}

/** Something of the project the bundle format can't hold, or holds only in another form. */
export interface ExportNotHeld {
	readonly item: ExportNotHeldItem;
	readonly message: string;
	/** How many records or files it is about. */
	readonly records: number;
	/** Up to `EXPORT_EXAMPLES_SHOWN` of them, by ID or path, in the bundle's order. */
	readonly examples: readonly string[];
}

export type ExportNotHeldItem =
	| "workflow"
	| "uid"
	| "fields"
	| "criteria_in_body"
	| "unresolved_link"
	| "comment_detail"
	| "orphan_comment"
	| "execution"
	| "project_settings"
	| "skipped_document"
	| "unreadable_file";

/** The most examples one not-held item lists. */
export const EXPORT_EXAMPLES_SHOWN = 5;

/** What `exportBundle` answers: the bundle's text, and what it holds and doesn't. */
export interface BundleExport {
	readonly project: ImportProject;
	/** The bundle, UTF-8 JSON Lines: the header, then one record per line, each line ended by a line feed. */
	readonly bundle: string;
	/** `sha256:` over the bundle's UTF-8 bytes; the same project gives the same bundle. */
	readonly revision: string;
	/** The bundle's size in UTF-8 bytes. */
	readonly bytes: number;
	readonly lines: number;
	/** How many records of each kind it holds, in the schema's order. */
	readonly counts: readonly { readonly kind: BundleRecordKind; readonly records: number }[];
	/** What the bundle can't hold, in a fixed order; empty when it holds everything. */
	readonly not_held: readonly ExportNotHeld[];
}
