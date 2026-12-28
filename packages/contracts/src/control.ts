import type { Scope } from "./api.ts";
import type { CommentAuthor } from "./comment.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ExecutionState } from "./execution.ts";
import type { ProjectRef } from "./issue.ts";
import type { MissingReviewProblem, UnverifiedReason } from "./review.ts";
import type { SecretAllowance } from "./secrets.ts";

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
 * - `done`: a cancel whose attempt ended after it was made, or a retry with an attempt whose `dispatch_key` is its ID;
 * - `blocked`: pending or accepted and not done, with a reason in `blocked_reason` (`CONTROL_BLOCKED_REASONS`);
 * - `unverified`: ShipFR here can't tell who made it (`ControlView.unverified` says why), so it asks nothing of anyone.
 *   A refusal or withdrawal given here still closes it.
 */
export const CONTROL_STATES = [
	"pending",
	"unsupported",
	"accepted",
	"refused",
	"withdrawn",
	"done",
	"blocked",
	"unverified",
] as const;
export type ControlState = (typeof CONTROL_STATES)[number];

/**
 * Why a pending or accepted control is blocked (ADR 0030), the first that holds in this order:
 * - `issue_closed`, `issue_blocked`: a retry whose issue is in a done or canceled state, or marked blocked;
 * - `claim_held`: a retry whose issue someone else claimed, with no attempt running under that claim;
 * - `live_attempt`: a retry whose issue has another live attempt;
 * - `stalled`: accepted longer ago than the lease length, and not done;
 * - `runner_unseen`: pending, made longer ago than the lease length, and its runner not seen since.
 */
export const CONTROL_BLOCKED_REASONS = [
	"issue_closed",
	"issue_blocked",
	"claim_held",
	"live_attempt",
	"stalled",
	"runner_unseen",
] as const;
export type ControlBlockedReason = (typeof CONTROL_BLOCKED_REASONS)[number];

/**
 * Why this machine can't tell who made a control or an acknowledgement (ADR 0030): its seal, as a review's
 * (`UnverifiedReason`), or `copied`: a sealed control under a second file name, beside the first.
 */
export type ControlUnverifiedReason = UnverifiedReason | "copied";

/**
 * What happened to the file of a control or an acknowledgement given on this machine (ADR 0030), as for a review
 * (`MissingReviewProblem`): `missing` (no file holds it), `altered` (a file is there, but it isn't what ShipFR sealed) or
 * `no_key` (its file is there, and no key here can check it).
 */
export type ControlFileProblem = MissingReviewProblem;

/**
 * What an unverified control's or acknowledgement's file says of itself. It is text from the project, as any file's is:
 * nobody is known to have said it, so it is never shown as a person's or an agent's word.
 */
