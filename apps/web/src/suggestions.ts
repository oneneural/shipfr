import {
	type DocList,
	type DocumentSummary,
	type IssueList,
	type IssueListItem,
	RECORD_ID_PATTERN,
} from "@shipfr/contracts";
import {
	resolveWikiTarget,
	type WikiIndex,
	wikiIndex,
	wikiParts,
} from "@shipfr/markdown/wiki-links";
import type { Sought, Suggestion } from "./editor/lookups.ts";
import { statusCategory, statusLabel } from "./statuses.ts";

/**
 * What the Markdown editor offers while a person types an ID, `[[` or `@`: which of a project's issues, records and
 * documents match, in what order, and the reference each is written as. Over the lists the page reads anyway, without
 * a page, so the ranking and what is written are tested alone.
 */

/** The most rows the menu shows: a letter more finds the rest faster than scrolling does. */
export const SHOWN = 8;

/** One thing that can be named, as it is searched. */
interface Entry {
	readonly key: string;
	/** Its ID, when it has one no other has. */
	readonly id: string | null;
	/** As they are compared: the ID, the title, both with the file's name, and those with its folders. */
	readonly foldedId: string;
	readonly title: string;
	readonly names: string;
	readonly all: string;
	/** The numbers of its ID, for their own order. */
	readonly numbers: readonly number[];
	/** Done, canceled, archived or superseded: after the others that match as well. */
	readonly finished: boolean;
	readonly changed: string;
	readonly offer: (by: Sought["by"]) => Omit<Suggestion, "sure">;
}

// Matching -----------------------------------------------------------------------------------------------------------

/** Text as it is compared: without case and accents. */
function fold(text: string): string {
	// Most titles are plain, and the long way costs ten times as much.
	return /^[ -~]*$/.test(text)
		? text.toLowerCase()
		: text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const IN_WORD = /[\p{L}\p{N}]/u;
/** Scripts that write no space between words: a word there can start anywhere. */
const UNSPACED =
	/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Whether a word of the text starts with `word`. */
function hasWord(text: string, word: string): boolean {
	for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1))
		if (at === 0 || !IN_WORD.test(text[at - 1] ?? "") || UNSPACED.test(word)) return true;
	return false;
}

/** How well an entry matches, 0 the best; null when it doesn't. A longer query never matches more. */
function tierOf(entry: Entry, query: string, words: readonly string[]): number | null {
	const { foldedId, title, names, all } = entry;
	const number = foldedId.slice(foldedId.lastIndexOf("-") + 1);
	if (foldedId !== "" && (foldedId === query || number === query)) return 0;
	if (foldedId !== "" && (foldedId.startsWith(query) || number.startsWith(query))) return 1;
	if (title.startsWith(query)) return 2;
	if (hasWord(title, query)) return 3;
	if (words.every((word) => hasWord(title, word))) return 4;
	if (words.every((word) => hasWord(names, word))) return SURE;
	return words.every((word) => all.includes(word)) ? SURE + 1 : null;
}
/** The last tier in which each word starts a word of the name. After it: in the middle of one, or in a folder's. */
const SURE = 5;
/** The document that is open: a link to itself is rarely meant. */
const SELF = SURE + 2;

