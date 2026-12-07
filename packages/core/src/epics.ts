import {
	type Diagnostic,
	EPIC_STATUSES,
	EPICS_FOLDER,
	type EpicDetail,
	type EpicLink,
	type EpicStatus,
	type Outcome,
	type ProjectDetail,
	type WorkflowState,
} from "@shipfr/contracts";
import type { IssueFile } from "./issue-view.ts";
import {
	loadRecords,
	parseRecordRef,
	type RecordFile,
	type RecordKind,
	type RecordRef,
	recordDetail,
	recordLinkOf,
	withRecordLinks,
} from "./planning-records.ts";
import type { ContentReader } from "./ports.ts";

// Epics (ADR 0031, calls 1 to 3): planning records in `.shipfr/epics/`, named `epic-<n>-<slug>.md`, that issues point
// to with `epic_uid`. Their progress is derived from those issues on each read; nothing is stored.

export const EPIC: RecordKind<EpicStatus> = {
	folder: EPICS_FOLDER,
	prefix: "epic",
	noun: "epic",
	statuses: EPIC_STATUSES,
	issueKey: "epic_uid",
	unresolved: "link.epic_unresolved",
	notFound: "not_found.epic",
	listCommand: "shipfr epic list",
};

export type EpicFile = RecordFile<EpicStatus>;

/** Every epic file of the project, checked on its own and against the others, by the number in its ID. */
export function loadEpics(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<EpicFile[]>> {
	return loadRecords(
		EPIC,
		{
			list: (root) => content.listEpicFiles(root),
			read: (root, name) => content.readEpicFile(root, name),
		},
		project,
	);
}

/** What a read that only links issues to their epics has: the epic files, or none and the warning
 * `epics.unreadable` when the folder can't be read, so the read answers with its links unresolved. */
export interface ReadableEpics {
	readonly epics: Outcome<EpicFile[]>;
	readonly files: readonly EpicFile[];
	readonly warnings: readonly Diagnostic[];
}

/** The project's epics for a read that links issues to them: a folder that can't be read is a warning, never a
 * failure, so a project's issues read as they did before epics (ADR 0031). */
export async function readEpicsForLinks(
	content: ContentReader,
	project: ProjectDetail,
): Promise<ReadableEpics> {
	const epics = await loadEpics(content, project);
	if (epics.ok) return { epics, files: epics.value, warnings: [] };
	return {
		epics,
		files: [],
		warnings: [{ code: "epics.unreadable", severity: "warning", message: epics.error.message }],
	};
}

/** An epic reference: its ID (`epic-3`, any case) or UID. */
export function parseEpicRef(ref: string, field = "ref"): Outcome<RecordRef> {
	return parseRecordRef(EPIC, ref, field);
}

/** The epic a file's values describe, with its state and its progress over `issues`. */
export function epicDetailOf(
	file: EpicFile,
	issues: readonly IssueFile[],
	states: readonly WorkflowState[],
): EpicDetail {
	return recordDetail(EPIC, file, issues, states);
}

/** The issue's epic as a link, with its ID, title and status; null when it has none. */
export function epicLinkOf(files: readonly EpicFile[], uid: string | null): EpicLink | null {
	return recordLinkOf(files, uid);
}

/** The issues with `link.epic_unresolved` where their `epic_uid` names no epic file (ADR 0031). */
export function withEpicLinks(
	issues: readonly IssueFile[],
	epics: readonly EpicFile[],
): IssueFile[] {
	return withRecordLinks(EPIC, issues, epics);
}
