import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { IssuePlan, ProjectRef, SkippedReason } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

/** The folder of review files, relative to the project root (ADR 0001 reserved it; ADR 0026). */
export const REVIEWS_FOLDER = ".shipfr/reviews";

/** The most bytes a change request's reason may have, in UTF-8 (ADR 0026). */
export const REVIEW_REASON_MAX = 4 * 1024;

/** What a review decides (ADR 0026). SHIP-329.2 writes `approved` and `changes_requested`; the others are read. */
export type ReviewDecision = "approved" | "changes_requested" | "override" | "reopened";

/** The decisions a person makes on a plan revision, from the web page or the CLI in a terminal (ADR 0026). */
export type PlanDecision = "approved" | "changes_requested";

/**
 * The decisions this machine also records in its data folder when they are given here (ADR 0026): those a gate reads. An
 * override decides nothing after its move, so it isn't one.
 */
export type RecordedDecision = Exclude<ReviewDecision, "override">;

/**
 * How a person's review reaches ShipFR (ADR 0026): `web` from the web issue page (a browser call), `terminal` from the
 * CLI with a terminal on standard input and output, and no `--json`. Nothing else may approve or request changes.
 */
export type ReviewVia = "web" | "terminal";

/** Why ShipFR can't vouch for a review (ADR 0026). */
export type UnverifiedReason = "no_seal" | "bad_seal" | "no_key";

/**
 * How a review stands (ADR 0026), the first that holds:
 * - `invalid`: its file breaks a rule (its diagnostics say which); it never counts.
 * - `unverified`: its seal doesn't check on this machine (`unverified` says why); it never counts.
 * - `stale`: an `approved` or `changes_requested` review of a plan revision that isn't the plan's now.
 * - `verified`: ShipFR wrote it here, and it is of the plan as it stands (or it is an override or a reopen).
 */
export type ReviewStanding = "verified" | "unverified" | "stale" | "invalid";

/**
 * The plan's state (ADR 0026), from the issue's verified `approved` and `changes_requested` reviews, newest first:
 * - `no_plan`: the issue has no plan.
 * - `unreviewed`: no verified review, of any revision.
 * - `approved` / `changes_requested`: the newest verified review of the current revision says so.
 * - `stale`: no verified review is of the current revision, and the newest verified one was of an earlier one.
 */
export type PlanState = "no_plan" | "unreviewed" | "approved" | "changes_requested" | "stale";

/** One review, as read from its file (`.shipfr/reviews/<issue ID>-r<n>.md`). */
export interface ReviewView {
	/** `<issue ID>-r<n>` (`ATL-44-r2`); from the file name when the frontmatter has no valid one. */
	readonly id: string;
	/** The review's UID; null when its file has no valid one. */
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	/** Null when the file has no valid one. */
	readonly decision: ReviewDecision | null;
	/** The plan revision it was made on; null when the file has no valid one, or the issue had no plan. */
	readonly plan_revision: string | null;
	readonly reason: string | null;
	/** For an override or a reopen: the move, as the states' slugs. */
	readonly move: { readonly from: string; readonly to: string } | null;
	/** For an override: the reasons the move was refused and the override skipped, in the refusal's order. */
	readonly refused: readonly SkippedReason[] | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	readonly standing: ReviewStanding;
	/** Why it is unverified; null when its seal checks (or it is invalid before its seal is read). */
	readonly unverified: UnverifiedReason | null;
	/** The plan text it reviewed, as the file holds it (blank lines at both ends left out); null when it can't be parsed. */
	readonly body: string | null;
	/** The SHA-256 of the file's bytes; null when it can't be read. */
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/**
 * What happened to the file of a decision given on this machine: `missing` (no file holds it), `altered` (a file is
 * there, but it isn't the review ShipFR sealed) or `no_key` (its file is there, and no key here can check it).
 */
export type MissingReviewProblem = "missing" | "altered" | "no_key";

/** A decision given on this machine whose review file is missing or altered now, while it still matters (ADR 0026). */
export interface MissingReview {
	/** `<issue ID>-r<n>`, as the review was named. */
	readonly id: string;
	readonly uid: string;
	/** Where its file was, relative to the project root. */
	readonly file: string;
	readonly decision: RecordedDecision;
	readonly plan_revision: string | null;
	readonly actor: string;
	readonly created_at: string;
	readonly problem: MissingReviewProblem;
	/** Who decided what, and what happened to its file, as one or two sentences. */
	readonly message: string;
	/** What a person does next. */
	readonly next: string;
}

/** An issue's plan with its state, as `issue show` and `listReviews` carry it. */
export interface IssueReviews {
	readonly state: PlanState;
	/** Every review of the issue, oldest first (by `created_at`, then number). */
	readonly reviews: readonly ReviewView[];
	/**
	 * Decisions given on this machine whose files are missing or altered: the newest on the plan as it stands, while the
	 * plan isn't approved, and a reopen while evidence is stale by it alone. Only when there is one, and never while the
	 * checkout is off its home branch. `state` already holds to them.
	 */
	readonly missing?: readonly MissingReview[];
}

/** One line of the difference between two plan texts: kept (` `), removed (`-`) or added (`+`). */
export interface PlanDiffLine {
	readonly op: " " | "-" | "+";
	readonly text: string;
}

/** What changed in the plan since its last verified approval (ADR 0026). */
export interface PlanDiff {
	/** The approval it compares with: the newest verified `approved` review, of any revision. */
	readonly review: string;
	readonly from_revision: string;
	/** The plan's revision now; null when the plan is gone. */
	readonly to_revision: string | null;
	/** The plan's lines, old and new, in order; every line is ` ` when nothing changed. */
	readonly lines: readonly PlanDiffLine[];
}

/**
 * A person's approval of, or change request on, the plan revision they were shown (ADR 0026): one new file in
 * `.shipfr/reviews/`, sealed. Only the web page or the CLI in a terminal may send it; anything else is
 * `review.person_required`.
 */
export interface ReviewPlanInput extends SecretAllowance {
	readonly scope: Scope;
	/** The issue: a readable ID (any case) or a UID. */
	readonly ref: string;
	readonly decision: PlanDecision;
	/**
	 * The plan revision the person was shown. Another than the plan's now is `conflict.stale_revision` (`details.field`
	 * `plan`, `details.current_revision`), and nothing is written.
	 */
	readonly plan_revision: string;
	/** What to change: required for `changes_requested`, one or more characters, at most `REVIEW_REASON_MAX` bytes. */
	readonly reason?: string;
	/**
	 * Who reviews, and from which surface. The CLI in a terminal sends its actor and `terminal`, the terminal mark. A
	 * page leaves it out: the service makes it the user it runs as, with `web`. Without it, or with any other `via`, the
	 * call is `review.person_required`. Not part of the idempotency comparison.
	 */
	readonly author?: { readonly actor: string; readonly via: ReviewVia };
	/** Makes the write safe to send again (SHIP-36). */
	readonly idempotency_key?: string;
}

export interface ReviewAdd {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	readonly review: ReviewView;
	/** The plan's state after it. */
	readonly state: PlanState;
}

/** An issue's plan, its state, its reviews and what changed since the last approval; reads only. */
export interface ListReviewsInput {
	readonly scope: Scope;
	/** The issue: a readable ID (any case) or a UID. */
	readonly ref: string;
}

export interface ReviewList extends IssueReviews {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly plan: IssuePlan | null;
	/** The plan's text now, as its revision is computed; null without a plan. */
	readonly plan_text: string | null;
	/** What changed since the last verified approval; null when there is none. */
	readonly diff: PlanDiff | null;
}
