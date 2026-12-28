import {
	type CommentView,
	type Diagnostic,
	type DocShow,
	type DocumentSummary,
	type ExportSiteInput,
	type ImageFile,
	type IssueShow,
	type IssueSummary,
	type Outcome,
	type ProjectDetail,
	SITE_MANIFEST_NAME,
	SITE_MANIFEST_VERSION,
	SITE_SEARCH_TEXT_MAX,
	type SiteAllowedSecret,
	type SiteAllowedSecretAt,
	type SiteComment,
	type SiteDocumentPage,
	type SiteExport,
	type SiteImage,
	type SiteIndexPage,
	type SiteIssueLink,
	type SiteIssuePage,
	type SiteIssueQuery,
	type SiteLeftOut,
	type SiteLeftOutKind,
	type SiteLeftOutWhy,
	type SiteListed,
	type SiteManifest,
	type SiteManifestFile,
	type SitePage,
	type SitePageLinks,
	type SiteSearchEntry,
	type SiteSelection,
	type SiteTarget,
	type WorkflowState,
} from "@shipfr/contracts";
import { readLinks, readWikiLinks, resolveWikiTarget, wikiIndex } from "@shipfr/markdown";
import { compare, digestOf, inShipfrFolder } from "./export-archive.ts";
import { failure, success } from "./outcome.ts";
import type { MachinePaths, ShipfrFilesReader, SitePorts, SiteSink } from "./ports.ts";
import { resolveAddress } from "./relative-address.ts";
import { checkSiteSecrets, type SiteSource } from "./site-secrets.ts";
import { isTooDeep, SITE_NESTING_MAX, searchText, undrawnText } from "./site-text.ts";
import { namesOf } from "./unread.ts";
import { checkProjectReadable } from "./writable.ts";

/**
 * `shipfr export site` (SHIP-357.8, ADR 0034): the selected issues, documents and decisions as a folder of static
 * pages. Every record is read once with its revision; the links each page may hold are decided here, from the
 * selection; the web app's static entry renders the pages (`SitePorts.renderer`); the folder is written beside the
 * target and renamed into place once every revision is read again unchanged. Nothing in the project is written, and
 * nothing in the site holds a time but the records' own.
 */

/** The project reads the export makes, each the same call the API makes for the project in scope. */
export interface SiteReads {
	/** This system's machine path rules (ADR 0036, call 7): where the site goes, and whether that is in `.shipfr`. */
	readonly paths: MachinePaths;
	listIssues(ask: SiteIssueQuery & { readonly view?: string }): Promise<Outcome<IssueListRead>>;
	showIssue(ref: string): Promise<Outcome<IssueShow>>;
	listDocs(ask: { readonly series?: string }): Promise<Outcome<readonly DocumentSummary[]>>;
	showDoc(path: string): Promise<Outcome<DocShow>>;
	listComments(ref: string): Promise<Outcome<readonly CommentView[]>>;
	readImage(src: string, document: string | null): Promise<Outcome<ImageFile>>;
	/** An issue file's revision now (`.shipfr/issues/<name>`), read as `showIssue` reads it; null when it is gone. */
	issueRevision(file: string): Promise<string | null>;
	/** ShipFR's own live credentials, for the secret detector (ADR 0033). */
	readonly credentials: readonly string[];
}

