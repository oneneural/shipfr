import type { DocList, IssueList } from "@shipfr/contracts";
import {
	resolveWikiTarget,
	type WikiLinkNode,
	wikiIndex,
	wikiLinkFromMarkdown,
	wikiLinkSyntax,
} from "@shipfr/markdown/wiki-links";
import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "vitest";
import { random } from "../../../test/markdown-samples.ts";
import type { Sought } from "../src/editor/lookups.ts";
import {
	type Known,
	listsFor,
	type Matches,
	matchesFor,
	SHOWN,
	wikiTargetOf,
} from "../src/suggestions.ts";

/** What the editor's menu offers, in what order, and what is written (SHIP-431). */

const STATES = [
	{ slug: "todo", label: "To Do", category: "unstarted" },
	{ slug: "done", label: "Done", category: "done" },
];
type Row = readonly [id: string | null, title: string | null, status?: string, updated?: string];
const issuesOf = (rows: readonly Row[]): IssueList =>
	({
		project: { key: "SHIP" },
		states: STATES,
		issues: rows.map(([id, title, status = "todo", updated_at = "2026-01-01"]) => ({
			id,
			title,
			status,
			updated_at,
		})),
	}) as unknown as IssueList;

interface Doc {
	readonly path: string;
	readonly title?: string;
	readonly id?: string | null;
	readonly status?: string;
	readonly archived_at?: string;
	readonly modified_at?: string;
}
const docsOf = (documents: readonly Doc[]): DocList =>
	({
		project: { key: "SHIP" },
		documents: documents.map((each) => ({
			title: each.path,
			id: null,
			status: null,
			archived_at: null,
			superseded_by: null,
			modified_at: "2026-01-01",
			...each,
		})),
	}) as unknown as DocList;

const ISSUES = issuesOf([
	["SHIP-4", "Edit a table in place"],
	["SHIP-4.2", "Table rows"],
	["SHIP-4.10", "Table columns"],
	["SHIP-40", "Old tables", "done", "2026-05-01"],
	["SHIP-41", "Paste an image", "todo", "2026-03-01"],
	["SHIP-412", "Überblick über alles"],
	["SHIP-7", "目次を設計する"],
	["SHIP-8", null],
	[null, "A table with no ID"],
]);
const DOCS = docsOf([
	{ path: "decisions/d4.md", id: "decision-4", title: "Tables stay text", status: "accepted" },
	{ path: "decisions/d40.md", id: "decision-40", title: "Weekly releases", status: "superseded" },
	{ path: "docs/guide.md", title: "The guide" },
	{ path: "docs/old/tables.md", title: "Notes", archived_at: "2026-01-02" },
	{ path: "docs/a|b.md", title: "Piped" },
	{ path: "docs/x.md", id: "doc-9", title: "Twice" },
	{ path: "docs/y.md", id: "doc-9", title: "Twice too" },
]);
const ALL: Known = { key: "SHIP", issues: ISSUES, docs: DOCS, self: null };
const find = (by: Sought["by"], text: string, known = ALL): Matches | null =>
	matchesFor({ by, text }, known);
const written = (by: Sought["by"], text: string, known = ALL): (string | null)[] | null =>
	find(by, text, known)?.options.map((option) => option.text) ?? null;

describe("what is offered for an ID", () => {
	it("offers the issues whose number starts with it, in number order, whatever the case", () => {
		const wanted = ["SHIP-4", "SHIP-40", "SHIP-41", "SHIP-412", "SHIP-4.2", "SHIP-4.10"];
		expect(written("id", "SHIP-4")).toEqual(wanted);
		expect(written("id", "ship-4")).toEqual(wanted);
		expect(written("id", "SHIP-4.")).toEqual(["SHIP-4.2", "SHIP-4.10"]);
		expect(written("id", "SHIP-99")).toEqual([]);
	});

	it("offers records of the series the documents have, and none that two share", () => {
		expect(written("id", "decision-4")).toEqual(["decision-4", "decision-40"]);
		expect(written("id", "Decision-40")).toEqual(["decision-40"]);
		expect(written("id", "doc-9")).toBeNull();
	});

	it("is nothing for another project's key or an ordinary word", () => {
		for (const text of ["OTH-4", "utf-8", "covid-1", "constructor-1", "SHIP", "SHIP-0"])
			expect(find("id", text), text).toBeNull();
	});

	it("waits for the documents before it says a word is no series", () => {
		const early = { ...ALL, docs: undefined };
		expect(written("id", "decision-4", early)).toEqual([]);
		expect(listsFor({ by: "id", text: "decision-4" }, early)).toEqual(["docs"]);
		expect(listsFor({ by: "id", text: "ship-4" }, early)).toEqual(["issues"]);
		expect(listsFor({ by: "id", text: "utf-8" }, ALL)).toEqual([]);
	});

	it("reads a key and a series that differ only by case as they are typed", () => {
		const known: Known = {
			key: "DOC",
			issues: issuesOf([["DOC-4", "Issue"]]),
			docs: docsOf([{ path: "a.md", id: "doc-4" }]),
			self: null,
		};
		expect(written("id", "DOC-4", known)).toEqual(["DOC-4"]);
		expect(written("id", "doc-4", known)).toEqual(["doc-4"]);
	});
});

