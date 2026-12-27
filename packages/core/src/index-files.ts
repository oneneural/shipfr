import type { IssueDetail, ProjectDetail } from "@shipfr/contracts";
import { plainText } from "@shipfr/markdown";
import { inBatches } from "./batches.ts";
import { viewComment } from "./comments.ts";
import { bodyDocumentLinks, bodyOffset, bodyWikiTargets, folderOf } from "./doc-links.ts";
import { collectDocuments, readDocumentFile, resolveMounts } from "./docs.ts";
import type { ProjectOwner } from "./forks.ts";
import { fileNameId, normalizeIssueId } from "./issue-ids.ts";
import { viewIssue } from "./issue-view.ts";
import type {
	ContentReader,
	IndexEntry,
	IndexFilterField,
	IndexHeading,
	IndexKey,
	IndexUpdate,
	LinkOut,
	SearchIndex,
	SourceRead,
} from "./ports.ts";
import { numberKey } from "./rank.ts";

/** One file of a project as it is on disk now: its stamp, and how to read it into an index entry. */
interface CurrentFile {
	readonly stamp: string;
	load(): Promise<IndexEntry>;
}

/** A project's files as the index sees them. */
export interface ListedFiles {
	readonly kind: "listed";
	readonly files: ReadonlyMap<IndexKey, CurrentFile>;
	/** The kinds whose folder can't be listed now: what the index holds of them stays until it can. */
	readonly unlisted: ReadonlySet<IndexEntry["kind"]>;
	/** The links out of the project in place of a folder: nothing behind one is in `files`, so its rows go. */
	readonly links: readonly LinkOut[];
}

/** The files, or that they can't be listed now. */
export type CurrentFiles = ListedFiles | { readonly kind: "unavailable" };

/** Whether an index key is a file of one of these kinds. */
function isOneOf(kinds: ReadonlySet<IndexEntry["kind"]>, key: IndexKey): boolean {
	return kinds.has(key.slice(0, key.indexOf(":")) as IndexEntry["kind"]);
}

/** The index key of a project's file. */
function indexKey(kind: IndexEntry["kind"], path: string): IndexKey {
	return `${kind}:${path}`;
}

/**
 * Every file the index holds for a project, listed with stamps and nothing opened (ADR 0011): each issue file
 * `issue list` lists and each document `doc list` lists, by the same rules (exclusions, the first mount, links that
 * stay inside their mount). A project whose folder is gone, or whose issues folder can't be listed, is unavailable: its
 * rows stay as they are. A folder reached through a link out of the project holds nothing of the project's (SHIP-709).
 */