/** As much of `issue list`'s answer as the export reads. */
interface IssueListRead {
	readonly issues: readonly IssueSummary[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

/** The flags a selection is made of, named when none is given. */
const SELECTION_FLAGS =
	"--issues, --status, --label, --milestone, --epic, --cycle, --release, --view, --all-issues, --docs or --decisions";

/** A selected issue, as read once. */
interface ReadIssue {
	readonly show: IssueShow;
	readonly id: string;
	readonly page: string;
	readonly comments: readonly CommentView[];
}

/** A selected document, as read once. */
interface ReadDoc {
	readonly show: DocShow;
	readonly page: string;
}

/** An image a page shows, copied into `assets/`. */
interface Asset {
	readonly path: string;
	readonly file: ImageFile;
	/** Where it was read from: the address and the document (null: an issue body), to read it again. */
	readonly src: string;
	readonly document: string | null;
}

export async function exportSite(
	reads: SiteReads,
	site: SitePorts,
	project: ProjectDetail,
	input: Omit<ExportSiteInput, "scope"> & { readonly cwd: string },
): Promise<Outcome<SiteExport>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const selection = selectionOf(input);
	if (!selection.ok) return selection;
	const title = input.title ?? project.name ?? project.key ?? rootName(project.path);
	if (typeof title !== "string" || title.trim() === "" || /[\r\n]/.test(title)) {
		return failure("invalid_input", "The title is one line of text.", {
			details: { field: "title" },
		});
	}

	const target = input.output ?? reads.paths.join(input.cwd, `${rootName(project.path)}-site`);
	// Inside `.shipfr/` is refused before anything is made there.
	const real = await site.writer.locate(target);
	if (inShipfrFolder(reads.paths, project, real)) {
		return failure(
			"invalid_input",
			`${target} is inside the project's .shipfr folder, which holds only project files.`,
			{ hint: "Give --output a folder outside .shipfr.", details: { path: target } },
		);
	}
	const opened = await site.writer.open(target);
	if (opened.kind === "exists") return existsError(target);
	const { sink } = opened;
	try {
		const outcome = await writeSite(reads, site, project, input, selection.value, title, sink);
		if (!outcome.ok) {
			await sink.abort();
			return outcome;
		}
		const committed = await sink.commit(outcome.value.newest);
		if (committed.kind === "exists") return existsError(target);
		return success({ ...outcome.value.result, output: target }, outcome.warnings);
	} catch (error) {
		await sink.abort();
		throw error;
	}
}

/** Reads, checks, renders and writes every file into the opened folder; the caller commits or aborts it. */
async function writeSite(
	reads: SiteReads,
	site: SitePorts,
	project: ProjectDetail,
	input: Omit<ExportSiteInput, "scope">,
	selection: SiteSelection,
	title: string,
	sink: SiteSink,
): Promise<Outcome<{ readonly result: Omit<SiteExport, "output">; readonly newest: string }>> {
	// Every issue and document of the project: what the selection picks from, and what a link may name.
	const everyIssue = await reads.listIssues({});
	if (!everyIssue.ok) return everyIssue;
	const everyDoc = await reads.listDocs({});
	if (!everyDoc.ok) return everyDoc;

	const picked = await pickIssues(reads, selection);
	if (!picked.ok) return picked;
	const issues: ReadIssue[] = [];
	for (const ref of picked.value) {
		const shown = await reads.showIssue(ref);
		if (!shown.ok) return shown;
		const id = shown.value.issue.id;
		if (id === null) continue;
		const comments = selection.comments ? await reads.listComments(id) : null;
		if (comments !== null && !comments.ok) return comments;
		issues.push({
			show: shown.value,
			id,
			page: `issues/${id}.html`,
			comments: comments?.value ?? [],
		});
	}
	issues.sort((a, b) => compareIds(a.id, b.id));

	const pickedDocs = pickDocs(everyDoc.value, selection);
	if (!pickedDocs.ok) return pickedDocs;
	const docs: ReadDoc[] = [];
	const pages = new Set<string>();
	const wantsDocs = selection.docs.length > 0 || selection.decisions;
	// A document whose reading failed is in no list, so what brought it in can't tell of it.
	const skipped: Diagnostic[] = wantsDocs
		? everyDoc.warnings.filter(({ code }) => code === "file.unreadable")
		: [];
	for (const path of pickedDocs.value) {
		const shown = await reads.showDoc(path);
		if (!shown.ok) {
			// A document named by its own path must be readable; one a mount or folder brought in is left out, said.
			if (selection.docs.includes(path)) return shown;
			skipped.push({
				code: "file.unreadable",
				severity: "warning",
				message: `${path} was left out of the site (${shown.error.code}): ${shown.error.message}`,
			});
			continue;
		}
		let page = `docs/${path.replace(/\.(md|markdown)$/i, ".html")}`;
		if (pages.has(page)) page = `docs/${path}.html`;
		pages.add(page);
		docs.push({ show: shown.value, page });
	}

	const states = issues[0]?.show.states ?? [];
	/** The pages the renderer failed on: made again, they show their text. */
	const failed = new Set<string>();
	const make = async () => {
		const context: LinkContext = {
			...linkContext(project, everyIssue.value.issues, everyDoc.value, issues, docs),
			failed,
		};
		const assets = new Map<string, Asset>();
		const sitePages: SitePage[] = [];
		for (const issue of issues) {
			sitePages.push(await issuePage(reads, context, assets, issue, states, selection.comments));
		}
		for (const doc of docs) sitePages.push(await documentPage(reads, context, assets, doc));
		const search = searchEntries(sitePages);
		sitePages.push(indexPage(project, title, selection, issues, docs, states, search));
		return { context, assets, sitePages };
	};
	const renderer = await site.renderer();
	let made = await make();
	let rendered = await renderer.render(made.sitePages);
	for (const page of rendered) if (page.undrawn === true) failed.add(page.path);
	if (failed.size > 0) {
		made = await make();
		rendered = await renderer.render(made.sitePages);
	}
	const { context, assets, sitePages } = made;
	// Secrets before anything is written (ADR 0034, call 12): in the files, in every field of a page from whatever file
	// it came (a milestone's title, the site's own, the search index), and in the pages as a reader sees them.
	const secrets = checkSiteSecrets(
		await sourcesOf(site.files, project, issues, docs),
		sitePages,
		rendered,
		reads.credentials,
		input.allow_secret,
	);
	if (!secrets.ok) return secrets;

	const files = new Map<string, Uint8Array>();
	const leftOut = new Map<
		string,
		{ kind: SiteLeftOutKind; target: string; excluded: boolean; from: Set<string> }
	>();
	for (const page of rendered) {
		files.set(page.path, encoder.encode(page.html));
		for (const item of page.left_out) {
			// Two pages can write one address and mean two files, of which one is excluded.
			const excluded =
				item.kind === "image" && context.excludedImages.has(`${page.path}\n${item.target}`);
			const key = `${item.kind}\n${excluded}\n${item.target}`;
			const entry = leftOut.get(key) ?? { ...item, excluded, from: new Set<string>() };
			entry.from.add(page.path);
			leftOut.set(key, entry);
		}
	}
	for (const asset of assets.values()) files.set(asset.path, asset.file.bytes);

	const listed: SiteManifestFile[] = [...files]
		.map(([path, bytes]) => ({ path, size: bytes.length, sha256: digestOf(bytes) }))
		.sort((a, b) => compare(a.path, b.path));
	const left: SiteLeftOutWhy[] = [...leftOut.values()]
		.map(({ kind, target, excluded, from }) => ({
			target,
			kind,
			from: [...from].sort(compare),
			...(excluded ? { reason: "excluded" as const } : {}),
		}))
		.sort(
			(a, b) =>
				compare(a.kind, b.kind) ||
				compare(a.target, b.target) ||
				compare(a.reason ?? "", b.reason ?? ""),
		);
	// The manifest is published with the site: no reader learns from it which line or file holds a secret, or that a name
	// is one the project keeps out. The command's answer tells the person who ran it.
	const manifest: SiteManifest = {
		shipfr_site: SITE_MANIFEST_VERSION,
		shipfr_version: site.version,
		project: { uid: project.uid, key: project.key, name: project.name },
		title,
		selection,
		pages: [
			{ path: "index.html", kind: "index" as const, id: null, title, revision: null },
			...issues.map((issue) => ({
				path: issue.page,
				kind: "issue" as const,
				id: issue.id,
				title: issue.show.issue.title ?? issue.id,
				revision: issue.show.issue.revision,
			})),
			...docs.map((doc) => ({
				path: doc.page,
				kind: "document" as const,
				id: doc.show.document.id,
				title: doc.show.document.title,
				revision: doc.show.document.revision,
			})),
		].sort((a, b) => compare(a.path, b.path)),
		files: listed,
		left_out: publicLeftOut(left),
		allowed_secrets: publicSecrets(secrets.value.allowed),
	};
	const manifestBytes = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);

