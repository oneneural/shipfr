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