describe("what is offered for words", () => {
	it("puts the ID first, then titles by how well they match, with finished ones after", () => {
		expect(written("any", "ship-41")).toEqual(["SHIP-41", "SHIP-412"]);
		expect(written("any", "41")).toEqual(["SHIP-41", "SHIP-412"]);
		expect(written("any", "table")).toEqual([
			"decision-4",
			"SHIP-4.2",
			"SHIP-4.10",
			"SHIP-4",
			"SHIP-40",
			"[[tables]]",
		]);
		expect(written("any", "table edit")).toEqual(["SHIP-4"]);
	});

	it("matches the start of a word, without case and accents, and anywhere where no spaces are written", () => {
		expect(written("any", "UBER")).toEqual(["SHIP-412"]);
		expect(written("any", "設計")).toEqual(["SHIP-7"]);
	});

	it("is sure only when each word starts one of the title, the ID or the file's name", () => {
		const sure = (text: string): boolean[] => [
			...new Set(find("any", text)?.options.map((each) => each.sure)),
		];
		for (const text of ["table edit", "ship-4", "guide", "the gui", "d40", "設計"])
			expect(sure(text), text).toContain(true);
		// In the middle of a word, or only a folder's name: offered, and Enter stays a new line.
		for (const text of ["able", "docs", "olumns", "docs/gui", "edit lace"])
			expect(sure(text), text).toEqual([false]);
		for (const text of ["param", "ada", "media", "types", "everyone", "channel"])
			expect(sure(text), text).not.toContain(true);
	});

	it("offers the document that is open last, and never marks it", () => {
		const known = { ...ALL, self: "decisions/d4.md" };
		const { options = [] } = find("any", "tables", known) ?? {};
		expect(options.at(-1)).toMatchObject({ text: "decision-4", sure: false });
		expect(written("id", "decision-4", known)).toEqual(["decision-40", "decision-4"]);
	});

	it("says in words what is finished", () => {
		const details = (text: string) => find("any", text)?.options.map(({ detail }) => detail);
		expect(details("old tables")).toEqual(["Done", "Archived"]);
		expect(details("weekly")).toEqual(["Superseded"]);
	});

	it("offers only documents for a wiki link, by title, ID and path", () => {
		expect(written("wiki", "table")).toEqual(["[[decision-4]]", "[[tables]]"]);
		expect(written("wiki", "decision-4")).toEqual(["[[decision-4]]", "[[decision-40]]"]);
		expect(written("wiki", "docs/gu")).toEqual(["[[guide]]"]);
	});

	it("says why a document can't be named, and names one of two that share an ID by its file", () => {
		expect(find("any", "piped")?.options).toMatchObject([
			{ text: null, why: "a wiki link can't hold its path" },
		]);
		expect(written("any", "twice")).toEqual(["[[x]]", "[[y]]"]);
	});

	it("starts with what changed last, before any word", () => {
		expect(written("any", "")?.[0]).toBe("SHIP-41");
		expect(find("any", "")?.options).toHaveLength(SHOWN);
	});

	it("shows the best of thousands, and counts them all", () => {
		const rnd = random(431);
		const rows = Array.from(
			{ length: 5000 },
			(_, at): Row => [
				`SHIP-${at + 1}`,
				`Task ${rnd.int(50)}`,
				rnd.int(2) === 0 ? "done" : "todo",
				`2026-01-${10 + rnd.int(19)}`,
			],
		);
		const list = issuesOf(rows);
		const found = matchesFor(
			{ by: "any", text: "task" },
			{ ...ALL, issues: list, docs: undefined },
		);
		const sorted = list.issues.toSorted(
			(a, b) =>
				Number(a.status === "done") - Number(b.status === "done") ||
				(b.updated_at ?? "").localeCompare(a.updated_at ?? "") ||
				Number(a.id?.slice(5)) - Number(b.id?.slice(5)),
		);
		expect(found?.total).toBe(5000);
		expect(found?.options.map(({ id }) => id)).toEqual(sorted.slice(0, SHOWN).map(({ id }) => id));
	});

	it("never matches more with more letters", () => {
		const queries = [
			"table edit",
			"ship-4.10",
			"decision-40",
			"docs/guide",
			"4 table",
			"tables stay",
		];
		for (const by of ["any", "wiki"] as const)
			for (const query of queries) {
				let before = Number.POSITIVE_INFINITY;
				for (let end = 1; end <= query.length; end++) {
					const total = find(by, query.slice(0, end))?.total ?? 0;
					expect(total, `${by} ${query.slice(0, end)}`).toBeLessThanOrEqual(before);
					before = total;
				}
			}
	});
});