	for (const { path } of listed) await sink.add(path, files.get(path) as Uint8Array);
	await sink.add(SITE_MANIFEST_NAME, manifestBytes);

	// Every record read again: a change since the first read means the site isn't one moment's (export.changed).
	const changed = await changedSince(reads, issues, docs, assets, selection.comments);
	if (changed.length > 0) return changedError(project, changed);

	const newest =
		[
			...issues.map((issue) => issue.show.issue.updated_at),
			...docs.map((doc) => doc.show.document.modified_at),
		]
			.filter((time): time is string => time !== null)
			.sort(compare)
			.at(-1) ?? "1980-01-01T00:00:00.000Z";
	return success(
		{
			result: {
				project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
				title,
				issues: issues.length,
				documents: docs.length,
				images: assets.size,
				files: listed.length + 1,
				bytes: listed.reduce((sum, file) => sum + file.size, 0) + manifestBytes.length,
				left_out: left,
				allowed_secrets: secrets.value.allowed,
			},
			newest,
		},
		[...skipped, ...undrawnWarning(context.undrawn), ...secrets.value.warnings],
	);
}

/** One warning for every file whose text the site shows without its formatting. */
function undrawnWarning(files: ReadonlySet<string>): Diagnostic[] {
	if (files.size === 0) return [];
	const one = files.size === 1;
	return [
		{
			code: "file.unreadable",
			severity: "warning",
			message: `${namesOf([...files])} can't be drawn, most often because quotes, lists, emphasis or images are nested more than ${SITE_NESTING_MAX} levels deep. The site shows ${one ? "its" : "their"} text without formatting, links and pictures.`,
		},
	];
}

