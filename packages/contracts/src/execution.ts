import type { Scope } from "./api.ts";
import type { ClaimHolder, ClaimView } from "./claim.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";

/**
 * Where an execution stands (ADR 0014): `running` and `waiting` while its claim is live; then how it ended, recorded
 * in the file or derived from the claim; `orphaned` when this machine's runtime store has no record of an execution
 * the file doesn't say has ended (started on another machine, or before the store was moved aside).
 */
export type ExecutionState =
	| "running"
	| "waiting"
	| "submitted"
	| "released"
	| "revoked"
	| "expired"
	| "reset"
	| "orphaned";

/** How an execution ended: its file's `outcome`. */
export type ExecutionOutcome = "submitted" | "released" | "revoked" | "expired" | "reset";

export const EXECUTION_OUTCOMES: readonly ExecutionOutcome[] = [
	"submitted",
	"released",
	"revoked",
	"expired",
	"reset",
];

/** The folder of execution files, relative to the project root (ADR 0001 reserved it). */
export const EXECUTIONS_FOLDER = ".shipfr/executions";

/** An execution as lists show it: its frontmatter, its state now, and no entry text. */
export interface ExecutionSummary {
	/** The execution's UID; null when its file has no valid one. */
	readonly uid: string | null;
	/** `<issue id>-e<n>` (`ATL-44-e1`); from the file name when the frontmatter has no valid one. */
	readonly id: string;
	/** Relative to the project root. */
	readonly file: string;
	/** The issue it is an attempt at; `id` is null when no issue of the project has that UID now. */
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly agent: string | null;
	readonly actor: string | null;
	readonly via: string | null;
	/** The MCP session holding it now (a resume moves it, ADR 0014), else the one that started it; null for the CLI. */
	readonly session: string | null;
	/** The claim generation it started under. */
	readonly generation: number | null;
	readonly started_at: string | null;
	/** From the file once it records the end; otherwise when the derived end happened, if known. */
	readonly ended_at: string | null;
	readonly state: ExecutionState;
	/** The later of the last entry's `At` and the holding session's last call on the issue; null when neither. */
	readonly last_update: string | null;
	/** How many entries it has. */
	readonly entries: number;
	/** The SHA-256 of the file's bytes. */
	readonly revision: string;
	/** The file's problems (ADR 0001's and ADR 0014's diagnostics); an error makes it invalid, never written. */
	readonly diagnostics: readonly Diagnostic[];
}

/** An issue's live execution, as `issue show` gives it. */
export interface ExecutionView {
	readonly uid: string;
	readonly id: string;
	readonly state: "running" | "waiting";
	readonly agent: string | null;
	readonly actor: string;
	readonly session: string | null;
	readonly last_update: string;
}

/** One entry as read: its kind and number, the facts, the text and the fields, as written. */
export interface ExecutionEntry {
	readonly kind: "progress" | "handoff" | "resumed" | "submitted" | "ended";
	/** The number after Progress, Handoff or Resumed; null for Submitted and Ended. */
	readonly n: number | null;
	/** The `At` fact; null when it is missing. */
	readonly at: string | null;
	/** Each `- Label: value` line, by label, in file order. */
	readonly facts: Readonly<Record<string, string>>;
	readonly text: string;
	/** Each level-3 field, by name, in file order. */
	readonly fields: Readonly<Record<string, string>>;
}

/** An execution a claim call opened, returned as it was, or ended (ADR 0014). */
export interface ExecutionChange {
	/** `started`: opened now; `unchanged`: the caller's live one; `ended`: a release or revoke ended it. */
	readonly change: "started" | "unchanged" | "ended";
	readonly execution: ExecutionSummary;
}

/** Starts work: claims the issue (or renews the caller's live claim) and opens an execution under it. */
export interface StartExecutionInput {
	readonly scope: Scope;
	/** The issue: a readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	readonly holder: ClaimHolder;
	/** How long the lease lasts from now: 1 to 1440 minutes; 60 when left out. */
	readonly lease_minutes?: number;
	/**
	 * A key that makes the call safe to send again: a second call with the same key and input returns the first call's
	 * claim and execution; with other input it fails with `conflict.idempotency_reused`.
	 */
	readonly idempotency_key?: string;
}

/** What `execution start` (and a claim with `start`) did. */
export interface ExecutionStart {
	readonly project: ProjectRef;
	readonly issue: {
		readonly uid: string;
		readonly id: string | null;
		readonly title: string | null;
		/** Relative to the project root. */
		readonly file: string;
	};
	/** `started`: a new execution; `unchanged`: the caller's live one, returned as it is. */
	readonly change: "started" | "unchanged";
	/** The caller's claim now. */
	readonly claim: ClaimView;
	readonly execution: ExecutionSummary;
}

export interface ListExecutionsInput {
	readonly scope: Scope;
	/** Only this issue's executions: a readable ID or a UID. */
	readonly issue?: string;
	/** Only executions started under this profile. */
	readonly agent?: string;
	/** True: only running or waiting ones; false: only the others. */
	readonly live?: boolean;
	/** 1 to `EXECUTION_LIST_MAX` rows; `EXECUTION_LIST_DEFAULT` when left out. */
	readonly limit?: number;
	readonly cursor?: string;
}

export const EXECUTION_LIST_DEFAULT = 20;
export const EXECUTION_LIST_MAX = 100;

/** A project's executions, newest first. */
export interface ExecutionList {
	readonly project: ProjectRef;
	readonly executions: readonly ExecutionSummary[];
	/** How many executions match the filters. */
	readonly total: number;
	readonly next_cursor: string | null;
}

export interface ShowExecutionInput {
	readonly scope: Scope;
	/**
	 * The execution's ID (`ATL-44-e1`, any case) or UID; or an issue (readable ID or UID): then its live execution, else
	 * its latest one.
	 */
	readonly ref: string;
	/** Entries per page, newest first: 1 to `EXECUTION_ENTRIES_MAX`; `EXECUTION_ENTRIES_DEFAULT` when left out. */
	readonly limit?: number;
	readonly cursor?: string;
}

export const EXECUTION_ENTRIES_DEFAULT = 10;
export const EXECUTION_ENTRIES_MAX = 50;

/** One execution: its summary, the last handoff in full, and a page of its entries, newest first. */
export interface ExecutionShow {
	readonly project: ProjectRef;
	readonly execution: ExecutionSummary;
	/** Text before the first entry, kept and meaning nothing; empty when there is none. */
	readonly preamble: string;
	readonly last_handoff: ExecutionEntry | null;
	readonly entries: readonly ExecutionEntry[];
	readonly next_cursor: string | null;
}

/**
 * Resumes an execution in a new session after a restart (ADR 0014, the reconnect handle): the caller takes its claim
 * at the next generation, so the session that held it before is fenced out.
 */
export interface ResumeExecutionInput {
	readonly scope: Scope;
	/** The handle: the execution's ID (`ATL-44-e1`, any case) or UID. Not a secret. */
	readonly ref: string;
	/** The new session: its own token (never shown), actor, `via`, and the profile and session ID it runs under. */
	readonly holder: ClaimHolder;
}

/** What `execution resume` did: execution_show's answer, with the claim the caller holds now. */
export interface ExecutionResume extends ExecutionShow {
	/** `resumed`: the claim moved to the caller at the next generation; `unchanged`: the caller already held it. */
	readonly change: "resumed" | "unchanged";
	readonly issue: {
		readonly uid: string;
		readonly id: string | null;
		readonly title: string | null;
		/** Relative to the project root. */
		readonly file: string;
	};
	/** The caller's claim now. */
	readonly claim: ClaimView;
}
