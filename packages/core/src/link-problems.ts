import type {
	Diagnostic,
	DocLink,
	DocLinks,
	LinkDiagnosticDetails,
	LinkProblemReason,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { isRecordTarget, resolveWikiTarget, type WikiIndex, wikiIndex } from "@shipfr/markdown";
import { inBatches } from "./batches.ts";
import { bodyDocumentLinks, bodyOffset, bodyWikiTargets, folderOf } from "./doc-links.ts";
import { checkPathForm, isMarkdownName, isWithin, relativeTo } from "./doc-paths.ts";
import { type DocumentWalk, documentWalk } from "./docs.ts";
import { exclusionsOf, isDefaultExcluded } from "./exclusions.ts";
import { ISSUES_FOLDER, readIssueView } from "./issue-view.ts";
import { refOf } from "./issues.ts";
import { documentBytes } from "./limits.ts";
import { success } from "./outcome.ts";
import { checkPage, type PageAsk, pageOf } from "./page.ts";
import type { ContentReader, IndexedDocument, IndexedIssue, SearchIndex } from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { checkProjectReadable } from "./writable.ts";

// Broken and ambiguous links to documents (ADR 0027, SHIP-330.3): every body link is checked against the documents
// the project lists now, never against anything stored resolved, so the answer is never stale and nothing is written.

/** What a link to a document leads to now. */
type LinkCheck =
	| { readonly state: "resolved"; readonly path: string }
	| {
			readonly state: "unresolved";
			readonly reason: LinkProblemReason;
			readonly listed_path: string | null;
	  }
	| { readonly state: "ambiguous"; readonly candidates: readonly string[] }
	/** A relative link out of every mount to a file that exists in the project root: no document link at all. */
	| { readonly state: "not_document" };

/**
 * The project's documents as the checks need them, built once per read from the call's walk: every listed path (the
 * walk `doc list` makes, opening no file), their case folds, the files that left their mount, the wiki lookups and,
 * only when a target of a record ID's form asks, the record IDs (which reads every document). A listed file is read at
 * most once, to tell a document from one too large or not text, and each target is checked once however many links
 * name it.
 */
interface LinkCatalog {
	check(form: "relative" | "wiki", target: string): Promise<LinkCheck>;
}

async function linkCatalog(
	content: ContentReader,
	project: ProjectDetail,
	options: {
		/** The call's walk: its documents, and its record IDs when a target asks. */
		readonly walk: DocumentWalk;
		/**
		 * What is known of a listed file without reading it: null, a document (an index row of its stamp with a title,
		 * or read already); a reason, not one (read already); undefined, read it.
		 */
		readonly known?: (path: string, stamp: string) => LinkProblemReason | null | undefined;
	},
): Promise<LinkCatalog> {
	const { owner, skipped } = await options.walk.documents();
	const folds = new Map<string, string[]>();
	for (const path of owner.keys()) {
		const fold = path.toLowerCase();
		folds.set(fold, [...(folds.get(fold) ?? []), path]);
	}
	const outside = new Set(
		skipped.filter((file) => file.reason === "outside_mount").map((file) => file.path),
	);
	const base: WikiIndex = wikiIndex([...owner.keys()].map((path) => ({ path, id: null })));
	const recordIds = async (): Promise<ReadonlyMap<string, readonly string[]>> =>
		(await options.walk.records()).ids;
	const reads = new Map<string, Promise<LinkProblemReason | null>>();
	/** Why a listed file is not a document after all (too large, not text, gone meanwhile); null when it is one. */
	const unreadable = (path: string): Promise<LinkProblemReason | null> => {
		let found = reads.get(path);
		if (found === undefined) {
			found = (async () => {
				const listed = owner.get(path);
				if (listed === undefined) return "missing";
				if (listed.file.size > documentBytes(content)) return "too_large";
				const known = options.known?.(path, listed.file.stamp);
				if (known !== undefined) return known;
				const noted = options.walk.noted(path);
				if (noted !== undefined) return noted.kind === "skipped" ? noted.reason : null;
				const read = await options.walk.read(path, listed.mount.mount, listed.file);
				return read.kind === "skipped" ? read.reason : null;
			})();
			reads.set(path, found);
		}
		return found;
	};
	const exists = async (path: string): Promise<boolean> =>
		(await content.inspectMount(project.path, path)).kind === "file";

	/** A path from the project root that is no listed document: why, or that it is no document link at all. */
	const classify = async (path: string, wiki: boolean): Promise<LinkCheck> => {
		const unresolved = (reason: LinkProblemReason, listed: string | null = null): LinkCheck => ({
			state: "unresolved",
			reason,
			listed_path: listed,
		});
		if (outside.has(path)) return unresolved("outside_mount");
		const near = (folds.get(path.toLowerCase()) ?? []).filter((listed) => listed !== path);
		if (near.length > 0) return unresolved("case_mismatch", near[0] as string);
		if (!isMarkdownName(path)) return unresolved(wiki ? "missing" : "not_markdown");
		const holding = project.documentation.filter((mount) => isWithin(mount.path, path));
		const there = await exists(path);
		if (holding.length === 0) {
			// A relative link out of every mount to a file in the project (`../README.md`) is no document link (ADR 0027).
			if (there) return wiki ? unresolved("outside_mount") : { state: "not_document" };
			return unresolved("missing");
		}
		const excluded =
			isDefaultExcluded(path) ||
			holding.every((mount) => exclusionsOf(mount.exclude).excludes(relativeTo(mount.path, path)));
		if (excluded && there) return unresolved("excluded");
		return unresolved("missing");
	};

	const listedOrWhy = async (path: string): Promise<LinkCheck> => {
		const why = await unreadable(path);
		return why === null
			? { state: "resolved", path }
			: { state: "unresolved", reason: why, listed_path: null };
	};

	const checked = new Map<string, Promise<LinkCheck>>();
	const checkNow = async (form: "relative" | "wiki", target: string): Promise<LinkCheck> => {
		if (form === "relative") {
			if (owner.has(target)) return listedOrWhy(target);
			return classify(target, false);
		}
		const record = isRecordTarget(target);
		const found = resolveWikiTarget(target, record ? { ...base, ids: await recordIds() } : base);
		if (found.kind === "document") return listedOrWhy(found.path);
		if (found.kind === "ambiguous") return { state: "ambiguous", candidates: found.paths };
		if (record) return { state: "unresolved", reason: "no_record", listed_path: null };
		if (!target.includes("/")) {
			return { state: "unresolved", reason: "missing", listed_path: null };
		}
		const form_ = checkPathForm(target);
		if (!form_.ok) return { state: "unresolved", reason: "missing", listed_path: null };
		return classify(form_.path, true);
	};
	return {
		check(form, target) {
			const key = `${form}\u0000${target}`;
			let found = checked.get(key);
			if (found === undefined) {
				found = checkNow(form, target);
				checked.set(key, found);
			}
			return found;
		},
	};
}

/** Why a link names no document, in words that finish "The link X names no document: ...". */
function reasonText(
	form: "relative" | "wiki",
	target: string,
	reason: LinkProblemReason,
	listed: string | null,
): string {
	switch (reason) {
		case "case_mismatch":
			return `it differs from ${listed ?? "a listed document"} only in case, and a link must match a path exactly`;
		case "no_record":
			return `no document has the record ID ${target}`;
		case "outside_mount":
			return `no mount of the project lists ${target}`;
		case "excluded":
			return `the exclusions of its mount leave ${target} out`;
		case "not_markdown":
			return `${target} is not Markdown text`;
		case "too_large":
			return `${target} is larger than document_bytes, the limit ShipFR reads documents by`;
		default:
			return form === "wiki" && !target.includes("/")
				? "no document has that path or file name"
				: `there is no ${target}`;
	}
}

/** A link's warning (ADR 0027): `link.document_unresolved` or `link.document_ambiguous`; null for a link that is fine. */
function linkWarning(
	form: "relative" | "wiki",
	target: string,
	check: LinkCheck,
	line: number | null,
): Diagnostic | null {
	if (check.state === "resolved" || check.state === "not_document") return null;
	const written = form === "wiki" ? `[[${target}]]` : target;
	const details: LinkDiagnosticDetails =
		check.state === "ambiguous"
			? { target, form, reason: null, listed_path: null, candidates: check.candidates }
			: {
					target,
					form,
					reason: check.reason,
					listed_path: check.listed_path,
					candidates: [],
				};
	const message =
		check.state === "ambiguous"
			? `The link ${written} names more than one document: ${check.candidates.join(", ")}. Link one by its path.`
			: `The link ${written} names no document: ${reasonText(form, target, check.reason, check.listed_path)}.`;
	return {
		code: check.state === "ambiguous" ? "link.document_ambiguous" : "link.document_unresolved",
		severity: "warning",
		message,
		...(line === null ? {} : { line }),
		details,
	};
}

/** The links of one body, each target once at the first line naming it, in the order the body writes them. */
interface BodyLinks {
	readonly relative: readonly { readonly path: string; readonly line: number | null }[];
	readonly wiki: readonly { readonly target: string; readonly line: number | null }[];
}

function bodyLinksOf(body: string, base: string, offset: number): BodyLinks {
	return {
		relative: bodyDocumentLinks(body, base, offset),
		wiki: bodyWikiTargets(body, offset),
	};
}

/**
 * The warnings of one body's links to documents, sorted by line (ADR 0027): for `doc show` (its document's folder as
 * `base`, its frontmatter's lines as `offset`, its path as `self`) and `issue show` (the project root, the issue's body
 * line less one). A linked document whose index row holds (its stamp, with a title) or that is `self` is not opened
 * again; any other is read once to tell a document from a file that isn't one.
 */
export async function bodyLinkWarnings(
	ports: { readonly content: ContentReader; readonly index?: Pick<SearchIndex, "documentLinks"> },
	project: ProjectDetail,
	body: string,
	base: string,
	offset: number,
	self: string | null = null,
	walk: DocumentWalk = documentWalk(ports.content, project),
): Promise<Diagnostic[]> {
	const links = bodyLinksOf(body, base, offset);
	if (links.relative.length === 0 && links.wiki.length === 0) return [];
	let rows: ReadonlyMap<string, IndexedDocument> | null = null;
	try {
		rows = (await ports.index?.documentLinks(project.uid)) ?? null;
	} catch (error) {
		if (!(error instanceof PortFailure)) throw error;
	}
	const catalog = await linkCatalog(ports.content, project, {
		walk,
		known: (path, stamp) => {
			if (path === self) return null;
			const row = rows?.get(path);
			return row !== undefined && row.stamp === stamp && row.title !== null ? null : undefined;
		},
	});
	return byLine(await warningsOf(catalog, links));
}

async function warningsOf(catalog: LinkCatalog, links: BodyLinks): Promise<Diagnostic[]> {
	const warnings: Diagnostic[] = [];
	for (const { path, line } of links.relative) {
		const warning = linkWarning("relative", path, await catalog.check("relative", path), line);
		if (warning !== null) warnings.push(warning);
	}
	for (const { target, line } of links.wiki) {
		const warning = linkWarning("wiki", target, await catalog.check("wiki", target), line);
		if (warning !== null) warnings.push(warning);
	}
	return warnings;
}

function byLine(warnings: Diagnostic[]): Diagnostic[] {
	return warnings.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** What the project report reads: the files, and the index's link rows, only through its reads. */
export type DocLinksPorts = {
	readonly content: ContentReader;
	readonly index: Pick<SearchIndex, "issueLinks" | "documentLinks">;
};

/** One file's links as the report found them: from a current index row, or read now. */
interface FileLinks {
	readonly file: string;
	readonly source: "document" | "issue";
	readonly issue: string | null;
	readonly links: BodyLinks;
}

/**
 * Every link to a document in the project's document and issue bodies, checked against the documents listed now
 * (ADR 0027): each target once per file, at the first line naming it, sorted by file and line. A current index row
 * (its file's stamp unchanged) gives a file's links; every other file is read, and with no usable index all are. So
 * the answer is never stale, and nothing is written. With `problems`, only the unresolved and ambiguous links.
 */
export async function listDocLinks(
	ports: DocLinksPorts,
	project: ProjectDetail,
	problems: boolean,
	ask: PageAsk = {},
): Promise<Outcome<DocLinks>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const asked = checkPage(ask);
	if (!asked.ok) return asked;
	const { content } = ports;
	let documentRows: ReadonlyMap<string, IndexedDocument> | null = null;
	let issueRows: ReadonlyMap<string, IndexedIssue> | null = null;
	try {
		[documentRows, issueRows] = await Promise.all([
			ports.index.documentLinks(project.uid),
			ports.index.issueLinks(project.uid),
		]);
	} catch (error) {
		// No usable index (no SQLite with FTS5, for one): the files alone give the same answer.
		if (!(error instanceof PortFailure)) throw error;
	}
	const current = (path: string, stamp: string): IndexedDocument | undefined => {
		const row = documentRows?.get(path);
		return row !== undefined && row.stamp === stamp && row.title !== null ? row : undefined;
	};
	// One walk for the whole call: the files below and the checks share it (ADR 0027).
	const walk = documentWalk(content, project);
	const { owner } = await walk.documents();
	// The files read below are noted on the walk, so neither the checks nor the record IDs read them again.
	const documents = await inBatches([...owner], async ([path, { mount, file }]) => {
		const row = current(path, file.stamp);
		if (row !== undefined) {
			return { file: path, source: "document", issue: null, links: fromRow(row) } as FileLinks;
		}
		const read = await walk.read(path, mount.mount, file);
		if (read.kind !== "read") return null;
		const { body, frontmatter_source: source } = read.document;
		const readLinksOf = (): FileLinks => ({
			file: path,
			source: "document",
			issue: null,
			links: bodyLinksOf(body, folderOf(path), bodyOffset(source)),
		});
		return walk.unread.of(path, readLinksOf, null);
	});
	const stamped = await content.stampIssueFiles(project.path);
	const issueFiles = stamped.kind === "read" ? stamped.files : [];
	const issues = await inBatches(issueFiles, async ({ name, stamp }) => {
		const row = issueRows?.get(name);
		if (row !== undefined && row.stamp === stamp) {
			return {
				file: `${ISSUES_FOLDER}/${name}`,
				source: "issue",
				issue: row.id,
				links: fromRow(row),
			} as FileLinks;
		}
		const read = await content.readIssueFile(project.path, name);
		if (read.kind === "missing") return null;
		const file = `${ISSUES_FOLDER}/${name}`;
		const readLinksOf = (): FileLinks => {
			if (read.kind === "read") content.workingOn?.(project.path, file);
			const { detail } = readIssueView(name, read, project.uid);
			const links = bodyLinksOf(detail.body ?? "", "", (detail.body_line ?? 1) - 1);
			return { file, source: "issue", issue: detail.id, links };
		};
		return walk.unread.of(file, readLinksOf, null);
	});
	const files = [...documents, ...issues].filter((file): file is FileLinks => file !== null);
	const catalog = await linkCatalog(content, project, {
		walk,
		known: (path, stamp) => (current(path, stamp) === undefined ? undefined : null),
	});
	const links: DocLink[] = [];
	for (const file of files) {
		const base = { file: file.file, source: file.source, issue: file.issue };
		for (const { path, line } of file.links.relative) {
			const check = await catalog.check("relative", path);
			if (check.state !== "not_document") links.push(linkOf(base, "relative", path, line, check));
		}
		for (const { target, line } of file.links.wiki) {
			const check = await catalog.check("wiki", target);
			if (check.state !== "not_document") links.push(linkOf(base, "wiki", target, line, check));
		}
	}
	links.sort(
		(a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || (a.line ?? 0) - (b.line ?? 0),
	);
	const unresolved = links.filter((link) => link.state === "unresolved").length;
	const ambiguous = links.filter((link) => link.state === "ambiguous").length;
	const listed = problems ? links.filter((link) => link.state !== "resolved") : links;
	// Paged by file and line; the cursor is bound to the project and `problems`. `checked` counts the whole project.
	const page = pageOf(listed, JSON.stringify(["doc-links", project.uid, problems]), ask);
	if (!page.ok) return page;
	return success(
		{
			project: refOf(project),
			links: page.value.rows,
			total: listed.length,
			next_cursor: page.value.next_cursor,
			checked: {
				documents: documents.filter((file) => file !== null).length,
				issues: issues.filter((file) => file !== null).length,
				links: links.length,
				unresolved,
				ambiguous,
			},
		},
		walk.unread.warnings(project),
	);
}

function fromRow(row: IndexedDocument | IndexedIssue): BodyLinks {
	return {
		relative: row.bodyLinks.map((path, i) => ({ path, line: row.bodyLinkLines[i] ?? null })),
		wiki: row.wikiLinks.map((target, i) => ({ target, line: row.wikiLinkLines[i] ?? null })),
	};
}

function linkOf(
	file: Pick<DocLink, "file" | "source" | "issue">,
	form: "relative" | "wiki",
	target: string,
	line: number | null,
	check: Exclude<LinkCheck, { state: "not_document" }>,
): DocLink {
	return {
		...file,
		line,
		form,
		target,
		state: check.state,
		path: check.state === "resolved" ? check.path : null,
		reason: check.state === "unresolved" ? check.reason : null,
		listed_path: check.state === "unresolved" ? check.listed_path : null,
		candidates: check.state === "ambiguous" ? check.candidates : [],
	};
}