function byNumber(a: Entry, b: Entry): number {
	if (a.numbers.length !== b.numbers.length) return a.numbers.length - b.numbers.length;
	for (const [at, number] of a.numbers.entries()) {
		const other = b.numbers[at] ?? 0;
		if (number !== other) return number - other;
	}
	return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

const byUse = (a: Entry, b: Entry): number =>
	a.finished !== b.finished
		? Number(a.finished) - Number(b.finished)
		: a.changed !== b.changed
			? a.changed > b.changed
				? -1
				: 1
			: byNumber(a, b);

interface Ranked {
	readonly best: readonly { readonly entry: Entry; readonly tier: number }[];
	readonly total: number;
}

/** The first `SHOWN` of the entries that have a tier, by tier and then by `order`, and how many have one. */
function first(
	entries: readonly Entry[],
	self: string | null,
	tier: (entry: Entry) => number | null,
	order: (a: Entry, b: Entry) => number,
): Ranked {
	const best: { readonly entry: Entry; readonly tier: number }[] = [];
	let total = 0;
	for (const entry of entries) {
		const found = tier(entry);
		if (found === null) continue;
		const own = entry.key === self ? SELF : found;
		total += 1;
		let at = best.length;
		while (at > 0) {
			const other = best[at - 1];
			if (other === undefined || (other.tier - own || order(other.entry, entry)) <= 0) break;
			at -= 1;
		}
		if (at >= SHOWN) continue;
		best.splice(at, 0, { entry, tier: own });
		if (best.length > SHOWN) best.pop();
	}
	return { best, total };
}

// Entries ------------------------------------------------------------------------------------------------------------

const numbersOf = (id: string | null): number[] =>
	id === null
		? []
		: id
				.slice(id.lastIndexOf("-") + 1)
				.split(".")
				.map(Number);

function issueEntry(issue: IssueListItem, id: string, list: IssueList): Entry {
	const title = issue.title ?? "Untitled";
	const category = issue.status === null ? null : statusCategory(issue.status, list.states);
	const suggestion = {
		key: id,
		kind: "issue" as const,
		id,
		title,
		detail: issue.status === null ? null : statusLabel(issue.status, list.states),
		text: id,
	};
	const folded = fold(title);
	const foldedId = id.toLowerCase();
	const names = `${foldedId} ${folded}`;
	return {
		key: id,
		id,
		foldedId,
		title: folded,
		names,
		all: names,
		numbers: numbersOf(id),
		finished: category === "done" || category === "canceled",
		changed: issue.updated_at ?? "",
		offer: () => suggestion,
	};
}

/**
 * The target a wiki link to a document has: its record ID, which stays when the file is renamed, else the shortest of
 * its name, its name with the extension and its path. Each is read back as a reader would read it, so what is written
 * leads to this document and no other. Null when none does, as for a path with a `]`, `|` or `#` in it.
 */
export function wikiTargetOf(
	{ path, id }: Pick<DocumentSummary, "path" | "id">,
	index: WikiIndex,
): string | null {
	const own = path.normalize("NFC");
	const file = own.slice(own.lastIndexOf("/") + 1);
	const names = [file.replace(/\.(md|markdown)$/i, ""), file, own];
	return (
		[...(id === null ? [] : [id]), ...names].find((target) => {
			// What the syntax takes between its brackets, up to its longest.
			if (!/^[^[\]\r\n]{1,1000}$/.test(target)) return false;
			const parts = wikiParts(target);
			if (parts === null || parts.target !== target || parts.section !== null) return false;
			if (parts.label !== null) return false;
			const found = resolveWikiTarget(target, index);
			return found.kind === "document" && found.path === own;
		}) ?? null
	);
}

function documentEntry(document: DocumentSummary, index: WikiIndex): Entry {
	const { path, title } = document;
	const unique =
		document.id !== null &&
		RECORD_ID_PATTERN.test(document.id) &&
		index.ids.get(document.id)?.length === 1;
	const id = unique ? document.id : null;
	const superseded = document.superseded_by !== null || document.status === "superseded";
	const ended = document.archived_at !== null ? "Archived" : superseded ? "Superseded" : null;
	const folded = fold(title);
	const foldedId = id ?? "";
	const file = fold(path.slice(path.lastIndexOf("/") + 1));
	return {
		key: path,
		id,
		foldedId,
		title: folded,
		names: `${foldedId} ${folded} ${file}`,
		all: `${foldedId} ${folded} ${fold(path)}`,
		numbers: numbersOf(id),
		finished: ended !== null,
		changed: document.modified_at,
		offer(by) {
			const target = by === "wiki" || id === null ? wikiTargetOf(document, index) : null;
			const text = by !== "wiki" && id !== null ? id : target === null ? null : `[[${target}]]`;
			return {
				key: path,
				kind: id === null ? "document" : "record",
				id,
				title,
				detail: ended ?? (id === null ? path : document.status),
				text,
				...(text === null ? { why: "a wiki link can't hold its path" } : {}),
			};
		},
	};
}

// The lists are read again as a project changes, and each read is prepared once, when a menu first asks.
const issueEntries = new WeakMap<IssueList, readonly Entry[]>();
const documentEntries = new WeakMap<
	DocList,
	{ readonly entries: readonly Entry[]; readonly series: ReadonlySet<string> }
>();

function issuesIn(list: IssueList): readonly Entry[] {
	const known = issueEntries.get(list);
	if (known !== undefined) return known;
	const made = new Map<string, Entry>();
	for (const issue of list.issues)
		if (issue.id !== null && !made.has(issue.id))
			made.set(issue.id, issueEntry(issue, issue.id, list));
	const entries = [...made.values()];
	issueEntries.set(list, entries);
	return entries;
}

function documentsIn(list: DocList) {
	const known = documentEntries.get(list);
	if (known !== undefined) return known;
	const index = wikiIndex(list.documents);
	const entries = list.documents.map((document) => documentEntry(document, index));
	const series = new Set(
		entries.flatMap(({ id }) => (id === null ? [] : [id.slice(0, id.lastIndexOf("-"))])),
	);
	const made = { entries, series };
	documentEntries.set(list, made);
	return made;
}

// Asking -------------------------------------------------------------------------------------------------------------

/** What is known of a project: its key, and its lists as far as they are read. */
export interface Known {
	readonly key: string | null;
	readonly issues: IssueList | undefined;
	readonly docs: DocList | undefined;
	/** The path of the document that is open; null for another text, such as an issue's. */
	readonly self: string | null;
}

export type ListName = "issues" | "docs";

const TYPED_ID = /^([a-z][a-z0-9]*)-([1-9][0-9.]*)$/i;

/** Whose ID is being typed: an issue's, a record's, one of neither, or not known until the documents are. */
function ownerOf(text: string, { key, docs }: Known): "issues" | "docs" | "unknown" | null {
	const prefix = TYPED_ID.exec(text)?.[1];
	if (prefix === undefined) return null;
	const series = docs === undefined ? null : documentsIn(docs).series;
	// As it is typed first: a project with the key DOC may have records named `doc-4`.
	if (prefix === key) return "issues";
	if (series?.has(prefix) === true) return "docs";
	if (prefix.toUpperCase() === key) return "issues";
	if (series === null) return "unknown";
	return series.has(prefix.toLowerCase()) ? "docs" : null;
}

/** The lists that hold what is looked for. */
export function listsFor(sought: Sought, known: Known): readonly ListName[] {
	if (sought.by === "any") return ["issues", "docs"];
	if (sought.by === "wiki") return ["docs"];
	const owner = ownerOf(sought.text, known);
	return owner === null ? [] : [owner === "issues" ? "issues" : "docs"];
}

export interface Matches {
	readonly options: readonly Suggestion[];
	readonly total: number;
}

/** What matches in the lists that are read; null for an ID that is none of this project's. */
export function matchesFor({ by, text }: Sought, known: Known): Matches | null {
	const issues = (): readonly Entry[] => (known.issues === undefined ? [] : issuesIn(known.issues));
	const docs = (): readonly Entry[] =>
		known.docs === undefined ? [] : documentsIn(known.docs).entries;
	const offered = ({ best, total }: Ranked): Matches => ({
		options: best.map(({ entry, tier }) => ({ ...entry.offer(by), sure: tier <= SURE })),
		total,
	});
	if (by === "id") {
		const owner = ownerOf(text, known);
		if (owner === null) return null;
		const id = text.toLowerCase();
		return offered(
			first(
				owner === "issues" ? issues() : docs(),
				known.self,
				({ foldedId }) => (foldedId === id ? 0 : foldedId.startsWith(id) ? 1 : null),
				byNumber,
			),
		);
	}
	const entries = by === "wiki" ? docs() : [...issues(), ...docs()];
	const query = fold(text).replace(/\s+/g, " ").trim();
	if (query === "") return offered(first(entries, known.self, () => 0, byUse));
	const words = query.split(" ");
	return offered(first(entries, known.self, (entry) => tierOf(entry, query, words), byUse));
}
