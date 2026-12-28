import type {
	SiteDocumentPage,
	SiteIndexPage,
	SiteIssuePage,
	SitePageLinks,
} from "@shipfr/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/components/markdown.tsx";
import { scriptJson, siteRenderer } from "../src/static/render.tsx";
import { searchPages, searchScript, searchWords } from "../src/static/search.ts";

// The static site's rendering (ADR 0034): the board's own Markdown with no providers, links only from the maps.

const LINKS: SitePageLinks = {
	key: "ATL",
	issues: {
		"ATL-1": { kind: "page", href: "ATL-1.html", title: "First", status: "Done" },
		"ATL-2": { kind: "left_out", what: "issue", target: "ATL-2" },
	},
	records: {
		"decision-1": {
			kind: "page",
			href: "../docs/decisions/d1.html",
			title: "Use links",
			status: "accepted",
		},
	},
	addresses: {
		"../docs/guide.md": {
			kind: "page",
			href: "../docs/docs/guide.html",
			title: "Guide",
			status: null,
		},
		"../docs/hidden.md": { kind: "left_out", what: "document", target: "docs/hidden.md" },
	},
	wiki: { guide: { kind: "page", href: "../docs/docs/guide.html", title: "Guide", status: null } },
	images: { "flow.png": { src: "../assets/flow.png", width: 10, height: 20 } },
};

const FIXTURE = [
	"# Heading",
	"",
	"See ATL-1, ATL-2 and ATL-9, decision-1, [[guide]], [[guide#Install it]] and [[nowhere]].",
	"",
	"[guide](../docs/guide.md#setup), [hidden](../docs/hidden.md), [web](https://example.com/x), [mail](mailto:a@b.c), [file](../src/x.ts), [js](javascript:alert(1)), [here](#heading)",
	"",
	"![flow](flow.png) ![remote](https://example.com/a.png) ![gone](missing.png)",
	"",
	"```mermaid",
	"graph TD; A-->B",
	"```",
	"",
	"```ts",
	"const x = 1;",
	"```",
	"",
	"| left | middle | right |",
	"| :--- | :----: | ----: |",
	"| a | b | c |",
	"",
	"<script>alert(1)</script>",
].join("\n");

function renderStatic(text: string, links: SitePageLinks = LINKS) {
	const leftOut: { kind: string; target: string }[] = [];
	const html = renderToStaticMarkup(
		createElement(Markdown, {
			text,
			site: { links, leftOut: (kind, target) => leftOut.push({ kind, target }) },
		}),
	);
	return { html, leftOut };
}

function attributes(html: string, name: string): string[] {
	return [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((m) => m[1] ?? "");
}

describe("the static rendering of a body", () => {
	it("has no button, script or style attribute, and every href and src comes from the maps", () => {
		const { html } = renderStatic(FIXTURE);
		expect(html).not.toContain("<button");
		expect(html).not.toMatch(/<script/i);
		expect(html).not.toContain("style=");
		expect(attributes(html, "href").sort()).toEqual(
			[
				"#md-heading",
				"../docs/decisions/d1.html",
				"../docs/docs/guide.html",
				"../docs/docs/guide.html#md-install-it",
				"../docs/docs/guide.html#md-setup",
				"ATL-1.html",
				"https://example.com/x",
				"mailto:a@b.c",
			].sort(),
		);
		expect(attributes(html, "src")).toEqual(["../assets/flow.png"]);
	});

	it("shows Mermaid as its source, aligns table columns by class and keeps raw HTML as text", () => {
		const { html } = renderStatic(FIXTURE);
		expect(html).toContain("graph TD; A--&gt;B");
		expect(html).not.toContain("data-diagram");
		expect(html).toMatch(/<th class="[^"]*align-left/);
		expect(html).toMatch(/<th class="[^"]*align-center/);
		expect(html).toMatch(/<td class="[^"]*align-right/);
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).toContain('<h1 id="md-heading"');
	});

	it("shows a record left out as text titled so, and tells which", () => {
		const { html, leftOut } = renderStatic(FIXTURE);
		expect(html).toContain('<span data-left-out="issue" title="Not in this snapshot">ATL-2</span>');
		expect(html).toContain(
			'<span data-left-out="document" title="Not in this snapshot">hidden</span>',
		);
		expect(leftOut).toEqual(
			expect.arrayContaining([
				{ kind: "issue", target: "ATL-2" },
				{ kind: "document", target: "docs/hidden.md" },
				{ kind: "image", target: "https://example.com/a.png" },
				{ kind: "image", target: "missing.png" },
			]),
		);
		// An ID no issue has is plain text, never a link and never left out.
		expect(leftOut.some((item) => item.target === "ATL-9")).toBe(false);
	});
});