/** The selection as the flags gave it; none at all is refused, so nothing is shared by accident. */
function selectionOf(input: Omit<ExportSiteInput, "scope">): Outcome<SiteSelection> {
	const lists = ["status", "label", "milestone", "epic", "cycle", "release"] as const;
	const query: Record<string, readonly string[]> = {};
	for (const name of lists) {
		const given = input[name];
		if (given === undefined) continue;
		if (!isStrings(given) || given.length === 0) return invalidList(name);
		query[name] = given;
	}
	for (const name of ["issues", "docs"] as const) {
		const given = input[name];
		if (given !== undefined && (!isStrings(given) || given.length === 0)) return invalidList(name);
	}
	if (input.view !== undefined && (typeof input.view !== "string" || input.view === "")) {
		return failure("invalid_input", "The view is its ID, such as view-1, or its UID.", {
			details: { field: "view" },
		});
	}
	const refs = (input.issues ?? []).flatMap((ref) =>
		ref
			.split(",")
			.map((each) => each.trim())
			.filter((each) => each !== ""),
	);
	const docs = input.docs ?? [];
	const all = input.all_issues === true;
	const decisions = input.decisions === true;
	const filtered = Object.keys(query).length > 0;
	if (refs.length === 0 && !filtered && input.view === undefined && !all && docs.length === 0) {
		if (!decisions) {
			return failure("invalid_input", `Choose what the site holds: ${SELECTION_FLAGS}.`, {
				hint: "For example: shipfr export site --status done --decisions. Nothing is shared by accident.",
				details: { field: "selection" },
			});
		}
	}
	if (all && (refs.length > 0 || filtered || input.view !== undefined)) {
		return failure(
			"invalid_input",
			"--all-issues selects every issue; give it alone, or choose issues with the other flags.",
			{ details: { field: "all_issues" } },
		);
	}
	return success({
		issues: {
			refs,
			query: filtered ? (query as SiteIssueQuery) : null,
			view: input.view ?? null,
			all,
		},
		docs,
		decisions,
		comments: input.comments === true,
	});
}

function isStrings(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.every((each) => typeof each === "string" && each !== "");
}

function invalidList(field: string): Outcome<never> {
	return failure("invalid_input", `--${field.replace("_", "-")} takes one or more values.`, {
		details: { field },
	});
}

/** The selected issues' refs: the ones named, then every issue a query, a view or `--all-issues` matches, each once. */
async function pickIssues(reads: SiteReads, selection: SiteSelection): Promise<Outcome<string[]>> {
	const { refs, query, view, all } = selection.issues;
	const picked: string[] = [...refs];
	if (query !== null || view !== null || all) {
		const listed = await reads.listIssues({
			...(query ?? {}),
			...(view === null ? {} : { view }),
		});
		if (!listed.ok) return listed;
		for (const issue of listed.value.issues) {
			if (issue.uid !== null) picked.push(issue.uid);
			else if (issue.id !== null) picked.push(issue.id);
		}
	}
	return success(picked);
}

/** The selected documents' paths: each `--docs` a mount's documents or a path's, then the decisions; each once. */
function pickDocs(
	documents: readonly DocumentSummary[],
	selection: SiteSelection,
): Outcome<string[]> {
	const picked = new Set<string>();
	for (const given of selection.docs) {
		const path = given
			.replace(/^\.\/+/, "")
			.replace(/\/+$/, "")
			.normalize("NFC");
		const found = documents.filter(
			(doc) =>
				doc.mount === given || doc.path === path || path === "." || doc.path.startsWith(`${path}/`),
		);
		if (found.length === 0) {
			return failure(
				"invalid_input",
				`--docs ${given} names no mount and no document of the project.`,
				{
					hint: "Give a mount key (shipfr doc list shows them) or a document's path from the project root.",
					details: { field: "docs", value: given },
				},
			);
		}
		for (const doc of found) picked.add(doc.path);
	}
	if (selection.decisions) {
		for (const doc of documents) if (doc.id?.startsWith("decision-")) picked.add(doc.path);
	}
	return success([...picked].sort(compare));
}

/** What the manifest lists of the left out: each target once, with no reason; `left` is sorted. */
function publicLeftOut(left: readonly SiteLeftOutWhy[]): SiteLeftOut[] {
	const merged = new Map<string, SiteLeftOut>();
	for (const { target, kind, from } of left) {
		const key = `${kind}\n${target}`;
		const pages = new Set([...(merged.get(key)?.from ?? []), ...from]);
		merged.set(key, { target, kind, from: [...pages].sort(compare) });
	}
	return [...merged.values()];
}

