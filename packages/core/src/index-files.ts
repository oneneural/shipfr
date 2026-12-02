import type { ProjectDetail } from "@shipfr/contracts";
import { collectDocuments, readDocumentFile, resolveMounts } from "./docs.ts";
import { viewIssue } from "./issue-view.ts";
import type {
	ContentReader,
	IndexEntry,
	IndexKey,
	IndexUpdate,
	SearchIndex,
	SourceRead,
} from "./ports.ts";

/** One file of a project as it is on disk now: its stamp, and how to read it into an index entry. */
export interface CurrentFile {
	readonly stamp: string;
	load(): Promise<IndexEntry>;
}

/** A project's files as the index sees them, or why they can't be listed now. */
export type CurrentFiles =
	| { readonly kind: "listed"; readonly files: ReadonlyMap<IndexKey, CurrentFile> }
	| { readonly kind: "unavailable" };

/** The index key of a project's file. */
function indexKey(kind: IndexEntry["kind"], path: string): IndexKey {
	return `${kind}:${path}`;
}

/**
 * Every file the index holds for a project, listed with stamps and nothing opened (ADR 0011): each issue file
 * `issue list` lists and each document `doc list` lists, by the same rules (exclusions, the first mount, links that
 * stay inside their mount). A project whose folder is gone, or whose issues folder can't be listed, is unavailable.
 */
export async function currentFiles(
	content: ContentReader,
	project: ProjectDetail,
): Promise<CurrentFiles> {
	if (project.state === "missing") return { kind: "unavailable" };
	const issues = await content.stampIssueFiles(project.path);
	if (issues.kind !== "read") return { kind: "unavailable" };
	const files = new Map<IndexKey, CurrentFile>();
	for (const { name, stamp } of issues.files) {
		files.set(indexKey("issue", name), {
			stamp,
			load: async () => issueEntry(name, stamp, await content.readIssueFile(project.path, name)),
		});
	}
	const { owner } = await collectDocuments(content, project, await resolveMounts(content, project));
	for (const [path, { mount, file }] of owner) {
		files.set(indexKey("document", path), {
			stamp: file.stamp,
			load: async () => {
				const read = await readDocumentFile(content, project, mount.mount, file);
				if (read.kind === "skipped")
					return unsearchable("document", path, file.stamp, mount.mount.key);
				const { title, body } = read.document;
				return {
					kind: "document",
					path,
					stamp: file.stamp,
					id: null,
					idKey: null,
					uid: null,
					status: null,
					mount: mount.mount.key,
					title,
					searchable: true,
					text: { ref: path, title, labels: "", body },
				};
			},
		});
	}
	return { kind: "listed", files };
}

/** The changes that bring a project's part of the index from `stored` to `current`, reading only what differs. */
export async function updateOf(
	projectUid: string,
	current: ReadonlyMap<IndexKey, CurrentFile>,
	stored: ReadonlyMap<IndexKey, string>,
	indexedAt: string,
): Promise<IndexUpdate> {
	const changed = [...current].filter(([key, file]) => stored.get(key) !== file.stamp);
	const entries = await inBatches(changed, ([, file]) => file.load());
	const put = changed.map(([key], i) => ({
		entry: entries[i] as IndexEntry,
		expected: stored.get(key) ?? null,
	}));
	const drop = [...stored]
		.filter(([key]) => !current.has(key))
		.map(([key, expected]) => ({ key, expected }));
	return { projectUid, indexedAt, put, drop };
}

/** How many files differ between the index and the disk: changed, new or gone. */
export function outOfDate(
	current: ReadonlyMap<IndexKey, CurrentFile>,
	stored: ReadonlyMap<IndexKey, string>,
): number {
	let count = 0;
	for (const [key, file] of current) if (stored.get(key) !== file.stamp) count += 1;
	for (const key of stored.keys()) if (!current.has(key)) count += 1;
	return count;
}

/** The project's indexed issues and documents, counted from its keys. */
export function countKeys(keys: Iterable<IndexKey>): { issues: number; documents: number } {
	let issues = 0;
	let documents = 0;
	for (const key of keys) {
		if (key.startsWith("issue:")) issues += 1;
		else documents += 1;
	}
	return { issues, documents };
}

/** `KEY-n` for a readable ID (any case, leading zeros dropped), or null when the text isn't one. */
export function idKeyOf(text: string): string | null {
	const match = /^([A-Za-z][A-Za-z0-9]{1,9})-0*(\d+)$/.exec(text);
	return match === null ? null : `${match[1]?.toUpperCase()}-${match[2]}`;
}

/** The search index's port as search and rebuild need it. */
export type IndexPorts = { readonly content: ContentReader; readonly index: SearchIndex };

function issueEntry(name: string, stamp: string, read: SourceRead): IndexEntry {
	if (read.kind === "missing") return unsearchable("issue", name, stamp, null);
	const { detail } = viewIssue(name, read);
	const searchable = detail.title !== null || detail.body !== null;
	return {
		kind: "issue",
		path: name,
		stamp,
		id: detail.id,
		idKey: detail.id === null ? null : idKeyOf(detail.id),
		uid: detail.uid,
		status: detail.status,
		mount: null,
		title: detail.title,
		searchable,
		text: {
			ref: detail.id ?? "",
			title: detail.title ?? "",
			labels: detail.labels.join(" "),
			body: detail.body ?? "",
		},
	};
}

function unsearchable(
	kind: IndexEntry["kind"],
	path: string,
	stamp: string,
	mount: string | null,
): IndexEntry {
	return {
		kind,
		path,
		stamp,
		id: null,
		idKey: null,
		uid: null,
		status: null,
		mount,
		title: null,
		searchable: false,
		text: { ref: "", title: "", labels: "", body: "" },
	};
}

/** Runs `work` on every item, a few at a time, keeping the order. */
async function inBatches<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < items.length) {
			const at = next;
			next += 1;
			results[at] = await work(items[at] as T);
		}
	};
	await Promise.all(Array.from({ length: Math.min(16, items.length) }, worker));
	return results;
}
