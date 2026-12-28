import type { IssueStatus, Outcome, ProjectDetail } from "@shipfr/contracts";
import { issueEntryOf } from "./index-files.ts";
import { checkIssueSet } from "./issue-set.ts";
import {
	ISSUES_FOLDER,
	type IssueFile,
	readIssueView,
	type StandInValues,
	standInIssue,
	viewIssue,
} from "./issue-view.ts";
import { loadProjectIssues, sortByNumber } from "./issues.ts";
import { success } from "./outcome.ts";
import type {
	Clock,
	ContentReader,
	IndexEntry,
	IndexedIssue,
	IndexUpdate,
	SearchIndex,
	SourceRead,
} from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { UNREAD_WHY, UnreadFiles } from "./unread.ts";
import { type ProjectWorkflow, statesOf } from "./workflow.ts";

/** What the lookup reads: the issue files, the search index's rows (and, to repair them, the index), the clock. */
export type LookupPorts = {
	readonly content: ContentReader;
	readonly index: Pick<SearchIndex, "issueLinks" | "documentLinks" | "open">;
	readonly clock: Clock;
	/** ShipFR's live credentials, for a show that has them (ADR 0033): the views it reads warn of them. */
	readonly credentials?: readonly string[];
};

/**
 * A project's issues as the lookup by UID sees them (SHIP-300.3): every listed issue file, in readable-number order,
 * either read from its file or stood in for by the search index's row for it. A row stands in only while the file's
 * stamp is the one indexed; every other file (new, changed, renamed, or all of them without a usable index) is read.
 * So who has which UID is always what the files say, and the set is the one a full read gives.
 */
export interface IssueLookup {
	/** Every issue file, in readable-number order, not yet checked against each other. */
	readonly files: readonly IssueFile[];
	/**
	 * The set as `loadProjectIssues` gives it (checked across files, in readable-number order), with the files named
	 * read from disk instead of stood in for. A file read now that no longer says what its row said (it changed since
	 * it was listed) makes this read every file instead, so a lookup never returns the wrong issue.
	 */
	complete(names: Iterable<string>): Promise<Outcome<IssueFile[]>>;
	/**
	 * Brings the index's rows for this project's issues up to date with the files read here, and forgets rows of files
	 * no longer listed: only the index, in one transaction, each change only where the index still holds what was seen.
	 * Never fails: an index that is busy, can't be used or is in memory is left as it is.
	 */
	repair(): Promise<void>;
	/** The issue files whose reading failed: each is in `files` as one that can't be read. */
	readonly unread: UnreadFiles;
}

/** A file read because its row didn't stand in for it: what the repair writes. */
interface Fresh {
	readonly name: string;
	readonly stamp: string;
	readonly read: Exclude<SourceRead, { kind: "missing" }>;
	readonly file: IssueFile;
}

/**
 * Lists the project's issue files with their stamps, reads the index's rows read-only, and reads only the files no row
 * stands in for. A project whose issue folder can't be listed fails as `loadProjectIssues` does.
 */
