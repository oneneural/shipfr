import {
	DECISION_STATUSES,
	type DocLink,
	type DocList,
	type DocumentRefusal,
	type DocumentSummary,
	type LinkProblemReason,
	SUGGESTED_DOCUMENT_STATUSES,
	SUGGESTED_DOCUMENT_TYPES,
} from "@shipfr/contracts";
import { ApiError } from "./state.ts";

/**
 * A document's page in the app: `/projects/<ref>/docs/<stored path>`, each segment URL-encoded (the URL contract
 * shared with search, SHIP-13.6), and with a section, its heading's slug as the hash (`#set-up`, SHIP-305.2).
 */
export function docHref(projectRef: string, path: string, section: string | null = null): string {
	const page = `/projects/${encodeURIComponent(projectRef)}/docs/${path.split("/").map(encodeURIComponent).join("/")}`;
	return section === null || section === "" ? page : `${page}#${encodeURIComponent(section)}`;
}

/**
 * Whether a navigation is one the document page scrolls for itself (SHIP-305.2): to a document at a section (the URL
 * has a hash), or within one document (only the hash changed). The router then leaves the scroll alone rather than
 * restoring a position it kept, which would undo the page's.
 */
export function docPageScrolls(
	fromPathname: string | undefined,
	to: { readonly pathname: string; readonly hash: string },
): boolean {
	if (!/^\/projects\/[^/]+\/docs\/./.test(to.pathname)) return false;
	return to.hash !== "" || fromPathname === to.pathname;
}

/** A row of the mounted-files tree: a folder with what it holds, or a document. */
export type DocNode =
	| {
			readonly kind: "folder";
			readonly name: string;
			/** The folder's path from the project root. */
			readonly path: string;
			readonly children: readonly DocNode[];
	  }
	| {
			readonly kind: "document";
			readonly name: string;
			readonly path: string;
			readonly title: string;
	  };

interface Folder {
	readonly folders: Map<string, Folder>;
	readonly documents: DocumentSummary[];
}

const byName = (a: { name: string }, b: { name: string }): number =>
	a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/**
 * The tree of a project's documents, from their stored paths: folders first, then documents, each by name, so it reads
 * like the folders on disk. Only folders that hold a document appear.
 */
export function docTree(documents: readonly DocumentSummary[]): DocNode[] {
	const root: Folder = { folders: new Map(), documents: [] };
	for (const document of documents) {
		const parts = document.path.split("/");
		let folder = root;
		for (const part of parts.slice(0, -1)) {
			let next = folder.folders.get(part);
			if (next === undefined) {
				next = { folders: new Map(), documents: [] };
				folder.folders.set(part, next);
			}
			folder = next;
		}
		folder.documents.push(document);
	}
	const nodes = (folder: Folder, prefix: string): DocNode[] => [
		...[...folder.folders.entries()]
			.map(([name, inner]): DocNode => {
				const path = prefix === "" ? name : `${prefix}/${name}`;
				return { kind: "folder", name, path, children: nodes(inner, path) };
			})
			.sort(byName),
		...folder.documents
			.map(
				(document): DocNode => ({
					kind: "document",
					name: document.path.slice(document.path.lastIndexOf("/") + 1),
					path: document.path,
					title: document.title,
				}),
			)
			.sort(byName),
	];
	return nodes(root, "");
}

/** The tree's rows as shown, top to bottom, by path: a closed folder's children are left out. */
export function treeRows(nodes: readonly DocNode[], closed: ReadonlySet<string>): string[] {
	return nodes.flatMap((node) =>
		node.kind === "folder" && !closed.has(node.path)
			? [node.path, ...treeRows(node.children, closed)]
			: [node.path],
	);
}

