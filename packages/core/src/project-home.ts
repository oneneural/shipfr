import {
	type IssueDetail,
	type Outcome,
	PROJECT_HOME_ROWS,
	type ProjectDetail,
	type ProjectHome,
} from "@shipfr/contracts";
import { type LiveClaims, liveClaims } from "./claims.ts";
import { linkedProjectsOf, loadLinked } from "./cross-projects.ts";
import { endedExecutions } from "./execution-reads.ts";
import { splitExecutionId } from "./executions.ts";
import { fileNameId } from "./issue-ids.ts";
import type { IssueFile } from "./issue-view.ts";
import { byPlace, linkedFiles, listRowOf, loadProjectIssues, refOf } from "./issues.ts";
import { success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader, RegistryReader } from "./ports.ts";
import { isFinished, issuesByUid } from "./prerequisites.ts";
import { archivedWarning, judgeReady } from "./ready.ts";
import { statesOf } from "./workflow.ts";

/**
 * What Home shows of one project (SHIP-410.2). Home asks this of every project, so it reads the issue files once for
 * the list and the ready work, where `listIssues` and `readyIssues` read them once each, and of the executions only the
 * files that may be an open issue's: a project keeps hundreds of Done issues and one or more executions of each.
 */
export async function projectHome(
	ports: {
		readonly content: ContentReader;
		readonly claims: { readonly reader: ClaimReader; readonly clock: Clock };
		/** Where other projects are, for ready work's cross-project prerequisites (ADR 0013). */
		readonly registry: RegistryReader;
	},
	project: ProjectDetail,
): Promise<Outcome<ProjectHome>> {
	const { content, claims } = ports;
	const read = await loadProjectIssues(content, project);
	if (!read.ok) return read;
	const linked = await linkedFiles(content, project, read.value.files);
	if (!linked.ok) return linked;
	const states = statesOf(read.value.workflow);
	const files = [...linked.value.files].sort(byPlace);
	const live = await liveClaims(claims.reader, claims.clock, project.uid);

	const changed = files
		.filter(({ detail }) => changedAt(detail) !== null)
		// The sort is stable, so issues changed at one time keep the list's order.
		.sort((a, b) => (changedAt(b.detail) ?? 0) - (changedAt(a.detail) ?? 0));
	const last = new Set(changed.slice(0, PROJECT_HOME_ROWS));
	// One whose status names no state is open.
	const isOpen = ({ detail }: IssueFile): boolean => !isFinished(detail.status, states);
	const kept = files.filter((file) => isOpen(file) || file.detail.blocked || last.has(file));

	// An archived project offers no work (ADR 0013).
	const archived = project.archived_at !== null;
	const others = await loadLinked(ports, project, linkedProjectsOf(files));
	const work = await judgeReady(
		ports,
		project,
		read.value,
		async (): Promise<LiveClaims> => live,
		others,
	);
	const waits = { issues: issuesByUid(files), states, linked: others };
	const ready = work.ok && !archived ? work.value.ready : [];

	const open = files.filter(isOpen);
	const ended = await endedExecutions(
		ports,
		project,
		new Set(open.flatMap(({ detail }) => (detail.uid === null ? [] : [detail.uid]))),
		namedForOthers(files, open),
	);

	const { epics, cycles, releases } = linked.value;
	return success(
		{
			project: refOf(project),
			states,
			issues: kept.map(({ detail }) => listRowOf(detail, live, waits)),
			changed_total: changed.length,
			ready: work.ok ? ready.slice(0, PROJECT_HOME_ROWS).map(({ row }) => row) : null,
			ready_total: work.ok ? ready.length : null,
			ready_error: work.ok ? null : work.error,
			ended: ended.ok ? ended.value : null,
			ended_error: ended.ok ? null : ended.error,
		},
		[
			...epics.warnings,
			...cycles.warnings,
			...releases.warnings,
			...live.warnings,
			...(archived ? [archivedWarning(project)] : []),
		],
	);
}

function changedAt(detail: IssueDetail): number | null {
	const at = detail.updated_at === null ? Number.NaN : Date.parse(detail.updated_at);
	return Number.isNaN(at) ? null : at;
}

/**
 * Whether an execution's file is named for an issue that isn't open: no open issue has that ID, in its file or in its
 * file's name, and a closed one does. An ID no issue has now may be an open issue's old one, so its files are read.
 */
function namedForOthers(
	files: readonly IssueFile[],
	open: readonly IssueFile[],
): (name: string) => boolean {
	const idsOf = (some: readonly IssueFile[]): Set<string> =>
		new Set(
			some
				.flatMap(({ name, detail }) => [detail.id, fileNameId(name)])
				.flatMap((id) => (id === null ? [] : [id.toLowerCase()])),
		);
	const ours = idsOf(open);
	const known = idsOf(files);
	return (name) => {
		const id = splitExecutionId(name.replace(/\.md$/i, ""))?.issue.toLowerCase();
		return id !== undefined && known.has(id) && !ours.has(id);
	};
}
