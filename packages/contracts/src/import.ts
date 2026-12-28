import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { SecretAllowance } from "./secrets.ts";

/**
 * The Backlog.md import (ADR 0017, "The Backlog.md import"): `shipfr import backlog <folder>` with `--dry-run` reports
 * what the import would write into a project, writing nothing; `--apply` writes it, once, into an empty project;
 * `--verify` maps every imported record back to Backlog.md form and compares it with the source, writing nothing.
 */
export interface ImportBacklogInput extends SecretAllowance {
	readonly scope: Scope;
	/**
	 * The Backlog.md folder (the one holding `tasks/` and the rest, with `config.yml` inside or Backlog.md 1.57's
	 * `backlog.config.yml` beside it), or the project's root holding `backlog.config.yml`, relative to `scope.cwd`.
	 */
	readonly folder: string;
	readonly mode: ImportMode;
	/**
	 * For `apply`, required: the source revision the dry run reported. The import is refused when the source no longer
	 * has it (`conflict.source_changed`), so it writes exactly what the dry run said.
	 */
	readonly source_revision?: string;
	/**
	 * For `apply` into a project in use, required: the plan's revision the dry run reported (`plan_revision`). A plan that
	 * moved since, because the project changed, is refused (`conflict.target_changed`). Without it the project must be
	 * empty (SHIP-293.3).
	 */
	readonly plan_revision?: string;
	/**
	 * Only the finished tasks an earlier import left out (SHIP-582): with `dry_run` or `apply`, plans the tasks of the
	 * source's `completed/` folder that the project doesn't have, for a project imported before that folder was read.
	 * Writes no file that is there. `apply` then needs `plan_revision` too.
	 */
	readonly completed?: boolean;
	/** Who imports, for `apply`, named in its change event and the activity log, never written to a file (ADR 0024). */
	readonly actor?: string;
}

/** `dry_run` plans and writes nothing; `apply` writes the plan; `verify` checks a finished import against the source. */
export type ImportMode = "dry_run" | "apply" | "verify";

/** What `importBacklog` answers, told apart by `mode`. */
export type BacklogImportResult = BacklogImportReport | BacklogImportApplied | BacklogImportCheck;

/** The project an import result is about. */
export interface ImportProject {
	readonly uid: string;
	readonly key: string | null;
	readonly name: string | null;
	readonly path: string;
}

/** The source an import result is about. */
export interface ImportSourceSummary {
	/** The source folder's real path. */
	readonly folder: string;
	/** `sha256:` over each file's path and SHA-256, sorted by path (ADR 0017, Repeat rules). */
	readonly revision: string;
	/** How many files were read. */
	readonly files: number;
	/**
	 * What the folder holds that the import doesn't read, by path (SHIP-582): nothing of it is imported. Absent only in
	 * the answer of a service that predates it.
	 */
	readonly skipped?: readonly BacklogSkippedEntry[];
}

/** A file or folder of a Backlog.md folder the import doesn't read, relative to the source folder, and why. */
export interface BacklogSkippedEntry {
	/** A folder's path ends in `/`; it stands for everything under it. */
	readonly path: string;
	readonly reason: string;
	/** How many files it holds; 1 for a file. Null when that can't be told (a link to a folder, one that can't be read). */
	readonly files: number | null;
	/** How many of them are Markdown (`.md` or `.markdown`, in any case); null when that can't be told. */
	readonly markdown: number | null;
}

/**
 * The origin the import records in the descriptor's `extensions.backlog.import` (ADR 0017, Repeat rules): the source's
 * revision, when it started and finished, and how many records of each kind it wrote.
 */
export interface ImportOrigin {
	readonly source_revision: string;
	readonly started_at: string;
	/** Null while the import has not finished (a run that stopped mid-way, which the next `--apply` resumes). */
	readonly completed_at: string | null;
}

