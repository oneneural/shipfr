import type { ClaimView, IssueReopen, WorkflowDefinition } from "@shipfr/contracts";
import { type EvidenceFile, staleByReopen } from "./evidence.ts";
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
 * A reopen's consequences, as every client states them: the evidence records the reopen makes stale (those recorded
 * before `reopenedAt`, the reopen review's `created_at`, by the same rule as staleness), the verified approvals of the
 * plan as it stands (they still count), and the claim (unchanged). `plan` is the plan's revision as the move leaves
 * it; `claim` the issue's live claim; `shippedIn` names each release whose `shipped` list holds the issue (ADR 0031),
 * which keeps it; `would` words them for a check or a dry run, which write nothing.
 */
export function reopenConsequences(input: {
	readonly reviews: readonly ReviewFile[];
	readonly evidence: readonly EvidenceFile[];
	readonly plan: string | null;
	readonly claim: ClaimView | null;
	readonly reopenedAt: string;
	readonly would: boolean;
	/** Each release that shipped the issue, by version (else ID); left out or empty, no sentence. */
	readonly shippedIn?: readonly string[];
}): Omit<IssueReopen, "review" | "reason"> {
	const ids = (files: readonly EvidenceFile[]) =>
		files.flatMap((file) => (file.id === null ? [] : [file.id]));
	const evidence = ids(input.evidence.filter((file) => staleByReopen(file, input.reopenedAt)));
	// Still counting: valid records from the reopen's second or later. An invalid file (no readable created_at) counts
	// for nothing, so it is in neither list.
	const standing = ids(
		input.evidence.filter(
			(file) => file.createdAt !== null && !staleByReopen(file, input.reopenedAt),
		),
	);
	const approvals = issueReviewsOf(input.reviews, input.plan)
		.reviews.filter(
			(view) =>
				view.decision === "approved" &&
				view.standing === "verified" &&
				view.plan_revision === input.plan,
		)
		.map((view) => view.id);
	const { claim, would } = input;
	const one = (words: readonly string[], single: string, many: string) =>
		words.length === 1 ? single : many;
	return {
		evidence,
		approvals,
		claim,
		consequences: [
			evidence.length === 0
				? would
					? "There is no evidence to make stale: Done would need evidence recorded from then on"
					: "There is no evidence to make stale: Done needs evidence recorded from now on"
				: would
					? `${listed(evidence)} would be stale (reopened) and no longer ${one(evidence, "count", "count")}: Done would need new evidence`
					: `${listed(evidence)} ${one(evidence, "is", "are")} now stale (reopened) and no longer ${one(evidence, "counts", "count")}: Done needs new evidence`,
			...(standing.length === 0
				? []
				: [
						`${listed(standing)} ${one(standing, "was", "were")} recorded in the reopen's second or later, so ${one(standing, "it", "they")} ${would ? "would still count" : one(standing, "still counts", "still count")}`,
					]),
			approvals.length === 0
				? "The plan has no approval to keep"
				: would
					? `${listed(approvals)} would still approve the plan while it is unchanged`
					: `${listed(approvals)} still ${one(approvals, "approves", "approve")} the plan while it is unchanged`,
			claim === null
				? would
					? "The issue has no claim, and the reopen would take none"
					: "The issue has no claim, and the reopen takes none"
				: would
					? `${claim.actor}'s claim would be unchanged`
					: `${claim.actor}'s claim is unchanged`,
			// A reopened issue stays shipped: no release file is edited (ADR 0031's amendment to ADR 0026).
			...(input.shippedIn ?? []).map((release) =>
				would
					? `It shipped in ${release}; the release would keep it`
					: `It shipped in ${release}; the release keeps it`,
			),
			would ? "No record would be edited or deleted" : "No record was edited or deleted",
		],
	};
}

/** `a`, `a and b`, `a, b and c`. */
function listed(words: readonly string[]): string {
	if (words.length <= 1) return words.join("");
	return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
