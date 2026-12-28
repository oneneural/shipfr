import type {
	CriterionEvidence,
	EvidenceStaleReason,
	EvidenceView,
	MoveReason,
	Outcome,
	ReviewView,
	ShipfrError,
} from "@shipfr/contracts";
import { EVIDENCE_FOLDER, REVIEWS_FOLDER } from "@shipfr/contracts";
import { readPlan } from "@shipfr/markdown";
import { readCriteria } from "./criteria.ts";
import {
	criterionEvidenceOf,
	type EvidenceBasis,
	type EvidenceFile,
	evidenceBasis,
	evidenceViewOf,
	loadIssueEvidence,
} from "./evidence.ts";
import type { ProjectOwner } from "./forks.ts";
import { lostText } from "./missing-reviews.ts";
import { failure, success } from "./outcome.ts";
import {
	issueReviewsOf,
	type LoadedReviews,
	loadIssueReviews,
	NO_REVIEWS,
	newestCounting,
	newestLost,
	type ReviewReads,
} from "./reviews.ts";

// ADR 0026, Gates: `plan_approval`, `evidence` and `observed_evidence`, judged on the issue as a move would leave it.

/** What the completion gates read besides the body: the issue's review and evidence files, read and checked. */
export interface CompletionFiles {
	readonly reviews: LoadedReviews;
	readonly evidence: readonly EvidenceFile[];
}

/** No reviews and no evidence: a new issue's, or an issue's whose files the move doesn't need. */
export const NO_COMPLETION_FILES: CompletionFiles = { reviews: NO_REVIEWS, evidence: [] };

/**
 * The issue's review and evidence files, each seal checked, for a move into a state that requires one of ADR 0026's
 * gates. A folder that can't be read is `io.failure` (`details.folder` names it), and decisions given here that can't be
 * read are `store.runtime_invalid`: the gates can't be judged, so nothing is written.
 */
export async function loadCompletionFiles(
	ports: ReviewReads,
	project: { readonly path: string; readonly uid: string } & ProjectOwner,
	issue: { readonly id: string | null; readonly uid: string | null },
): Promise<Outcome<CompletionFiles>> {
	const reviews = await loadIssueReviews(ports, project.path, project, issue);
	if (!reviews.ok) return inFolder(reviews.error, REVIEWS_FOLDER);
	if (reviews.value.unread !== null) {
		return failure(
			"store.runtime_invalid",
			`The decisions given on this machine can't be read, so whether one is missing can't be told: ${reviews.value.unread}`,
			{ hint: "Run shipfr doctor, then try again." },
		);
	}
	const evidence = await loadIssueEvidence(ports.content, project.path, project, issue);
	if (!evidence.ok) return inFolder(evidence.error, EVIDENCE_FOLDER);
	return success({ reviews: reviews.value, evidence: evidence.value });
}

/** A folder's failure with the folder named in `details.folder`, so a reader can say which one couldn't be read. */
function inFolder<T>(error: ShipfrError, folder: string): Outcome<T> {
	return { ok: false, error: { ...error, details: { ...error.details, folder } } };
}

type PlanReason = Extract<MoveReason, { code: "plan_approval" }>;
type EvidenceReason = Extract<MoveReason, { code: "evidence" | "observed_evidence" }>;

/**
 * Why `plan_approval` doesn't hold: none when the plan's state, read from the verified reviews only, is Approved.
 * Otherwise the state's reason, then the newest decision on the plan when it was given here and its file is missing or
 * altered, then each review of the plan's current revision that doesn't count, oldest first.
 * `shown` names the issue (its ID), null for a new one.
 */
