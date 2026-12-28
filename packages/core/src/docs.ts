import type {
	Diagnostic,
	DocList,
	DocMount,
	DocShow,
	DocumentDetail,
	DocumentRefusal,
	DocumentSummary,
	LimitExceededDetails,
	ListDocsInput,
	MountView,
	Outcome,
	ProjectDetail,
	ReviewState,
	SkippedFile,
} from "@shipfr/contracts";
import { documentRevision, parseDocument, revisionOf } from "@shipfr/markdown";
import { type BacklinkPorts, linkedDocuments, linkedIssues, wikiMatcher } from "./backlinks.ts";
import { bodyDocumentLinks, bodyOffset, bodyWikiTargets, folderOf } from "./doc-links.ts";
import { checkPathForm, isMarkdownName, isWithin, joinPath, relativeTo } from "./doc-paths.ts";
import { type Exclusions, exclusionsOf, isDefaultExcluded } from "./exclusions.ts";
import { refOf } from "./issues.ts";
import { documentBytes, overLimitDetails, overLimitReason } from "./limits.ts";
import { linkOutWarning } from "./link-out.ts";
import { bodyLinkWarnings } from "./link-problems.ts";
import { failure, success } from "./outcome.ts";
import { checkPage, pageOf } from "./page.ts";
import {
	type ContentReader,
	type DocumentFile,
	type IndexedDocument,
	type MountFilter,
	type MountRead,
	PortFailure,
	type SearchIndex,
	type WatchMount,
} from "./ports.ts";
import { isSeries, parseRecordId, readRecordKeys } from "./record-ids.ts";
import { suspectedInText } from "./secret-writes.ts";
import { UNREAD_WHY, UnreadFiles } from "./unread.ts";
import { checkProjectReadable } from "./writable.ts";

/** A mount with what its path holds on disk now. */
export interface ResolvedMount {
	readonly mount: DocMount;
	readonly held: MountRead["kind"];
	readonly exclusions: Exclusions;
	/** Why it lists nothing, when it doesn't. */
	readonly warning: Diagnostic | null;
}

/**
 * Lists the documents of a project's mounts (ADR 0010), reading every file only to title it; never writes
 * (SHIP-45). A mount whose path is missing or leaves the project root lists nothing, with a warning; a document
 * under two mounts is listed once, under the first. Markdown-named files that are not documents (too large, not
 * UTF-8 text, a link leaving the mount) are listed as skipped, so a person sees why; excluded files are not.
 * Archived documents are left out unless asked, and counted (ADR 0027). Paged by path when asked (SHIP-273.2).
 */
