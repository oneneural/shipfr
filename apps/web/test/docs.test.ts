import type { DocLink, DocList, DocumentSummary, MountView } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	type DocNode,
	docHref,
	docPageScrolls,
	docTree,
	firstDocument,
	foldersOf,
	frontmatterEntries,
	isMissingDocument,
	LIFECYCLE_KEYS,
	LINK_PROBLEM_TEXT,
	lifecycleChoices,
	linksByFile,
	resolveDocLink,
	reviewText,
	sectionIds,
	sectionOfId,
	successorOf,
	type TocEntry,
	tableOfContents,
	tocFirst,
	tocSize,
	treeRows,
	writtenLink,
} from "../src/docs.ts";
import { ApiError } from "../src/state.ts";

function doc(path: string, title = path): DocumentSummary {
	return {
		path,
		mount: "docs",
		title,
		title_from: "heading",
		revision: "sha256:00",
		size: 1,
		modified_at: "2026-12-03T00:00:00Z",
		id: null,
		status: null,
		type: null,
		owner: null,
		reviewed_at: null,
		review_state: null,
		superseded_by: null,
		archived_at: null,
	};
}

function mount(path: string, more: Partial<MountView> = {}): MountView {
	return {
		key: "docs",
		path,
		exclude: [],
		landing: null,
		state: "ok",
		document_count: 1,
		...more,
	};
}

function list(mounts: MountView[], paths: string[]): DocList {
	return {
		project: { uid: "p-1", key: "ATL", name: "Atlas", path: "/dev/atlas", state: "ok" },
		mounts,
		documents: paths.map((path) => doc(path)),
		total: paths.length,
		archived_left_out: 0,
		next_cursor: null,
		skipped: [],
	};
}

describe("docHref", () => {
	it("encodes each segment and keeps the slashes", () => {
		expect(docHref("ATL", "docs/guides/recovery.md")).toBe(
			"/projects/ATL/docs/docs/guides/recovery.md",
		);
		expect(docHref("ATL", "docs/a b/c#d?.md")).toBe("/projects/ATL/docs/docs/a%20b/c%23d%3F.md");
		expect(docHref("ATL", "docs/100%.md")).toBe("/projects/ATL/docs/docs/100%25.md");
		expect(docHref("ATL", "docs/café.md")).toBe("/projects/ATL/docs/docs/caf%C3%A9.md");
	});
});

describe("docTree", () => {
	it("nests documents under their folders, folders first, each by name", () => {
		const tree = docTree([
			doc("README.md", "Atlas"),
			doc("docs/import/recovery.md", "Import recovery"),
			doc("docs/import/format.md"),
			doc("docs/a.md"),
		]);
		expect(tree).toStrictEqual([
			{
				kind: "folder",
				name: "docs",
				path: "docs",
				children: [
					{
						kind: "folder",
						name: "import",
						path: "docs/import",
						children: [
							{
								kind: "document",
								name: "format.md",
								path: "docs/import/format.md",
								title: "docs/import/format.md",
							},
							{
								kind: "document",
								name: "recovery.md",
								path: "docs/import/recovery.md",
								title: "Import recovery",
							},
						],
					},
					{ kind: "document", name: "a.md", path: "docs/a.md", title: "docs/a.md" },
				],
			},
			{ kind: "document", name: "README.md", path: "README.md", title: "Atlas" },
		]);
	});

	it("is empty with no documents", () => {
		expect(docTree([])).toStrictEqual([]);
	});
});

describe("foldersOf", () => {
	it("lists the folders holding a path, outermost first", () => {
		expect(foldersOf("docs/a/b.md")).toStrictEqual(["docs", "docs/a"]);
		expect(foldersOf("README.md")).toStrictEqual([]);
	});
});

