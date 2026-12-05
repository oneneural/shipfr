import type { IndexStatus, ProjectRef } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	filtersOf,
	groupHits,
	hasFilters,
	hitHref,
	hitKey,
	indexLabel,
	paletteHits,
	plainSearch,
	queryOf,
	type SearchHit,
	searchParams,
	snippetParts,
	withFilter,
} from "../src/search.ts";

const ATLAS: ProjectRef = {
	uid: "p-1",
	key: "ATL",
	name: "Atlas",
	path: "/dev/atlas",
	state: "ok",
};
const UNKEYED: ProjectRef = { ...ATLAS, uid: "019b-p2", key: null };

function issue(id: string | null, more: Partial<SearchHit> = {}): SearchHit {
	return {
		kind: "issue",
		project: ATLAS,
		match: "text",
		title: `Issue ${id}`,
		snippet: "",
		highlights: [],
		heading: null,
		archived: false,
		id,
		uid: id === null ? null : `uid-${id}`,
		status: "todo",
		status_label: "To Do",
		status_category: "unstarted",
		file: `.shipfr/issues/${id ?? "loose"}.md`,
		...more,
	} as SearchHit;
}

function doc(path: string, more: Partial<SearchHit> = {}): SearchHit {
	return {
		kind: "document",
		project: ATLAS,
		match: "text",
		title: path,
		snippet: "",
		highlights: [],
		heading: null,
		archived: false,
		path,
		mount: "docs",
		...more,
	} as SearchHit;
}

describe("searchParams and plainSearch", () => {
	it("keeps q and project as plain strings and drops anything else", () => {
		expect(searchParams({})).toStrictEqual({ q: "" });
		expect(searchParams({ q: "ATL-42", project: "ATL", other: "x" })).toStrictEqual({
			q: "ATL-42",
			project: "ATL",
		});
		expect(searchParams({ q: 42, project: "" })).toStrictEqual({ q: "" });
	});

	it("reads and writes the URL without JSON: digits, quotes and true stay text", () => {
		expect(plainSearch.parseSearch("?q=42&project=ATL")).toStrictEqual({ q: "42", project: "ATL" });
		expect(plainSearch.parseSearch("q=%22sign+in%22")).toStrictEqual({ q: '"sign in"' });
		expect(plainSearch.parseSearch("q=true")).toStrictEqual({ q: "true" });
		expect(plainSearch.stringifySearch({ q: "ATL-42", project: "ATL" })).toBe(
			"?q=ATL-42&project=ATL",
		);
		expect(plainSearch.stringifySearch({ q: "docs/café.md" })).toBe("?q=docs%2Fcaf%C3%A9.md");
		expect(plainSearch.stringifySearch({ q: "", project: undefined })).toBe("");
		// Commas read as typed, and parse back the same (SHIP-289.5's lists).
		expect(plainSearch.stringifySearch({ type: "bug,feature" })).toBe("?type=bug,feature");
		expect(plainSearch.parseSearch("?type=bug%2Cfeature")).toStrictEqual({ type: "bug,feature" });
		const round = plainSearch.parseSearch(plainSearch.stringifySearch({ q: 'a&b=c "d" #e' }));
		expect(round).toStrictEqual({ q: 'a&b=c "d" #e' });
	});

	it("searches nothing for blank text and trims what it sends", () => {
		expect(queryOf("")).toBeNull();
		expect(queryOf("   ")).toBeNull();
		expect(queryOf("  sign in ")).toBe("sign in");
		expect(queryOf("x".repeat(600))).toHaveLength(500);
	});
});

describe("groupHits", () => {
	it("puts the exact ID and path hits first, then issues, then documents, each in the service's order", () => {
		const hits = [
			doc("docs/sessions.md", { match: "path" }),
			issue("ATL-42", { match: "id" }),
			doc("docs/a.md"),
			issue("ATL-9"),
			issue("ATL-31"),
			doc("docs/b.md"),
		];
		const groups = groupHits(hits);
		expect(groups.map((g) => [g.label, g.hits.map(hitKey)])).toStrictEqual([
			["Go to", ["p-1:doc:docs/sessions.md", "p-1:issue:.shipfr/issues/ATL-42.md"]],
			["Issues", ["p-1:issue:.shipfr/issues/ATL-9.md", "p-1:issue:.shipfr/issues/ATL-31.md"]],
			["Documents", ["p-1:doc:docs/a.md", "p-1:doc:docs/b.md"]],
		]);
	});

	it("leaves out empty groups", () => {
		expect(groupHits([doc("docs/a.md")]).map((g) => g.kind)).toStrictEqual(["document"]);
		expect(groupHits([])).toStrictEqual([]);
	});
});

