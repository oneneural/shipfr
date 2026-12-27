import {
	type CommentHit,
	type IndexFileState,
	type IndexStatus,
	SEARCH_KINDS,
	SEARCH_QUERY_MAX,
	type SearchHit,
	type SearchInput,
	type SearchKind,
} from "@shipfr/contracts";
import { commentAnchor } from "./comments.ts";
import { docHref } from "./docs.ts";
import { walkText } from "./issue-walk.ts";
import { fileName } from "./issues.ts";
import { isHiddenPath, projectRef } from "./state.ts";

export type { SearchHit };

/** The search view's input's id, so `/` can focus it from anywhere (`focusSearchInput`). */
export const SEARCH_INPUT_ID = "search-input";

/**
 * Focuses the search view's input and selects its text, if the view is open; false otherwise. Here rather than in the
 * view, so the sidebar's `/` doesn't put the search screen in the first load (SHIP-148).
 */
export function focusSearchInput(): boolean {
	const input = document.getElementById(SEARCH_INPUT_ID);
	if (!(input instanceof HTMLInputElement)) return false;
	input.focus();
	input.select();
	return true;
}

/** A hit the command palette offers: an issue or a document. It opens those; a comment opens from search (ADR 0021). */
export type PaletteHit = Exclude<SearchHit, CommentHit>;

/** Leaves comment hits out, for the palette. */
export function paletteHits(hits: readonly SearchHit[]): PaletteHit[] {
	return hits.filter((hit): hit is PaletteHit => hit.kind !== "comment");
}

/**
 * The search view's URL: `/search?q=<query>&project=<ref>` (SHIP-13.5's URL contract), and its filters (SHIP-311.2):
 * `kind` and `label` comma-separated, `type`, `status`, `assignee` and `claimed_by` one value each.
 */
export interface SearchParams {
	/** What is typed; empty for none. */
	readonly q: string;
	/** The project searched, by key or UID; left out for every project. */
	readonly project?: string | undefined;
	readonly kind?: string | undefined;
	readonly type?: string | undefined;
	readonly status?: string | undefined;
	readonly label?: string | undefined;
	readonly assignee?: string | undefined;
	readonly claimed_by?: string | undefined;
}

/** The filters the URL can hold, in the order they show. */
const FILTER_PARAMS = ["kind", "status", "type", "label", "assignee", "claimed_by"] as const;
export type FilterParam = (typeof FILTER_PARAMS)[number];
/** The filters that hold several values, comma-separated; the others hold one. */
const LISTS: ReadonlySet<FilterParam> = new Set(["kind", "label"]);

/** The URL's `q`, `project` and filters, whatever the address bar holds: anything else is dropped. */
export function searchParams(raw: Record<string, unknown>): SearchParams {
	// The router keeps search values as the plain strings in the URL (`plainSearch`), never JSON.
	const q = typeof raw.q === "string" ? raw.q : "";
	const kept: Record<string, string> = {};
	for (const key of ["project", ...FILTER_PARAMS] as const) {
		const value = raw[key];
		if (typeof value === "string" && value !== "") kept[key] = value;
	}
	return { q, ...kept };
}

const listOf = (value: string | undefined): string[] =>
	(value ?? "")
		.split(",")
		.map((part) => part.trim())
		.filter((part) => part !== "");

/** The URL's filters as the service takes them; a kind it doesn't know is dropped. */
export function filtersOf(
	params: SearchParams,
): Pick<SearchInput, "kind" | "type" | "status" | "label" | "assignee" | "claimed_by"> {
	const kinds = listOf(params.kind).filter((kind): kind is SearchKind =>
		(SEARCH_KINDS as readonly string[]).includes(kind),
	);
	const labels = listOf(params.label);
	const one = (value: string | undefined): string | undefined =>
		value === undefined || value.trim() === "" ? undefined : value.trim();
	const type = one(params.type);
	const status = one(params.status);
	const assignee = one(params.assignee);
	const claimed = one(params.claimed_by);
	return {
		...(kinds.length === 0 ? {} : { kind: kinds }),
		...(type === undefined ? {} : { type }),
		...(status === undefined ? {} : { status }),
		...(labels.length === 0 ? {} : { label: labels }),
		...(assignee === undefined ? {} : { assignee }),
		...(claimed === undefined ? {} : { claimed_by: claimed }),
	};
}

/** Whether the URL holds a filter. */
export function hasFilters(params: SearchParams): boolean {
	return Object.keys(filtersOf(params)).length > 0;
}