export async function listDocs(
	content: ContentReader,
	project: ProjectDetail,
	ask: Omit<ListDocsInput, "scope">,
): Promise<Outcome<DocList>> {
	const only = ask.mount;
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const checked = checkPage(ask);
	if (!checked.ok) return checked;
	if (ask.series !== undefined && !isSeries(ask.series)) {
		return failure("invalid_input", `${JSON.stringify(ask.series)} is not a series.`, {
			hint: "A series is a lowercase letter, then lowercase letters and digits, such as `decision` or `doc`.",
			details: { field: "series", series: ask.series },
		});
	}
	if (ask.archived !== undefined && typeof ask.archived !== "boolean") {
		return failure(
			"invalid_input",
			"`archived` is true, to list archived documents too, or false.",
			{
				details: { field: "archived" },
			},
		);
	}
	if (ask.status !== undefined && ask.status.trim() === "") {
		return failure("invalid_input", "The status to filter by is empty.", {
			details: { field: "status" },
		});
	}
	if (only !== undefined && !project.documentation.some((mount) => mount.key === only)) {
		return noMount(project, only);
	}
	const resolved = await resolveMounts(content, project);
	const shown = (key: string): boolean => only === undefined || key === only;
	const warnings = resolved.flatMap(({ mount, warning }) =>
		warning !== null && shown(mount.key) ? [warning] : [],
	);

	const collected = await collectDocuments(content, project, resolved);
	const { owner } = collected;
	const skipped: SkippedFile[] = [...collected.skipped];

	const documents: DocumentSummary[] = [];
	const unread = new UnreadFiles();
	const counts = new Map<string, number>();
	const records = new Map<string, string[]>();
	const supersededBy: [string, string][] = [];
	for (const [path, { mount, file }] of owner) {
		const shownMount = only === undefined || mount.mount.key === only;
		// Records are read in every mount: an ID is unique in the project, not in one mount.
		const read = await unread.of(
			path,
			() => readDocumentFile(content, project, mount.mount, file),
			null,
		);
		if (read === null) continue;
		if (read.kind === "skipped") {
			if (read.reason !== "missing" && shownMount)
				skipped.push({
					path,
					mount: mount.mount.key,
					reason: read.reason,
					...(read.limit === undefined ? {} : { limit: "document_bytes", max: read.limit.max }),
				});
			continue;
		}
		const document = read.document;
		if (document.id !== null) records.set(document.id, [...(records.get(document.id) ?? []), path]);
		if (!shownMount) continue;
		const later = readRecordKeys(document.frontmatter).supersededBy;
		if (later !== null) supersededBy.push([path, later]);
		const {
			body: _body,
			frontmatter: _frontmatter,
			frontmatter_source: _source,
			diagnostics: _diagnostics,
			...summary
		} = document;
		counts.set(mount.mount.key, (counts.get(mount.mount.key) ?? 0) + 1);
		if (ask.series !== undefined && parseRecordId(summary.id ?? "")?.series !== ask.series)
			continue;
		if (ask.status !== undefined && summary.status !== ask.status) continue;
		documents.push(summary);
	}
	documents.sort((a, b) => compare(a.path, b.path));
	warnings.push(
		...recordWarnings(
			records,
			supersededBy,
			new Set(documents.map((d) => d.path)),
			new Set(owner.keys()),
		),
	);
	warnings.push(...unread.warnings(project));
	const kept = skipped.filter((file) => shown(file.mount));
	kept.sort((a, b) => compare(a.path, b.path));

	for (const { mount, held } of resolved) {
		if (mount.landing === null || !shown(mount.key) || held !== "folder") continue;
		const landing = joinPath(mount.path, mount.landing);
		if (!documents.some((document) => document.path === landing && document.mount === mount.key)) {
			warnings.push({
				code: "documentation.landing_unresolved",
				severity: "warning",
				message: `The landing page ${mount.landing} of mount \`${mount.key}\` is not one of its documents, so it is ignored.`,
				key: "documentation",
			});
		}
	}

	const mounts: MountView[] = resolved
		.filter(({ mount }) => shown(mount.key))
		.map(({ mount, held }) => ({
			...mount,
			state: held === "folder" || held === "file" ? "ok" : held,
			document_count: counts.get(mount.key) ?? 0,
		}));
	// Archived documents are left out unless asked (ADR 0027), after the warnings, which see every document.
	const listed =
		ask.archived === true ? documents : documents.filter((d) => d.archived_at === null);
	// Paged by path; the cursor is bound to the project and the filters.
	const page = pageOf(
		listed,
		JSON.stringify([
			"docs",
			project.uid,
			only ?? null,
			ask.series ?? null,
			ask.status ?? null,
			ask.archived === true,
		]),
		ask,
	);
	if (!page.ok) return page;
	return success(
		{
			project: refOf(project),
			mounts,
			documents: page.value.rows,
			total: listed.length,
			archived_left_out: documents.length - listed.length,
			next_cursor: page.value.next_cursor,
			skipped: kept,
		},
		warnings,
	);
}

/**
 * Shows one document by its path relative to the project root, with the documents and issues that link to it
 * (`backlinks.ts`). The
 * path's form is checked before anything is read; then the mount that holds it, its exclusions, and the file on disk.
 * Any refusal is `not_found.document` with the reason, and the file's bytes are never read for one. A path the volume
 * finds under another case or normalization is answered in its listed spelling.
 */
export async function showDoc(
	ports: BacklinkPorts,
	project: ProjectDetail,
	asked: string,
): Promise<Outcome<DocShow>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	// The walk, the link warnings and the backlinks share one read of the index's document rows.
	const given = ports.index;
	let rows: ReturnType<BacklinkPorts["index"]["documentLinks"]> | null = null;
	ports = {
		content: ports.content,
		index: {
			issueLinks: (uid) => given.issueLinks(uid),
			documentLinks: (uid) => {
				rows ??= given.documentLinks(uid);
				return rows;
			},
		},
	};
	const index = ports.index;
	// One walk for the whole call: the mounts walked, and the record IDs read, at most once (ADR 0027). A document it
	// reads that has no current index row has its links noted, so the backlinks, which match it on its links, never
	// open it again; one with a current row is matched on the row, and its body is never parsed for links.
	const walk = documentWalk(ports.content, project, {
		linksFor: async (path, file) => {
			let indexed: ReadonlyMap<string, IndexedDocument> | null = null;
			try {
				indexed = await index.documentLinks(project.uid);
			} catch (error) {
				if (!(error instanceof PortFailure)) throw error;
			}
			const known = indexed?.get(path);
			return known === undefined || known.stamp !== file.stamp || known.title === null;
		},
	});
	const found = await findDocumentOrRecord(ports.content, project, asked, walk);
	if (found.kind === "refused") return refusedDocument(project, asked, found);
	walk.note(found.document);
	const document = await withLinkWarnings(
		ports,
		project,
		await withRecordWarnings(ports.content, project, found.document, walk),
		walk,
	);
	// One matcher for both, on the call's walk, so each wiki target is decided once.
	const wiki = wikiMatcher(ports, project, document, walk);
	const [linked, documents] = await Promise.all([
		linkedIssues(ports, project, document.path, wiki, walk.unread),
		linkedDocuments(ports, project, document.path, wiki, walk),
	]);
	return success(
		{
			project: refOf(project),
			document,
			linked_documents: documents,
			linked_issues: linked.issues,
		},
		[
			...(linked.link === undefined
				? []
				: [linkOutWarning(project.key ?? project.path, linked.link)]),
			...walk.unread.warnings(project),
		],
	);
}

