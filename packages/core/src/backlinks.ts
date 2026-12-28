import type { DocumentBacklink, LinkedIssue, ProjectDetail } from "@shipfr/contracts";
import { isRecordTarget, resolveWikiTarget, wikiIndex, wikiNameKey } from "@shipfr/markdown";
import { inBatches } from "./batches.ts";
import { bodyDocumentLinks, bodyWikiTargets, folderOf } from "./doc-links.ts";
import { type DocumentWalk, documentWalk, type NotedLinks } from "./docs.ts";
import { compareIssueIds, fileNameId } from "./issue-ids.ts";
import { ISSUES_FOLDER, readIssueView } from "./issue-view.ts";
import type {
	ContentReader,
	IndexedDocument,
	IndexedIssue,
	LinkOut,
	SearchIndex,
} from "./ports.ts";
import { PortFailure } from "./ports.ts";
import type { UnreadFiles } from "./unread.ts";
import { isStateSlug } from "./values.ts";

/**
 * What finding what links to a document reads: the issue files, the mounted documents and, only through its reads, the
 * search index.
 */
export type BacklinkPorts = {
	readonly content: ContentReader;
	readonly index: Pick<SearchIndex, "issueLinks" | "documentLinks">;
};

/** The document whose backlinks are asked for: its listed path and its record ID, if it has one. */
export interface LinkedTarget {
	readonly path: string;
	readonly id: string | null;
}

/** Whether any of a body's wiki targets names the document asked about (`wikiMatcher`). */
export type WikiMatch = (targets: readonly string[]) => Promise<boolean>;

/**
 * Whether a wiki target names `target` (ADR 0027), by `resolveWikiTarget` over the project's documents as they are
 * now. Most targets are told apart by their text alone: only one that is the document's path, its record ID or its
 * file name can name it. For one of the last two, the documents are walked (no file opened), and, for a target of a
 * record ID's form, their record IDs read, once per call; each target is decided once.
 */
export function wikiMatcher(
	ports: Pick<BacklinkPorts, "content">,
	project: ProjectDetail,
	target: LinkedTarget,
	walk: DocumentWalk = documentWalk(ports.content, project),
): WikiMatch {
	const key = wikiNameKey(target.path);
	const decided = new Map<string, Promise<boolean>>();
	const listing = async (): Promise<string[]> => [...(await walk.documents()).owner.keys()];
	const recordIds = async (): Promise<ReadonlyMap<string, readonly string[]>> =>
		(await walk.records()).ids;
	const decide = async (wiki: string): Promise<boolean> => {
		if (wiki === target.path) return true;
		const record = isRecordTarget(wiki);
		const mayName = !wiki.includes("/") && wikiNameKey(wiki) === key;
		if (!mayName && !(record && wiki === target.id)) return false;
		const index = wikiIndex((await listing()).map((path) => ({ path, id: null })));
		const resolved = resolveWikiTarget(wiki, {
			...index,
			ids: record ? await recordIds() : index.ids,
		});
		return resolved.kind === "document" && resolved.path === target.path;
	};
	return async (targets) => {
		for (const wiki of targets) {
			let answer = decided.get(wiki);
			if (answer === undefined) {
				answer = decide(wiki);
				decided.set(wiki, answer);
			}
			if (await answer) return true;
		}
		return false;
	};
}

/**
 * The project's issues that link `path` (a listed document path), by readable number: through their `documents` list
 * (ADR 0010), or a Markdown link or a wiki link in their body, resolved against the project root (ADR 0027). The
 * reverse side of a link, derived and never stored on the document. The index holds every issue's links (ADR 0011);
 * they are trusted only for an issue file whose stamp is still the one indexed, and every other issue file (changed,
 * new, or all of them without a usable index) is read here. So the answer is never stale, and nothing is written:
 * not the index either, which only search and rebuild write.
 */