describe("resolveDocLink", () => {
	const listed = new Set([
		"docs/guide.md",
		"docs/guides/recovery notes.md",
		"docs/guides/b.md",
		"README.md",
		"docs/café.md",
	]);
	const from = "docs/guides/b.md";
	const path = (href: string | undefined): string | null =>
		resolveDocLink(from, href, listed)?.path ?? null;

	it("resolves sibling, ./ and ../ links against the document's folder", () => {
		expect(resolveDocLink(from, "recovery notes.md", listed)).toStrictEqual({
			path: "docs/guides/recovery notes.md",
			section: null,
		});
		expect(path("./recovery%20notes.md")).toBe("docs/guides/recovery notes.md");
		expect(path("../guide.md")).toBe("docs/guide.md");
		expect(path("../../README.md")).toBe("README.md");
		expect(resolveDocLink("README.md", "docs/guide.md", listed)?.path).toBe("docs/guide.md");
	});

	it("keeps the section a fragment names, decoded, and drops a query", () => {
		expect(resolveDocLink(from, "../guide.md#set-up", listed)).toStrictEqual({
			path: "docs/guide.md",
			section: "set-up",
		});
		expect(resolveDocLink(from, "../guide.md?plain=1#set-up", listed)).toStrictEqual({
			path: "docs/guide.md",
			section: "set-up",
		});
		expect(resolveDocLink(from, "../guide.md?plain=1", listed)).toStrictEqual({
			path: "docs/guide.md",
			section: null,
		});
		expect(resolveDocLink(from, "../guide.md#", listed)?.section).toBeNull();
		expect(resolveDocLink(from, "../guide.md#caf%C3%A9", listed)?.section).toBe("café");
		// A fragment that isn't valid percent-encoding names no section; the link still opens the document.
		expect(resolveDocLink(from, "../guide.md#%E0%A4%A", listed)).toStrictEqual({
			path: "docs/guide.md",
			section: null,
		});
	});

	it("reads #section alone, and a link to itself, as a section of the same document", () => {
		expect(resolveDocLink(from, "#set-up", listed)).toStrictEqual({
			path: from,
			section: "set-up",
		});
		expect(resolveDocLink(from, " #set-up ", listed)).toStrictEqual({
			path: from,
			section: "set-up",
		});
		expect(resolveDocLink(from, "b.md#set-up", listed)).toStrictEqual({
			path: from,
			section: "set-up",
		});
	});

	it("matches the stored spelling after NFC", () => {
		expect(path("../café.md")).toBe("docs/café.md");
	});

	it("leads nowhere for anything that isn't a listed document", () => {
		for (const href of [
			undefined,
			"",
			"#",
			"?q=1",
			"missing.md",
			"missing.md#set-up",
			"../notes.txt",
			"../../../etc/passwd",
			"../../../README.md",
			"/docs/guide.md",
			"/docs/guide.md#set-up",
			"//evil.example/docs/guide.md",
			"https://example.com/docs/guide.md",
			"https://example.com/#set-up",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"javascript:alert(1)#x",
			"..\\guide.md",
			"..%2Fguide.md",
			"%E0%A4%A.md",
		]) {
			expect(resolveDocLink(from, href, listed), String(href)).toBeNull();
		}
	});
});

describe("docHref", () => {
	it("puts a section in the hash, encoded", () => {
		expect(docHref("ATL", "docs/a b.md")).toBe("/projects/ATL/docs/docs/a%20b.md");
		expect(docHref("ATL", "docs/a.md", "set-up")).toBe("/projects/ATL/docs/docs/a.md#set-up");
		expect(docHref("ATL", "docs/a.md", "café")).toBe("/projects/ATL/docs/docs/a.md#caf%C3%A9");
		expect(docHref("ATL", "docs/a.md", "")).toBe("/projects/ATL/docs/docs/a.md");
	});
});