/**
 * The URL's values with one filter changed: a list filter toggles the value in or out, a single one sets it or, when
 * it is already that value, clears it; null clears the filter.
 */
export function withFilter(
	params: SearchParams,
	key: FilterParam,
	value: string | null,
): SearchParams {
	let next: string | undefined;
	if (value === null) next = undefined;
	else if (LISTS.has(key)) {
		const values = listOf(params[key]);
		const on = values.some((each) => each.toLowerCase() === value.toLowerCase());
		const changed = on
			? values.filter((each) => each.toLowerCase() !== value.toLowerCase())
			: [...values, value];
		next = changed.length === 0 ? undefined : changed.join(",");
	} else {
		next = params[key]?.toLowerCase() === value.toLowerCase() ? undefined : value;
	}
	const { [key]: _gone, ...rest } = params;
	return next === undefined ? rest : { ...rest, [key]: next };
}

/**
 * The URL's search values as plain strings, both ways: `?q=42` is the text "42", never a number, and nothing is
 * JSON-quoted (`?q=ATL-42`, not `?q=%22ATL-42%22`) or has its commas escaped. The router's options `parseSearch` and `stringifySearch`.
 */
export const plainSearch = {
	parseSearch: (text: string): Record<string, unknown> =>
		Object.fromEntries(new URLSearchParams(text.startsWith("?") ? text.slice(1) : text)),
	stringifySearch: (values: Record<string, unknown>): string => {
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(values)) {
			if (typeof value === "string" && value !== "") params.set(key, value);
		}
		// Commas stay as they are, so a list reads as typed (`?type=bug,feature`, SHIP-289.5); both parse the same.
		const text = params.toString().replaceAll("%2C", ",");
		return text === "" ? "" : `?${text}`;
	},
};

/** The query as the service gets it: trimmed; null when there is nothing to search. */
export function queryOf(q: string): string | null {
	const trimmed = q.trim();
	return trimmed === "" ? null : trimmed.slice(0, SEARCH_QUERY_MAX);
}

type HitGroupKind = "exact" | "issue" | "document" | "comment";

export interface HitGroup {
	readonly kind: HitGroupKind;
	readonly label: string;
	readonly hits: readonly SearchHit[];
}

/**
 * The results as the view shows them: the hits the query names exactly (an ID, a UID or a path) first, as "Go to",
 * then issues, then documents, then comments (ADR 0021), each in the service's order. Empty groups are left out.
 */
export function groupHits(hits: readonly SearchHit[]): HitGroup[] {
	const exact = hits.filter((hit) => hit.match !== "text");
	const text = hits.filter((hit) => hit.match === "text");
	const groups: HitGroup[] = [
		{ kind: "exact", label: "Go to", hits: exact },
		{ kind: "issue", label: "Issues", hits: text.filter((hit) => hit.kind === "issue") },
		{ kind: "document", label: "Documents", hits: text.filter((hit) => hit.kind === "document") },
		{ kind: "comment", label: "Comments", hits: text.filter((hit) => hit.kind === "comment") },
	];
	return groups.filter((group) => group.hits.length > 0);
}

/** A hit's key, unique within one search's results. */
export function hitKey(hit: SearchHit): string {
	if (hit.kind === "issue") return `${hit.project.uid}:issue:${hit.file}`;
	if (hit.kind === "comment") return `${hit.project.uid}:comment:${hit.file}`;
	return `${hit.project.uid}:doc:${hit.path}`;
}

/**
 * Where a hit opens. An issue: its page (`/projects/<ref>/issues/<id, uid or file:name>`). A document: its page,
 * `/projects/<ref>/docs/<stored path>` with each segment URL-encoded (the URL contract SHIP-13.5 serves). A comment:
 * its issue's page at the comment (`#comment-<id>`), or the project's issues when its issue isn't there now.
 */
export function hitHref(hit: SearchHit): string {
	const project = `/projects/${encodeURIComponent(projectRef(hit.project))}`;
	if (hit.kind === "issue") {
		const ref = hit.id ?? hit.uid ?? `file:${fileName(hit.file)}`;
		return `${project}/issues/${encodeURIComponent(ref)}`;
	}
	if (hit.kind === "comment") {
		const ref = hit.issue.id ?? hit.issue.uid;
		return ref === null
			? `${project}/issues`
			: `${project}/issues/${encodeURIComponent(ref)}#${commentAnchor(hit.id)}`;
	}
	return docHref(projectRef(hit.project), hit.path);
}