export interface ControlFromFile {
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	/** An acknowledgement's `runner`; null for a control. */
	readonly runner: string | null;
	/** The body; empty when there is none; null when the file can't be parsed. */
	readonly text: string | null;
}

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
	/** Whether it is verified here, follows ADR 0030 and answers this control; one that doesn't is shown and doesn't count. */
	readonly counts: boolean;
	/** Why this machine can't tell who wrote it; null when it can. Who and why above are then null: see `from_file`. */
	readonly unverified: ControlUnverifiedReason | null;
	/** What an unverified one's file says of itself; null for a verified one. */
	readonly from_file: ControlFromFile | null;
	/**
	 * Only on one given here whose file is gone or altered: it counts all the same, by this machine's record, which
	 * doesn't hold why (`body` is null).
	 */
	readonly missing?: ControlFileProblem;
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/** The runner of a control's attempt, as the attempt names it. */
export interface ControlRunner {
	readonly name: string;
	/** Whether it can act on this control: it lists the kind, and the attempt isn't known to have run elsewhere. */
	readonly supports: boolean;
	/** Whether the attempt ran on this machine; null when the runtime store can't be read. */
	readonly here: boolean | null;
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
	/** Why it was made; empty when no reason was given; null when the file can't be parsed, or is `missing`. */
	readonly reason: string | null;
	readonly state: ControlState;
	/** Why it is `blocked`; null in every other state. */
	readonly blocked_reason: ControlBlockedReason | null;
	/**
	 * Why this machine can't tell who made it; null when it can. `actor`, `agent`, `via`, `session` and `reason` are then
	 * null: see `from_file`.
	 */
	readonly unverified: ControlUnverifiedReason | null;
	/** What the file of an unverified or altered one says of itself; null for a verified one. */
	readonly from_file: ControlFromFile | null;
	/**
	 * Only on one given here whose file is gone or altered. It still asks, by this machine's record, until it is answered
	 * or withdrawn here; the record doesn't hold the reason. While it is open, `diagnostics` has `control.missing`.
	 */
	readonly missing?: ControlFileProblem;
	/**
	 * Whether it would move nobody any more: withdrawn, refused or done, or an unverified one whose attempt ended (a
	 * cancel), didn't run here, or that something came after (a retry). One that is over needs nothing of anyone. Absent
	 * from a service of API 1.4 or older.
	 */
	readonly over: boolean;
	/** The attempt's runner; null when the attempt names none. */
	readonly runner: ControlRunner | null;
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
export interface CancelExecutionInput extends SecretAllowance {
	readonly scope: Scope;
	/** The attempt: an execution ID (`ATL-44-e1`, any case) or UID, or an issue, for its live attempt. */
	readonly ref: string;
	/** Why, as Markdown; at most `CONTROL_BODY_MAX` bytes. */
	readonly reason?: string;
	/**
	 * Who asks, and from which surface. A page leaves it out: the service makes it the user it runs as, with `web`
	 * (ADR 0030's amendment to ADR 0020). Any other caller names it, or the call is `invalid_input`.
	 */
	readonly author?: ControlAuthor;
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
	/**
	 * A runner checking in (ADR 0030): only its attempts' controls, by its name (`herdr`), with the four groups in
	 * `ControlList.runner`. A list without `issue` or `execution` that succeeds records the check-in on this machine,
	 * so the controls it was shown don't show `runner_unseen`, and its next `to_stop` counts from it.
	 */
	readonly runner?: string;
	/** The runner's instance (`pane-2`): only attempts that name it, or name none. Needs `runner`. */
	readonly instance?: string;
	/**
	 * Count `to_stop` from this time, an ISO 8601 date-time: the `checked_in_at` of the last answer the runner acted on,
	 * so an answer it lost is given again. Without it, the previous recorded check-in. Needs `runner`.
	 */
	readonly since?: string;
}

export interface ControlList {
	readonly project: ProjectRef;
	/** Newest first, by `created_at`, then by ID. */
	readonly controls: readonly ControlView[];
	/** With `runner`: its check-in and what it has to do. */
	readonly runner?: RunnerControls;
}

/** What a runner has to do now (ADR 0030), worked out on its check-in. */
export interface RunnerControls {
	readonly name: string;
	readonly instance: string | null;
	/** This check-in, and the recorded one before it (null on its first). */
	readonly checked_in_at: string;
	readonly previous_check_in: string | null;
	/**
	 * What `to_stop` counted ends from: the `since` given, else `previous_check_in`; null for every such attempt. Ends
	 * from a few seconds before it count too, so a stop is listed twice rather than lost.
	 */
	readonly since: string | null;
	/** Whether this check-in was recorded: not for a list kept to an issue or an attempt, whose groups are partial. */
	readonly recorded: boolean;
	/** Pending controls on its attempts here, to accept or refuse; a blocked one too, and in `blocked`. */
	readonly to_answer: readonly ControlView[];
	/**
	 * Accepted retries no attempt has started yet, each with the dispatch key to start it with: its ID. A blocked one is
	 * listed too, and in `blocked` with its reason: starting it may be refused until the reason clears.
	 */
	readonly to_start: readonly { readonly control: ControlView; readonly dispatch_key: string }[];
	/**
	 * Its attempts ShipFR no longer counts, to stop: ended revoked, expired or reset since `since` (every such attempt
	 * without it), or still live on a closed issue.
	 */
	readonly to_stop: readonly RunnerStop[];
	/** Controls on its attempts that are blocked, with their reasons. */
	readonly blocked: readonly ControlView[];
	/**
	 * Controls this machine can't verify that name the runner and still ask something: a cancel of its live attempt, or a
	 * retry nothing started. Not to act on: a person here asks again, or dismisses them. Absent from a service of API 1.4
	 * or older.
	 */
	readonly unverified?: readonly ControlView[];
}

/** An attempt a runner should stop. */
export interface RunnerStop {
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly execution: { readonly uid: string; readonly id: string };
	readonly state: ExecutionState;
	/** Why: how it ended, or `issue_closed` for a live attempt on a closed issue. */
	readonly reason: "revoked" | "expired" | "reset" | "issue_closed";
	readonly ended_at: string | null;
}

/**
 * Acknowledges a control (ADR 0030): its acknowledgement file, created under a fixed name, so the first one wins and a
 * second is `control.acknowledged`, naming it. `refused` needs a reason. `withdrawn` is the asker's, or a person's.
 */
export interface AckControlInput extends SecretAllowance {
	readonly scope: Scope;
	/** The control's ID (any case) or UID. */
	readonly id: string;
	readonly outcome: ControlOutcome;
	/** Why, as Markdown; required for `refused`; at most `CONTROL_BODY_MAX` bytes. */
	readonly reason?: string;
	/** The runner answering, by name (`herdr`); one line. */
	readonly runner?: string;
	/**
	 * Who answers. A page leaves it out and may only withdraw: the service makes it the user it runs as, with `web`.
	 * Any other caller names it, or the call is `invalid_input`.
	 */
	readonly author?: ControlAuthor;
	/** Makes the write safe to send again (SHIP-36). */
	readonly idempotency_key?: string;
}

export interface ControlAck {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	/** The control with its acknowledgement and its state now. */
	readonly control: ControlView;
}