/** What the manifest lists of the allowed secrets: each page and kind once; `allowed` is sorted. */
function publicSecrets(allowed: readonly SiteAllowedSecretAt[]): SiteAllowedSecret[] {
	return [
		...new Map(
			allowed.map(({ path, pattern }) => [`${path}\n${pattern}`, { path, pattern }]),
		).values(),
	];
}

/** The project files the pages show, each as text, for the secret check: the issues', their comments' and the documents. */
async function sourcesOf(
	files: ShipfrFilesReader,
	project: ProjectDetail,
	issues: readonly ReadIssue[],
	docs: readonly ReadDoc[],
): Promise<SiteSource[]> {
	const sources: SiteSource[] = [];
	const read = async (page: string, path: string, body: string | null): Promise<void> => {
		const got = await files.readShipfrFile(project.path, path, Number.MAX_SAFE_INTEGER);
		sources.push({
			page,
			path,
			text: got.kind === "read" ? decoder.decode(got.bytes) : (body ?? ""),
		});
	};
	for (const issue of issues) {
		await read(issue.page, issue.show.issue.file, issue.show.issue.body);
		for (const comment of issue.comments) await read(issue.page, comment.file, comment.body);
	}
	for (const { page, show } of docs) {
		const { frontmatter_source, body, path } = show.document;
		sources.push({ page, path, text: `${frontmatter_source ?? ""}${body}` });
	}
	return sources;
}

/** What every page's links are decided from. */
interface LinkContext {
	readonly key: string | null;
	/** Every issue of the project by ID, with its page when selected. */
	readonly issues: ReadonlyMap<
		string,
		{ readonly title: string | null; readonly page: string | null; readonly status: string | null }
	>;
	/** Every document by path, with its page when selected. */
	readonly docs: ReadonlyMap<
		string,
		{
			readonly title: string;
			readonly page: string | null;
			readonly status: string | null;
			readonly id: string | null;
		}
	>;
	readonly records: ReadonlyMap<string, string>;
	readonly wiki: ReturnType<typeof wikiIndex>;
	/** `<page>\n<address>` of each image the exclusions leave out, noted as the pages' links are decided. */
	readonly excludedImages: Set<string>;
	/** The pages the renderer failed on. */
	readonly failed: ReadonlySet<string>;
	/** The files whose body is shown as its text, noted as the pages are made. */
	readonly undrawn: Set<string>;
}

function linkContext(
	project: ProjectDetail,
	allIssues: readonly IssueSummary[],
	allDocs: readonly DocumentSummary[],
	issues: readonly ReadIssue[],
	docs: readonly ReadDoc[],
): Omit<LinkContext, "failed"> {
	const states = issues[0]?.show.states ?? [];
	const issuePages = new Map(issues.map((issue) => [issue.id, issue.page]));
	const docPages = new Map(docs.map((doc) => [doc.show.document.path, doc.page]));
	const records = new Map<string, string>();
	for (const doc of allDocs)
		if (doc.id !== null && !records.has(doc.id)) records.set(doc.id, doc.path);
	return {
		key: project.key,
		issues: new Map(
			allIssues
				.filter((issue) => issue.id !== null)
				.map((issue) => [
					issue.id as string,
					{
						title: issue.title,
						page: issuePages.get(issue.id as string) ?? null,
						status: statusLabel(issue.status, states),
					},
				]),
		),
		docs: new Map(
			allDocs.map((doc) => [
				doc.path,
				{ title: doc.title, page: docPages.get(doc.path) ?? null, status: doc.status, id: doc.id },
			]),
		),
		records,
		wiki: wikiIndex(allDocs.map((doc) => ({ path: doc.path, id: doc.id }))),
		excludedImages: new Set(),
		undrawn: new Set(),
	};
}

function statusLabel(status: string | null, states: readonly WorkflowState[]): string | null {
	if (status === null) return null;
	return states.find((state) => state.slug === status)?.label ?? status;
}