describe("hitHref", () => {
	it("opens an issue by its ID, else its UID, else its file name", () => {
		expect(hitHref(issue("ATL-42"))).toBe("/projects/ATL/issues/ATL-42");
		expect(hitHref(issue(null, { uid: "019b-u1" } as Partial<SearchHit>))).toBe(
			"/projects/ATL/issues/019b-u1",
		);
		expect(
			hitHref(issue(null, { uid: null, file: ".shipfr/issues/odd name.md" } as Partial<SearchHit>)),
		).toBe("/projects/ATL/issues/file%3Aodd%20name.md");
	});

	it("names a project without a key by its UID", () => {
		expect(hitHref(issue("X-1", { project: UNKEYED }))).toBe("/projects/019b-p2/issues/X-1");
	});

	it("opens a document at its stored path, each segment URL-encoded (SHIP-13.5's contract)", () => {
		expect(hitHref(doc("docs/guides/recovery.md"))).toBe(
			"/projects/ATL/docs/docs/guides/recovery.md",
		);
		expect(hitHref(doc("docs/my notes/#1 why?.md"))).toBe(
			"/projects/ATL/docs/docs/my%20notes/%231%20why%3F.md",
		);
		expect(hitHref(doc("docs/café.md"))).toBe("/projects/ATL/docs/docs/caf%C3%A9.md");
	});
});

describe("snippetParts", () => {
	it("marks the highlighted ranges and keeps every character once", () => {
		expect(snippetParts("Add email sign-in", [[10, 17]])).toStrictEqual([
			{ text: "Add email ", marked: false },
			{ text: "sign-in", marked: true },
		]);
		expect(snippetParts("abc", [])).toStrictEqual([{ text: "abc", marked: false }]);
		expect(snippetParts("", [[0, 3]])).toStrictEqual([]);
	});

	it("sorts, merges and clamps ranges that overlap, touch or run past the text", () => {
		const parts = snippetParts("one two three", [
			[8, 13],
			[0, 3],
			[2, 5],
			[5, 7],
			[11, 40],
			[-4, -1],
			[9, 9],
		]);
		expect(parts).toStrictEqual([
			{ text: "one two", marked: true },
			{ text: " ", marked: false },
			{ text: "three", marked: true },
		]);
		expect(parts.map((p) => p.text).join("")).toBe("one two three");
	});

	it("counts in UTF-16 code units, as the service does", () => {
		const text = "🚀 crème brûlée";
		expect(snippetParts(text, [[3, 8]])).toStrictEqual([
			{ text: "🚀 ", marked: false },
			{ text: "crème", marked: true },
			{ text: " brûlée", marked: false },
		]);
	});
});

describe("indexLabel", () => {
	const status = (
		more: Partial<IndexStatus> = {},
		projects: Partial<IndexStatus["projects"][number]>[] = [{}],
	) =>
		({
			file: { path: "/data/index.sqlite", state: "ok", schema_version: 1, size: 4096 },
			fts5: true,
			projects: projects.map((p) => ({
				project: ATLAS,
				state: "fresh",
				issues: 3,
				documents: 2,
				out_of_date: 0,
				indexed_at: "2026-12-03T10:00:00Z",
				...p,
			})),
			...more,
		}) as IndexStatus;

	it("says up to date when every project is fresh, and how far behind otherwise", () => {
		expect(indexLabel(status(), false).label).toBe("Index up to date");
		expect(indexLabel(status({}, [{ state: "stale", out_of_date: 1 }]), false).label).toBe(
			"Index 1 file behind",
		);
		expect(
			indexLabel(
				status({}, [
					{ state: "stale", out_of_date: 2 },
					{ out_of_date: 1, state: "stale" },
				]),
				false,
			).label,
		).toBe("Index 3 files behind");
	});

	it("says not built before the first search, and building or updating while a search runs", () => {
		const missing = status(
			{ file: { path: "/d/index.sqlite", state: "missing", schema_version: null, size: null } },
			[{ state: "empty", indexed_at: null }],
		);
		expect(indexLabel(missing, false).label).toBe("Index not built");
		expect(indexLabel(missing, true).label).toBe("Building index…");
		expect(indexLabel(status({}, [{ state: "empty" }]), true).label).toBe("Building index…");
		// One project searched, another not yet: its files are behind, not the whole index unbuilt.
		const partly = status({}, [{}, { state: "empty", out_of_date: 2, indexed_at: null }]);
		expect(indexLabel(partly, false).label).toBe("Index 2 files behind");
		expect(indexLabel(partly, true).label).toBe("Updating index…");
		expect(indexLabel(status({}, [{ state: "stale", out_of_date: 4 }]), true).label).toBe(
			"Updating index…",
		);
		expect(indexLabel(status(), true).label).toBe("Index up to date");
	});

	it("calls an older or damaged file not built, since the next search replaces it", () => {
		for (const state of ["older", "damaged"] as const) {
			const label = indexLabel(
				status({ file: { path: "/d/index.sqlite", state, schema_version: 0, size: 10 } }),
				false,
			);
			expect(label).toMatchObject({ label: "Index not built", tone: "ok" });
		}
	});

	it("warns when searches work from memory because the file is left alone", () => {
		for (const state of ["newer", "foreign", "not_a_file", "unreadable"] as const) {
			const label = indexLabel(
				status({ file: { path: "/d/index.sqlite", state, schema_version: null, size: null } }),
				false,
			);
			expect(label.label).toBe("Index in memory");
			expect(label.tone).toBe("warn");
			expect(label.detail).toContain("/d/index.sqlite");
		}
	});

	it("says search is unavailable without FTS5", () => {
		expect(indexLabel(status({ fts5: false }), false)).toMatchObject({
			label: "Search unavailable",
			tone: "error",
		});
	});
});