/** What `--apply` did. */
export interface BacklogImportApplied {
	readonly mode: "apply";
	readonly project: ImportProject;
	readonly source: ImportSourceSummary;
	readonly origin: ImportOrigin;
	/** True when it finished an import a stopped run had started, writing only the files that were missing. */
	readonly resumed: boolean;
	readonly counts: readonly ImportCount[];
	/** The workflow file it wrote and set, when it wrote one. */
	readonly workflow: string | null;
	/** Every file of the plan, in the order written. */
	readonly files: readonly ImportPlannedFile[];
	/** How many files this run wrote; on a resume, the rest were already there with the planned bytes. */
	readonly written: number;
	/** With `completed`: what the added tasks leave to do by hand. */
	readonly completed?: BacklogCompletedAddition;
}

/** What the dry run and the import say besides the plan when they add only the finished tasks left out (SHIP-582). */
export interface BacklogCompletedAddition {
	/**
	 * The source has neither the revision the import recorded nor that revision with `completed/` left out: it changed
	 * since, so whether that import read `completed/` can't be told.
	 */
	readonly source_changed: boolean;
	/** How many tasks of `completed/` the project has already; none of them is written. */
	readonly present: number;
	/** Tasks of `completed/` that can't be brought in, since another file of the source has the same ID. */
	readonly left_out: readonly BacklogSharedId[];
	/** Links from issues the project had to tasks of `completed/`: no existing issue is edited, so a person makes them. */
	readonly links: readonly BacklogMissingLink[];
}

/** A task of `completed/` whose ID other files of the source have too. */
export interface BacklogSharedId {
	readonly record: string;
	readonly source: string;
	readonly others: readonly string[];
}

/** A link the source has from an issue the project holds to a task of `completed/`, and the issue doesn't. */
export interface BacklogMissingLink {
	readonly record: string;
	/** The issue that lacks it, by its ID. */
	readonly issue: string;
	readonly field: "parent" | "blocked_by";
	readonly target: string;
	/** The ID the finished task has, or gets, in the project. */
	readonly target_issue: string;
}

/**
 * A level of the check (ADR 0019, "Verify in two levels"): `bundle`, shared, compares the project with what the plan
 * makes of the bundle; `source`, the reader's, compares the bundle with the source (Backlog.md: mapped back to
 * Backlog.md form, byte for byte).
 */
export type ImportCheckLevel = "bundle" | "source";

/**
 * What one compared item is: a source record, the descriptor's settings, the origin, or a `file` or folder of the source
 * that holds Markdown and isn't read (SHIP-582).
 */
export type ImportCheckKind = ImportRecordKind | "config" | "origin" | "file";

/**
 * One difference `--verify` found. At level `bundle`, between what the import makes of a bundle record and the
 * project's file: `field` is a frontmatter key (`extensions.<namespace>.<key>` for the extension), `body`, `folder` or
 * `record` (the record is missing on one side), or for the origin and settings the key compared. At level `source`,
 * between the bundle record mapped back to the source's form and the source record: `field` is the source's key.
 */
export interface ImportDifference {
	/** Which level of the check found it (ADR 0019): `bundle` (the project against the bundle) or `source`. */
	readonly level: ImportCheckLevel;
	readonly kind: ImportCheckKind;
	/** The record's Backlog.md ID; for a `file`, its path; null for the origin and settings. */
	readonly record: string | null;
	/** The source file, relative to the source folder; null when the record is only in the project. */
	readonly source: string | null;
	/** The project file, relative to the project root; null when the import made none. */
	readonly path: string | null;
	readonly field: string;
	/** What the source has, as JSON-ready data; null when it has nothing there. */
	readonly expected: unknown;
	/** What the imported record maps back to; null when it has nothing there. */
	readonly actual: unknown;
	/** For `body`: the first line (1-based, in the expected body) where the two differ. */
	readonly line?: number;
	readonly message: string;
}

/** How many records of a kind `--verify` compared, and how many differ. */
export interface ImportCheckCount {
	readonly kind: ImportRecordKind;
	readonly compared: number;
	readonly differing: number;
}