/** Issue IDs of the project's key in a text, as the board links them. */
function issueIdsIn(text: string, key: string | null): string[] {
	if (key === null) return [];
	const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}-[1-9][0-9]*(?:\\.[1-9][0-9]*)*`, "g");
	return [...new Set([...text.matchAll(pattern)].map((match) => match[0]))];
}

const RECORD_IN_TEXT = /(?<![A-Za-z0-9_-])([a-z][a-z0-9]*-[1-9][0-9]*)(?![A-Za-z0-9_])/g;

/**
 * The links one body may hold (ADR 0034): a selected record's page, a known record left out, `http`, `https` and
 * `mailto` as written (the renderer keeps them), and an image copied into `assets/` when `readImage`'s rules allow it.
 * `base` is the folder relative addresses resolve against: the document's, or the project root for an issue body.
 */
async function pageLinks(
	reads: SiteReads,
	context: LinkContext,
	assets: Map<string, Asset>,
	page: string,
	text: string,
	document: string | null,
): Promise<SitePageLinks> {
	const toPage = (target: string, title: string, status: string | null): SiteTarget => ({
		kind: "page",
		href: relativeHref(page, target),
		title,
		status,
	});
	const docTarget = (path: string): SiteTarget | null => {
		const doc = context.docs.get(path);
		if (doc === undefined) return null;
		return doc.page === null
			? { kind: "left_out", what: "document", target: doc.id ?? path }
			: toPage(doc.page, doc.title, doc.status);
	};

	// Maps, so a link written `constructor` or `__proto__` is a name like any other (the page gets own keys).
	const issues = new Map<string, SiteTarget>();
	for (const id of issueIdsIn(text, context.key)) {
		const issue = context.issues.get(id);
		if (issue === undefined) continue;
		issues.set(
			id,
			issue.page === null
				? { kind: "left_out", what: "issue", target: id }
				: toPage(issue.page, issue.title ?? id, issue.status),
		);
	}
	const records = new Map<string, SiteTarget>();
	for (const match of text.matchAll(RECORD_IN_TEXT)) {
		const id = match[1] as string;
		const path = context.records.get(id);
		if (path === undefined || records.has(id)) continue;
		const found = docTarget(path);
		if (found !== null) records.set(id, found);
	}

	const base = document === null ? "" : document.slice(0, Math.max(document.lastIndexOf("/"), 0));
	const addresses = new Map<string, SiteTarget>();
	const images = new Map<string, SiteImage>();
	for (const link of readLinks(text, { images: true })) {
		const address = link.url.replace(/#.*$/s, "");
		if (link.kind === "image") {
			if (images.has(link.url)) continue;
			const image = await copyImage(reads, assets, link.url, document);
			if (image === "excluded") context.excludedImages.add(`${page}\n${link.url}`);
			else if (image !== null) {
				images.set(link.url, {
					src: relativeHref(page, image.path),
					width: image.file.width,
					height: image.file.height,
				});
			}
			continue;
		}
		if (address === "" || addresses.has(address)) continue;
		const resolved = resolveAddress(address, base);
		if (!resolved.ok) continue;
		const found = docTarget(resolved.path);
		if (found !== null) addresses.set(address, found);
	}
	const wiki = new Map<string, SiteTarget>();
	for (const link of readWikiLinks(text)) {
		if (link.target === "" || wiki.has(link.target)) continue;
		const resolved = resolveWikiTarget(link.target, context.wiki);
		if (resolved.kind !== "document") continue;
		const found = docTarget(resolved.path);
		if (found !== null) wiki.set(link.target, found);
	}
	return {
		key: context.key,
		issues: Object.fromEntries(issues),
		records: Object.fromEntries(records),
		addresses: Object.fromEntries(addresses),
		wiki: Object.fromEntries(wiki),
		images: Object.fromEntries(images),
	};
}

/** A body as its page shows it, with its links: Markdown to draw, or its text when it can't be drawn. */
async function pageBody(
	reads: SiteReads,
	context: LinkContext,
	assets: Map<string, Asset>,
	page: string,
	file: string,
	body: string,
	document: string | null,
): Promise<{ readonly body: string; readonly links: SitePageLinks }> {
	if (!context.failed.has(page) && !isTooDeep(body)) {
		return { body, links: await pageLinks(reads, context, assets, page, body, document) };
	}
	context.undrawn.add(file);
	// Judged as a drawn page's are, but no image is copied: none is shown.
	const links = await pageLinks(reads, context, new Map(), page, body, document);
	const left = new Map<string, NonNullable<SitePageLinks["undrawn"]>[number]>();
	const add = (kind: SiteLeftOutKind, target: string): void => {
		left.set(`${kind}\n${target}`, { kind, target });
	};
	for (const map of [links.issues, links.records, links.addresses, links.wiki]) {
		for (const target of Object.values(map)) {
			if (target.kind === "left_out") add(target.what, target.target);
		}
	}
	for (const { kind, url } of readLinks(body, { images: true })) {
		if (kind === "image" && url.trim() !== "") add("image", url);
	}
	return { body: undrawnText(body), links: { ...links, images: {}, undrawn: [...left.values()] } };
}

/**
 * Copies a local image the rules allow into `assets/`, once; null for any other (shown as its alt text), or `excluded`
 * for one the exclusions leave out, its mount's among them.
 */
async function copyImage(
	reads: SiteReads,
	assets: Map<string, Asset>,
	src: string,
	document: string | null,
): Promise<Asset | "excluded" | null> {
	const address = src.trim();
	if (address === "" || /^[a-z][a-z0-9+.-]*:/i.test(address) || address.startsWith("//"))
		return null;
	const read = await reads.readImage(src, document);
	if (!read.ok) return read.error.details?.reason === "excluded" ? "excluded" : null;
	const path = `assets/${read.value.path}`;
	const known = assets.get(path);
	if (known !== undefined) return known;
	const asset: Asset = { path, file: read.value, src, document };
	assets.set(path, asset);
	return asset;
}

async function issuePage(
	reads: SiteReads,
	context: LinkContext,
	assets: Map<string, Asset>,
	issue: ReadIssue,
	states: readonly WorkflowState[],
	withComments: boolean,
): Promise<SiteIssuePage> {
	const { show, page, id } = issue;
	const detail = show.issue;
	const link = (other: {
		readonly id: string | null;
		readonly title: string | null;
	}): SiteIssueLink | null => {
		if (other.id === null) return null;
		const known = context.issues.get(other.id);
		// One outside the selection shows its ID alone, as a reference in a body does (ADR 0034).
		if (known?.page == null) return { id: other.id, title: null, href: null };
		return {
			id: other.id,
			title: other.title ?? known.title ?? null,
			href: relativeHref(page, known.page),
		};
	};
	const named = (
		value: { readonly id: string | null; readonly title: string | null } | null | undefined,
	) =>
		value == null || value.id === null ? null : [value.id, value.title].filter(Boolean).join(" ");
	const comments: SiteComment[] = [];
	if (withComments) {
		for (const comment of issue.comments) {
			const body = comment.body ?? "";
			comments.push({
				author: comment.actor ?? comment.agent,
				created_at: comment.created_at,
				...(await pageBody(reads, context, assets, page, comment.file, body, null)),
			});
		}
	}
	const shown = await pageBody(reads, context, assets, page, detail.file, detail.body ?? "", null);
	return {
		kind: "issue",
		path: page,
		id,
		title: detail.title ?? id,
		status: statusLabel(detail.status, states),
		type: detail.type ?? null,
		priority: detail.priority,
		labels: detail.labels,
		assignee: detail.assignee,
		milestone: named(show.milestone),
		epic: named(show.epic),
		parent: show.parent == null ? null : link(show.parent),
		children: (show.children ?? []).flatMap((child) => link(child) ?? []),
		blocked_by: show.blockers.flatMap((blocker) =>
			blocker.project_uid === undefined ? (link(blocker) ?? []) : [],
		),
		criteria: detail.criteria,
		body: detail.body === null ? null : shown.body,
		body_line: detail.body_line,
		comments: withComments ? comments : null,
		links: shown.links,
	};
}

async function documentPage(
	reads: SiteReads,
	context: LinkContext,
	assets: Map<string, Asset>,
	doc: ReadDoc,
): Promise<SiteDocumentPage> {
	const { document } = doc.show;
	const date = document.frontmatter?.date;
	const { path: file, body } = document;
	return {
		kind: "document",
		path: doc.page,
		id: document.id,
		title: document.title,
		status: document.status,
		date: typeof date === "string" ? date : null,
		source: file,
		...(await pageBody(reads, context, assets, doc.page, file, body, file)),
	};
}

function indexPage(
	project: ProjectDetail,
	title: string,
	selection: SiteSelection,
	issues: readonly ReadIssue[],
	docs: readonly ReadDoc[],
	states: readonly WorkflowState[],
	search: readonly SiteSearchEntry[],
): SiteIndexPage {
	const lines: string[] = [];
	const { refs, query, view, all } = selection.issues;
	if (all) lines.push("Issues: every issue");
	if (refs.length > 0) lines.push(`Issues: ${refs.join(", ")}`);
	if (query !== null) {
		const parts = Object.entries(query as Record<string, readonly string[]>).map(
			([name, values]) => `${name} ${values.join(", ")}`,
		);
		lines.push(`Issues matching ${parts.join("; ")}`);
	}
	if (view !== null) lines.push(`Issues of the view ${view}`);
	if (selection.docs.length > 0) lines.push(`Documents: ${selection.docs.join(", ")}`);
	if (selection.decisions) lines.push("Decisions");
	if (selection.comments) lines.push("With comments");
	const issueList: SiteListed[] = issues.map((issue) => ({
		id: issue.id,
		title: issue.show.issue.title ?? issue.id,
		status: statusLabel(issue.show.issue.status, states),
		href: relativeHref("index.html", issue.page),
	}));
	const docList: SiteListed[] = docs.map((doc) => ({
		id: doc.show.document.id,
		title: doc.show.document.title,
		status: doc.show.document.status,
		href: relativeHref("index.html", doc.page),
	}));
	return {
		kind: "index",
		path: "index.html",
		title,
		project: { key: project.key, name: project.name },
		selection: lines,
		issues: issueList,
		documents: docList,
		search,
	};
}

/** Each page's search entry: its ID, title and up to `SITE_SEARCH_TEXT_MAX` bytes of plain text. */
function searchEntries(pages: readonly SitePage[]): SiteSearchEntry[] {
	return pages.flatMap((page) => {
		if (page.kind === "index") return [];
		const { id, kind, title, links } = page;
		const body = page.body ?? "";
		return {
			id,
			kind,
			title,
			page: relativeHref("index.html", page.path),
			text: capped(links.undrawn === undefined ? searchText(body) : body),
		};
	});
}

/** At most `SITE_SEARCH_TEXT_MAX` bytes of UTF-8, cut at a character. */
function capped(text: string): string {
	const bytes = encoder.encode(text);
	if (bytes.length <= SITE_SEARCH_TEXT_MAX) return text;
	return decoder.decode(bytes.slice(0, SITE_SEARCH_TEXT_MAX)).replace(/\uFFFD+$/, "");
}

/** Every selected record and image read again; answers what changed since the first read. */
async function changedSince(
	reads: SiteReads,
	issues: readonly ReadIssue[],
	docs: readonly ReadDoc[],
	assets: ReadonlyMap<string, Asset>,
	comments: boolean,
): Promise<string[]> {
	const changed: string[] = [];
	for (const issue of issues) {
		const { file, revision } = issue.show.issue;
		if ((await reads.issueRevision(file)) !== revision) changed.push(file);
		if (comments) {
			const now = await reads.listComments(issue.id);
			const listed = (list: readonly CommentView[]): string =>
				list.map((comment) => `${comment.file}\n${comment.revision}`).join("\n");
			if (!now.ok || listed(now.value) !== listed(issue.comments)) {
				changed.push(
					...new Set([...issue.comments, ...(now.ok ? now.value : [])].map((c) => c.file)),
				);
			}
		}
	}
	for (const doc of docs) {
		const again = await reads.showDoc(doc.show.document.path);
		if (!again.ok || again.value.document.revision !== doc.show.document.revision) {
			changed.push(doc.show.document.path);
		}
	}
	for (const asset of assets.values()) {
		const again = await reads.readImage(asset.src, asset.document);
		if (!again.ok || digestOf(again.value.bytes) !== digestOf(asset.file.bytes)) {
			changed.push(asset.file.path);
		}
	}
	return [...new Set(changed)].sort(compare);
}

/** A path from one page of the site to another file of it: relative, naming the file, each segment escaped. */
export function relativeHref(from: string, to: string): string {
	const up = from.split("/").length - 1;
	const fromParts = from.split("/").slice(0, -1);
	const toParts = to.split("/");
	let common = 0;
	while (
		common < fromParts.length &&
		common < toParts.length - 1 &&
		fromParts[common] === toParts[common]
	) {
		common++;
	}
	const climb = "../".repeat(up - common);
	return `${climb}${toParts.slice(common).map(encodeURIComponent).join("/")}`;
}

/** Issue IDs in order: by key, then each number as a number (`ATL-2` before `ATL-10`, `SHIP-3.2` after `SHIP-3`). */
export function compareIds(a: string, b: string): number {
	const parts = (id: string) => id.split(/[-.]/);
	const left = parts(a);
	const right = parts(b);
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const x = left[i];
		const y = right[i];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const nx = Number(x);
		const ny = Number(y);
		const order = Number.isInteger(nx) && Number.isInteger(ny) ? nx - ny : compare(x, y);
		if (order !== 0) return order;
	}
	return 0;
}

function rootName(path: string): string {
	const segments = path.split(/[\\/]+/).filter((segment) => segment !== "");
	return (segments.at(-1) ?? "project").normalize("NFC");
}

/** `export.changed`: a selected record changed while exporting, so no site was written. */
function changedError<T>(project: ProjectDetail, paths: readonly string[]): Outcome<T> {
	const shown = paths.slice(0, 5).join(", ");
	return failure(
		"export.changed",
		`${paths.length === 1 ? "A file" : `${paths.length} files`} of ${project.key ?? project.path} changed while exporting the site (${shown}${paths.length > 5 ? ", ..." : ""}), so no site was written.`,
		{
			hint: "Run shipfr export site again once nothing is writing to the project.",
			details: { paths },
		},
	);
}

/** `export.exists`: the target is there, and is never replaced. */
function existsError<T>(target: string): Outcome<T> {
	return failure("export.exists", `${target} already exists; export site never replaces it.`, {
		hint: "Remove it, or give --output another folder.",
		details: { path: target },
	});
}