/** The folders that hold `path`, outermost first: `docs/a/b.md` is in `docs` and `docs/a`. */
export function foldersOf(path: string): string[] {
	const parts = path.split("/").slice(0, -1);
	return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Where a link in a document leads: one of the project's documents, and the section it names, if any. */
export interface DocLinkTarget {
	readonly path: string;
	/** The link's fragment, percent-decoded (`install` for `guide.md#install`); null when it names none. */
	readonly section: string | null;
}

/** A fragment as written, percent-decoded; null when it is empty or isn't valid percent-encoding. */
function sectionOf(fragment: string | undefined): string | null {
	if (fragment === undefined || fragment === "") return null;
	try {
		return decodeURIComponent(fragment);
	} catch {
		return null;
	}
}

/**
 * Where a link in the document at `from` leads, when it leads to one of the project's documents: a relative address
 * (`b.md`, `./b.md`, `../guides/b.md`, percent-encoded or not, any `?` part dropped) resolved against the document's
 * folder, with the section its `#` part names; `#section` alone is a section of `from` itself. Null for anything
 * else: an address with a scheme, `/` or `//` first, a backslash, a climb past the project root, or a path that is not
 * a listed document. The page then never asks for a path that isn't one.
 */
export function resolveDocLink(
	from: string,
	href: string | undefined,
	listed: ReadonlySet<string>,
): DocLinkTarget | null {
	if (href === undefined) return null;
	const trimmed = href.trim();
	const hashAt = trimmed.indexOf("#");
	const section = hashAt < 0 ? null : sectionOf(trimmed.slice(hashAt + 1));
	const address = (hashAt < 0 ? trimmed : trimmed.slice(0, hashAt)).replace(/\?.*$/s, "");
	if (address === "") return section === null ? null : { path: from, section };
	if (/^[a-z][a-z0-9+.-]*:/i.test(address) || address.startsWith("/")) return null;
	if (address.includes("\\")) return null;
	const parts = from.split("/").slice(0, -1);
	for (const raw of address.split("/")) {
		let segment: string;
		try {
			segment = decodeURIComponent(raw);
		} catch {
			return null;
		}
		if (segment.includes("/") || segment.includes("\\")) return null;
		if (segment === "" || segment === ".") continue;
		if (segment === "..") {
			if (parts.length === 0) return null;
			parts.pop();
			continue;
		}
		parts.push(segment);
	}
	const path = parts.join("/").normalize("NFC");
	return listed.has(path) ? { path, section } : null;
}

/** A heading of a rendered document, as the table of contents reads it. */
export interface DocHeading {
	/** The heading element's ID (`md-<slug>`). */
	readonly id: string;
	/** 1 to 6. */
	readonly level: number;
	readonly text: string;
}

/** An entry of a document's table of contents, with the headings under it. */
export interface TocEntry extends DocHeading {
	readonly children: readonly TocEntry[];
}

/** Fewer headings than this, and a document shows no table of contents: it is short enough to read through. */
const TOC_MIN = 3;

/**
 * A document's table of contents from its headings in order (SHIP-305.2): a lone `#` heading at the top is the
 * document's title and is left out; each heading nests under the nearest one before it of a higher level. Empty when
 * fewer than `TOC_MIN` headings are left.
 */
export function tableOfContents(headings: readonly DocHeading[]): TocEntry[] {
	const titled =
		headings[0]?.level === 1 && headings.filter((heading) => heading.level === 1).length === 1;
	const listed = titled ? headings.slice(1) : headings;
	if (listed.length < TOC_MIN) return [];
	interface Building extends DocHeading {
		children: Building[];
	}
	const root: Building[] = [];
	const open: Building[] = [];
	for (const heading of listed) {
		const entry: Building = { ...heading, children: [] };
		while (open.length > 0 && (open.at(-1) as Building).level >= heading.level) open.pop();
		(open.at(-1)?.children ?? root).push(entry);
		open.push(entry);
	}
	return root;
}

/** How many entries a table of contents holds, every level counted. */
export function tocSize(entries: readonly TocEntry[]): number {
	return entries.reduce((sum, entry) => sum + 1 + tocSize(entry.children), 0);
}

/** The first `count` entries of a table of contents in reading order, nested as they were. */
export function tocFirst(entries: readonly TocEntry[], count: number): TocEntry[] {
	let left = count;
	const take = (from: readonly TocEntry[]): TocEntry[] => {
		const kept: TocEntry[] = [];
		for (const entry of from) {
			if (left <= 0) break;
			left -= 1;
			kept.push({ ...entry, children: take(entry.children) });
		}
		return kept;
	};
	return take(entries);
}

/**
 * The heading IDs a URL's section may name, in order: its own heading (`md-<section>`), the same in lower case, and an
 * `md-` ID as written (a heading anchor's own address).
 */
export function sectionIds(section: string): string[] {
	const ids = [`md-${section}`, `md-${section.toLowerCase()}`];
	if (section.startsWith("md-")) ids.push(section);
	return [...new Set(ids)];
}

/** The slug a heading ID carries: `set-up` for `md-set-up`. */
export function sectionOfId(id: string): string {
	return id.startsWith("md-") ? id.slice(3) : id;
}

/** How a frontmatter value shows in the properties rail. */
export type FrontmatterValue =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "list"; readonly items: readonly string[] }
	| { readonly kind: "empty" };