/** What `--verify` found. Zero differences prove nothing was lost (ADR 0017). */
export interface BacklogImportCheck {
	readonly mode: "verify";
	readonly project: ImportProject;
	readonly source: ImportSourceSummary;
	/** The origin the descriptor records; null when the project has none (nothing was imported). */
	readonly origin: ImportOrigin | null;
	/** The levels that ran, in order. */
	readonly levels: readonly ImportCheckLevel[];
	readonly counts: readonly ImportCheckCount[];
	readonly differences: readonly ImportDifference[];
	/** True when there is no difference. */
	readonly equal: boolean;
}

/** What a Backlog.md record is, by the folder it was read from. */
export type ImportRecordKind =
	/** A bundle's issue record (SHIP-293.5); Backlog.md's are `task`, `archived_task` and `draft`. */
	| "issue"
	| "task"
	| "archived_task"
	| "draft"
	| "milestone"
	| "archived_milestone"
	| "document"
	| "decision"
	/** A bundle's comment record, written as a comment file (SHIP-293.6). */
	| "comment";

/** What a count is of: a record kind the import writes, or one a bundle holds that it keeps out or links. */
export type ImportCountKind = ImportRecordKind | "person" | "attachment";

/** How many records of a kind the source holds, by their source status (`(none)` for a record without one). */
export interface ImportCount {
	readonly kind: ImportCountKind;
	readonly total: number;
	readonly statuses: Readonly<Record<string, number>>;
}

/**
 * An item ADR 0017 lists as not kept byte for byte ("What is not kept byte for byte"). The import's check compares
 * each after its change.
 */
export type ImportLossyItem =
	/** The file name follows ShipFR's `<id>-<slug>.md`. */
	| "file_name"
	/** Frontmatter key order, quoting and the block form of long values. */
	| "frontmatter_style"
	/** Backlog.md's `<!-- SECTION:...:BEGIN -->` marker lines are removed. */
	| "section_markers"
	/** Criteria IDs `#n` become `AC-n` and `DOD-n`. */
	| "criteria_ids"
	/** Headings inside a marked section move down one level, or two in a section that holds a level-1 heading. */
	| "headings_demoted"
	/** A priority ShipFR names otherwise (MoSCoW's Must, Should, Could, Later): the value as written stays in the extension. */
	| "priority"
	/** A leading `@` (or a second entry) is dropped from `assignee`; the list stays in the extension. */
	| "assignee"
	/** `updated_date` becomes the file's modification time; the original stays in the extension. */
	| "updated_date"
	/** `ordinal`: manual ordering has no meaning in ShipFR; kept in the extension. */
	| "ordinal"
	/** References to other tasks: kept in the extension, not shown. */
	| "task_references"
	/** `modified_files`: kept in the extension. */
	| "modified_files"
	/** A document's `type`: kept in the extension. */
	| "document_type"
	/** An archived task becomes Canceled (or an archived milestone done), flagged in the extension. */
	| "archived"
	/** A task of `completed/` keeps its own status; the folder it was in is not kept (SHIP-582). */
	| "completed"
	/** A draft becomes Backlog, flagged in the extension. */
	| "draft"
	/** Config settings with no meaning in ShipFR, which are not kept. */
	| "config_settings"
	/** `default_status` is kept in the extension, but new issues start in the workflow's first state. */
	| "default_status"
	/** The project key differs from `task_prefix`: the ID's key is replaced, the original kept in the extension. */
	| "id_key"
	/** A bundle's source key that doesn't fit the project takes the next number; the key stays in the extension (SHIP-293.5). */
	| "renumbered"
	/** A bundle's document without a path, whose ID can't name a file, gets a plain name made from it; the ID stays in the extension. */
	| "document_name"
	/** A plain-text body is written as the Markdown body as it is. */
	| "text_body"
	/** A relation type the config keeps in the extension (`relations: extension`) links nothing. */
	| "relation_extension"
	/** Attachments are kept as links in the extension; a file attachment is not copied. */
	| "attachment_link"
	/** Person records are used only through `people`: no person is written. */
	| "person"
	/** Comments are skipped (`comments: skip`). */
	| "comment"
	/** A field or relation type name that is not a plain key becomes one in the extension (`Story points` to `story_points`). */
	| "field_key"
	/** A field value frontmatter can't hold (a list of numbers or of mappings) is kept as its JSON text; a null is dropped. */
	| "field_value"
	/** A CSV or JSON record with no id or key takes its row or record number as its id (SHIP-293.4). */
	| "row_id"
	/** Columns or paths the config maps to `skip` are not imported (SHIP-293.4). */
	| "skipped"
	/** Markdown text before the first split point (a heading or task item), or between them, is not imported (ADR 0034). */
	| "preamble"
	/** An entry of a Markdown source the reader doesn't read, such as a symbolic link (ADR 0034). */
	| "unread";

