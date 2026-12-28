import type { Outcome, Scope } from "./api.ts";
import type { ImportProject } from "./import.ts";

// `shipfr export archive` (SHIP-315.2, ADR 0025): a project as one zip archive of its files, byte for byte, with a
// manifest, `shipfr-export.json`, that a person or another tool can check.

/** The manifest's format version: it stays 1 while keys are only added (ADR 0025). */
export const EXPORT_MANIFEST_VERSION = 1;

/** The manifest's name, in the archive's top folder beside `.shipfr/`. */
export const EXPORT_MANIFEST_NAME = "shipfr-export.json";

/** The largest file the archive takes by default (`limits.asset_bytes`, ADR 0033); a larger one is skipped (`too_large`). */
export const EXPORT_FILE_MAX_BYTES = 64 * 1024 * 1024;

/** The most entries (files, folders and the manifest) a zip without ZIP64 holds. */
export const EXPORT_MAX_ENTRIES = 65_535;

/** The most bytes a zip without ZIP64 holds, including its headers. */
export const EXPORT_MAX_BYTES = 0xffff_ffff;

/** What a file in the archive is, from where it is in the project. */
export type ExportFileRole =
	| "descriptor"
	| "issue"
	| "milestone"
	| "workflow"
	| "comment"
	| "review"
	| "evidence"
	| "git_link"
	| "execution"
	| "import"
	| "document"
	| "image"
	| "other";

export const EXPORT_FILE_ROLES: readonly ExportFileRole[] = [
	"descriptor",
	"issue",
	"milestone",
	"workflow",
	"comment",
	"review",
	"evidence",
	"git_link",
	"execution",
	"import",
	"document",
	"image",
	"other",
];

/** One file in the archive, as the manifest lists it. */
export interface ExportManifestFile {
	/** Relative to the archive's top folder (the project root), `/`-separated; a document's in NFC, as `doc list` gives it. */
	readonly path: string;
	readonly role: ExportFileRole;
	readonly size: number;
	/** The hexadecimal SHA-256 of the bytes: ShipFR's revision of the file is `sha256:` and this. */
	readonly sha256: string;
}

/** Why a file the export found is not in the archive. */
export type ExportSkipReason =
	/** A symbolic link, never followed: under `.shipfr/`, or out of its mount. */
	| "symlink"
	/** Not a regular file or a folder, such as a pipe or a socket. */
	| "not_regular"
	/** Larger than `limits.asset_bytes`, or an image larger than `limits.image_bytes` (ADR 0033). */
	| "too_large"
	/** It couldn't be opened, such as for want of permission. */
	| "unreadable"
	/** A picture an issue, a comment or another record shows, which the exclusions of its mount leave out. */
	| "excluded"
	/** A backup only: its name in the zip is longer than a restore reads (`BACKUP_NAME_MAX_BYTES` and the rest). */
	| "name_too_long"
	/** A backup only: a restore refuses its name, such as one with a backslash, a control character or a byte order mark. */
	| "name_not_restorable";

/** What makes a restore refuse a name in a backup's zip (`restore.invalid_backup`'s `problem`, SHIP-493). */
export type BackupNameProblem =
	| "name_too_long"
	| "backslash"
	| "absolute"
	| "control_character"
	| "byte_order_mark"
	| "dot_segment"
	| "empty_segment"
	| "git_folder";

export interface ExportSkipped {
	readonly path: string;
	readonly reason: ExportSkipReason;
	/** For `too_large`: the limit it is over, `image_bytes` or `asset_bytes`, and its value (ADR 0033). */
	readonly limit?: "image_bytes" | "asset_bytes";
	readonly max?: number;
	/** For `name_not_restorable`: what a restore refuses in the name. */
	readonly problem?: BackupNameProblem;
}

/** What an archive never holds, always listed in the manifest with why. */
export type ExportLeftOutItem =
	| "claims"
	| "search_index"
	| "activity"
	| "machine_paths"
	| "locks_and_journal"
	| "service"
	| "git"
	| "other_mount_files"
	| "bound_repository_documents";

/** Each left-out item and why, in the manifest's order. */
export const EXPORT_LEFT_OUT: Readonly<Record<ExportLeftOutItem, string>> = {
	claims:
		"Claims, executions' leases and holder tokens are this machine's runtime state (runtime.sqlite); an unpacked project starts with none.",
	search_index:
		"The search index (index.sqlite) is rebuilt from the files on the machine that reads them.",
	activity: "Activity (activity.sqlite) is this machine's log of changes, kept for 90 days.",
	machine_paths:
		"Where the project and its bound repositories are on this machine is in this machine's registry; register the unpacked folder with shipfr project add and bind repositories again with shipfr project bind.",
	locks_and_journal:
		"Project locks and the write journal are this machine's, and only while a write runs.",
	service: "The local service's address, token and settings are this machine's.",
	git: "Git history and metadata are not project files; the archive holds the files as they are on disk.",
	other_mount_files:
		"Files in documentation mounts that are neither documents nor images (.png, .jpg, .jpeg, .gif, .webp) are left out.",
	bound_repository_documents:
		"Documents in bound repositories are referenced, not mounted, so they stay in those repositories.",
};

/** `shipfr-export.json`: what the archive holds and what it leaves out (ADR 0025). Keys are written in this order. */
export interface ExportManifest {
	readonly shipfr_export: typeof EXPORT_MANIFEST_VERSION;
	readonly format: "archive";
	/** The ShipFR that wrote the archive. */
	readonly shipfr_version: string;
	/** The project's identity, from its descriptor. */
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
	};
	/** The archive's top folder: the project root folder's name. */
	readonly root: string;
	/** `sha256:` over each file's path, a line feed, its hexadecimal SHA-256 and a line feed, sorted by path. */
	readonly revision: string;
	/** Every file in the archive but the manifest, sorted by path. */
	readonly files: readonly ExportManifestFile[];
	/** Files found and not archived, sorted by path. */
	readonly skipped: readonly ExportSkipped[];
	readonly left_out: readonly { readonly what: ExportLeftOutItem; readonly why: string }[];
}

export interface ExportArchiveInput {
	readonly scope: Scope;
	/** The archive to write, absolute; `<scope.cwd>/<root>.zip` when omitted. Never replaced when it exists. */
	readonly output?: string;
}

/** What `export archive` wrote. */
export interface ArchiveExport {
	readonly project: ImportProject;
	/** The archive's absolute path. */
	readonly output: string;
	/** The archive's size in bytes. */
	readonly bytes: number;
	/** The manifest's `revision`. */
	readonly revision: string;
	readonly root: string;
	/** How many files of each role, every role in `EXPORT_FILE_ROLES`'s order. */
	readonly counts: readonly { readonly role: ExportFileRole; readonly files: number }[];
	/** The files' bytes added up, before compression. */
	readonly file_bytes: number;
	readonly skipped: readonly ExportSkipped[];
	readonly left_out: readonly ExportLeftOutItem[];
}

/**
 * Writes a project's archive. Beside `ShipfrApi`, like `ImageReader`: only the process that asked writes the file,
 * never the service, so no HTTP route or MCP tool writes a path its caller names (ADR 0025).
 */
export interface ArchiveExporter {
	exportArchive(input: ExportArchiveInput): Promise<Outcome<ArchiveExport>>;
}
