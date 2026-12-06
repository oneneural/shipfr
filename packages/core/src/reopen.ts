import type { ClaimView, IssueReopen, WorkflowDefinition } from "@shipfr/contracts";
import type { EvidenceFile } from "./evidence.ts";
import { issueReviewsOf, type ReviewFile } from "./reviews.ts";

// ADR 0026, Reopening (call D): a move out of Done writes a `reopened` review, and its answer states what that does.

/**
 * Whether a move reopens the issue: from a state of the `done` category to one in neither `done` nor `canceled`. A
 * status that names no state of the workflow is never a reopen.
 */
export function isReopen(workflow: WorkflowDefinition, from: string | null, to: string): boolean {
	const category = (slug: string | null) =>
		slug === null ? undefined : workflow.states.find((state) => state.slug === slug)?.category;
	const target = category(to);
	return (
		category(from) === "done" && target !== undefined && target !== "done" && target !== "canceled"
	);
}

/**
 * A reopen's consequences, as every client states them: the issue's evidence records from before (all of them, now
 * stale), the verified approvals of the plan as it stands (they still count), and the claim (unchanged). `plan` is the
 * plan's revision as the move leaves it; `claim` the issue's live claim.
 */
export function reopenConsequences(input: {
	readonly reviews: readonly ReviewFile[];
	readonly evidence: readonly EvidenceFile[];
	readonly plan: string | null;
	readonly claim: ClaimView | null;
}): Omit<IssueReopen, "review" | "reason"> {
	const evidence = input.evidence.flatMap((file) => (file.id === null ? [] : [file.id]));
	const approvals = issueReviewsOf(input.reviews, input.plan)
		.reviews.filter(
			(view) =>
				view.decision === "approved" &&
				view.standing === "verified" &&
				view.plan_revision === input.plan,
		)
		.map((view) => view.id);
	const { claim } = input;
	return {
		evidence,
		approvals,
		claim,
		consequences: [
			evidence.length === 0
				? "There is no evidence to make stale: Done needs evidence recorded from now on"
				: `${listed(evidence)} ${evidence.length === 1 ? "is" : "are"} now stale (reopened) and no longer ${evidence.length === 1 ? "counts" : "count"}: Done needs new evidence`,
			approvals.length === 0
				? "The plan has no approval to keep"
				: `${listed(approvals)} still ${approvals.length === 1 ? "approves" : "approve"} the plan while it is unchanged`,
			claim === null
				? "The issue has no claim, and the reopen takes none"
				: `${claim.actor}'s claim is unchanged`,
			"No record was edited or deleted",
		],
	};
}

/** `a`, `a and b`, `a, b and c`. */
function listed(words: readonly string[]): string {
	if (words.length <= 1) return words.join("");
	return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
