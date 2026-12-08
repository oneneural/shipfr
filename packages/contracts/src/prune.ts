import type { Scope } from "./api.ts";
import type { ShipfrError } from "./errors.ts";
import type { ProjectRef } from "./issue.ts";

// `shipfr prune` (ADR 0033, SHIP-201, call 9-A): evidence and finished executions removed only when a person runs it,
// each file only if its bytes still have the digest the person was shown.

/** What a pruned file is: an evidence record (`.shipfr/evidence/`) or an execution (`.shipfr/executions/`). */
export type PruneKind = "evidence" | "execution";

/**
 * Why the rules name a file: its issue is in a `done` or `canceled` category state, or (evidence) the record is stale
 * for every criterion it covers, from a plan or criterion change.
 */
export type PruneReason = "done" | "canceled" | "stale";

/** A file and the digest it was listed with: what a removal expects to find. */
export interface PruneExpected {
	/** Relative to the project root: `.shipfr/evidence/ATL-42-ev3.md`. */
	readonly path: string;
	/** `sha256:` and 64 hex digits. */
	readonly sha256: string;
}

export interface PruneProjectInput {
	readonly scope: Scope;
	/** Only list what would go, and write nothing. */
	readonly dry_run?: boolean;
	/** Evidence files; with `executions` left out too, both. */
	readonly evidence?: boolean;
	/** Execution files; with `evidence` left out too, both. */
	readonly executions?: boolean;
	/**
	 * The age, in days: older files may go. Absent: `retention.evidence_days` and `retention.executions_days`; a kind
	 * with neither is `invalid_input` when asked for, else left out.
	 */
	readonly older_than_days?: number;
	/** Required unless `dry_run`: the files and digests the dry run listed. Only these are removed. */
	readonly expected?: readonly PruneExpected[];
	readonly actor?: string;
}

/** What happened to one file: listed (a dry run), or removed, or skipped and why. */
export type PruneResult =
	| "listed"
	/** Removed, under the project lock, at the listed digest. */
	| "removed"
	/** Its bytes changed since it was listed (`conflict.stale_revision`); kept. */
	| "changed"
	/** It was already gone. */
	| "gone"
	/** The rules no longer name it (its issue reopened, say); kept. */
	| "kept"
	/** An earlier removal of it stopped and can't be told (`conflict.write_interrupted`); kept. */
	| "blocked";

/** One file of a prune. */
export interface PruneFile {
	readonly kind: PruneKind;
	/** The record's ID (`ATL-42-ev3`, `ATL-42-e2`). */
	readonly id: string;
	/** Relative to the project root. */
	readonly path: string;
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	/** When the evidence was recorded, or the execution ended. */
	readonly at: string;
	/** Whole days since `at`. */
	readonly age_days: number;
	readonly reason: PruneReason;
	/** The digest it was listed with (a dry run: as read now). */
	readonly sha256: string;
	readonly result: PruneResult;
	/** Why it was skipped (`changed`, `blocked`); absent otherwise. */
	readonly error?: ShipfrError;
}

/** `pruneProject`: each file the rules name (a dry run), or each file asked for and what happened to it. */
export interface ProjectPrune {
	readonly project: ProjectRef;
	readonly dry_run: boolean;
	/** The age evidence was pruned at, in days; null when evidence wasn't pruned. */
	readonly evidence_days: number | null;
	/** The age executions were pruned at, in days; null when executions weren't pruned. */
	readonly executions_days: number | null;
	readonly files: readonly PruneFile[];
	readonly removed: number;
	/** Files asked for and kept: `changed`, `kept` or `blocked`. One already `gone` isn't counted. */
	readonly skipped: number;
}
