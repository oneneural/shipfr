import type { EvidenceList, ListEvidenceInput, Outcome, ProjectDetail } from "@shipfr/contracts";
import { loadEvidenceOf } from "./evidence.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { success } from "./outcome.ts";
import type { ContentReader, ReviewSeals } from "./ports.ts";

/**
 * An issue's evidence (ADR 0026): each acceptance criterion's current record, the stale ones with why and the older
 * ones as history, then every record oldest first, with the plan it is judged against. Reads the issue files to find
 * the issue, then only the evidence and review files whose names say they are its; writes nothing.
 */
export async function listEvidence(
	ports: { readonly content: ContentReader; readonly seals: ReviewSeals },
	project: ProjectDetail,
	input: Omit<ListEvidenceInput, "scope">,
): Promise<Outcome<EvidenceList>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const issues = await loadIssues(ports.content, project);
	if (!issues.ok) return issues;
	const found = findIssue(issues.value, ref.value, project);
	if (!found.ok) return found;
	const { uid, id } = found.value.detail;
	const plan = found.value.detail.plan ?? null;
	const evidence = await loadEvidenceOf(ports, project, found.value.detail, plan?.revision ?? null);
	if (!evidence.ok) return evidence;
	return success({ project: refOf(project), issue: { uid, id }, plan, ...evidence.value });
}