/**
 * Finds a document by a record ID (ADR 0017) when `asked` has that form, else by its path (`findDocument`). An ID
 * that no document has is refused as `no_record`, and one that several have as `duplicate`, naming their paths.
 */
export async function findDocumentOrRecord(
	content: ContentReader,
	project: ProjectDetail,
	asked: string,
	walk?: DocumentWalk,
): Promise<FoundDocument> {
	if (parseRecordId(asked) === null) return findDocument(content, project, asked);
	const records = await readRecords(content, project, walk);
	const paths = records.ids.get(asked) ?? [];
	if (paths.length === 0) {
		return { kind: "refused", reason: "no_record", why: "no document has that record ID" };
	}
	if (paths.length > 1) {
		return {
			kind: "refused",
			reason: "duplicate",
			why: `more than one document has that record ID: ${paths.join(", ")}`,
			paths,
		};
	}
	const path = paths[0] as string;
	return findDocument(content, project, path);
}

/** Every record ID of the project's documents, with the paths that have it, and the highest number of each series. */
export interface Records {
	readonly ids: ReadonlyMap<string, readonly string[]>;
	/** Each record's `superseded_by`, by path. */
	readonly supersededBy: readonly (readonly [string, string])[];
	/** Every document's path, so a series' numbers in file names count too. */
	readonly paths: readonly string[];
}

/**
 * The project's documents for one call (ADR 0027): its mounts resolved, the documents they list (the walk `doc list`
 * makes, no file opened) and their record IDs (every document read), each found at most once and only when first
 * asked for. One call shares one walk, so `doc show` and the link report walk the mounts, and read the record IDs, at
 * most once however many of their parts ask. A document the call reads through the walk is noted (its record keys, or
 * why it isn't one; never its text), so reading the record IDs opens only the documents the call hasn't, and a file
 * found not to be a document isn't opened again. A walk given `linksFor` also notes the title and link targets (paths
 * and wiki targets, not the text) of each read document it names, so the backlinks don't open one the record IDs read.
 */
export interface DocumentWalk {
	mounts(): Promise<readonly ResolvedMount[]>;
	documents(): Promise<CollectedDocuments>;
	records(): Promise<Records>;
	/** Reads one listed document, as `readDocumentFile` does, and notes what it found. */
	read(path: string, mount: DocMount, file: DocumentFile): Promise<ReadOne | UnreadOne>;
	/** The files whose reading failed: each is left out, and the call warns of them. */
	readonly unread: UnreadFiles;
	/** Notes a document the call read another way (`doc show`'s own). */
	note(document: DocumentDetail): void;
	/** What the call found of a listed path already: its record keys, or why it isn't a document; undefined, not read. */
	noted(path: string): NotedRead | undefined;
}

/**
 * What a walk keeps of a document it read: the record keys (and, `linksFor`, its title and the targets of its body's
 * relative and wiki links), or why the file isn't a document.
 */
type NotedRead =
	| {
			readonly kind: "read";
			readonly id: string | null;
			readonly supersededBy: string | null;
			readonly links: NotedLinks | null;
	  }
	| Extract<ReadOne, { kind: "skipped" }>
	| UnreadOne;

/** A document whose reading failed (`UnreadFiles`): it is one, but nothing of its text is known. */
interface UnreadOne {
	readonly kind: "unread";
}

