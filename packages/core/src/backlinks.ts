import type { LinkedIssue, ProjectDetail } from "@shipfr/contracts";
import { inBatches } from "./batches.ts";
import { compareIssueIds, fileNameId } from "./issue-ids.ts";
import { ISSUES_FOLDER, viewIssue } from "./issue-view.ts";
import type { ContentReader, IndexedIssue, SearchIndex } from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { isStateSlug } from "./values.ts";

/** What finding a document's linked issues reads: the issue files and, only through its read, the search index. */
export type BacklinkPorts = {
	readonly content: ContentReader;
	readonly index: Pick<SearchIndex, "issueLinks">;
};

/**
 * The project's issues whose `documents` name `path` (a listed document path), by readable number: the reverse side
 * of a link, derived and never stored on the document (ADR 0010). The index holds every issue's links (ADR 0011);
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
			return known.links.includes(path) ? linkedOf(name, known) : null;
		}
		const read = await ports.content.readIssueFile(project.path, name);
		if (read.kind === "missing") return null;
		const { detail } = viewIssue(name, read);
		if (!detail.documents.some((entry) => entry.normalize("NFC") === path)) return null;
		return linkedOf(name, detail);
	});
	const issues = found.filter((issue): issue is LinkedIssue => issue !== null);
	return { issues: issues.sort(byNumber) };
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
