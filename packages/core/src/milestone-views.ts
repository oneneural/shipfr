import type {
	IssueSummary,
	MilestoneCreate,
	MilestoneDetail,
	MilestoneList,
	MilestoneShow,
	MilestoneSummary,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { MILESTONES_FOLDER } from "@shipfr/contracts";
import { summarizeIssue } from "./issue-view.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import {
	compareStatus,
	detailOf,
	findMilestone,
	inOrder,
	loadMilestones,
	type MilestoneFile,
	parseMilestoneRef,
	statusOrder,
} from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader } from "./ports.ts";
import { statesOf } from "./workflow.ts";

// The milestone reads (ADR 0017): the milestone files with the project's issues, whose progress they derive.

/** The project's milestones in its order (ADR 0018), each with its progress over the project's issues (ADR 0017). */
export async function listMilestones(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<MilestoneList>> {
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const milestones = await loadMilestones(content, project);
	if (!milestones.ok) return milestones;
	const states = statesOf(issues.value.workflow);
	const shown = inOrder(milestones.value).map((file) =>
		summarizeMilestone(detailOf(file, issues.value.files, states)),
	);
	return success({
		project: refOf(project),
		milestones: shown,
		total: shown.length,
		states,
	});
}

/** The summary fields of a milestone, for lists. */
export function summarizeMilestone(detail: MilestoneDetail): MilestoneSummary {
	const { body: _body, project_uid: _project, created_at: _created, ...summary } = detail;
	return summary;
}

/** One milestone by ID or UID, with its issues by state in workflow order, then readable ID (ADR 0017). */
export async function showMilestone(
	content: ContentReader,
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<MilestoneShow>> {
	const wanted = parseMilestoneRef(ref);
	if (!wanted.ok) return wanted;
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const milestones = await loadMilestones(content, project);
	if (!milestones.ok) return milestones;
	const found = findMilestone(milestones.value, wanted.value, project);
	if (!found.ok) return found;
	const states = statesOf(issues.value.workflow);
	const milestone = detailOf(found.value, issues.value.files, states);
	const mine =
		milestone.uid === null
			? []
			: issues.value.files.filter(({ detail }) => detail.milestone_uid === milestone.uid);
	// A stable sort: within a state, the files keep their readable-ID order.
	const ordered: IssueSummary[] = mine
		.map(({ detail }) => summarizeIssue(detail))
		.sort(
			(a, b) =>
				statusOrder(a.status, states) - statusOrder(b.status, states) ||
				compareStatus(a.status, b.status),
		);
	return success({ project: refOf(project), milestone, issues: ordered, states });
}

/** The project's milestone files and issues, read together, and a milestone's detail over them. */
export async function readWithIssues(
	content: ContentReader,
	project: ProjectDetail,
): Promise<
	Outcome<{
		readonly milestones: readonly MilestoneFile[];
		readonly detail: (file: MilestoneFile) => MilestoneDetail;
	}>
> {
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const milestones = await loadMilestones(content, project);
	if (!milestones.ok) return milestones;
	const states = statesOf(issues.value.workflow);
	return success({
		milestones: milestones.value,
		detail: (file) => detailOf(file, issues.value.files, states),
	});
}

/** A new milestone read back as `milestone show` reads it, for `milestone create` and its receipt. */
export async function createdResult(
	content: ContentReader,
	project: ProjectDetail,
	name: string,
): Promise<Outcome<MilestoneCreate>> {
	const read = await readWithIssues(content, project);
	if (!read.ok) return read;
	const created = read.value.milestones.find((file) => file.name === name);
	if (created === undefined) {
		return failure(
			"not_found.milestone",
			`${MILESTONES_FOLDER}/${name} was removed just after ShipFR created it.`,
			{ details: { file: `${MILESTONES_FOLDER}/${name}` } },
		);
	}
	return success({ project: refOf(project), milestone: read.value.detail(created) });
}