/** A read document's title and link targets, as the backlinks match them (`linkedDocuments`). */
export interface NotedLinks {
	readonly title: string;
	/** The documents its relative links lead to, from the project root. */
	readonly paths: readonly string[];
	/** Its wiki links' targets, as written. */
	readonly wiki: readonly string[];
}

export function documentWalk(
	content: ContentReader,
	project: ProjectDetail,
	options: {
		/**
		 * Which read documents to note the links of (`NotedLinks`): `doc show` asks for those its backlinks will match
		 * without a current index row. Parsed only for those, at the read.
		 */
		readonly linksFor?: (path: string, file: DocumentFile) => Promise<boolean>;
	} = {},
): DocumentWalk {
	let mounts: Promise<readonly ResolvedMount[]> | null = null;
	let documents: Promise<CollectedDocuments> | null = null;
	let records: Promise<Records> | null = null;
	const notes = new Map<string, NotedRead>();
	const unread = new UnreadFiles();
	const noteRead = (path: string, read: ReadOne, withLinks = false): void => {
		notes.set(
			path,
			read.kind === "skipped"
				? read
				: {
						kind: "read",
						id: read.document.id,
						supersededBy: readRecordKeys(read.document.frontmatter).supersededBy,
						links: withLinks
							? {
									title: read.document.title,
									paths: bodyDocumentLinks(read.document.body, folderOf(path)).map(
										(link) => link.path,
									),
									wiki: bodyWikiTargets(read.document.body).map((link) => link.target),
								}
							: null,
					},
		);
	};
	const walk: DocumentWalk = {
		unread,
		async read(path, mount, file) {
			const readNow = async (): Promise<ReadOne> => {
				const read = await readDocumentFile(content, project, mount, file);
				const withLinks =
					read.kind === "read" &&
					options.linksFor !== undefined &&
					(await options.linksFor(path, file));
				noteRead(path, read, withLinks);
				return read;
			};
			const read = await unread.of(path, readNow, { kind: "unread" } as const);
			if (read.kind === "unread") notes.set(path, read);
			return read;
		},
		note(document) {
			noteRead(document.path, { kind: "read", document });
		},
		noted: (path) => notes.get(path),
		mounts() {
			if (mounts === null) mounts = resolveMounts(content, project);
			return mounts;
		},
		documents() {
			if (documents === null) {
				documents = walk.mounts().then((resolved) => collectDocuments(content, project, resolved));
			}
			return documents;
		},
		records() {
			if (records === null) {
				records = walk.documents().then(({ owner }) => recordsOf(walk, owner));
			}
			return records;
		},
	};
	return walk;
}

/**
 * Reads the record keys of every document the project's mounts list (the walk `doc list` makes), each read as
 * `doc list` reads it: the walk's, when the call has one.
 */
export function readRecords(
	content: ContentReader,
	project: ProjectDetail,
	walk: DocumentWalk = documentWalk(content, project),
): Promise<Records> {
	return walk.records();
}

/** The record keys of every listed document: what the walk noted already, else read now. */
async function recordsOf(walk: DocumentWalk, owner: CollectedDocuments["owner"]): Promise<Records> {
	const ids = new Map<string, string[]>();
	const supersededBy: [string, string][] = [];
	const paths: string[] = [];
	for (const [path, { mount, file }] of owner) {
		paths.push(path);
		let found = walk.noted(path);
		if (found === undefined) {
			await walk.read(path, mount.mount, file);
			found = walk.noted(path);
		}
		if (found?.kind !== "read") continue;
		if (found.id !== null) ids.set(found.id, [...(ids.get(found.id) ?? []), path]);
		if (found.supersededBy !== null) supersededBy.push([path, found.supersededBy]);
	}
	for (const list of ids.values()) list.sort(compare);
	return { ids, supersededBy, paths };
}

/**
 * A read document with every warning `doc show` gives it: those only the whole project tells (a record ID another has,
 * a `superseded_by` none is), then one for each body link that names no document, or several. For the project check.
 */
export async function checkedDocument(
	content: ContentReader,
	project: ProjectDetail,
	document: DocumentDetail,
	walk: DocumentWalk,
): Promise<DocumentDetail> {
	return withLinkWarnings(
		{ content },
		project,
		await withRecordWarnings(content, project, document, walk),
		walk,
	);
}

/** A document shown with a warning for each body link that names no document, or several (ADR 0027). */
async function withLinkWarnings(
	ports: Pick<BacklinkPorts, "content"> & { readonly index?: Pick<SearchIndex, "documentLinks"> },
	project: ProjectDetail,
	document: DocumentDetail,
	walk: DocumentWalk,
): Promise<DocumentDetail> {
	const found = await bodyLinkWarnings(
		ports,
		project,
		document.body,
		folderOf(document.path),
		bodyOffset(document.frontmatter_source),
		document.path,
		walk,
	);
	return found.length === 0
		? document
		: { ...document, diagnostics: [...document.diagnostics, ...found] };
}

