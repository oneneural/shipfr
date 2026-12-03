import type { DocList, DocumentSummary, MountView } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	docHref,
	docTree,
	firstDocument,
	foldersOf,
	frontmatterEntries,
	isMissingDocument,
	resolveDocLink,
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

	it("resolves sibling, ./ and ../ links against the document's folder", () => {
		expect(resolveDocLink(from, "recovery notes.md", listed)).toBe("docs/guides/recovery notes.md");
		expect(resolveDocLink(from, "./recovery%20notes.md", listed)).toBe(
			"docs/guides/recovery notes.md",
		);
		expect(resolveDocLink(from, "../guide.md", listed)).toBe("docs/guide.md");
		expect(resolveDocLink(from, "../../README.md", listed)).toBe("README.md");
		expect(resolveDocLink("README.md", "docs/guide.md", listed)).toBe("docs/guide.md");
	});

	it("drops a fragment or query", () => {
		expect(resolveDocLink(from, "../guide.md#setup", listed)).toBe("docs/guide.md");
		expect(resolveDocLink(from, "../guide.md?plain=1", listed)).toBe("docs/guide.md");
	});

	it("matches the stored spelling after NFC", () => {
		expect(resolveDocLink(from, "../café.md", listed)).toBe("docs/café.md");
	});

	it("leads nowhere for anything that isn't a listed document", () => {
		for (const href of [
			undefined,
			"",
			"#setup",
			"?q=1",
			"missing.md",
			"../notes.txt",
			"../../../etc/passwd",
			"../../../README.md",
			"/docs/guide.md",
			"//evil.example/docs/guide.md",
			"https://example.com/docs/guide.md",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"..\\guide.md",
			"..%2Fguide.md",
			"%E0%A4%A.md",
		]) {
			expect(resolveDocLink(from, href, listed), String(href)).toBeNull();
		}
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
