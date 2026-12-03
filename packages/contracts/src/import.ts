import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";

/**
 * The Backlog.md import (ADR 0017, "The Backlog.md import"): `shipfr import backlog <folder> --dry-run` reads a
 * Backlog.md folder and reports what the import would write into a project, writing nothing.
 */
export interface ImportBacklogInput {
	readonly scope: Scope;
	/** The Backlog.md folder (the one holding `config.yml`, `tasks/` and the rest), relative to `scope.cwd`. */
	readonly folder: string;
	/** Only the dry run so far: it reads the source and the project and writes nothing. */
	readonly mode: "dry_run";
}

/** What a Backlog.md record is, by the folder it was read from. */
export type ImportRecordKind =
	| "task"
	| "archived_task"
	| "draft"
	| "milestone"
	| "archived_milestone"
	| "document"
	| "decision";

/** How many records of a kind the source holds, by their Backlog.md status (`(none)` for a record without one). */
export interface ImportCount {
	readonly kind: ImportRecordKind;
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
	/** Headings inside a marked section move down one level. */
	| "headings_demoted"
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
	/** A draft becomes Backlog, flagged in the extension. */
	| "draft"
	/** `config.yml` settings with no meaning in ShipFR, which are not kept. */
	| "config_settings"
	/** `default_status` is kept in the extension, but new issues start in the workflow's first state. */
	| "default_status"
	/** The project key differs from `task_prefix`: the ID's key is replaced, the original kept in the extension. */
	| "id_key";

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
	readonly kind: "task" | "milestone" | "document" | "decision" | "config";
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
	/** For `config_settings`: the settings not kept. */
	readonly values?: readonly string[];
}

/** A planned record that clashes with what the target project already holds. */
export interface ImportCollision {
	readonly kind: "issue_id" | "milestone_id" | "document_path" | "record_id" | "workflow_file";
	/** The clashing ID, the path for `document_path`, or the file name for `workflow_file`. */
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
	readonly field: "dependencies" | "parent_task_id" | "milestone" | "documentation" | "references";
	readonly value: string;
}

/**
 * A `references` or `documentation` entry that is neither a task, decision nor doc ID: a workspace path or anything
 * else. A path that is a document of the target project's mounts becomes a `documents` entry.
 */
export interface ImportReference {
	readonly record: string;
	readonly field: "documentation" | "references";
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
export interface BacklogImportReport {
	readonly mode: "dry_run";
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
		readonly path: string;
	};
	readonly source: {
		/** The source folder's real path. */
		readonly folder: string;
		/** `sha256:` over each file's path and SHA-256, sorted by path (ADR 0017, Repeat rules). */
		readonly revision: string;
		/** How many files were read. */
		readonly files: number;
		readonly project_name: string | null;
		readonly task_prefix: string | null;
	};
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
	/** True when every planned record passes ShipFR's validation and none is refused. */
	readonly valid: boolean;
}