describe("tableOfContents", () => {
	const h = (level: number, slug: string): { id: string; level: number; text: string } => ({
		id: `md-${slug}`,
		level,
		text: slug,
	});
	const shape = (entries: readonly TocEntry[]): unknown =>
		entries.map((entry) =>
			entry.children.length === 0 ? entry.text : [entry.text, shape(entry.children)],
		);

	it("nests each heading under the nearest higher one, leaving out a lone title", () => {
		const toc = tableOfContents([
			h(1, "guide"),
			h(2, "install"),
			h(3, "macos"),
			h(4, "brew"),
			h(3, "linux"),
			h(2, "use"),
			h(4, "deep"),
			h(2, "faq"),
		]);
		expect(shape(toc)).toStrictEqual([
			["install", [["macos", ["brew"]], "linux"]],
			["use", ["deep"]],
			"faq",
		]);
		expect(toc[0]).toMatchObject({ id: "md-install", level: 2, text: "install" });
	});

	it("keeps every heading when the document has no lone title", () => {
		expect(shape(tableOfContents([h(2, "a"), h(2, "b"), h(3, "c")]))).toStrictEqual([
			"a",
			["b", ["c"]],
		]);
		expect(shape(tableOfContents([h(1, "a"), h(2, "b"), h(1, "c")]))).toStrictEqual([
			["a", ["b"]],
			"c",
		]);
		// A heading deeper than the first stays at the top level.
		expect(shape(tableOfContents([h(3, "a"), h(2, "b"), h(3, "c")]))).toStrictEqual([
			"a",
			["b", ["c"]],
		]);
	});

	it("is empty below three headings, the title not counted", () => {
		expect(tableOfContents([])).toStrictEqual([]);
		expect(tableOfContents([h(1, "t"), h(2, "a"), h(2, "b")])).toStrictEqual([]);
		expect(tableOfContents([h(2, "a"), h(2, "b"), h(2, "c")])).toHaveLength(3);
	});
});

describe("docPageScrolls", () => {
	const doc = "/projects/ATL/docs/docs/guide.md";
	it("is true to a document's section, and within one document", () => {
		expect(
			docPageScrolls("/projects/ATL/docs/docs/other.md", { pathname: doc, hash: "set-up" }),
		).toBe(true);
		expect(docPageScrolls(undefined, { pathname: doc, hash: "set-up" })).toBe(true);
		expect(docPageScrolls(doc, { pathname: doc, hash: "" })).toBe(true);
	});
	it("is false for any other navigation", () => {
		expect(docPageScrolls("/projects/ATL/docs/docs/other.md", { pathname: doc, hash: "" })).toBe(
			false,
		);
		expect(docPageScrolls(undefined, { pathname: doc, hash: "" })).toBe(false);
		expect(docPageScrolls(doc, { pathname: "/projects/ATL", hash: "x" })).toBe(false);
		expect(docPageScrolls("/projects/ATL/docs", { pathname: "/projects/ATL/docs", hash: "" })).toBe(
			false,
		);
		expect(
			docPageScrolls(undefined, { pathname: "/projects/ATL/issues/ATL-1", hash: "comment-1" }),
		).toBe(false);
	});
});

describe("tocSize and tocFirst", () => {
	it("counts every level, and keeps the first entries in reading order, nested", () => {
		const toc = tableOfContents(
			["a", "b", "c", "d", "e"].map((slug, i) => ({
				id: `md-${slug}`,
				level: [2, 3, 3, 2, 3][i] ?? 2,
				text: slug,
			})),
		);
		expect(tocSize(toc)).toBe(5);
		const first = tocFirst(toc, 4);
		expect(tocSize(first)).toBe(4);
		expect(
			first.map((entry) => [entry.text, entry.children.map((child) => child.text)]),
		).toStrictEqual([
			["a", ["b", "c"]],
			["d", []],
		]);
		expect(tocFirst(toc, 9)).toStrictEqual(toc);
	});
});

describe("sectionIds and sectionOfId", () => {
	it("names the heading a URL's section may mean, and a heading's slug", () => {
		expect(sectionIds("set-up")).toStrictEqual(["md-set-up"]);
		expect(sectionIds("Set-Up")).toStrictEqual(["md-Set-Up", "md-set-up"]);
		expect(sectionIds("md-set-up")).toStrictEqual(["md-md-set-up", "md-set-up"]);
		expect(sectionOfId("md-set-up")).toBe("set-up");
		expect(sectionOfId("other")).toBe("other");
	});
});