export async function currentFiles(
	content: ContentReader,
	project: ProjectDetail,
): Promise<CurrentFiles> {
	const files = new Map<IndexKey, CurrentFile>();
	const unlisted = new Set<IndexEntry["kind"]>();
	const links: LinkOut[] = [];
	if (project.state === "missing") {
		const descriptor = await content.readDescriptor(project.path);
		if (descriptor.kind !== "unreadable" || descriptor.link === undefined) {
			return { kind: "unavailable" };
		}
		return { kind: "listed", files, unlisted, links: [descriptor.link] };
	}
	const issues = await content.stampIssueFiles(project.path);
	if (issues.kind === "unreadable") {
		if (issues.link === undefined) return { kind: "unavailable" };
		links.push(issues.link);
	}
	for (const { name, stamp } of issues.kind === "read" ? issues.files : []) {
		files.set(indexKey("issue", name), {
			stamp,
			load: async () => {
				const read = await content.readIssueFile(project.path, name);
				if (read.kind === "read") content.workingOn?.(project.path, `.shipfr/issues/${name}`);
				return issueEntry(name, stamp, project.uid, read);
			},
		});
	}
	// Comment files (ADR 0021), by the same rule as issues: listed and stamped, opened only when they changed. A folder
	// that can't be listed leaves the comments as the index has them, and the rest of the project goes on.
	const comments = await content.stampCommentFiles(project.path);
	if (comments.kind === "read") {
		for (const { name, stamp } of comments.files) {
			files.set(indexKey("comment", name), {
				stamp,
				load: async () => {
					const read = await content.readCommentFile(project.path, name);
					if (read.kind === "read") content.workingOn?.(project.path, `.shipfr/comments/${name}`);
					return commentEntry(name, stamp, read, project);
				},
			});
		}
	} else if (comments.link === undefined) unlisted.add("comment");
	else links.push(comments.link);
	const { owner } = await collectDocuments(content, project, await resolveMounts(content, project));
	for (const [path, { mount, file }] of owner) {
		files.set(indexKey("document", path), {
			stamp: file.stamp,
			load: async () => {
				const read = await readDocumentFile(content, project, mount.mount, file);
				if (read.kind === "skipped")
					return unsearchable("document", path, file.stamp, mount.mount.key);
				const { title, body, archived_at: archivedAt } = read.document;
				content.workingOn?.(project.path, path);
				// Each link's line counts the file's lines, frontmatter included (ADR 0027).
				const offset = bodyOffset(read.document.frontmatter_source);
				return {
					kind: "document",
					path,
					stamp: file.stamp,
					archivedAt,
					id: null,
					idKey: null,
					uid: null,
					status: null,
					mount: mount.mount.key,
					title,
					searchable: true,
					links: [],
					bodyLinks: bodyDocumentLinks(body, folderOf(path), offset),
					wikiLinks: bodyWikiTargets(body, offset),
					blockedBy: [],
					parentUid: null,
					...NO_ISSUE_VALUES,
					...searched({ ref: path, title, labels: "", body }),
				};
			},
		});
	}
	return { kind: "listed", files, unlisted, links };
}

/** The changes that bring a project's part of the index from `stored` to `current`, reading only what differs. */
export async function updateOf(
	projectUid: string,
	{ files: current, unlisted }: Pick<ListedFiles, "files" | "unlisted">,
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
		.filter(([key]) => !current.has(key) && !isOneOf(unlisted, key))
		.map(([key, expected]) => ({ key, expected }));
	return { projectUid, indexedAt, put, drop };
}

/** How many files differ between the index and the disk: changed, new or gone. */
export function outOfDate(
	{ files: current, unlisted }: Pick<ListedFiles, "files" | "unlisted">,
	stored: ReadonlyMap<IndexKey, string>,
): number {
	let count = 0;
	for (const [key, file] of current) if (stored.get(key) !== file.stamp) count += 1;
	for (const key of stored.keys()) {
		if (!current.has(key) && !isOneOf(unlisted, key)) count += 1;
	}
	return count;
}

/** The project's indexed issues and documents, counted from its keys; comments are neither. */
export function countKeys(keys: Iterable<IndexKey>): { issues: number; documents: number } {
	let issues = 0;
	let documents = 0;
	for (const key of keys) {
		if (key.startsWith("issue:")) issues += 1;
		else if (key.startsWith("document:")) documents += 1;
	}
	return { issues, documents };
}

/**
 * The readable ID as the index keys it, `KEY-n` or `KEY-n.m` (any case, leading zeros dropped), or null when the text
 * isn't one.
 */
export function idKeyOf(text: string): string | null {
	return normalizeIssueId(text);
}

/** The search index's port as search and rebuild need it. */
export type IndexPorts = { readonly content: ContentReader; readonly index: SearchIndex };

function issueEntry(name: string, stamp: string, home: string, read: SourceRead): IndexEntry {
	if (read.kind === "missing") return unsearchable("issue", name, stamp, null);
	return issueEntryOf(name, stamp, viewIssue(name, read, home).detail);
}

/**
 * An issue file's index entry from its view. The view must have been read with no workflow (`viewIssue` without
 * states), so its status is checked for its form only, as every row's is.
 */