/** A document shown with the warnings only the whole project tells: a record ID another has, a `superseded_by` none is. */
async function withRecordWarnings(
	content: ContentReader,
	project: ProjectDetail,
	document: DocumentDetail,
	walk: DocumentWalk,
): Promise<DocumentDetail> {
	const later = readRecordKeys(document.frontmatter).supersededBy;
	if (document.id === null && later === null) return document;
	const records = await readRecords(content, project, walk);
	const found = recordWarnings(
		records.ids,
		later === null ? [] : [[document.path, later]],
		new Set([document.path]),
		new Set(records.paths),
	);
	return found.length === 0
		? document
		: { ...document, diagnostics: [...document.diagnostics, ...found] };
}

/**
 * `document.duplicate_id` for each record ID that more than one document has, naming every path, and
 * `link.document_unresolved` for each `superseded_by` that names no record and no document path (`paths`, every
 * document the mounts list): those about the documents in `shown`.
 */
function recordWarnings(
	ids: ReadonlyMap<string, readonly string[]>,
	supersededBy: readonly (readonly [string, string])[],
	shown: ReadonlySet<string>,
	paths: ReadonlySet<string>,
): Diagnostic[] {
	const warnings: Diagnostic[] = [];
	for (const [id, paths] of [...ids].sort(([a], [b]) => compare(a, b))) {
		if (paths.length < 2 || !paths.some((path) => shown.has(path))) continue;
		const sorted = [...paths].sort(compare);
		warnings.push({
			code: "document.duplicate_id",
			severity: "warning",
			message: `The record ID ${id} is on more than one document: ${sorted.join(", ")}. Looking it up fails until one is changed.`,
			key: "id",
		});
	}
	for (const [path, later] of supersededBy) {
		if (!shown.has(path) || ids.has(later) || paths.has(later)) continue;
		warnings.push({
			code: "link.document_unresolved",
			severity: "warning",
			message: `${path} is superseded by ${later}, which no document of the project is.`,
			key: "superseded_by",
		});
	}
	return warnings;
}

/** A document found by a path as given, or why that path is not one. */
export type FoundDocument =
	| { readonly kind: "found"; readonly mount: DocMount; readonly document: DocumentDetail }
	| {
			readonly kind: "refused";
			readonly reason: DocumentRefusal;
			/** Why, in words that finish "is not a document of ATL: ...". */
			readonly why: string;
			/** The listed spelling, when the path differs from it only in case on a case-sensitive volume. */
			readonly near?: string;
			/** The documents that share a record ID, for `duplicate`. */
			readonly paths?: readonly string[];
			/** For `too_large`: the limit it is over (ADR 0033). */
			readonly limit?: LimitExceededDetails;
	  };

/**
 * Finds and reads the document a path names, by ADR 0010's two steps: its form without touching the disk, then the
 * mount that holds it, its exclusions and the file. `doc show` and linking a document (`issue edit --add-doc`) find
 * documents this way; the document answers in its listed spelling.
 */
