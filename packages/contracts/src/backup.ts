import type { Outcome, Scope } from "./api.ts";
import type { ExportFileRole, ExportSkipped } from "./export-archive.ts";
import type { ImportProject } from "./import.ts";

// `shipfr backup create` and `backup list` (ADR 0032, SHIP-345.3): one project and its runtime state in one zip, the
// ADR 0025 archive under the project's top folder and the runtime part under `shipfr-backup/`.

/** `backup.json`'s format version: it stays 1 while keys are only added (ADR 0032). */
export const BACKUP_FORMAT_VERSION = 1;

/** The backup's second top folder, beside the project's. */
export const BACKUP_PART = "shipfr-backup";

/** The backup's manifest, in `shipfr-backup/`. */
export const BACKUP_MANIFEST_NAME = "backup.json";

/** The project's runtime rows, in `shipfr-backup/`. */
export const BACKUP_RUNTIME_NAME = "runtime.json";

/** The review key's 32 bytes, in `shipfr-backup/` unless the backup was made without it. */
export const BACKUP_KEY_NAME = "review.key";

/** The data folder's folder of backups (mode 0700), made by the first backup. */
export const BACKUPS_FOLDER = "backups";

/** The largest `backup.json` `backup list` reads; a larger one lists as unreadable. */
export const BACKUP_MANIFEST_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The longest entry name a restore reads (ADR 0032): 1,024 bytes in UTF-8 (macOS's `PATH_MAX`, so a restored path fits
 * every system ShipFR runs on, with room for the target folder), 64 levels and 255 bytes a level (`NAME_MAX`). A backup
 * skips a file whose name in the zip (`<root>/<path>`) is longer, as `name_too_long`, so it never makes one that can't
 * restore; the zip reader refuses one with `unsafe_entry`.
 */
export const BACKUP_NAME_MAX_BYTES = 1024;
export const BACKUP_NAME_MAX_DEPTH = 64;
export const BACKUP_SEGMENT_MAX_BYTES = 255;

/** The note a backup holding the key carries (ADR 0032). */
export const BACKUP_KEY_NOTE =
	"This backup holds the key that seals approvals: keep it like a password";

/** What a backup never holds, always listed in `backup.json` with why. */
export type BackupLeftOutItem =
	| "claim_holders"
	| "holder_tokens"
	| "receipts"
	| "journal"
	| "runner_checkins"
	| "decisions"
	| "activity"
	| "search_index"
	| "machine_paths"
	| "browser_key"
	| "service"
	| "git"
	| "other_mount_files"
	| "bound_repository_documents";

/** Each left-out item and why, in `backup.json`'s order (ADR 0032). */
export const BACKUP_LEFT_OUT: Readonly<Record<BackupLeftOutItem, string>> = {
	claim_holders:
		"Which process holds a claim is this machine's (runtime.sqlite); a restored project has no live claim.",
	holder_tokens:
		"Holder tokens are secrets of the processes that hold claims here; only their SHA-256 is in runtime.json.",
	receipts: "Receipts of keyed writes are kept 7 days for retries on this machine.",
	journal:
		"The write journal holds writes in flight on this machine; an open entry's file is backed up as it was read.",
	runner_checkins: "Runner check-ins are this machine's runners'.",
	decisions:
		"Which reviews and controls were given, and which attempts were started, on this machine (runtime.sqlite) is its own record; their files are in the backup.",
	activity: "Activity (activity.sqlite) is this machine's log of changes, kept for 90 days.",
	search_index:
		"The search index (index.sqlite) is rebuilt from the files on the machine that reads them.",
	machine_paths:
		"Where the project, its bound repositories and its executions' work trees are on this machine; the restore asks where.",
	browser_key:
		"The web app's browser key seals two preferences; the web app makes a new one, and they reset.",
	service: "The local service's address, token and settings are this machine's.",
	git: "Git history and metadata are not project files; the backup holds the files as they are on disk.",
	other_mount_files:
		"Files in documentation mounts that are neither documents nor images (.png, .jpg, .jpeg, .gif, .webp) are left out.",
	bound_repository_documents:
		"Documents in bound repositories are referenced, not mounted, so they stay in those repositories; bindings lists their keys.",
};

/** One item of `left_out`: an open journal entry adds one `journal` item naming its issue. */
export interface BackupLeftOut {
	readonly what: BackupLeftOutItem;
	readonly why: string;
	/** For an open journal entry: the issue's ID, or the file it writes when it isn't an issue. */
	readonly issue?: string;
}

/** What a link of the project is (ADR 0032, the link audit). */
export type BackupLinkKind =
	| "blocked_by"
	| "related"
	| "duplicate_of"
	| "parent_uid"
	| "milestone_uid"
	| "epic_uid"
	| "cycle_uid"
	| "release_uid"
	| "shipped"
	| "issue_uid"
	| "execution"
	| "document"
	| "body_link"
	| "wiki_link"
	| "image"
	| "repository";

/** How a link stood on the source: ADR 0013's disclosures for another project's issue. */
export type BackupLinkState =
	| "resolved"
	| "unresolved"
	| "archived"
	| "unavailable"
	| "not_registered";

/** Another project's issue, as ADR 0013 maps it. */
export interface BackupLinkMapping {
	readonly project_uid: string;
	readonly issue_uid: string;
}

/** One link of the project. */
export interface BackupLink {
	readonly kind: BackupLinkKind;
	/** The linking file, relative to the project root. */
	readonly from: string;
	/** A UID, ADR 0013's mapping, a path, a wiki link's target as written, or a repository key. */
	readonly to: string | BackupLinkMapping;
	readonly at_source: BackupLinkState;
}