describe("frontmatterEntries", () => {
	it("shows scalars as text, scalar lists as chips, empties as empty and nesting as JSON", () => {
		expect(
			frontmatterEntries({
				title: "Recovery",
				version: 3,
				draft: false,
				tags: ["import", 2],
				owner: null,
				none: [],
				nested: { a: [1, { b: 2 }] },
				mixed: ["a", { b: 1 }],
			}),
		).toStrictEqual([
			{ key: "title", value: { kind: "text", text: "Recovery" } },
			{ key: "version", value: { kind: "text", text: "3" } },
			{ key: "draft", value: { kind: "text", text: "false" } },
			{ key: "tags", value: { kind: "list", items: ["import", "2"] } },
			{ key: "owner", value: { kind: "empty" } },
			{ key: "none", value: { kind: "empty" } },
			{ key: "nested", value: { kind: "text", text: '{"a":[1,{"b":2}]}' } },
			{ key: "mixed", value: { kind: "text", text: '["a",{"b":1}]' } },
		]);
		expect(frontmatterEntries(null)).toStrictEqual([]);
	});
});

describe("firstDocument", () => {
	it("opens the first mount's landing page, else its README or index", () => {
		expect(
			firstDocument(
				list([mount("docs", { landing: "guide.md" })], ["docs/README.md", "docs/guide.md"]),
			),
		).toBe("docs/guide.md");
		expect(firstDocument(list([mount("docs")], ["docs/a.md", "docs/README.md"]))).toBe(
			"docs/README.md",
		);
		expect(firstDocument(list([mount("docs")], ["docs/a.md", "docs/index.md"]))).toBe(
			"docs/index.md",
		);
		expect(firstDocument(list([mount(".")], ["README.md", "a.md"]))).toBe("README.md");
		expect(firstDocument(list([mount("NOTES.md")], ["NOTES.md"]))).toBe("NOTES.md");
	});

	it("skips a missing mount and a landing that isn't listed, and is null when nothing fits", () => {
		expect(
			firstDocument(
				list(
					[mount("gone", { state: "missing" }), mount("docs", { landing: "nope.md" })],
					["docs/README.md"],
				),
			),
		).toBe("docs/README.md");
		expect(firstDocument(list([mount("docs")], ["docs/a.md"]))).toBeNull();
		expect(firstDocument(list([], []))).toBeNull();
	});
});

describe("isMissingDocument", () => {
	it("is true only for not_found.document", () => {
		const error = (code: string): ApiError =>
			new ApiError({ code, category: "not_found", message: "x", details: {} } as never);
		expect(isMissingDocument(error("not_found.document"))).toBe(true);
		expect(isMissingDocument(error("not_found.project"))).toBe(false);
		expect(isMissingDocument(new Error("x"))).toBe(false);
	});
});