const ISSUE: SiteIssuePage = {
	kind: "issue",
	path: "issues/ATL-3.html",
	id: "ATL-3",
	title: "</script><img src=x onerror=alert(1)>",
	status: "In Progress",
	type: "bug",
	priority: "high",
	labels: ["web"],
	assignee: "ada",
	milestone: "m-1 Beta",
	epic: null,
	parent: { id: "ATL-1", title: "First", href: "ATL-1.html" },
	children: [{ id: "ATL-4", title: "Fourth", href: null }],
	blocked_by: [],
	criteria: null,
	body: "Body with </script><img src=x onerror=alert(1)> in it",
	body_line: 10,
	comments: null,
	links: { ...LINKS, issues: {}, records: {}, addresses: {}, wiki: {}, images: {} },
};

const DOC: SiteDocumentPage = {
	kind: "document",
	path: "docs/docs/guide.html",
	id: null,
	title: "Guide",
	status: "draft",
	date: "2026-12-01",
	source: "docs/guide.md",
	body: "# Guide\n\nRead it.",
	links: ISSUE.links,
};

const INDEX: SiteIndexPage = {
	kind: "index",
	path: "index.html",
	title: "Atlas",
	project: { key: "ATL", name: "Atlas" },
	selection: ["Issues: ATL-3"],
	issues: [{ id: "ATL-3", title: ISSUE.title, status: "In Progress", href: "issues/ATL-3.html" }],
	documents: [{ id: null, title: "Guide", status: "draft", href: "docs/docs/guide.html" }],
	search: [
		{
			id: "ATL-3",
			kind: "issue",
			title: ISSUE.title,
			page: "issues/ATL-3.html",
			text: ISSUE.body ?? "",
		},
		{ id: null, kind: "document", title: "Guide", page: "docs/docs/guide.html", text: "Read it." },
	],
};