export async function findDocument(
	content: ContentReader,
	project: ProjectDetail,
	asked: string,
	max?: number,
): Promise<FoundDocument> {
	const refused = (reason: DocumentRefusal, why: string, near?: string): FoundDocument =>
		near === undefined ? { kind: "refused", reason, why } : { kind: "refused", reason, why, near };
	const form = checkPathForm(asked);
	if (!form.ok) return refused("path_form", `its form is refused: ${form.why}`);
	const path = form.path;
	if (isDefaultExcluded(path)) {
		return refused("excluded", "it is inside `.shipfr`, a hidden folder or `node_modules`");
	}
	if (!isMarkdownName(path)) return refused("not_markdown", "it is not a .md or .markdown file");
	const holding = project.documentation.filter((mount) => isWithin(mount.path, path));
	if (holding.length === 0) return refused("outside_mount", "no mount holds it");
	const mount = holding.find((m) => !exclusionsOf(m.exclude).excludes(relativeTo(m.path, path)));
	if (mount === undefined) return refused("excluded", "its mount's exclusions leave it out");

	const held = await content.inspectMount(project.path, mount.path);
	if (held.kind === "outside_root") {
		return refused("outside_root", `its mount \`${mount.key}\` leaves the project root`);
	}
	if (held.kind === "missing" || (held.kind === "file" && path !== mount.path)) {
		return refused("missing", "there is no such file");
	}
	const exclusions = exclusionsOf(mount.exclude);
	const located = await content.locateDocument(project.path, mount.path, path, (rel) =>
		exclusions.excludes(rel),
	);
	if (located.kind === "refused") {
		const why =
			located.reason === "outside_mount"
				? `it leads out of its mount \`${mount.key}\` through a symbolic link`
				: located.reason === "outside_root"
					? "it leaves the project root"
					: located.reason === "excluded"
						? "it is a symbolic link to a file its mount's exclusions leave out"
						: "there is no such file";
		return refused(located.reason, why, located.near);
	}
	// The listed spelling can differ from the asked one in case or normalization: check it against the rules again.
	const listed = located.file.path;
	if (exclusions.excludes(relativeTo(mount.path, listed))) {
		return refused("excluded", "its mount's exclusions leave it out");
	}
	if (!isMarkdownName(listed)) return refused("not_markdown", "it is not a .md or .markdown file");
	const { file } = located;
	const readNow = () => readDocumentFile(content, project, mount, file, max);
	const read = await new UnreadFiles().of(file.path, readNow, null);
	if (read === null) return refused("not_markdown", UNREAD_WHY);
	if (read.kind === "skipped") {
		if (read.limit !== undefined) {
			return {
				kind: "refused",
				reason: "too_large",
				why: overLimitReason("document_bytes", read.limit.max),
				limit: read.limit,
			};
		}
		const why =
			read.reason === "too_large"
				? overLimitReason("document_bytes", documentBytes(content))
				: read.reason === "not_markdown"
					? "it is not UTF-8 text"
					: read.reason === "outside_mount"
						? `it leads out of its mount \`${mount.key}\` through a symbolic link`
						: "there is no such file";
		return refused(read.reason, why);
	}
	return { kind: "found", mount, document: read.document };
}

/** `not_found.document` for a path that is not a document, with its reason and a hint. */
export function refusedDocument<T>(
	project: ProjectDetail,
	asked: string,
	found: Extract<FoundDocument, { kind: "refused" }>,
): Outcome<T> {
	if (found.reason === "no_record" || found.reason === "duplicate") {
		const shown = project.key ?? project.path;
		return failure("not_found.document", `${asked} is not a document of ${shown}: ${found.why}.`, {
			hint:
				found.reason === "duplicate"
					? "Show one by its path, and give the other a new `id`."
					: "Run `shipfr doc list --series <series>` to see the project's records.",
			details:
				found.reason === "duplicate"
					? { id: asked, reason: found.reason, paths: found.paths ?? [] }
					: { id: asked, reason: found.reason },
		});
	}
	return notDocument(project, asked, found.reason, found.why, found.near, found.limit);
}

/** Every document the project's mounts list now, by path, with its mount; and the files that are not documents. */
export interface CollectedDocuments {
	readonly owner: ReadonlyMap<
		string,
		{ readonly mount: ResolvedMount; readonly file: DocumentFile }
	>;
	readonly skipped: readonly SkippedFile[];
}

/**
 * Walks every mount that holds something, without opening a file: a file under two mounts goes to the first, a link
 * out of its mount is skipped, and the exclusions are core's (ADR 0010). `doc list` and the search index list the
 * same documents this way.
 */
export async function collectDocuments(
	content: ContentReader,
	project: ProjectDetail,
	resolved: readonly ResolvedMount[],
	wanted: (name: string) => boolean = isMarkdownName,
): Promise<CollectedDocuments> {
	const owner = new Map<string, { mount: ResolvedMount; file: DocumentFile }>();
	const skipped: SkippedFile[] = [];
	// Other files than documents (an archive's images, ADR 0025) are a folder mount's only.
	const markdown = wanted === isMarkdownName;
	for (const mount of resolved) {
		if (mount.held !== "folder" && (mount.held !== "file" || !markdown)) continue;
		const listing = await content.listMount(
			project.path,
			mount.mount.path,
			mountFilter(mount.exclusions, wanted),
		);
		if (listing.kind !== "listed") continue;
		for (const entry of listing.entries) {
			const path = entry.kind === "file" ? entry.file.path : entry.path;
			if (owner.has(path) || skipped.some((file) => file.path === path)) continue;
			if (entry.kind === "outside_mount") {
				skipped.push({ path, mount: mount.mount.key, reason: "outside_mount" });
			} else {
				owner.set(path, { mount, file: entry.file });
			}
		}
	}
	return { owner, skipped };
}