export async function linkedIssues(
	ports: BacklinkPorts,
	project: ProjectDetail,
	path: string,
	wiki: WikiMatch,
	unread: UnreadFiles,
): Promise<{ readonly issues: readonly LinkedIssue[]; readonly link?: LinkOut }> {
	const stamped = await ports.content.stampIssueFiles(project.path);
	if (stamped.kind !== "read") {
		return { issues: [], ...(stamped.link === undefined ? {} : { link: stamped.link }) };
	}
	let indexed: ReadonlyMap<string, IndexedIssue> | null = null;
	try {
		indexed = await ports.index.issueLinks(project.uid);
	} catch (error) {
		// No usable index (no SQLite with FTS5, for one): the files alone give the same answer.
		if (!(error instanceof PortFailure)) throw error;
	}
	const found = await inBatches(stamped.files, async ({ name, stamp }) => {
		const known = indexed?.get(name);
		if (known !== undefined && known.stamp === stamp) {
			return known.links.includes(path) ||
				known.bodyLinks.includes(path) ||
				(await wiki(known.wikiLinks))
				? linkedOf(name, known)
				: null;
		}
		const read = await ports.content.readIssueFile(project.path, name);
		if (read.kind === "missing") return null;
		const file = `${ISSUES_FOLDER}/${name}`;
		const linksIt = async (): Promise<LinkedIssue | null> => {
			if (read.kind === "read") ports.content.workingOn?.(project.path, file);
			const { detail } = readIssueView(name, read, project.uid);
			const body = detail.body ?? "";
			const linked =
				detail.documents.some((entry) => entry.normalize("NFC") === path) ||
				bodyDocumentLinks(body, "").some((link) => link.path === path) ||
				(await wiki(bodyWikiTargets(body).map((link) => link.target)));
			return linked ? linkedOf(name, detail) : null;
		};
		return unread.of(file, linksIt, null);
	});
	const issues = found.filter((issue): issue is LinkedIssue => issue !== null);
	return { issues: issues.sort(byNumber) };
}

/**
 * The project's other documents whose body links `path` (a listed document path) with a relative Markdown link or a
 * wiki link, by path (ADR 0027). Every document `doc list` lists is considered, walked without opening a file; the
 * index's links are trusted only for a document whose stamp is still the one indexed, and every other document
 * (changed, new, or all of them without a usable index) is read here. So, like `linkedIssues`, it is never stale and writes nothing.
 */
export async function linkedDocuments(
	ports: BacklinkPorts,
	project: ProjectDetail,
	path: string,
	wiki: WikiMatch,
	walk: DocumentWalk = documentWalk(ports.content, project),
): Promise<readonly DocumentBacklink[]> {
	const { owner } = await walk.documents();
	let indexed: ReadonlyMap<string, IndexedDocument> | null = null;
	try {
		indexed = await ports.index.documentLinks(project.uid);
	} catch (error) {
		if (!(error instanceof PortFailure)) throw error;
	}
	const others = [...owner].filter(([from]) => from !== path);
	const found = await inBatches(
		others,
		async ([from, { mount, file }]): Promise<DocumentBacklink | null> => {
			const known = indexed?.get(from);
			if (known !== undefined && known.stamp === file.stamp && known.title !== null) {
				return known.bodyLinks.includes(path) || (await wiki(known.wikiLinks))
					? { path: from, mount: mount.mount.key, title: known.title }
					: null;
			}
			// A file the call found is no document (not text, too large) has no links to follow.
			const noted = walk.noted(from);
			if (noted?.kind === "skipped" || noted?.kind === "unread") return null;
			// One the call read already (for the record IDs, say) has its links noted: not a second read. One it
			// hasn't is read now, and a walk that notes links notes them at that read: not a second parse.
			let links: NotedLinks | null = noted?.kind === "read" ? noted.links : null;
			if (links === null) {
				const read = await walk.read(from, mount.mount, file);
				if (read.kind !== "read") return null;
				const now = walk.noted(from);
				ports.content.workingOn?.(project.path, from);
				const { title, body } = read.document;
				links =
					(now?.kind === "read" ? now.links : null) ??
					(await walk.unread.of(
						from,
						() => ({
							title,
							paths: bodyDocumentLinks(body, folderOf(from)).map((link) => link.path),
							wiki: bodyWikiTargets(body).map((link) => link.target),
						}),
						null,
					));
				if (links === null) return null;
			}
			const { title, paths, wiki: targets } = links;
			return paths.includes(path) || (await wiki(targets))
				? { path: from, mount: mount.mount.key, title }
				: null;
		},
	);
	return found
		.filter((document): document is DocumentBacklink => document !== null)
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function linkedOf(
	name: string,
	issue: Pick<IndexedIssue, "id" | "uid" | "title" | "status">,
): LinkedIssue {
	return {
		uid: issue.uid,
		id: issue.id,
		title: issue.title,
		status: isStateSlug(issue.status) ? issue.status : null,
		file: `${ISSUES_FOLDER}/${name}`,
	};
}

/** By readable number (from the ID, else the file name; neither last), then by file. */
function byNumber(a: LinkedIssue, b: LinkedIssue): number {
	const na = numberOf(a);
	const nb = numberOf(b);
	if (na !== nb) {
		if (na === null) return 1;
		if (nb === null) return -1;
		const order = compareIssueIds(na, nb);
		if (order !== 0) return order;
	}
	return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}

/** The issue's readable ID, from the ID, else the file name, to sort by its numbers (ADR 0017, Order). */
function numberOf(issue: LinkedIssue): string | null {
	return issue.id ?? fileNameId(issue.file.slice(ISSUES_FOLDER.length + 1));
}
