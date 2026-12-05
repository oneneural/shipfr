import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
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

/** The largest `bundle.jsonl` ShipFR reads, in bytes. */
export const BUNDLE_MAX_BYTES = 64 * 1024 * 1024;
