import type {
	Diagnostic,
	IssueEvidence,
	MissingReview,
	MissingReviewProblem,
	RecordedDecision,
} from "@shipfr/contracts";
import { REVIEWS_FOLDER } from "@shipfr/contracts";
import { newestReopen } from "./evidence.ts";
import { type LoadedReviews, type LostDecision, newestLost } from "./reviews.ts";

// ADR 0026, a decision given here outlives its file: what a decision whose file is missing or altered says to people and
// agents, only while something still depends on it.

const PROBLEM_TEXT: Readonly<Record<MissingReviewProblem, string>> = {
	missing: "the file of that review is missing here",
	altered: "the file of that review has been altered",
	no_key: "this machine has no key to check the file of that review",
};

function decidedText(shown: string | null, decision: RecordedDecision): string {
	switch (decision) {
		case "approved":
			return "approved the plan";
		case "changes_requested":
			return "requested changes to the plan";
		case "reopened":
			return `reopened ${shown ?? "the issue"}`;
	}
}

/** Who decided what, and what happened to its file: `dana requested changes to the plan (ATL-1-r2), and ...`. */
export function lostText(shown: string | null, lost: LostDecision): string {
	return `${lost.actor} ${decidedText(shown, lost.decision)} (${lost.id}), and ${PROBLEM_TEXT[lost.problem]}`;
}

/**
 * The decisions given here whose files are missing or altered and that still matter: the newest one on the plan's
 * revision now, unless the plan is approved all the same, and the newest reopen, while a criterion has no evidence that
 * stands and has some that only this reopen makes stale. `evidence` is null when it couldn't be read.
 */
export function missingReviewsOf(
	reviews: LoadedReviews,
	plan: {
		readonly revision: string | null;
		readonly state: string;
	},
	evidence: IssueEvidence | null,
	shown: string,
): MissingReview[] {
	const found: MissingReview[] = [];
	const add = (lost: LostDecision, holds: string, next: string): void => {
		found.push({
			id: lost.id,
			uid: lost.uid,
			file: `${REVIEWS_FOLDER}/${lost.id}.md`,
			decision: lost.decision,
			plan_revision: lost.planRevision,
			actor: lost.actor,
			created_at: lost.createdAt,
			problem: lost.problem,
			message: `${lostText(shown, lost)}. ${holds}`,
			next: `${next} ${BACK}`,
		});
	};
	const decision = newestLost(reviews, plan.revision);
	if (decision !== null && plan.state !== "approved") {
		add(
			decision,
			decision.decision === "approved"
				? "Without its file the approval doesn't count."
				: "The plan stays at changes requested until a person decides again.",
			`A person decides again: \`shipfr issue approve ${shown}\` or \`shipfr issue request-changes ${shown} --reason <text>\` in a terminal, or the same buttons on the issue's page.`,
		);
	}
	const reopen = newestLostReopen(reviews);
	const criteria = reopen === null ? [] : staleByIt(reviews, evidence);
	if (reopen !== null && criteria.length > 0) {
		add(
			reopen,
			"Evidence from before it stays stale.",
			`Approving the plan doesn't change that. Record new evidence for ${criteria.join(", ")}: \`shipfr issue evidence ${shown}${criteria.map((id) => ` --ac ${id}`).join("")} --passed --source <what showed it>\`.`,
		);
	}
	return found;
}

const BACK = "If the file comes back as it was, it counts again by itself.";

function newestLostReopen({ lost }: LoadedReviews): LostDecision | null {
	const at = newestReopen(lost);
	return at === null ? null : (lost.findLast((one) => one.createdAt === at) ?? null);
}

/** The criteria without evidence that stands, whose evidence a lost reopen alone makes stale. */
function staleByIt(
	{ files, renamed }: Pick<LoadedReviews, "files" | "renamed">,
	evidence: IssueEvidence | null,
): string[] {
	const verified = newestReopen([
		...files.filter((file) => file.valid && file.unverified === null),
		...renamed,
	]);
	return (evidence?.criteria ?? [])
		.filter(
			(criterion) =>
				!criterion.removed &&
				criterion.current === null &&
				criterion.stale.some(
					({ reasons, created_at: at }) =>
						reasons.length === 1 &&
						reasons[0] === "reopened" &&
						at !== null &&
						// From after every reopen whose file is there: only the lost one makes it stale.
						(verified === null || Date.parse(at) >= Date.parse(verified)),
				),
		)
		.map((criterion) => criterion.id);
}

/** The warnings a read carries for them (`review.missing`), each with what a person does next. */
export function missingWarnings(missing: readonly MissingReview[]): Diagnostic[] {
	return missing.map((one) => ({
		code: "review.missing",
		severity: "warning",
		message: `${one.message} ${one.next}`,
		details: {
			review: one.id,
			file: one.file,
			decision: one.decision,
			actor: one.actor,
			problem: one.problem,
		},
	}));
}

/** The warning of a read whose decisions given here can't be read, so a missing one isn't named; none when they were. */
export function unreadWarnings({ unread }: LoadedReviews): Diagnostic[] {
	return unread === null
		? []
		: [
				{
					code: "claims.unavailable",
					severity: "warning",
					message: `The decisions given on this machine can't be read, so whether one is missing isn't shown: ${unread}`,
				},
			];
}