/** One file the import would write, relative to the project's root. */
export interface ImportPlannedFile {
	readonly path: string;
	readonly kind: ImportRecordKind | "workflow";
	/** The record's ID in ShipFR (`SHIP-13.7`, `m-0`, `decision-33`); null for the workflow file. */
	readonly id: string | null;
	/** The UID written (issues and milestones, ADR 0017 call 2); null for documents and the workflow file. */
	readonly uid: string | null;
	/** The Backlog.md file it comes from, relative to the source folder; null for the workflow file. */
	readonly source: string | null;
	/** The state or status written: an issue's workflow slug, a milestone's `open` or `done`, a decision's status. */
	readonly status: string | null;
	/** The modification time the import sets (Backlog.md's `updated_date`, ADR 0017 call 3); null when none. */
	readonly modified_at: string | null;
	/** What in this record is not kept byte for byte. */
	readonly lossy: readonly ImportLossyItem[];
}

/** One Backlog.md key or section, where it goes in ShipFR and how many records have it. */
export interface ImportFieldMapping {
	readonly kind: "issue" | "task" | "milestone" | "document" | "decision" | "comment" | "config";
	/** The Backlog.md key or section (`status`, `## Implementation Plan`, `archive/tasks/`). */
	readonly from: string;
	/** Where it goes (`status`, `extensions.backlog.ordinal`, `body`). */
	readonly to: string;
	readonly records: number;
	/** `exact`: kept as it is; `changed`: kept in another form ADR 0017 lists; `extension`: kept only in `extensions.backlog`. */
	readonly kept: "exact" | "changed" | "extension";
}

/** One lossy item and how many records it touches. */
export interface ImportLossy {
	readonly item: ImportLossyItem;
	readonly message: string;
	readonly records: number;
	/** For `config_settings`: the settings not kept. For `document_name`: each ID and the path it got. */
	readonly values?: readonly string[];
}

/** A planned record that clashes with what the target project already holds. */
export interface ImportCollision {
	/** `path`: a planned issue, milestone or comment file is there; `uid`: a planned UID is already in the project (SHIP-293.3). */
	readonly kind:
		| "issue_id"
		| "milestone_id"
		| "document_path"
		| "record_id"
		| "workflow_file"
		| "path"
		| "uid";
	/** The clashing ID or UID, the path for `document_path` and `path`, or the file name for `workflow_file`. */
	readonly value: string;
	/** The planned file. */
	readonly path: string;
	/** What the project already has there: an issue's or milestone's file, or a document's path. */
	readonly existing: string;
}

/** A Backlog.md link that names no record of the source. It stays in `extensions.backlog` and is not linked. */
export interface ImportUnresolved {
	/** The record holding it (its Backlog.md ID). */
	readonly record: string;
	/** The source's name for the link: Backlog.md's `dependencies`, `parent_task_id`, ...; a bundle's `parent`, a relation type. */
	readonly field: string;
	readonly value: string;
}

/**
 * A `references` or `documentation` entry that is neither a task, decision nor doc ID: a workspace path or anything
 * else. A path that is a document of the target project's mounts becomes a `documents` entry.
 */
