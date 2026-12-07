import type {
	CycleCreate,
	CycleDetail,
	CycleList,
	CycleShow,
	IssueSummary,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { CYCLES_FOLDER } from "@shipfr/contracts";
import {
	CYCLE,
	type CycleFile,
	cycleDetailOf,
	cycleWhen,
	loadCycles,
	localToday,
	parseCycleRef,
	relativeCycle,
} from "./cycles.ts";
import { type IssueFile, summarizeIssue } from "./issue-view.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import { compareStatus, statusOrder } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import { findRecord } from "./planning-records.ts";
import type { Clock, ContentReader } from "./ports.ts";
import { statesOf } from "./workflow.ts";

// The cycle reads (ADR 0031): the cycle files with the project's issues, whose progress they derive, and each cycle's
// phase from the local date.

/** The project's cycles by `starts`, each with its phase and its progress over the project's issues (ADR 0031). */
export async function listCycles(
	content: ContentReader,
	project: ProjectDetail,
	clock: Clock,
): Promise<Outcome<CycleList>> {
	const read = await readWithIssues(content, project, clock);
	if (!read.ok) return read;
	const shown = read.value.cycles.map((file) => {
		const { body: _body, project_uid: _p, created_at: _c, ...summary } = read.value.detail(file);
		return summary;
	});
	return success({
		project: refOf(project),
		cycles: shown,
		total: shown.length,
		today: read.value.today,
		states: read.value.states,
	});
}

/** One cycle by ID, UID or `current`, with its issues by state in workflow order, then readable ID (ADR 0031). */
export async function showCycle(
	content: ContentReader,
	project: ProjectDetail,
	ref: string,
	clock: Clock,
): Promise<Outcome<CycleShow>> {
	const when = relativeCycle(ref);
	const wanted = when === null ? parseCycleRef(ref) : null;
	if (wanted !== null && !wanted.ok) return wanted;
	const read = await readWithIssues(content, project, clock);
	if (!read.ok) return read;
	const { today, states, issues } = read.value;
	const found =
		wanted === null
			? cycleWhen(read.value.cycles, when ?? "current", today, project, ref)
			: findRecord(CYCLE, read.value.cycles, wanted.value, project);
	if (!found.ok) return found;
	const cycle = read.value.detail(found.value);
	const mine =
		cycle.uid === null ? [] : issues.filter(({ detail }) => detail.cycle_uid === cycle.uid);
	// A stable sort: within a state, the files keep their readable-ID order.
	const ordered: IssueSummary[] = mine
		.map(({ detail }) => summarizeIssue(detail))
		.sort(
			(a, b) =>
				statusOrder(a.status, states) - statusOrder(b.status, states) ||
				compareStatus(a.status, b.status),
		);
	return success({ project: refOf(project), cycle, issues: ordered, today, states });
}

/** The project's cycle files and issues, read together, today's date, and a cycle's detail over them. */
export async function readWithIssues(
	content: ContentReader,
	project: ProjectDetail,
	clock: Clock,
): Promise<
	Outcome<{
		readonly cycles: readonly CycleFile[];
		readonly issues: readonly IssueFile[];
		readonly states: ReturnType<typeof statesOf>;
		readonly today: string;
		readonly detail: (file: CycleFile) => CycleDetail;
	}>
> {
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const cycles = await loadCycles(content, project);
	if (!cycles.ok) return cycles;
	const states = statesOf(issues.value.workflow);
	const today = localToday(clock);
	return success({
		cycles: cycles.value,
		issues: issues.value.files,
		states,
		today,
		detail: (file) => cycleDetailOf(file, issues.value.files, states, today),
	});
}

/** A new cycle read back as `cycle show` reads it, for `cycle create` and its receipt. */
export async function createdCycle(
	content: ContentReader,
	project: ProjectDetail,
	name: string,
	clock: Clock,
): Promise<Outcome<CycleCreate>> {
	const read = await readWithIssues(content, project, clock);
	if (!read.ok) return read;
	const created = read.value.cycles.find((file) => file.name === name);
	if (created === undefined) {
		return failure(
			"not_found.cycle",
			`${CYCLES_FOLDER}/${name} was removed just after ShipFR created it.`,
			{ details: { file: `${CYCLES_FOLDER}/${name}` } },
		);
	}
	return success({ project: refOf(project), cycle: read.value.detail(created) });
}