/** The issues found, in the order shown, as their pages walk them (`issue-walk.ts`). */
export function walkOfHits(hits: readonly SearchHit[]): string | undefined {
	return walkText(
		hits.flatMap((hit) =>
			hit.kind === "issue"
				? [{ project: projectRef(hit.project), issue: hit.id ?? hit.uid ?? "" }]
				: [],
		),
	);
}

/** A piece of a snippet, marked when it is a matched word. */
export interface SnippetPart {
	readonly text: string;
	readonly marked: boolean;
}

/**
 * A snippet cut at its highlights (`[start, end)` in UTF-16 code units). Ranges are clamped to the text, sorted, and
 * merged where they touch or overlap, so a bad range can never drop or repeat text.
 */
export function snippetParts(
	snippet: string,
	highlights: readonly (readonly [number, number])[],
): SnippetPart[] {
	const ranges = highlights
		.map(([start, end]): [number, number] => [
			Math.max(0, Math.min(start, snippet.length)),
			Math.max(0, Math.min(end, snippet.length)),
		])
		.filter(([start, end]) => end > start)
		.sort((a, b) => a[0] - b[0]);
	const merged: [number, number][] = [];
	for (const range of ranges) {
		const last = merged.at(-1);
		if (last !== undefined && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
		else merged.push(range);
	}
	const parts: SnippetPart[] = [];
	let at = 0;
	for (const [start, end] of merged) {
		if (start > at) parts.push({ text: snippet.slice(at, start), marked: false });
		parts.push({ text: snippet.slice(start, end), marked: true });
		at = end;
	}
	if (at < snippet.length) parts.push({ text: snippet.slice(at), marked: false });
	return parts;
}

/** How the status bar draws the index: calm, worth a look (amber), or broken (destructive). */
type IndexTone = "ok" | "warn" | "error";

export interface IndexLabel {
	readonly label: string;
	/** What it means and what happens next, for the tooltip. */
	readonly detail: string;
	readonly tone: IndexTone;
}

/** Index files that searches leave alone and work around with an index in memory (ADR 0011). */
const BYPASSED: ReadonlySet<IndexFileState> = new Set([
	"newer",
	"foreign",
	"not_a_file",
	"unreadable",
]);

/**
 * The index's state in the status bar (wireframe 04, SHIP-69): built, behind, being built or updated while a search
 * runs, kept in memory, or unavailable. `searching` is whether a search is running now: a search is what builds and
 * updates the index.
 */
export function indexLabel(status: IndexStatus, searching: boolean): IndexLabel {
	if (!status.fts5) {
		return {
			label: "Search unavailable",
			detail: "This Node's SQLite has no full-text search (FTS5), so ShipFR can't search here.",
			tone: "error",
		};
	}
	if (BYPASSED.has(status.file.state)) {
		return {
			label: "Index in memory",
			detail: `${isHiddenPath(status.file.path) ? "The search index" : status.file.path} is ${FILE_STATE[status.file.state]}, so it is left alone and each search builds an index in memory. Search still works.`,
			tone: "warn",
		};
	}
	// Built once some project is in it; a project not searched yet counts its files as behind.
	const unbuilt =
		status.file.state !== "ok" || status.projects.every((project) => project.state === "empty");
	const behind = status.projects.reduce((sum, project) => sum + project.out_of_date, 0);
	if (searching && unbuilt) {
		return { label: "Building index…", detail: "A search is building the index.", tone: "ok" };
	}
	if (searching && behind > 0) {
		return {
			label: "Updating index…",
			detail: "A search is reading the changed files.",
			tone: "ok",
		};
	}
	if (unbuilt) {
		return { label: "Index not built", detail: "The first search builds it.", tone: "ok" };
	}
	if (behind > 0) {
		return {
			label: behind === 1 ? "Index 1 file behind" : `Index ${behind} files behind`,
			detail: "Files changed since the last search. The next search reads them before it answers.",
			tone: "ok",
		};
	}
	return {
		label: "Index up to date",
		detail: "Every issue and document is indexed as it is now.",
		tone: "ok",
	};
}

const FILE_STATE: Readonly<Record<IndexFileState, string>> = {
	ok: "ShipFR's index",
	missing: "missing",
	older: "from an earlier ShipFR",
	newer: "from a later ShipFR",
	damaged: "damaged",
	foreign: "another program's database",
	not_a_file: "not a plain file",
	unreadable: "unreadable",
};
