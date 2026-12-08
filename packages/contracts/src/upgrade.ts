import type { Scope } from "./api.ts";

// `shipfr project upgrade` (ADR 0032, "Format upgrades", SHIP-345.6): a project's files moved to a newer format by
// core's steps, after a dry run that shows each file's diff and a plan revision, with a snapshot taken before the first
// write. No production step exists yet (call 8): ShipFR's files are all `schema_version: 1`, so the command answers that
// the project is at the newest format this ShipFR knows. Tests prove the engine with a step of their own.

/** `dry_run` plans and writes nothing; `apply` writes the plan whose revision it is given. */
export type UpgradeMode = "dry_run" | "apply";

export interface UpgradeProjectInput {
	readonly scope: Scope;
	readonly mode: UpgradeMode;
	/** For `apply`, required: the `plan_revision` the dry run gave (`upgrade.stale_plan` when the plan changed since). */
	readonly plan_revision?: string;
	/** Who upgrades, named on the changes the upgrade publishes. */
	readonly actor?: string;
}

/** How many files of one folder are at one version; `version` is null for files whose version can't be read. */
export interface UpgradeVersionCount {
	/** Relative to the project root: `.shipfr` for the descriptor, `.shipfr/issues` and the other record folders. */
	readonly folder: string;
	readonly version: number | null;
	readonly files: number;
}

/** One step that applies to the project: its ID, its versions and how many files it changes. */
export interface UpgradeStepUse {
	readonly id: string;
	readonly from: number;
	readonly to: number;
	readonly files: number;
}

/** One line of a file's diff: kept (` `), removed (`-`) or added (`+`), at its 1-based line before or after. */
export interface UpgradeDiffLine {
	readonly op: " " | "-" | "+";
	/** The line's number in the file before (` `, `-`) or after (`+`) the upgrade. */
	readonly line: number;
	readonly text: string;
}

/** A file the upgrade changes (dry run) or changed (apply). */
export interface UpgradeFile {
	/** Relative to the project root (`.shipfr/issues/ATL-1-x.md`, `.shipfr/project.md`). */
	readonly path: string;
	readonly from: number;
	readonly to: number;
	/** The steps it goes through, in order. */
	readonly steps: readonly string[];
	/** The file's revision as planned: the bytes the dry run read, which apply writes over only while they are unchanged. */
	readonly revision: string;
	/** The revision of the bytes it will have (dry run) or has (apply). */
	readonly new_revision: string;
	/**
	 * The dry run's line diff: each changed line with one line of context around it. Absent from `apply`'s answer.
	 */
	readonly diff?: readonly UpgradeDiffLine[];
}

/** Why an upgrade leaves a file as it is. */
export type UpgradeLeftReason =
	/** Its `schema_version` is newer than any this ShipFR knows: never written (`schema.unsupported`). */
	| "newer"
	/** It can't be read as a ShipFR file, or its `schema_version` isn't a positive integer (`upgrade.file_invalid`). */
	| "invalid"
	/** A step would make it a file that doesn't read back at its new version (`upgrade.file_invalid`). */
	| "refused"
	/** No step goes from its version: a gap in the steps, never expected. */
	| "no_step";

/** A file the upgrade leaves as it is, and why. */
export interface UpgradeLeft {
	readonly path: string;
	/** Its `schema_version`, or null when it can't be read. */
	readonly version: number | null;
	readonly reason: UpgradeLeftReason;
	readonly message: string;
}

/** The pre-upgrade backup (ADR 0032, call 9): a backup without the review key, in the data folder's `backups/`. */
export interface UpgradeSnapshot {
	readonly path: string;
	readonly size: number;
}

/** What `project upgrade` answers, for a dry run and for apply. */
export interface ProjectUpgrade {
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
		readonly path: string;
	};
	readonly mode: UpgradeMode;
	/** The newest format this ShipFR knows: `FORMAT_VERSION`, or the last step's `to`. */
	readonly latest: number;
	/** The descriptor's `schema_version` before the upgrade, or null when it can't be read. */
	readonly descriptor_version: number | null;
	/** Every file the upgrade reads, counted by folder and version, before this run wrote anything. */
	readonly versions: readonly UpgradeVersionCount[];
	/** Reviews and request resolutions: a seal covers their `schema_version`, so no upgrade ever changes them. */
	readonly sealed: number;
	/** The steps that apply, in order. */
	readonly steps: readonly UpgradeStepUse[];
	/** The files changed: record files first, by path, then the descriptor. */
	readonly files: readonly UpgradeFile[];
	/** The files left as they are, by path. */
	readonly left: readonly UpgradeLeft[];
	/**
	 * `sha256:` over the planned files' paths and revisions and the steps' IDs, one per line, sorted: what `apply` must
	 * be given, so it writes only the plan the dry run showed.
	 */
	readonly plan_revision: string;
	/** `apply`: the snapshot taken before the first write; null when there was nothing to write, and for a dry run. */
	readonly snapshot: UpgradeSnapshot | null;
	/** True when no file needs a step: the project is at the newest format this ShipFR knows. */
	readonly up_to_date: boolean;
}
