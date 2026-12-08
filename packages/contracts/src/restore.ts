import type { Outcome, Scope } from "./api.ts";
import type { BackupKeyState } from "./backup.ts";
import type { ImportProject } from "./import.ts";

// `shipfr backup restore` and `backup trust` (ADR 0032, SHIP-345.4): a backup restored into a new folder, registered
// with its runtime rows imported and its claim epoch moved on, and its review key trusted only by a person at a
// terminal, only for the reviews the backup carried as verified.

/** The data folder's folder of trusted review keys (mode 0700): `<key_id>.key` (0400) and `<key_id>.json`. */
export const REVIEW_KEYS_FOLDER = "review-keys";

/** The trust record's format version (ADR 0032's amendment to ADR 0026). */
export const TRUST_RECORD_VERSION = 1;

/** Who moved the claim epoch on in a restore: `claim_epochs.rotated_by`, with `reason: reset`. */
export const RESTORE_ROTATED_BY = "restore";

/** `dry_run` reads and checks the backup and says what a restore would do; `apply` restores. */
export type RestoreMode = "dry_run" | "apply";

/** HTTP `restoreBackup` and MCP `backup_restore`: the restore goes only into a new folder in the home (ADR 0032). */
export interface RestoreBackupInput {
	/** `cwd` is what `backup` is relative to. */
	readonly scope: Scope;
	/** The backup file, relative to `scope.cwd` or absolute; read, never written. */
	readonly backup: string;
	/** A folder name directly in the home; the backup's top folder's name when omitted. */
	readonly folder?: string;
	readonly mode: RestoreMode;
	/** Who restores, named in the `project.restored` activity entry only. */
	readonly actor?: string;
}

/** `backup restore --into`: only the CLI's own process takes a path (ADR 0032). */
export interface RestoreIntoInput {
	/** The backup file, absolute. */
	readonly backup: string;
	/** The folder to restore into, absolute; it must not exist, or hold exactly the backup's files. */
	readonly into: string;
	readonly mode: RestoreMode;
	readonly actor?: string;
}

/** What a restore did with the files: `written` now, `present` from an earlier run, or `would_write` in a dry run. */
export type RestoreFilesState = "written" | "present" | "would_write";

/** What a restore did with the registry. */
export type RestoreRegistration =
	| "registered"
	| "relocated"
	| "already_registered"
	| "would_register"
	| "would_relocate";

/**
 * What became of the backup's runtime rows (ADR 0032, step 5): `imported`; `kept` (this machine had rows for the
 * project, so they were kept and the backup's not inserted); `skipped` (the project was already registered at the
 * target and the import never ran: `restore.import_skipped`); `done` (an earlier run imported them); or, in a dry run,
 * `would_import` and `would_keep`.
 */
export type RestoreImport =
	| "imported"
	| "kept"
	| "skipped"
	| "done"
	| "would_import"
	| "would_keep";

/** A runtime row of the backup a restore didn't insert: its execution file isn't in the backup. */
export interface RestoreDroppedRow {
	readonly table: "executions";
	readonly uid: string;
	readonly file: string;
}

/**
 * Whether a backup's review key is trusted here (ADR 0032, step 7):
 * - `trusted`: a person trusted it now, at a terminal;
 * - `already_trusted`: it was trusted for this project before;
 * - `own_key`: it is this machine's own `review.key`, so its reviews verify already;
 * - `not_trusted`: no person trusted it (MCP, HTTP, a script, `--json`, or not confirmed): `shipfr backup trust`;
 * - `not_included`: the backup has no key;
 * - `would_ask`: a dry run, which never asks.
 */
export type RestoreKeyTrust =
	| "trusted"
	| "already_trusted"
	| "own_key"
	| "not_trusted"
	| "not_included"
	| "would_ask";

/** A review verified on the source and not here, with why. */
export interface RestoreSealLost {
	/** Relative to the project root. */
	readonly path: string;
	readonly id: string | null;
	/**
	 * `not_trusted`: the key came in the backup and no person trusted it; `no_key`: the backup has no key; `bad_seal`:
	 * a key here checks it and none verifies it; `changed`: its bytes differ from the backup's; `missing`: no file.
	 */
	readonly why: "not_trusted" | "no_key" | "bad_seal" | "changed" | "missing" | "invalid";
}