/**
 * What a walk of a mount follows: its exclusions (the defaults and its patterns) and Markdown names. `doc list`, the
 * search index and the service's watching of mount folders all walk with this one filter.
 */
function mountFilter(
	exclusions: Exclusions,
	wanted: (name: string) => boolean = isMarkdownName,
): MountFilter {
	return { excluded: (path) => exclusions.excludes(path), wanted };
}

/**
 * What the project's mounts keep out of every file that leaves it (a site, an archive, a backup), for a picture an
 * issue or another record shows (ADR 0010's amendment of 2026-12-28): a path at least one mount holds and every mount
 * that holds it excludes, as `findDocument` judges a document. A path outside every mount is never kept out here. A
 * mount whose own folder is a link holds what is in the folder it leads to by that folder's path too.
 */
export async function keptOutOf(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Exclusions> {
	const mounts = project.documentation;
	if (mounts.every((mount) => mount.exclude.length === 0)) return { excludes: () => false };
	const held = await Promise.all(
		mounts.map(async (mount) => ({
			exclusions: exclusionsOf(mount.exclude),
			folders: new Set([mount.path, await placeOf(content, project.path, mount.path)]),
		})),
	);
	return {
		excludes(path) {
			let holds = false;
			for (const { exclusions, folders } of held) {
				for (const folder of folders) {
					if (!isWithin(folder, path)) continue;
					if (!exclusions.excludes(relativeTo(folder, path))) return false;
					holds = true;
				}
			}
			return holds;
		},
	};
}

/** Where a path of the project really is, relative to its root: what `locateDocument` matches exclusions against last. */
async function placeOf(content: ContentReader, root: string, path: string): Promise<string> {
	let place = path;
	if (path === ".") return place;
	await content.locateDocument(root, ".", path, (real) => {
		place = real;
		return false;
	});
	return place;
}

/** A mount as the service's watching of its folders takes it: its path and the filter its walk follows. */
export function watchMountOf(mount: DocMount): WatchMount {
	return { path: mount.path, filter: mountFilter(exclusionsOf(mount.exclude)) };
}

type ReadOne =
	| { readonly kind: "read"; readonly document: DocumentDetail }
	| {
			readonly kind: "skipped";
			readonly reason: "too_large" | "not_markdown" | "outside_mount" | "missing";
			/** For `too_large`: `limits.document_bytes`, its value and the file's size (ADR 0033). */
			readonly limit?: LimitExceededDetails;
	  };

/** A document over `limits.document_bytes`, skipped as `too_large` with the limit named (ADR 0033). */
function tooLargeSkip(max: number, file: DocumentFile): Extract<ReadOne, { kind: "skipped" }> {
	return {
		kind: "skipped",
		reason: "too_large",
		limit: overLimitDetails("document_bytes", max, file.size, file.path),
	};
}

/** Reads and parses one listed document: never a file over the size limit or one that left its mount meanwhile. */
export async function readDocumentFile(
	content: ContentReader,
	project: ProjectDetail,
	mount: DocMount,
	file: DocumentFile,
	/** Read up to this many bytes, not `limits.document_bytes`: a settle's receipt reads past a lowered limit. */
	cap?: number,
): Promise<ReadOne> {
	const max = cap ?? documentBytes(content);
	if (file.size > max) return tooLargeSkip(max, file);
	const read = await content.readDocument(project.path, mount.path, file, max);
	if (read.kind === "refused") {
		return read.reason === "too_large"
			? tooLargeSkip(max, file)
			: { kind: "skipped", reason: read.reason };
	}
	const name = file.path.slice(file.path.lastIndexOf("/") + 1);
	content.workingOn?.(project.path, file.path);
	const parsed = parseDocument(read.bytes, name);
	if (!parsed.ok) return { kind: "skipped", reason: "not_markdown" };
	const record = readRecordKeys(parsed.frontmatter);
	return {
		kind: "read",
		document: {
			path: file.path,
			mount: mount.key,
			title: parsed.title,
			title_from: parsed.titleFrom,
			revision: parsed.revision,
			size: read.size,
			modified_at: read.modifiedAt,
			id: record.id?.id ?? null,
			status: record.status,
			type: record.type,
			owner: record.owner,
			reviewed_at: record.reviewedAt,
			review_state: reviewStateOf(record.reviewedRevision, parsed.body),
			superseded_by: record.supersededBy,
			archived_at: record.archivedAt,
			frontmatter: parsed.frontmatter,
			body: parsed.body,
			frontmatter_source: parsed.frontmatterSource,
			diagnostics: [
				...parsed.diagnostics,
				...record.diagnostics,
				// A secret in a document (ADR 0033): warned where it is, never shown.
				...suspectedInText(file.path, decoder.decode(read.bytes)),
			],
		},
	};
}

const decoder = new TextDecoder("utf-8", { fatal: false });

const encoder = new TextEncoder();

/**
 * The revision of a document's body alone (ADR 0027): `sha256:` and the hex digest of its text after the frontmatter,
 * as UTF-8. What `reviewed_revision` records, so a change to the frontmatter alone keeps a review current.
 */
export function bodyRevision(body: string): string {
	return revisionOf(encoder.encode(body));
}

/** `current` while the body is the one reviewed, `changed` after it changed, null when no review is recorded. */
function reviewStateOf(reviewed: string | null, body: string): ReviewState | null {
	if (reviewed === null) return null;
	return reviewed === bodyRevision(body) ? "current" : "changed";
}

/**
 * One listed document's revision, read as `readDocumentFile` reads it but not parsed (SHIP-148.2): the same revision,
 * and the same files skipped. For comparing it with what was seen, which needs nothing else.
 */
export async function readDocumentRevision(
	content: ContentReader,
	project: ProjectDetail,
	mount: DocMount,
	file: DocumentFile,
): Promise<
	{ readonly kind: "read"; readonly revision: string } | Extract<ReadOne, { kind: "skipped" }>
> {
	const max = documentBytes(content);
	if (file.size > max) return tooLargeSkip(max, file);
	const read = await content.readDocument(project.path, mount.path, file, max);
	if (read.kind === "refused") {
		return read.reason === "too_large"
			? tooLargeSkip(max, file)
			: { kind: "skipped", reason: read.reason };
	}
	const revision = documentRevision(read.bytes);
	return revision === null
		? { kind: "skipped", reason: "not_markdown" }
		: { kind: "read", revision };
}

/**
 * The project's mounts with what each path holds on disk, and a warning for each that lists nothing: a path that is
 * missing or a file that isn't Markdown (`documentation.missing`), or one that leaves the root.
 */
export async function resolveMounts(
	content: ContentReader,
	project: ProjectDetail,
): Promise<ResolvedMount[]> {
	const resolved: ResolvedMount[] = [];
	for (const mount of project.documentation) {
		const read = await content.inspectMount(project.path, mount.path);
		let held = read.kind;
		if (held === "file" && !isMarkdownName(mount.path)) held = "missing";
		const warning: Diagnostic | null =
			held === "missing"
				? {
						code: "documentation.missing",
						severity: "warning",
						message: `Mount \`${mount.key}\` (${mount.path}) is not a folder or a Markdown file in the project, so it lists nothing.`,
						key: "documentation",
					}
				: held === "outside_root"
					? {
							code: "documentation.outside_root",
							severity: "warning",
							message: `Mount \`${mount.key}\` (${mount.path}) leads out of the project root through a symbolic link, so it lists nothing.`,
							key: "documentation",
						}
					: null;
		resolved.push({ mount, held, exclusions: exclusionsOf(mount.exclude), warning });
	}
	return resolved;
}

function notDocument<T>(
	project: ProjectDetail,
	path: string,
	reason: DocumentRefusal,
	why: string,
	near?: string,
	limit?: LimitExceededDetails,
): Outcome<T> {
	const shown = project.key ?? project.path;
	const hint =
		near !== undefined
			? `The file is listed as ${near}: a path must match its case exactly.`
			: reason === "path_form"
				? "Give the path relative to the project root, with `/` between folders, as `shipfr doc list` shows it."
				: "Run `shipfr doc list` to see the project's documents.";
	return failure(
		"not_found.document",
		`${JSON.stringify(path)} is not a document of ${shown}: ${why}.`,
		{
			hint,
			details: {
				path,
				reason,
				...(near === undefined ? {} : { listed_path: near }),
				...(limit === undefined ? {} : { limit: limit.limit, max: limit.max, size: limit.size }),
			},
		},
	);
}

function noMount<T>(project: ProjectDetail, key: string): Outcome<T> {
	const keys = project.documentation.map((mount) => mount.key);
	return failure("not_found.mount", `${project.key ?? project.path} has no mount \`${key}\`.`, {
		hint:
			keys.length === 0
				? "Nothing is mounted; mount a folder with `shipfr doc mount <path>`."
				: `Its mounts are ${keys.map((k) => `\`${k}\``).join(", ")}.`,
		details: { key, mounts: keys },
	});
}

/** Code-unit order: the same on every machine. */
function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