describe("the static pages", () => {
	it("hold a record whose text would close a script as text, with one data script and its policy", async () => {
		const pages = await siteRenderer.render([INDEX, ISSUE, DOC]);
		const index = pages.find((page) => page.path === "index.html")?.html ?? "";
		expect(index.match(/<script type="application\/json"/g)).toHaveLength(1);
		expect(index.match(/<script/g)).toHaveLength(2);
		expect(index).not.toContain("<img");
		const data = /<script type="application\/json" id="search-index">(.*?)<\/script>/s.exec(
			index,
		)?.[1];
		expect(JSON.parse(data ?? "")[0].title).toBe(ISSUE.title);
		expect(index).toMatch(
			/<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-[^']+'; script-src 'sha256-[^']+'; img-src 'self' file:; form-action 'none'; base-uri 'none'">/,
		);
		const issue = pages.find((page) => page.path === "issues/ATL-3.html")?.html ?? "";
		expect(issue).not.toContain("<img");
		expect(issue).not.toContain("<script");
		expect(issue).toContain("script-src 'none'");
		expect(issue).toContain('href="../index.html"');
		expect(issue).toContain(
			'<span class="left-out" title="Not in this snapshot"><span class="id">ATL-4</span>',
		);
		for (const page of pages) expect(page.html).not.toContain("style=");
	});

	it("give the same bytes for the same pages", async () => {
		const first = await siteRenderer.render([INDEX, ISSUE, DOC]);
		const second = await siteRenderer.render([INDEX, ISSUE, DOC]);
		expect(second).toEqual(first);
	});

	it("show a body that can't be drawn as the text it is, and tell what it leaves out (SHIP-711)", async () => {
		const [page] = await siteRenderer.render([
			{
				...DOC,
				body: "Two\n*lines* <b>bold</b>, ATL-1 and [a](b.md)",
				links: { ...LINKS, undrawn: [{ kind: "image", target: "plan.png" }] },
			},
		]);
		expect(page?.html).toContain(
			'<div class="undrawn">Two\n*lines* &lt;b&gt;bold&lt;/b&gt;, ATL-1 and [a](b.md)</div>',
		);
		expect(page?.left_out).toEqual([{ kind: "image", target: "plan.png" }]);
	});

	it("are drawn without the one the library fails on, which is named (SHIP-711)", async () => {
		const links = {
			...LINKS,
			get issues(): SitePageLinks["issues"] {
				throw new RangeError("Maximum call stack size exceeded");
			},
		};
		const deep = { ...DOC, path: "docs/docs/deep.html", body: "See ATL-1.", links };
		const pages = await siteRenderer.render([deep, DOC, INDEX]);
		expect(pages[0]).toEqual({ path: deep.path, html: "", left_out: [], undrawn: true });
		expect(pages.slice(1).map(({ undrawn }) => undrawn)).toEqual([undefined, undefined]);
		expect(pages[1]?.html).toContain("Read it.");
	});

	it("hash their own style and script", async () => {
		const [index] = await siteRenderer.render([INDEX]);
		const html = index?.html ?? "";
		const script = /<script>(.*?)<\/script>/s.exec(html)?.[1] ?? "";
		const style = /<style>(.*?)<\/style>/s.exec(html)?.[1] ?? "";
		const hash = async (text: string): Promise<string> => {
			const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
			return Buffer.from(digest).toString("base64");
		};
		expect(html).toContain(`script-src 'sha256-${await hash(script)}'`);
		expect(html).toContain(`style-src 'sha256-${await hash(style)}'`);
		expect(script).toBe(searchScript());
	});
});

describe("the search index's JSON", () => {
	it("escapes what could close the script and reads back the same", () => {
		const text = "</script><b>&\u2028\u2029";
		const json = scriptJson({ text });
		expect(json).not.toMatch(/[<>&\u2028\u2029]/);
		expect(JSON.parse(json)).toEqual({ text });
	});
});

describe("search", () => {
	const entries = [
		{ id: "ATL-10", title: "Import resume", page: "a", text: "batches" },
		{ id: "ATL-2", title: "Board", page: "b", text: "import later" },
		{ id: null, title: "Guide", page: "c", text: "Café au lait" },
		{ id: "ATL-3", title: "</script><img src=x onerror=alert(1)>", page: "d", text: "" },
	];

	it("matches every word as a prefix, ranked by ID, then title, then text, then ID", () => {
		expect(searchPages(entries, "imp").map((entry) => entry.page)).toEqual(["a", "b"]);
		expect(searchPages(entries, "atl").map((entry) => entry.page)).toEqual(["b", "d", "a"]);
		expect(searchPages(entries, "imp res").map((entry) => entry.page)).toEqual(["a"]);
		expect(searchPages(entries, "CAFE")).toEqual([]);
		expect(searchPages(entries, "CAFÉ".normalize("NFD")).map((entry) => entry.page)).toEqual(["c"]);
		expect(searchPages(entries, "onerror alert").map((entry) => entry.page)).toEqual(["d"]);
		expect(searchPages(entries, "  ")).toEqual([]);
	});

	it("splits words on anything but letters and digits", () => {
		expect(searchWords("ATL-12: Café")).toEqual(["atl", "12", "café"]);
	});

	it("is a script that parses", () => {
		expect(() => new Function(searchScript())).not.toThrow();
	});
});
