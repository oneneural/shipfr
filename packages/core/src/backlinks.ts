import type { DocumentBacklink, LinkedIssue, ProjectDetail } from "@shipfr/contracts";
import { inBatches } from "./batches.ts";
import { bodyDocumentLinks, folderOf } from "./doc-links.ts";
import { collectDocuments, readDocumentFile, resolveMounts } from "./docs.ts";
import { compareIssueIds, fileNameId } from "./issue-ids.ts";
import { ISSUES_FOLDER, viewIssue } from "./issue-view.ts";
import type { ContentReader, IndexedDocument, IndexedIssue, SearchIndex } from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { isStateSlug } from "./values.ts";

/**
 * What finding what links to a document reads: the issue files, the mounted documents and, only through its reads, the
 * search index.
 */
export type BacklinkPorts = {
	readonly content: ContentReader;
	readonly index: Pick<SearchIndex, "issueLinks" | "documentLinks">;
};

/**
 * The project's issues that link `path` (a listed document path), by readable number: through their `documents` list
 * (ADR 0010) or a Markdown link in their body, resolved against the project root (ADR 0027). The reverse side of a
 * link, derived and never stored on the document. The index holds every issue's links (ADR 0011);
 * they are trusted only for an issue file whose stamp is still the one indexed, and every other issue file (changed,
 * new, or all of them without a usable index) is read here. So the answer is never stale, and nothing is written:
 * not the index either, which only search and rebuild write.
 */
export async function linkedIssues(
	ports: BacklinkPorts,
	project: ProjectDetail,
	path: string,
): Promise<{ readonly issues: readonly LinkedIssue[] }> {
	const stamped = await ports.content.stampIssueFiles(project.path);
	if (stamped.kind !== "read") return { issues: [] };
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
			return known.links.includes(path) || known.bodyLinks.includes(path)
				? linkedOf(name, known)
				: null;
		}
		const read = await ports.content.readIssueFile(project.path, name);
		if (read.kind === "missing") return null;
		const { detail } = viewIssue(name, read);
		const linked =
			detail.documents.some((entry) => entry.normalize("NFC") === path) ||
			bodyDocumentLinks(detail.body ?? "", "").some((link) => link.path === path);
		return linked ? linkedOf(name, detail) : null;
	});
	const issues = found.filter((issue): issue is LinkedIssue => issue !== null);
	return { issues: issues.sort(byNumber) };
}

/**
 * The project's other documents whose body links `path` (a listed document path) with a relative Markdown link, by
 * path (ADR 0027). Every document `doc list` lists is considered, walked without opening a file; the index's links are
 * trusted only for a document whose stamp is still the one indexed, and every other document (changed, new, or all of
 * them without a usable index) is read here. So, like `linkedIssues`, it is never stale and writes nothing.
 */
export async function linkedDocuments(
	ports: BacklinkPorts,
	project: ProjectDetail,
	path: string,
): Promise<readonly DocumentBacklink[]> {
	const { owner } = await collectDocuments(
		ports.content,
		project,
		await resolveMounts(ports.content, project),
	);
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
				return known.bodyLinks.includes(path)
					? { path: from, mount: mount.mount.key, title: known.title }
					: null;
			}
			const read = await readDocumentFile(ports.content, project, mount.mount, file);
			if (read.kind === "skipped") return null;
			const links = bodyDocumentLinks(read.document.body, folderOf(from));
			return links.some((link) => link.path === path)
				? { path: from, mount: mount.mount.key, title: read.document.title }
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