/** The number key of a readable ID, for the manual order of an issue without a rank (ADR 0018). */
function placeOfNumber(id: string | null): string | null {
	return id === null ? null : numberKey(id);
}

export function issueEntryOf(name: string, stamp: string, detail: IssueDetail): IndexEntry {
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
		links: detail.documents.map((path) => path.normalize("NFC")),
		// An issue body's links are resolved against the project root, as its images are (ADR 0027).
		bodyLinks: bodyDocumentLinks(detail.body ?? "", "", (detail.body_line ?? 1) - 1),
		wikiLinks: bodyWikiTargets(detail.body ?? "", (detail.body_line ?? 1) - 1),
		blockedBy: detail.blocked_by,
		parentUid: detail.parent_uid ?? null,
		issueType: detail.type?.toLowerCase() ?? null,
		assignee: detail.assignee,
		labels: detail.labels,
		place: detail.rank ?? placeOfNumber(detail.id ?? fileNameId(name)),
		// As `issue list`: a field the file breaks, or every field of a file that can't be parsed, is kept by its filter.
		unread: FILTER_FIELDS.filter(
			(field) => detail.body === null || detail.diagnostics.some((d) => d.key === field),
		),
		...searched({
			ref: detail.id ?? "",
			title: detail.title ?? "",
			labels: detail.labels.join(" "),
			body: detail.body ?? "",
		}),
	};
}

/** A comment file's index entry (ADR 0021): its text, its ID, its issue's UID, who wrote it and when. */
function commentEntry(
	name: string,
	stamp: string,
	read: SourceRead,
	owner: ProjectOwner,
): IndexEntry {
	if (read.kind === "missing") return unsearchable("comment", name, stamp, null);
	const file = viewComment(name, read, owner);
	const id = file.id ?? name.replace(/\.md$/, "");
	return {
		kind: "comment",
		path: name,
		stamp,
		id,
		idKey: null,
		uid: file.uid,
		status: null,
		mount: null,
		title: null,
		searchable: file.body !== null,
		links: [],
		bodyLinks: [],
		wikiLinks: [],
		blockedBy: [],
		parentUid: file.issueUid,
		actor: file.actor,
		createdAt: file.createdAt,
		...NO_ISSUE_VALUES,
		...searched({ ref: id, title: "", labels: "", body: file.body ?? "" }),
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
		links: [],
		bodyLinks: [],
		wikiLinks: [],
		blockedBy: [],
		parentUid: null,
		headings: [],
		text: { ref: "", title: "", labels: "", headings: "", body: "" },
		...NO_ISSUE_VALUES,
		// An issue file that can't be read is kept by every filter, so a problem never hides behind one.
		unread: kind === "issue" ? FILTER_FIELDS : [],
	};
}

const FILTER_FIELDS: readonly IndexFilterField[] = ["status", "type", "labels", "assignee"];

/** A document's or a comment's filter values: it has none of an issue's. */
const NO_ISSUE_VALUES = {
	issueType: null,
	assignee: null,
	labels: [],
	place: null,
	unread: [],
} as const satisfies Pick<IndexEntry, "issueType" | "assignee" | "labels" | "place" | "unread">;

/**
 * What an entry searches and shows of its text (SHIP-311.1): the body as plain text in NFC (so the headings' places
 * stay true in the index, which keeps text in NFC), its headings one per line, and where each heading is.
 */
function searched(text: {
	readonly ref: string;
	readonly title: string;
	readonly labels: string;
	readonly body: string;
}): Pick<IndexEntry, "text" | "headings"> {
	const plain = plainText(text.body.normalize("NFC"));
	const headings: IndexHeading[] = plain.headings.map(({ at, end, text: heading }) => ({
		at,
		end,
		text: heading,
	}));
	return {
		text: {
			...text,
			headings: headings.map((heading) => heading.text).join("\n"),
			body: plain.text,
		},
		headings,
	};
}