describe("comment hits (ADR 0021, SHIP-300.5)", () => {
	const comment = {
		kind: "comment",
		project: ATLAS,
		match: "text",
		title: "Sign in",
		snippet: "a comment",
		highlights: [],
		heading: null,
		archived: false,
		id: "ATL-1-c1",
		uid: null,
		issue: { uid: "uid-ATL-1", id: "ATL-1" },
		actor: "dana",
		created_at: "2026-12-05T03:00:00Z",
		file: ".shipfr/comments/ATL-1-c1.md",
	} as const;

	it("groups them after documents, and opens each at its comment on its issue's page", () => {
		const groups = groupHits([comment, issue("ATL-1"), doc("docs/a.md")]);
		expect(groups.map((g) => [g.kind, g.label, g.hits.map(hitKey)])).toStrictEqual([
			["issue", "Issues", ["p-1:issue:.shipfr/issues/ATL-1.md"]],
			["document", "Documents", ["p-1:doc:docs/a.md"]],
			["comment", "Comments", ["p-1:comment:.shipfr/comments/ATL-1-c1.md"]],
		]);
		expect(hitHref(comment)).toBe("/projects/ATL/issues/ATL-1#comment-ATL-1-c1");
		expect(hitHref({ ...comment, issue: { uid: "uid-ATL-1", id: null } })).toBe(
			"/projects/ATL/issues/uid-ATL-1#comment-ATL-1-c1",
		);
		// An issue that isn't there now: the project's issues.
		expect(hitHref({ ...comment, issue: { uid: null, id: null } })).toBe("/projects/ATL/issues");
	});

	it("are left out of the palette, which opens issues and documents", () => {
		const hits = paletteHits([issue("ATL-1"), comment, doc("docs/a.md")]);
		expect(hits.map((hit) => hit.kind)).toEqual(["issue", "document"]);
	});
});

describe("search filters in the URL (SHIP-311.2)", () => {
	it("reads each filter from the URL, lists comma-separated, and drops what isn't one", () => {
		expect(
			searchParams({
				q: "backup",
				kind: "issue,document",
				type: "bug",
				status: "done",
				label: "ops,web",
				assignee: "ada",
				claimed_by: "ship-cl9",
				other: "x",
			}),
		).toStrictEqual({
			q: "backup",
			kind: "issue,document",
			type: "bug",
			status: "done",
			label: "ops,web",
			assignee: "ada",
			claimed_by: "ship-cl9",
		});
		expect(searchParams({ q: "", kind: "", type: 3 })).toStrictEqual({ q: "" });
	});

	it("turns the URL's filters into the service's, unknown kinds dropped", () => {
		expect(filtersOf({ q: "" })).toStrictEqual({});
		expect(hasFilters({ q: "x" })).toBe(false);
		const params = {
			q: "",
			kind: "issue,page,document",
			status: "done",
			label: "ops, web",
			claimed_by: "ship-cl9",
		};
		expect(filtersOf(params)).toStrictEqual({
			kind: ["issue", "document"],
			status: "done",
			label: ["ops", "web"],
			claimed_by: "ship-cl9",
		});
		expect(hasFilters(params)).toBe(true);
	});

	it("sets, toggles and clears one filter, keeping the rest", () => {
		const params = { q: "backup", project: "ATL", label: "ops" };
		expect(withFilter(params, "status", "done")).toStrictEqual({ ...params, status: "done" });
		expect(withFilter({ ...params, status: "done" }, "status", "done")).toStrictEqual(params);
		expect(withFilter(params, "label", "web")).toStrictEqual({ ...params, label: "ops,web" });
		expect(withFilter({ ...params, label: "ops,web" }, "label", "ops")).toStrictEqual({
			...params,
			label: "web",
		});
		expect(withFilter(params, "label", null)).toStrictEqual({ q: "backup", project: "ATL" });
		expect(withFilter(params, "kind", "issue")).toStrictEqual({ ...params, kind: "issue" });
	});
});
