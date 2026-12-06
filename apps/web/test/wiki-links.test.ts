import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type IssueRefs, Markdown } from "../src/components/markdown.tsx";
import { wikiText } from "../src/components/markdown-extras.ts";
import { recordTargets, wikiTargets } from "../src/issue-refs.ts";

// SHIP-330.2, ADR 0027: wiki links render as links to the document they name, and a broken one as marked text.

const DOCS = [
	{
		id: "decision-42",
		path: "decisions/decision-42-shapes.md",
		title: "Shapes",
		status: "accepted",
	},
	{ id: "decision-7", path: "decisions/decision-7-a.md", title: "A", status: "proposed" },
	{ id: "decision-7", path: "decisions/decision-7-b.md", title: "B", status: "rejected" },
	{ id: null, path: "docs/readme.md", title: "Readme", status: null },
	{ id: null, path: "docs/Café Notes.md", title: "Café notes", status: null },
	{ id: null, path: "docs/guide.md", title: "Guide", status: null },
	{ id: null, path: "archive/guide.md", title: "Old guide", status: null },
];

const RECORDS = recordTargets(DOCS, "ATL");
const WIKI = wikiTargets(DOCS, "ATL");

const REFS: IssueRefs = {
	keys: new Set(["ATL"]),
	find: () => null,
	open: () => {},
	records: new Set(RECORDS.keys()),
	findRecord: (id) => RECORDS.get(id) ?? null,
	findWiki: WIKI,
};

const render = (text: string, refs: IssueRefs | undefined = REFS): string =>
	renderToStaticMarkup(createElement(Markdown, { text, issueRefs: refs }));

/** Each wiki link's or broken wiki link's attributes and text, in order. */
function wikiOf(html: string): string[] {
	return [...html.matchAll(/<(a|span) ([^>]*data-wiki-[^>]*)>(.*?)<\/\1>/g)].map(
		([, tag, attributes, text]) =>
			`${tag} ${(attributes ?? "").replace(/ class="[^"]*"/, "")} | ${(text ?? "").replace(/<[^>]+>/g, "")}`,
	);
}

describe("wiki links in rendered text", () => {
	it("links a record ID, a path and a file name to the document's page, with a section's slug and a label", () => {
		expect(
			wikiOf(
				render(
					"Per [[decision-42]], read [[docs/readme.md]] and [[README#Set up|the setup]], and [[café notes]].",
				),
			),
		).toStrictEqual([
			'a href="/projects/ATL/docs/decisions/decision-42-shapes.md" data-wiki-link="decision-42" title="Shapes" | decision-42',
			'a href="/projects/ATL/docs/docs/readme.md" data-wiki-link="docs/readme.md" title="Readme" | docs/readme.md',
			'a href="/projects/ATL/docs/docs/readme.md#set-up" data-wiki-link="README" title="Readme" | the setup',
			'a href="/projects/ATL/docs/docs/Caf%C3%A9%20Notes.md" data-wiki-link="café notes" title="Café notes" | café notes',
		]);
	});

	it("marks a target no document is, or several are, saying why", () => {
		expect(wikiOf(render("[[nothing]] and [[guide]] and [[decision-7]]"))).toStrictEqual([
			'span data-wiki-broken="missing" title="No document of this project is “nothing”." | nothing (No document of this project is “nothing”.)',
			'span data-wiki-broken="ambiguous" title="“guide” names more than one document: archive/guide.md, docs/guide.md." | guide (“guide” names more than one document: archive/guide.md, docs/guide.md.)',
			'span data-wiki-broken="ambiguous" title="“decision-7” names more than one document: decisions/decision-7-a.md, decisions/decision-7-b.md." | decision-7 (“decision-7” names more than one document: decisions/decision-7-a.md, decisions/decision-7-b.md.)',
		]);
	});

	it("stays as written in code, after an escape, in a fence and in a link's text", () => {
		const html = render(
			"`[[readme]]` and \\[[readme]] and [see [[readme]]](https://example.com)\n\n```\n[[readme]]\n```\n",
		);
		expect(wikiOf(html)).toStrictEqual([]);
		expect(html).toContain(">[[readme]]</code>");
		expect(html).toContain("and [[readme]] and");
		expect(html).toContain(">see [[readme]]</a>");
	});

	it("shows its text while the documents aren't known, and keeps a record ID inside it from becoming a record link", () => {
		const loading: IssueRefs = { ...REFS, findWiki: () => null };
		const html = render("[[decision-42|the shapes call]] then decision-42", loading);
		expect(wikiOf(html)).toStrictEqual([]);
		expect(html).toContain(">the shapes call then <a");
		expect(html.match(/data-record-ref/g)).toHaveLength(1);
	});

	it("gives a heading with a wiki link its text in the slug", () => {
		expect(render("## See [[docs/readme.md|the readme]]")).toContain('id="md-see-the-readme"');
	});

	it("shows its label, else its target and section as written", () => {
		expect(wikiText({ target: "a", section: null, label: null })).toBe("a");
		expect(wikiText({ target: "a", section: "b c", label: null })).toBe("a#b c");
		expect(wikiText({ target: "a", section: "b", label: "L" })).toBe("L");
	});
});