export interface ImportReference {
	readonly record: string;
	/** The relation type: Backlog.md's `documentation` or `references`, or a bundle's type the config makes `documents`. */
	readonly field: string;
	readonly value: string;
	/** True when it names a document of the target project, which `documents` then lists. */
	readonly resolves: boolean;
	/** The document's path in the project, when it resolves. */
	readonly document: string | null;
}

/** A record the import refuses or would write invalid, with why. Any one makes the dry run fail. */
export interface ImportInvalidRecord {
	/** The record's Backlog.md ID, when it could be read. */
	readonly record: string | null;
	readonly kind: ImportRecordKind | "workflow" | "config";
	/** The source file, relative to the source folder; null for the workflow file. */
	readonly source: string | null;
	/** The planned file, when there is one. */
	readonly path: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/** How each Backlog.md status maps to a state of the project's workflow. */
export interface ImportStatusMapping {
	readonly from: string;
	/** The state's slug; null when no state's label matches (`import.unmapped_status`). */
	readonly to: string | null;
}

/** What the dry run found: the plan, and everything about it a person should check before the import. */
export interface ImportReport<S extends { readonly revision: string } = BacklogImportSource> {
	readonly mode: "dry_run";
	readonly project: ImportProject;
	/** The source as its reader summarises it. */
	readonly source: S;
	readonly counts: readonly ImportCount[];
	readonly statuses: readonly ImportStatusMapping[];
	/** The workflow file the import writes and sets, when the project has none; null when it maps onto the project's. */
	readonly workflow: string | null;
	/** Every file it would write, in the order it would write them. */
	readonly files: readonly ImportPlannedFile[];
	readonly fields: readonly ImportFieldMapping[];
	readonly lossy: readonly ImportLossy[];
	readonly collisions: readonly ImportCollision[];
	readonly unresolved: readonly ImportUnresolved[];
	readonly references: readonly ImportReference[];
	readonly invalid: readonly ImportInvalidRecord[];
	/** Milestones whose issues are all finished: they import `open`, and a person closes them (ADR 0017 call 8). */
	readonly finished_milestones: readonly string[];
	/** True when the target project is empty as the import needs it: no issue, no milestone, no planned path, no origin. */
	readonly empty_target: boolean;
	/** What the project holds besides the import's own records; a project with issues, milestones or comments is in use. */
	readonly target: ImportTargetCounts;
	/** Each record with a source ID: the readable ID it gets, kept or renumbered, in write order (SHIP-293.3). */
	readonly ids: readonly ImportIdChoice[];
	/** A SHA-256 over the planned files and their revisions: what `apply` into a project in use must be given. */
	readonly plan_revision: string;
	/** True when every planned record passes ShipFR's validation and none is refused. */
	readonly valid: boolean;
}

/** How many records of each kind a project holds besides an import's own. */
export interface ImportTargetCounts {
	readonly issues: number;
	readonly milestones: number;
	readonly documents: number;
	readonly comments: number;
}

/** The readable ID a source record gets: its source key or ID kept, or the project's next. */
export interface ImportIdChoice {
	readonly kind: ImportRecordKind;
	/** The record's ID in the source. */
	readonly record: string;
	/** The source's readable key (its ID when it has none). */
	readonly from: string;
	readonly to: string;
	readonly kept: boolean;
}

/** A Backlog.md folder as the report summarises it. */
export interface BacklogImportSource extends ImportSourceSummary {
	/** The file the settings were read from, relative to the folder: `config.yml`, or `../backlog.config.yml` (Backlog.md 1.57). */
	readonly config: string;
	readonly project_name: string | null;
	readonly task_prefix: string | null;
}

/** What the Backlog.md dry run found. */
export interface BacklogImportReport extends ImportReport<BacklogImportSource> {
	/** With `completed`: what the plan of only the finished tasks says besides. */
	readonly completed?: BacklogCompletedAddition;
}
