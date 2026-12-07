import type {
	EpicCreate,
	EpicDetail,
	EpicList,
	EpicShow,
	IssueSummary,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { EPICS_FOLDER } from "@shipfr/contracts";
import { EPIC, type EpicFile, epicDetailOf, loadEpics, parseEpicRef } from "./epics.ts";
import { summarizeIssue } from "./issue-view.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import { compareStatus, statusOrder } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import { findRecord } from "./planning-records.ts";
import type { ContentReader } from "./ports.ts";
import { statesOf } from "./workflow.ts";

// The epic reads (ADR 0031): the epic files with the project's issues, whose progress they derive.

/** The project's epics, each with its progress over the project's issues (ADR 0031). */
export async function listEpics(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<EpicList>> {
	const read = await readWithIssues(content, project);
	if (!read.ok) return read;
	const shown = read.value.epics.map((file) => {
		const { body: _body, project_uid: _p, created_at: _c, ...summary } = read.value.detail(file);
		return summary;
	});
	return success({
		project: refOf(project),
		epics: shown,
		total: shown.length,
		states: read.value.states,
	});
}

/** One epic by ID or UID, with its issues by state in workflow order, then readable ID (ADR 0031). */
export async function showEpic(
	content: ContentReader,
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<EpicShow>> {
	const wanted = parseEpicRef(ref);
	if (!wanted.ok) return wanted;
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const epics = await loadEpics(content, project);
	if (!epics.ok) return epics;
	const found = findRecord(EPIC, epics.value, wanted.value, project);
	if (!found.ok) return found;
	const states = statesOf(issues.value.workflow);
	const epic = epicDetailOf(found.value, issues.value.files, states);
	const mine =
		epic.uid === null
			? []
			: issues.value.files.filter(({ detail }) => detail.epic_uid === epic.uid);
	// A stable sort: within a state, the files keep their readable-ID order.
	const ordered: IssueSummary[] = mine
		.map(({ detail }) => summarizeIssue(detail))
		.sort(
			(a, b) =>
				statusOrder(a.status, states) - statusOrder(b.status, states) ||
				compareStatus(a.status, b.status),
		);
	return success({ project: refOf(project), epic, issues: ordered, states });
}

/** The project's epic files and issues, read together, and an epic's detail over them. */
export async function readWithIssues(
	content: ContentReader,
	project: ProjectDetail,
): Promise<
	Outcome<{
		readonly epics: readonly EpicFile[];
		readonly states: ReturnType<typeof statesOf>;
		readonly detail: (file: EpicFile) => EpicDetail;
	}>
> {
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const epics = await loadEpics(content, project);
	if (!epics.ok) return epics;
	const states = statesOf(issues.value.workflow);
	return success({
		epics: epics.value,
		states,
		detail: (file) => epicDetailOf(file, issues.value.files, states),
	});
}

/** A new epic read back as `epic show` reads it, for `epic create` and its receipt. */
export async function createdEpic(
	content: ContentReader,
	project: ProjectDetail,
	name: string,
): Promise<Outcome<EpicCreate>> {
	const read = await readWithIssues(content, project);
	if (!read.ok) return read;
	const created = read.value.epics.find((file) => file.name === name);
	if (created === undefined) {
		return failure(
			"not_found.epic",
			`${EPICS_FOLDER}/${name} was removed just after ShipFR created it.`,
			{
				details: { file: `${EPICS_FOLDER}/${name}` },
			},
		);
	}
	return success({ project: refOf(project), epic: read.value.detail(created) });
}