const scalar = (value: unknown): string | null =>
	typeof value === "string"
		? value
		: typeof value === "number" || typeof value === "boolean"
			? String(value)
			: null;

/**
 * A document's frontmatter as properties, in file order: text for a scalar, chips for a list of scalars, "None" for an
 * empty value, and anything nested as compact JSON text. Nothing in it is ever rendered as Markdown or HTML.
 */
export function frontmatterEntries(
	frontmatter: Readonly<Record<string, unknown>> | null,
): { readonly key: string; readonly value: FrontmatterValue }[] {
	if (frontmatter === null) return [];
	return Object.entries(frontmatter).map(([key, value]) => {
		if (value === null || value === undefined || value === "") {
			return { key, value: { kind: "empty" } };
		}
		const text = scalar(value);
		if (text !== null) return { key, value: { kind: "text", text } };
		if (Array.isArray(value)) {
			if (value.length === 0) return { key, value: { kind: "empty" } };
			const items = value.map(scalar);
			if (items.every((item): item is string => item !== null)) {
				return { key, value: { kind: "list", items } };
			}
		}
		return { key, value: { kind: "text", text: JSON.stringify(value) } };
	});
}

/** The document a project's docs view opens first: the first mount's landing page, else its README or index. */
export function firstDocument(list: DocList): string | null {
	const listed = new Set(list.documents.map((document) => document.path));
	for (const mount of list.mounts) {
		if (mount.state !== "ok") continue;
		const inMount = (name: string): string => (mount.path === "." ? name : `${mount.path}/${name}`);
		const candidates = [
			...(mount.landing === null ? [] : [inMount(mount.landing)]),
			...["README.md", "readme.md", "index.md"].map(inMount),
		];
		const found = candidates.find((path) => listed.has(path));
		if (found !== undefined) return found;
		// A mount of one file is that document.
		if (listed.has(mount.path)) return mount.path;
	}
	return null;
}

/** Whether a failed read means there is no such document (deleted, moved, or never one). */
export function isMissingDocument(error: unknown): boolean {
	return error instanceof ApiError && error.error.code === "not_found.document";
}

/** What a refusal's reason means to a person, for a link or a path that isn't a document. */
export const REFUSAL_TEXT: Readonly<Record<DocumentRefusal, string>> = {
	path_form: "not a document path",
	outside_root: "outside the project",
	outside_mount: "outside the mounted folders",
	excluded: "excluded from its mount",
	not_markdown: "not Markdown text",
	missing: "no such file",
	too_large: "larger than the size limit",
	no_record: "no document has that record ID",
	duplicate: "more than one document has that record ID",
};

/**
 * The project's decision records (ADR 0017): its documents whose record ID is `decision-<n>`, by that number, then by
 * path (two documents may claim one ID; both are shown).
 */
export function decisionRecords<T extends Pick<DocumentSummary, "id" | "path">>(
	documents: readonly T[],
): T[] {
	const numberOf = (id: string | null): number =>
		Number(/^decision-([1-9][0-9]*)$/.exec(id ?? "")?.[1] ?? NaN);
	return documents
		.filter((document) => !Number.isNaN(numberOf(document.id)))
		.sort(
			(a, b) => numberOf(a.id) - numberOf(b.id) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
		);
}

/**
 * How a record's status is drawn (ADR 0017's decision statuses): accepted in the done colour, proposed in progress,
 * rejected in red, superseded and anything else (another series takes any line) muted.
 */
export function recordStatusTone(status: string): "done" | "progress" | "rejected" | "muted" {
	switch (status) {
		case "accepted":
			return "done";
		case "proposed":
			return "progress";
		case "rejected":
			return "rejected";
		default:
			return "muted";
	}
}

/** The frontmatter keys of a document's lifecycle (ADR 0027): the rail shows them in their own group, not twice. */
export const LIFECYCLE_KEYS: ReadonlySet<string> = new Set([
	"type",
	"status",
	"owner",
	"superseded_by",
	"reviewed_at",
	"reviewed_revision",
	"archived_at",
]);