export function planApprovalReasons(
	shown: string | null,
	body: string,
	files: CompletionFiles,
): PlanReason[] {
	const current = readPlan(body)?.revision ?? null;
	const { state, reviews } = issueReviewsOf(files.reviews, current);
	if (state === "approved") return [];
	const reason = (
		problem: PlanReason["problem"],
		message: string,
		review: Pick<ReviewView, "id" | "unverified"> | null = null,
	): PlanReason => ({
		code: "plan_approval",
		message,
		problem,
		state,
		review: review?.id ?? null,
		unverified: problem === "unverified" ? (review?.unverified ?? null) : null,
	});
	if (state === "no_plan") {
		return [reason("no_plan", shown === null ? "A new issue has no plan" : `${shown} has no plan`)];
	}
	const onPlan = (view: ReviewView): boolean =>
		view.decision === "approved" || view.decision === "changes_requested";
	const counted = reviews.filter((view) => onPlan(view) && view.standing !== "invalid");
	const newest = (keep: (view: ReviewView) => boolean): ReviewView | null =>
		[...counted].reverse().find(keep) ?? null;
	const reasons: PlanReason[] = [];
	const lost = newestLost(files.reviews, current);
	// Changes requested here decide the state by themselves; a lost approval is named beside the state's own reason.
	const lostRequest = lost?.decision === "changes_requested";
	// Null unless a request that counts decides, whatever name its file has.
	const asked =
		state === "changes_requested" && !lostRequest ? newestCounting(files.reviews, current) : null;
	if (asked !== null) {
		reasons.push(
			reason(
				"changes_requested",
				`${asked.actor ?? "Someone"} requested changes to the plan (${asked.id})`,
				{ id: asked.id ?? "", unverified: null },
			),
		);
	} else if (!lostRequest) {
		// Unreviewed or stale: the newest verified approval of an earlier revision says what changed since.
		const approval =
			state === "stale"
				? newest((view) => view.standing === "stale" && view.decision === "approved")
				: null;
		reasons.push(
			approval === null
				? reason("no_approval", "The plan has no approval")
				: reason(
						"plan_changed",
						`The plan changed since ${approval.actor ?? "someone"} approved it (${approval.id})`,
						approval,
					),
		);
	}
	if (lost !== null) {
		reasons.push(
			reason("decision_missing", lostText(shown, lost), { id: lost.id, unverified: null }),
		);
	}
	// A review of this revision that doesn't count is named, so nobody wonders why their approval is ignored; not an
	// altered copy of the one named above.
	for (const view of reviews) {
		if (!onPlan(view) || view.plan_revision !== current) continue;
		if (view.id === lost?.id || view.id === asked?.id) continue;
		if (view.standing === "unverified") {
			reasons.push(reason("unverified", `${view.id} is unverified, so it doesn't count`, view));
		} else if (view.standing === "invalid") {
			reasons.push(reason("invalid", `${view.id} has errors, so it doesn't count`, view));
		}
	}
	return reasons;
}

const STALE_TEXT: Readonly<Record<EvidenceStaleReason, string>> = {
	plan_changed: "the plan changed",
	criterion_changed: "the criterion changed",
	reopened: "the issue was reopened",
};

/**
 * Why `evidence` or `observed_evidence` doesn't hold: for each acceptance criterion that isn't removed, in the body's
 * order, the reason its current evidence (the newest record covering it that isn't stale) isn't a pass. With
 * `observed_evidence` only observed records count. The Definition of Done is never covered (call G), and an issue with
 * no acceptance criteria passes.
 */
export function evidenceReasons(
	gate: "evidence" | "observed_evidence",
	body: string,
	files: CompletionFiles,
): EvidenceReason[] {
	const live = readCriteria(body).items.filter(
		(item) => item.section === "acceptance_criteria" && !item.removed,
	);
	if (live.length === 0) return [];
	// No Git links: a record's commit beside the newest link is informational only and never decides a gate (ADR 0028).
	const basis: EvidenceBasis = evidenceBasis(
		body,
		readPlan(body)?.revision ?? null,
		files.reviews,
		[],
	);
	const views = files.evidence.map((file) => evidenceViewOf(file, basis));
	const byId = (list: readonly CriterionEvidence[]): Map<string, CriterionEvidence> =>
		new Map(list.map((entry) => [entry.id, entry]));
	const all = byId(criterionEvidenceOf(views, basis));
	const observed =
		gate === "observed_evidence"
			? byId(
					criterionEvidenceOf(
						views.filter((view: EvidenceView) => view.provenance === "observed"),
						basis,
					),
				)
			: all;
	const reasons: EvidenceReason[] = [];
	const seen = new Set<string>();
	for (const item of live) {
		const reason = (
			problem: EvidenceReason["problem"],
			message: string,
			evidence: string | null = null,
			stale: readonly EvidenceStaleReason[] = [],
		): EvidenceReason => ({
			code: gate,
			message,
			problem,
			id: item.id,
			text: item.text,
			evidence,
			stale,
		});
		if (item.id === null) {
			reasons.push(
				reason(
					"no_id",
					`${JSON.stringify(item.text)} has no ID such as AC-1, so it can't have evidence`,
				),
			);
			continue;
		}
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		const { id } = item;
		const counted = observed.get(id);
		const current = counted?.current ?? null;
		if (current !== null) {
			if (current.outcome !== "passed") {
				reasons.push(reason("failed", `${id}'s evidence ${current.id} failed`, current.id));
			}
			continue;
		}
		const anyCurrent = all.get(id)?.current ?? null;
		if (gate === "observed_evidence" && anyCurrent !== null) {
			reasons.push(
				reason(
					"self_reported_only",
					`${id} has only self-reported evidence (${anyCurrent.id})`,
					anyCurrent.id,
				),
			);
			continue;
		}
		const stale = counted?.stale[0];
		if (stale !== undefined) {
			reasons.push(
				reason(
					"stale",
					`${id}'s evidence ${stale.id} is stale: ${stale.reasons.map((why) => STALE_TEXT[why]).join(" and ")}`,
					stale.id,
					stale.reasons,
				),
			);
			continue;
		}
		reasons.push(reason("no_evidence", `${id} has no evidence`));
	}
	return reasons;
}