/** Why a link leaves the backup: what it names is not in it. */
export type BackupLeavingReason =
	/** Another project's issue. */
	| "other_project"
	/** A bound repository, whose documents stay in it. */
	| "bound_repository"
	/** An image larger than `MAX_IMAGE_BYTES`. */
	| "too_large"
	/** An image outside the project root. */
	| "outside_root"
	/** An image reached through a symbolic link. */
	| "symlink"
	/** A file the backup skipped (`skipped` says why). */
	| "skipped";

/** A link the dry run lists: one whose target the backup doesn't carry. */
export interface BackupLinkLeaving extends BackupLink {
	readonly why: BackupLeavingReason;
}

/** How a review or a request's resolution was sealed, checked on the source (ADR 0026). */
export type BackupSealState = "verified" | "no_seal" | "bad_seal" | "no_key" | "invalid";

export interface BackupSeal {
	/** Relative to the project root. */
	readonly path: string;
	/** The file's `id`; null when it has none. */
	readonly id: string | null;
	readonly seal: BackupSealState;
}

/** Counts of the runtime part's rows. */
export interface BackupRuntimeCounts {
	readonly claims: number;
	readonly claim_epochs: number;
	readonly executions: number;
	readonly agents: number;
}

/** Whether the backup holds the review key, and its fingerprint: never the key. */
export interface BackupKeyState {
	readonly included: boolean;
	/** The first 16 hexadecimal digits of the key's SHA-256; null when the key isn't included. */
	readonly key_id: string | null;
}

/** `shipfr-backup/backup.json` (ADR 0032). Keys are written in this order. */
export interface BackupManifest {
	readonly shipfr_backup: typeof BACKUP_FORMAT_VERSION;
	readonly shipfr_version: string;
	/** When the runtime rows were read, RFC 3339 UTC to the second. */
	readonly created_at: string;
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
	};
	readonly root: string;
	/** The content part's `shipfr-export.json` `revision`. */
	readonly content_revision: string;
	readonly runtime: {
		/** Hexadecimal, of `runtime.json`'s bytes. */
		readonly sha256: string;
		readonly schema: number;
		readonly counts: BackupRuntimeCounts;
	};
	readonly review_key: BackupKeyState;
	readonly registry: { readonly archived_at: string | null };
	/** The descriptor's repository keys, sorted. */
	readonly bindings: readonly string[];
	readonly links: readonly BackupLink[];
	readonly seals: readonly BackupSeal[];
	readonly left_out: readonly BackupLeftOut[];
}

/** A row of `runtime.sqlite`, by its columns' names and values. */
export type BackupRow = Readonly<Record<string, string | number | null>>;

/** An agent profile a claim or an execution names, as `agents.json` stores it. */
export interface BackupAgent {
	readonly name: string;
	readonly added_at: string;
	readonly client?: string;
	readonly notes?: string;
}

/** `shipfr-backup/runtime.json` (ADR 0032). Keys are written in this order; rows sorted by their primary keys. */
export interface BackupRuntime {
	readonly runtime_schema: number;
	/** Zero or one row: none for a project at epoch 1. */
	readonly claim_epochs: readonly BackupRow[];
	/** Every claim row, ended ones too; `holder` is a token's SHA-256, never a token. */
	readonly claims: readonly BackupRow[];
	/** Every execution row; `worktree_path` and `common_dir` are always null. */
	readonly executions: readonly BackupRow[];
	readonly agents: readonly BackupAgent[];
}

export interface CreateBackupInput {
	readonly scope: Scope;
	/** Put the review key in the backup; true when omitted. */
	readonly review_key?: boolean;
	/** List what the backup would hold and every link leaving it, and write nothing. */
	readonly dry_run?: boolean;
}

/** `backup create --output`: only the CLI's own process takes a path (ADR 0032, ADR 0025). */
export interface WriteBackupInput extends CreateBackupInput {
	/** The backup to write, absolute; never replaced when it exists. */
	readonly output?: string;
}

/** What `backup create` wrote, or would write with `dry_run`. */
export interface BackupCreated {
	readonly project: ImportProject;
	readonly dry_run: boolean;
	/** The backup's absolute path; null for a dry run. */
	readonly path: string | null;
	/** Its size in bytes; null for a dry run. */
	readonly size: number | null;
	readonly created_at: string;
	readonly content_revision: string;
	/** How many files of each role, every role in `EXPORT_FILE_ROLES`'s order. */
	readonly counts: readonly { readonly role: ExportFileRole; readonly files: number }[];
	readonly runtime: BackupRuntimeCounts;
	readonly review_key: BackupKeyState;
	readonly skipped: readonly ExportSkipped[];
	readonly left_out: readonly BackupLeftOut[];
	/** Every link whose target the backup doesn't carry, sorted as `links`. */
	readonly links_leaving: readonly BackupLinkLeaving[];
}

/** One file of `backups/`, read from its `backup.json` without unpacking the rest. */
export interface BackupListed {
	/** The file's name in `backups/`. */
	readonly name: string;
	readonly path: string;
	readonly size: number;
	/** From `backup.json`; null when the file isn't a readable backup. */
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
	} | null;
	readonly created_at: string | null;
	readonly review_key: boolean | null;
	/** Why the file isn't a readable backup; null when it is. */
	readonly problem: string | null;
}

/** `backup list`: the data folder's backups, newest first. */
export interface BackupList {
	/** The `backups/` folder, absolute. */
	readonly folder: string;
	readonly backups: readonly BackupListed[];
}

/**
 * Writes a backup to a path the CLI's caller names. Beside `ShipfrApi`, like `ArchiveExporter`: only the process
 * that asked writes it, never the service (ADR 0032).
 */
export interface BackupWriter {
	writeBackup(input: WriteBackupInput): Promise<Outcome<BackupCreated>>;
}