// What is written, read back --------------------------------------------------------------------------------------------

const NAMES = [
	"guide",
	"Guide",
	"GUIDE.md",
	"café",
	"cafe\u0301",
	"decision-4",
	"doc-1",
	"a b",
	" lead",
	"trail ",
	"a]b",
	"a[b",
	"[[a",
	"a|b",
	"a#b",
	"#",
	"a\\",
	"a`b`",
	"*a*",
	"<b>",
	"a&amp;b",
	"日本",
	"x".repeat(1001),
];
const FOLDERS = ["", "docs/", "docs/old/", "Docs/", "a#b/", "a]/", " x/"];

/** Where the wiki links of a text lead, as a reader of the file finds out. */
function leadsTo(text: string, documents: DocList["documents"]): (string | null)[] {
	const tree = fromMarkdown(text, {
		extensions: [wikiLinkSyntax],
		mdastExtensions: [wikiLinkFromMarkdown],
	});
	const found: (string | null)[] = [];
	const visit = (node: { type: string; children?: unknown[] }): void => {
		if (node.type === "wikiLink") {
			const link = node as unknown as WikiLinkNode;
			const to = resolveWikiTarget(link.target, wikiIndex(documents));
			found.push(
				to.kind === "document" && link.section === null && link.label === null ? to.path : null,
			);
		}
		for (const child of node.children ?? []) visit(child as typeof node);
	};
	visit(tree);
	return found;
}

/** The first document of a seeded project that its written link doesn't lead to; null when each does. */
function wrongLink(target: typeof wikiTargetOf, seed: number): string | null {
	const rnd = random(seed);
	const { pick } = rnd;
	for (let round = 0; round < 400; round++) {
		const paths = new Set(
			Array.from({ length: 1 + rnd.int(8) }, () =>
				`${pick(FOLDERS)}${pick(NAMES)}${pick([".md", ".md", ".markdown", ".MD"])}`.normalize(
					"NFC",
				),
			),
		);
		const { documents } = docsOf(
			[...paths].map((path) => ({
				path,
				id: rnd.int(3) === 0 ? pick(["decision-4", "doc-1", "doc-2"]) : null,
			})),
		);
		const index = wikiIndex(documents);
		for (const document of documents) {
			const made = target(document, index);
			if (made === null) {
				// Only a path no link can hold, or one that reads as another's ID.
				if (/^[^[\]|#\s][^[\]|#]{0,990}$/.test(document.path)) return `none for ${document.path}`;
				continue;
			}
			const found = leadsTo(`See [[${made}]].\n`, documents);
			if (found.length !== 1 || found[0] !== document.path)
				return `${document.path} as [[${made}]] leads to ${found.join()} (seed ${seed})`;
		}
	}
	return null;
}

describe("the wiki link that is written", () => {
	it("leads to the document that was chosen, in every seeded project", () => {
		for (const seed of [1, 2, 3, 4]) expect(wrongLink(wikiTargetOf, seed)).toBeNull();
	});

	it("is the ID, else the shortest that isn't another's", () => {
		const index = wikiIndex([
			{ path: "docs/guide.md", id: null },
			{ path: "old/guide.md", id: null },
			{ path: "docs/plan.md", id: null },
			{ path: "decisions/long-name.md", id: "decision-4" },
		]);
		const of = (path: string, id: string | null = null): string | null =>
			wikiTargetOf({ path, id }, index);
		expect(of("docs/plan.md")).toBe("plan");
		expect(of("docs/guide.md")).toBe("docs/guide.md");
		expect(of("decisions/long-name.md", "decision-4")).toBe("decision-4");
	});

	it("is caught when it is only the name, or only the path", () => {
		const name = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
		expect(wrongLink(({ path }) => name(path).replace(/\.\w+$/, ""), 1)).not.toBeNull();
		expect(wrongLink(({ path }) => path, 1)).not.toBeNull();
	});
});