export async function lookupIssues(
	ports: LookupPorts,
	project: ProjectDetail,
	workflow: ProjectWorkflow,
): Promise<Outcome<IssueLookup>> {
	const { content } = ports;
	const credentials = ports.credentials ?? [];
	const stamped = project.state === "missing" ? null : await content.stampIssueFiles(project.path);
	if (stamped === null || stamped.kind !== "read") {
		const loaded = await loadProjectIssues(content, project, workflow, credentials);
		if (!loaded.ok) return loaded;
		return success(readEverything(loaded.value.files));
	}
	const slugs = workflow.definition === null ? null : statesOf(workflow).map((s) => s.slug);
	let rows: ReadonlyMap<string, IndexedIssue> | null = null;
	try {
		rows = await ports.index.issueLinks(project.uid);
	} catch (error) {
		// No usable index (no SQLite with FTS5, for one): the files alone give the same answer, more slowly.
		if (!(error instanceof PortFailure)) throw error;
	}

	const standIns = new Map<string, IndexedIssue>();
	const toRead: { name: string; stamp: string }[] = [];
	for (const { name, stamp } of stamped.files) {
		const row = rows?.get(name);
		if (row !== undefined && row.stamp === stamp) standIns.set(name, row);
		else toRead.push({ name, stamp });
	}
	const unread = new UnreadFiles();
	const reads = await Promise.all(
		toRead.map(async ({ name, stamp }) => {
			const readNow = async (): Promise<Fresh | null> => {
				const read = await content.readIssueFile(project.path, name);
				// A file removed between listing and reading is gone, not a problem.
				if (read.kind === "missing") return null;
				const file = readIssueView(name, read, project.uid, slugs, credentials);
				return { name, stamp, read, file };
			};
			return unread.of(`${ISSUES_FOLDER}/${name}`, readNow, name);
		}),
	);
	const fresh: Fresh[] = [];
	const unreadable: IssueFile[] = [];
	for (const found of reads) {
		if (typeof found === "string") {
			const read = { kind: "unreadable", message: UNREAD_WHY } as const;
			unreadable.push(viewIssue(found, read, project.uid, slugs));
		} else if (found !== null) fresh.push(found);
	}
	const files = sortByNumber([
		...[...standIns].map(([name, row]) => standInIssue(name, valuesOf(row, slugs))),
		...fresh.map(({ file }) => file),
		...unreadable,
	]);
	const listed = new Set(stamped.files.map(({ name }) => name));
	const gone = rows === null ? [] : [...rows].filter(([name]) => !listed.has(name));

	return success({
		files,
		unread,
		async complete(names) {
			const replaced = new Map<string, IssueFile>();
			for (const name of new Set(names)) {
				const row = standIns.get(name);
				if (row === undefined) continue;
				const read = await content.readIssueFile(project.path, name);
				if (read.kind === "missing") return everything();
				const file = viewIssue(name, read, project.uid, slugs, credentials);
				if (!sameValues(file, valuesOf(row, slugs))) return everything();
				replaced.set(name, file);
			}
			return success(
				sortByNumber(
					checkIssueSet(
						project,
						files.map((file) => replaced.get(file.name) ?? file),
					),
				),
			);
		},
		async repair() {
			if (fresh.length === 0 && gone.length === 0) return;
			const put: IndexUpdate["put"][number][] = [];
			for (const { name, stamp, read, file } of fresh) {
				const row = () => entryOf(name, stamp, read, file, project.uid, slugs);
				// Search says which file it can't index; here its row only stays as it is.
				const entry = await new UnreadFiles().of(name, row, null);
				if (entry !== null) put.push({ entry, expected: rows?.get(name)?.stamp ?? null });
			}
			const update: IndexUpdate = {
				projectUid: project.uid,
				indexedAt: ports.clock.now().toISOString(),
				put,
				drop: gone.map(([name, row]) => ({ key: `issue:${name}` as const, expected: row.stamp })),
			};
			try {
				const session = await ports.index.open();
				if (session.mode !== "file") return;
				await session.commit({ updates: [update] });
			} catch (error) {
				// Busy, or no SQLite with FTS5: the next search or read repairs it.
				if (!(error instanceof PortFailure)) throw error;
			}
		},
	});

	async function everything(): Promise<Outcome<IssueFile[]>> {
		const loaded = await loadProjectIssues(content, project, workflow, credentials);
		return loaded.ok ? success(loaded.value.files) : loaded;
	}
}

/** The lookup when every file had to be read (the folder couldn't be stamped): nothing stands in, nothing to repair. */
function readEverything(checked: readonly IssueFile[]): IssueLookup {
	return {
		files: checked,
		unread: new UnreadFiles(),
		complete: async () => success([...checked]),
		repair: async () => {},
	};
}

/**
 * A row's values as a full read of its file gives them: the row's status is checked for its form only, so it counts
 * only when it is one of the workflow's states, as `viewIssue` with the workflow's slugs decides.
 */
function valuesOf(row: IndexedIssue, slugs: readonly string[] | null): StandInValues {
	const status =
		row.status !== null && (slugs === null || slugs.includes(row.status))
			? (row.status as IssueStatus)
			: null;
	return {
		uid: row.uid,
		id: row.id,
		title: row.title,
		status,
		blocked_by: row.blockedBy,
		parent_uid: row.parentUid,
	};
}

/** Whether a file read now says what its row said, in every value a stand-in carries. */
function sameValues(file: IssueFile, values: StandInValues): boolean {
	const { detail } = file;
	return (
		detail.uid === values.uid &&
		detail.id === values.id &&
		detail.title === values.title &&
		detail.status === values.status &&
		(detail.parent_uid ?? null) === values.parent_uid &&
		detail.blocked_by.length === values.blocked_by.length &&
		detail.blocked_by.every((entry, i) => entry === values.blocked_by[i])
	);
}

/**
 * The index entry of a file read here. Its view was read against the workflow, which can turn a status that isn't
 * one of its states into null; the row keeps the status as its form allows, so such a file is viewed again without
 * the workflow.
 */
function entryOf(
	name: string,
	stamp: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	file: IssueFile,
	home: string,
	slugs: readonly string[] | null,
): IndexEntry {
	const detail =
		slugs === null || file.detail.status !== null
			? file.detail
			: viewIssue(name, read, home).detail;
	return issueEntryOf(name, stamp, detail);
}
