import type { ListReviewsInput, Outcome, ProjectDetail, ReviewList } from "@shipfr/contracts";
import { readPlan } from "@shipfr/markdown";
import { loadEvidenceOf } from "./evidence.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { missingReviewsOf, missingWarnings, unreadWarnings } from "./missing-reviews.ts";
import { success } from "./outcome.ts";
import { issueReviewsOf, loadIssueReviews, planDiffOf, type ReviewReads } from "./reviews.ts";

/**
 * An issue's plan, its state, every review oldest first, and what changed since the last verified approval (ADR 0026).
 * Reads the issue files to find the issue, then only the review files whose names say they are its; writes nothing,
 * and never makes the review key.
 */
export async function listReviews(
	ports: ReviewReads & {
		/** Whether a decision given here whose file is missing is named: not off the home branch (ADR 0008). */
		readonly nameMissing: boolean;
	},
	project: ProjectDetail,
	input: Omit<ListReviewsInput, "scope">,
): Promise<Outcome<ReviewList>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const issues = await loadIssues(ports.content, project);
	if (!issues.ok) return issues;
	const found = findIssue(issues.value, ref.value, project);
	if (!found.ok) return found;
	const { uid, id } = found.value.detail;
	const loaded = await loadIssueReviews(ports, project.path, project, { uid, id });
	if (!loaded.ok) return loaded;
	const read = readPlan(found.value.detail.body ?? "");
	const current = read?.revision ?? null;
	const reviews = issueReviewsOf(loaded.value, current);
	const lost = ports.nameMissing && id !== null ? loaded.value.lost : [];
	// Evidence is read only for a reopen given here that is missing: whether one still matters is told by it.
	const evidence = lost.some((one) => one.decision === "reopened")
		? await loadEvidenceOf(ports, project, found.value.detail, current, loaded.value, [])
		: null;
	const missing =
		lost.length === 0 || id === null
			? []
			: missingReviewsOf(
					loaded.value,
					{ revision: current, state: reviews.state },
					evidence?.ok ? evidence.value : null,
					id,
				);
	return success(
		{
			project: refOf(project),
			issue: { uid, id },
			plan: found.value.detail.plan ?? null,
			plan_text: read?.text ?? null,
			...reviews,
			...(missing.length === 0 ? {} : { missing }),
			diff: planDiffOf(loaded.value.files, read),
		},
		[...missingWarnings(missing), ...unreadWarnings(loaded.value)],
	);
}
