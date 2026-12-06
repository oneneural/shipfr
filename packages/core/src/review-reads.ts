import type { ListReviewsInput, Outcome, ProjectDetail, ReviewList } from "@shipfr/contracts";
import { readPlan } from "@shipfr/markdown";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { success } from "./outcome.ts";
import type { ContentReader, ReviewSeals } from "./ports.ts";
import { issueReviewsOf, loadIssueReviews, planDiffOf } from "./reviews.ts";

/**
 * An issue's plan, its state, every review oldest first, and what changed since the last verified approval (ADR 0026).
 * Reads the issue files to find the issue, then only the review files whose names say they are its; writes nothing,
 * and never makes the review key.
 */
export async function listReviews(
	ports: { readonly content: ContentReader; readonly seals: ReviewSeals },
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
	const loaded = await loadIssueReviews(ports, project.path, project.uid, { uid, id });
	if (!loaded.ok) return loaded;
	const read = readPlan(found.value.detail.body ?? "");
	const current = read?.revision ?? null;
	return success({
		project: refOf(project),
		issue: { uid, id },
		plan: found.value.detail.plan ?? null,
		plan_text: read?.text ?? null,
		...issueReviewsOf(loaded.value, current),
		diff: planDiffOf(loaded.value, read),
	});
}
