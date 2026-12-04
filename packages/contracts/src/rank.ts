import type { Scope } from "./api.ts";
import type { ClaimHolder } from "./claim.ts";
import type { IssueSummary, ProjectRef } from "./issue.ts";

/**
 * Where `issue rank` puts an issue in its project's order (ADR 0018): first, last, just before or after another issue,
 * or out of the manual order (`none`: its rank is cleared, so it sorts at its readable number again).
 */
export type RankPlace = "top" | "bottom" | "before" | "after" | "none";

export const RANK_PLACES: readonly RankPlace[] = ["top", "bottom", "before", "after", "none"];

/**
 * Moves an issue in its project's one manual order (ADR 0018). The move writes only the issue's `rank`, unless a
 * rebalance makes room, which re-ranks the run of ranked issues around the new place and says so in `rebalanced`.
 */
export interface RankIssueInput {
	readonly scope: Scope;
	/** The issue to move: a readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	readonly to: RankPlace;
	/**
	 * The issue to go just before or after, for `before` and `after` only (and needed there): an issue of the same
	 * project, by readable ID or UID, other than the moved one. It is found in the files as they are under the project
	 * lock, so one that moved since the caller looked is followed to where it is now.
	 */
	readonly anchor?: string;
	/** The moved issue's revision the caller read, as for `issue edit`: a move of a file changed since is refused. */
	readonly expected_revision?: string;
	/** As for `issue edit`. */
	readonly idempotency_key?: string;
	/** Who moves, for the change event; not part of the idempotency comparison. */
	readonly holder?: ClaimHolder;
	/** Who moves when no holder is sent; not part of the idempotency comparison. */
	readonly actor?: string;
}

/** An issue beside the moved one in the order now, or a re-ranked one. */
export interface RankedIssue {
	readonly uid: string | null;
	readonly id: string | null;
	readonly title: string | null;
	/** Its stored rank, or null when it sorts at its number. */
	readonly rank: string | null;
}

/** What `issue rank` did. */
export interface IssueRank {
	readonly project: ProjectRef;
	/** The issue as it is now. */
	readonly issue: IssueSummary;
	/** `unchanged` when it was already in the asked place (or had no rank, for `none`): nothing was written. */
	readonly change: "replaced" | "unchanged";
	readonly to: RankPlace;
	readonly previous_rank: string | null;
	/** Its rank now; null for `none`, or an unchanged issue with no rank. */
	readonly rank: string | null;
	/** Its 1-based place in the project's order now. */
	readonly position: number;
	/** The issue just before it in the order now; null at the top. */
	readonly previous: RankedIssue | null;
	/** The issue just after it in the order now; null at the bottom. */
	readonly next: RankedIssue | null;
	/** The other issues a rebalance re-ranked (ADR 0018), in the order they were written; empty without one. */
	readonly rebalanced: readonly RankedIssue[];
	readonly previous_revision: string;
	/** The revision of the moved issue's file now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
}