/** A value a lifecycle picker offers: what is written, and a hint beside it (a document's title). */
interface LifecycleChoice {
	readonly value: string;
	readonly hint: string | null;
}

/** What the lifecycle pickers offer for a document, from the usual values and those the project's documents use. */
export interface LifecycleChoices {
	readonly types: readonly LifecycleChoice[];
	readonly statuses: readonly LifecycleChoice[];
	/** Whether a status must be one of `statuses`: a decision record takes only its four. */
	readonly statusFixed: boolean;
	readonly owners: readonly LifecycleChoice[];
	/** The documents that could replace it: each other document, by record ID when it has one, else by path. */
	readonly successors: readonly LifecycleChoice[];
}

const plain = (values: Iterable<string>): LifecycleChoice[] =>
	[...new Set(values)].map((value) => ({ value, hint: null }));

const sorted = (values: Iterable<string | null>): string[] =>
	[...values]
		.filter((value): value is string => value !== null)
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

export function lifecycleChoices(
	document: Pick<DocumentSummary, "path" | "id">,
	documents: readonly DocumentSummary[],
): LifecycleChoices {
	const decision = /^decision-[1-9][0-9]*$/.test(document.id ?? "");
	return {
		types: plain([...SUGGESTED_DOCUMENT_TYPES, ...sorted(documents.map((d) => d.type))]),
		statuses: plain(
			decision
				? DECISION_STATUSES
				: [
						...SUGGESTED_DOCUMENT_STATUSES,
						...sorted(documents.map((d) => (d.id === null ? d.status : null))),
					],
		),
		statusFixed: decision,
		owners: plain(sorted(documents.map((d) => d.owner))),
		successors: documents
			.filter((d) => d.path !== document.path)
			.map((d) => ({ value: d.id ?? d.path, hint: d.title })),
	};
}

/** The document a `superseded_by` names, among those listed: by record ID, else by path; null when none is. */
export function successorOf(
	supersededBy: string | null,
	documents: readonly DocumentSummary[],
): DocumentSummary | null {
	if (supersededBy === null) return null;
	return (
		documents.find((d) => d.id === supersededBy) ??
		documents.find((d) => d.path === supersededBy) ??
		null
	);
}

/** A review as the rail says it: not reviewed, the date, or the date and that the body changed since. */
export function reviewText(
	document: Pick<DocumentSummary, "reviewed_at" | "review_state">,
): string {
	if (document.review_state === null) return "Not reviewed";
	const when = document.reviewed_at === null ? "Reviewed" : `Reviewed ${document.reviewed_at}`;
	return document.review_state === "changed" ? `${when}, changed since` : when;
}

/** Why a link names no document, to a person (ADR 0027, SHIP-330.3). */
export const LINK_PROBLEM_TEXT: Readonly<Record<LinkProblemReason, string>> = {
	missing: "No such document",
	outside_mount: "Outside the mounted folders",
	excluded: "Excluded from its mount",
	not_markdown: "Not Markdown text",
	too_large: "Larger than the size limit",
	case_mismatch: "Differs only in case from",
	no_record: "No document has that record ID",
};

/** One file's broken and ambiguous links, as the Broken links list shows them. */
export interface LinkFile {
	readonly file: string;
	readonly source: DocLink["source"];
	/** The issue's ID, for an issue's file. */
	readonly issue: string | null;
	readonly links: readonly DocLink[];
}

/** The links grouped by their file, in the order given (the report's: by file, then line). */
export function linksByFile(links: readonly DocLink[]): LinkFile[] {
	const files = new Map<
		string,
		{ file: string; source: DocLink["source"]; issue: string | null; links: DocLink[] }
	>();
	for (const link of links) {
		let entry = files.get(link.file);
		if (entry === undefined) {
			entry = { file: link.file, source: link.source, issue: link.issue, links: [] };
			files.set(link.file, entry);
		}
		entry.links.push(link);
	}
	return [...files.values()];
}

/** A link as its file writes it: `[[target]]` for a wiki link, the path from the project root for a relative one. */
export function writtenLink(link: Pick<DocLink, "form" | "target">): string {
	return link.form === "wiki" ? `[[${link.target}]]` : link.target;
}