/** What a restore did, or would do (`dry_run`). SHIP-345.5 adds the link audit and the rest of `RestoreReport`. */
export interface BackupRestored {
	readonly mode: RestoreMode;
	/** The backup as its manifest says. */
	readonly backup: {
		readonly path: string;
		readonly created_at: string;
		readonly shipfr_version: string;
		readonly root: string;
		readonly review_key: BackupKeyState;
	};
	/** The project, at the target. */
	readonly project: ImportProject;
	/** The folder restored into, absolute. */
	readonly target: string;
	readonly files: { readonly state: RestoreFilesState; readonly count: number };
	readonly registration: RestoreRegistration;
	/** The path the UID was registered at, whose folder was gone, when the entry moved here; null otherwise. */
	readonly relocated: { readonly from: string } | null;
	readonly runtime: {
		readonly import: RestoreImport;
		/** The backup's rows inserted (or that would be): claims and executions. */
		readonly claims: number;
		readonly executions: number;
		readonly dropped: readonly RestoreDroppedRow[];
		/** The project's claim epoch before and after the restore moved it on; null when it didn't (or wouldn't). */
		readonly epoch: { readonly before: number; readonly after: number } | null;
		/** Claims of the project live here now: 0 after a restore. */
		readonly live_claims: number;
	};
	readonly review_key: BackupKeyState & {
		readonly trust: RestoreKeyTrust;
		/** The reviews the key verifies here (`trusted`, `already_trusted`) or would after a person trusts it. */
		readonly reviews: number;
	};
	/** Reviews and request resolutions the backup carried as verified, and how they check here. */
	readonly seals: {
		readonly verified_at_source: number;
		readonly verified_here: number;
		readonly lost: readonly RestoreSealLost[];
	};
	/** Agent profiles added here, and the ones kept as this machine has them (`restore.profile_kept`). */
	readonly profiles: { readonly added: readonly string[]; readonly kept: readonly string[] };
	/** The project's index, rebuilt; null in a dry run. */
	readonly index: { readonly entries: number } | null;
	/** One `shipfr project bind` command per repository key of the descriptor. */
	readonly bindings: readonly { readonly key: string; readonly command: string }[];
}

/** `shipfr backup trust` (and a terminal restore's step 7): `preview` lists, `apply` writes the trust. */
export interface TrustBackupKeyInput {
	/** The backup file, absolute. */
	readonly backup: string;
	readonly mode: "preview" | "apply";
	/** Who trusts it, recorded in the trust record. */
	readonly actor: string;
	/**
	 * For `apply`, required: the key and the reviews the person was shown in the preview. The apply is refused
	 * (`conflict.stale_revision`) and writes nothing when the backup it reads now differs.
	 */
	readonly expected?: TrustExpected;
}

/** What a preview showed, which an apply must find again. */
export interface TrustExpected {
	readonly key_id: string;
	readonly reviews: readonly { readonly path: string; readonly sha256: string }[];
}

/** One review a trusted key may verify, by its path in the project and its bytes' SHA-256. */
export interface TrustedReview {
	/** Relative to the project root. */
	readonly path: string;
	/** Hexadecimal. */
	readonly sha256: string;
	readonly id: string | null;
}

/** What `backup trust` trusts, or would (`preview`). The key's bytes are never in it: only `key_id`. */
export interface BackupKeyTrusted {
	readonly mode: "preview" | "apply";
	readonly key_id: string;
	/** The registered project the key is trusted for. */
	readonly project: ImportProject;
	readonly backup_created_at: string;
	/**
	 * `trusted` (written now, or listed to write in a preview), `already_trusted` (the record already lists exactly
	 * these reviews) or `own_key` (this machine's own key: nothing to trust).
	 */
	readonly trust: "trusted" | "already_trusted" | "own_key";
	/** The reviews and request resolutions the key verifies in the project, sorted by path. */
	readonly reviews: readonly TrustedReview[];
}

/** `review-keys/<key_id>.json`: what a trusted key may verify (ADR 0032's amendment to ADR 0026). */
export interface TrustRecord {
	readonly schema_version: typeof TRUST_RECORD_VERSION;
	readonly key_id: string;
	/** Sorted by `uid`. */
	readonly projects: readonly {
		readonly uid: string;
		readonly trusted_at: string;
		readonly trusted_by: string;
		readonly backup_created_at: string;
		/** Sorted by `path`. */
		readonly reviews: readonly { readonly path: string; readonly sha256: string }[];
	}[];
}

/**
 * The CLI's own restores and trusts (ADR 0032), beside `ShipfrApi` like `BackupWriter`: `--into` names a path, and
 * only a person at the CLI's terminal trusts a key, so neither is ever a route or a tool.
 */
export interface BackupRestorer {
	restoreBackupInto(input: RestoreIntoInput): Promise<Outcome<BackupRestored>>;
	trustBackupKey(input: TrustBackupKeyInput): Promise<Outcome<BackupKeyTrusted>>;
}
