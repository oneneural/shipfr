import type { Scope } from "./api.ts";
import type { CommentAuthor } from "./comment.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";

// Controls (ADR 0030): a request that an attempt stop (`cancel`) or start again (`retry`), made by anyone and answered
// by the runner that runs the attempt. One file per control in `.shipfr/controls/`, and at most one acknowledgement
// beside it under a fixed name, so the first one wins. ShipFR never starts, signals or kills a process: the runner acts.

/** Where controls and their acknowledgements live, relative to the project root (ADR 0030). */
export const CONTROLS_FOLDER = ".shipfr/controls";

/** The most bytes a control's reason or an acknowledgement's body may have, in UTF-8 (ADR 0030). */
export const CONTROL_BODY_MAX = 16 * 1024;

/** The most characters an acknowledgement's `runner` may have: a runner name, as ADR 0030's `runner.name`. */
export const CONTROL_RUNNER_MAX = 64;

/** What a control asks of an attempt. */
export const CONTROL_KINDS = ["cancel", "retry"] as const;
export type ControlKind = (typeof CONTROL_KINDS)[number];

/** How an acknowledgement answers: the runner took it on or refused it, or the asker or a person took it back. */
export const CONTROL_OUTCOMES = ["accepted", "refused", "withdrawn"] as const;
export type ControlOutcome = (typeof CONTROL_OUTCOMES)[number];

/**
 * A control's state, derived on read and never stored (ADR 0030):
 * - `pending`: no acknowledgement, and the attempt's runner lists the control's kind;
 * - `unsupported`: no acknowledgement, and the runner doesn't list it, or the attempt has no runner;
 * - `accepted`, `refused`, `withdrawn`: its acknowledgement's outcome, `accepted` until it is done;
 * - `done`: a cancel whose attempt ended after it was made, or a retry with an attempt whose `dispatch_key` is its ID.
 * `blocked` arrives with SHIP-335.5.
 */
export const CONTROL_STATES = [
	"pending",
	"unsupported",
	"accepted",
	"refused",
	"withdrawn",
	"done",
] as const;
export type ControlState = (typeof CONTROL_STATES)[number];

/** Who makes or acknowledges a control: ADR 0021's attribution. A page's is set by the service. */
export type ControlAuthor = CommentAuthor;

/** A control's acknowledgement, as read from its file (`.shipfr/controls/<control ID>-ack.md`). */
export interface ControlAckView {
	/** `<control ID>-ack`; from the file name when the frontmatter has no valid one. */
	readonly id: string;
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	readonly outcome: ControlOutcome | null;
	/** The runner that answered, as it named itself; null when none was given. */
	readonly runner: string | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	/** Why: required for `refused`; empty when none was given; null when the file can't be parsed. */
	readonly body: string | null;
	/** Whether it follows ADR 0030 and answers this control; one that doesn't is shown and doesn't count. */
	readonly counts: boolean;
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/** One control, as read from its file (`.shipfr/controls/<execution ID>-c<n>.md`), with its acknowledgement and state. */
export interface ControlView {
	/** `<execution ID>-c<n>` (`ATL-44-e1-c1`); from the file name when the frontmatter has no valid one. */
	readonly id: string;
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	/** The issue and the attempt it is about. */
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly execution: { readonly uid: string | null; readonly id: string | null };
	readonly kind: ControlKind | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	/** Why it was made; empty when no reason was given; null when the file can't be parsed. */
	readonly reason: string | null;
	readonly state: ControlState;
	/** The attempt's runner by name, and whether it lists this kind; null when the attempt names none. */
	readonly runner: { readonly name: string; readonly supports: boolean } | null;
	/** For a done retry, the attempt started with this control's ID as its dispatch key; null otherwise. */
	readonly retried_by: string | null;
	/** Its acknowledgement file, whether or not it counts; null when there is none. */
	readonly ack: ControlAckView | null;
	/** Whether the file follows ADR 0030; an invalid control can't be acknowledged. */
	readonly valid: boolean;
	/** The SHA-256 of the file's bytes; null when it can't be read. */
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/** Asks an attempt to stop (ADR 0030): a new control file, numbered under the lock. */
export interface CancelExecutionInput {
	readonly scope: Scope;
	/** The attempt: an execution ID (`ATL-44-e1`, any case) or UID, or an issue, for its live attempt. */
	readonly ref: string;
	/** Why, as Markdown; at most `CONTROL_BODY_MAX` bytes. */
	readonly reason?: string;
	readonly author: ControlAuthor;
	/** Makes the write safe to send again (SHIP-36). */
	readonly idempotency_key?: string;
}

/** Asks for an attempt to be started again (ADR 0030): a new control file; the runner starts the next attempt. */
export type RetryExecutionInput = CancelExecutionInput;

/** A control made. */
export interface ControlCreate {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	readonly control: ControlView;
}

/** One control with its acknowledgement and state; reads only. */
export interface ShowControlInput {
	readonly scope: Scope;
	/** The control's ID (`ATL-44-e1-c1`, any case) or UID. */
	readonly id: string;
}

export interface ControlShow {
	readonly project: ProjectRef;
	readonly control: ControlView;
}

/** A project's controls, or one issue's or attempt's, filtered by state; reads only. */
export interface ListControlsInput {
	readonly scope: Scope;
	/** Only this issue's: a readable ID (any case) or a UID. */
	readonly issue?: string;
	/** Only this attempt's: an execution ID (any case) or UID. */
	readonly execution?: string;
	/** Only controls in these states; every state when left out. */
	readonly state?: readonly ControlState[];
}

export interface ControlList {
	readonly project: ProjectRef;
	/** Newest first, by `created_at`, then by ID. */
	readonly controls: readonly ControlView[];
}

/**
 * Acknowledges a control (ADR 0030): its acknowledgement file, created under a fixed name, so the first one wins and a
 * second is `control.acknowledged`, naming it. `refused` needs a reason. `withdrawn` is the asker's, or a person's.
 */
export interface AckControlInput {
	readonly scope: Scope;
	/** The control's ID (any case) or UID. */
	readonly id: string;
	readonly outcome: ControlOutcome;
	/** Why, as Markdown; required for `refused`; at most `CONTROL_BODY_MAX` bytes. */
	readonly reason?: string;
	/** The runner answering, by name (`herdr`); one line. */
	readonly runner?: string;
	readonly author: ControlAuthor;
	/** Makes the write safe to send again (SHIP-36). */
	readonly idempotency_key?: string;
}

export interface ControlAck {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	/** The control with its acknowledgement and its state now. */
	readonly control: ControlView;
}