describe("a document's lifecycle (ADR 0027)", () => {
	const listed: DocumentSummary[] = [
		{ ...doc("docs/spec.md", "Spec"), type: "spec", status: "in review", owner: "ada" },
		{ ...doc("docs/runbook.md", "Runbook"), type: "playbook", owner: "grace" },
		{ ...doc("decisions/decision-3-x.md", "X"), id: "decision-3", status: "accepted" },
	];

	it("offers the usual values and the project's own, a decision only its four statuses", () => {
		const choices = lifecycleChoices(listed[0] as DocumentSummary, listed);
		expect(choices.types.map((c) => c.value)).toStrictEqual([
			"spec",
			"adr",
			"guide",
			"research",
			"runbook",
			"note",
			"playbook",
		]);
		expect(choices.statuses.map((c) => c.value)).toContain("in review");
		expect(choices.statuses.map((c) => c.value)).not.toContain("accepted ");
		expect(choices.statusFixed).toBe(false);
		expect(choices.owners.map((c) => c.value)).toStrictEqual(["ada", "grace"]);
		expect(choices.successors).toStrictEqual([
			{ value: "docs/runbook.md", hint: "Runbook" },
			{ value: "decision-3", hint: "X" },
		]);
		const decision = lifecycleChoices(listed[2] as DocumentSummary, listed);
		expect(decision.statusFixed).toBe(true);
		expect(decision.statuses.map((c) => c.value)).toStrictEqual([
			"proposed",
			"accepted",
			"rejected",
			"superseded",
		]);
	});

	it("finds the successor by record ID or path, and says a review in words", () => {
		expect(successorOf("decision-3", listed)?.title).toBe("X");
		expect(successorOf("docs/runbook.md", listed)?.title).toBe("Runbook");
		expect(successorOf("docs/nowhere.md", listed)).toBeNull();
		expect(successorOf(null, listed)).toBeNull();
		expect(reviewText({ reviewed_at: null, review_state: null })).toBe("Not reviewed");
		expect(reviewText({ reviewed_at: "2026-12-05", review_state: "current" })).toBe(
			"Reviewed 2026-12-05",
		);
		expect(reviewText({ reviewed_at: "2026-12-05", review_state: "changed" })).toBe(
			"Reviewed 2026-12-05, changed since",
		);
		expect([...LIFECYCLE_KEYS]).toContain("reviewed_revision");
	});
});

describe("broken links (SHIP-330.3)", () => {
	const link = (file: string, line: number, target: string): DocLink => ({
		file,
		source: file.startsWith(".shipfr/") ? "issue" : "document",
		issue: file.startsWith(".shipfr/") ? "ATL-1" : null,
		line,
		form: "relative",
		target,
		state: "unresolved",
		path: null,
		reason: "missing",
		listed_path: null,
		candidates: [],
	});

	it("groups the links by file, keeping the report's order", () => {
		const grouped = linksByFile([
			link(".shipfr/issues/ATL-1-x.md", 11, "docs/gone.md"),
			link("docs/a.md", 3, "docs/b.md"),
			link("docs/a.md", 7, "docs/c.md"),
		]);
		expect(
			grouped.map((file) => [file.file, file.source, file.issue, file.links.map((l) => l.line)]),
		).toStrictEqual([
			[".shipfr/issues/ATL-1-x.md", "issue", "ATL-1", [11]],
			["docs/a.md", "document", null, [3, 7]],
		]);
		expect(linksByFile([])).toStrictEqual([]);
	});

	it("writes a wiki link in brackets and a relative one as its path, with a sentence for each reason", () => {
		expect(writtenLink({ form: "wiki", target: "guide" })).toBe("[[guide]]");
		expect(writtenLink({ form: "relative", target: "docs/a.md" })).toBe("docs/a.md");
		expect(Object.keys(LINK_PROBLEM_TEXT).sort()).toStrictEqual([
			"case_mismatch",
			"excluded",
			"missing",
			"no_record",
			"not_markdown",
			"outside_mount",
			"too_large",
		]);
	});
});

describe("the tree's rows as shown (SHIP-433.3)", () => {
	it("lists folders and documents top to bottom, without what a closed folder holds", () => {
		const nodes: readonly DocNode[] = [
			{
				kind: "folder",
				name: "docs",
				path: "docs",
				children: [
					{
						kind: "folder",
						name: "guides",
						path: "docs/guides",
						children: [{ kind: "document", name: "a.md", path: "docs/guides/a.md", title: "A" }],
					},
					{ kind: "document", name: "b.md", path: "docs/b.md", title: "B" },
				],
			},
			{ kind: "document", name: "c.md", path: "c.md", title: "C" },
		];
		expect(treeRows(nodes, new Set())).toStrictEqual([
			"docs",
			"docs/guides",
			"docs/guides/a.md",
			"docs/b.md",
			"c.md",
		]);
		expect(treeRows(nodes, new Set(["docs/guides"]))).toStrictEqual([
			"docs",
			"docs/guides",
			"docs/b.md",
			"c.md",
		]);
		expect(treeRows(nodes, new Set(["docs"]))).toStrictEqual(["docs", "c.md"]);
	});
});
