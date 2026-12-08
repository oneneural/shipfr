import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { highlightedLanguages } from "../src/components/highlight.ts";
import { type DocLinks, Markdown, safeHref } from "../src/components/markdown.tsx";
import { docHref, resolveDocLink } from "../src/docs.ts";

const render = (text: string): string => renderToStaticMarkup(createElement(Markdown, { text }));

/** A document at `docs/guides/b.md` in a project with these documents, as the document page renders it. */
function renderDocument(text: string): string {
	const listed = new Set(["docs/guide.md", "docs/guides/b.md", "docs/guides/c d.md"]);
	const docLinks: DocLinks = {
		resolve: (href) => {
			const target = resolveDocLink("docs/guides/b.md", href, listed);
			return target === null ? null : docHref("ATL", target.path, target.section);
		},
		open: () => {},
		sectionHref: (slug) => docHref("ATL", "docs/guides/b.md", slug),
	};
	return renderToStaticMarkup(createElement(Markdown, { text, variant: "document", docLinks }));
}

/** Every `href` and `src` value in rendered HTML. */
function urls(html: string): string[] {
	return [...html.matchAll(/\s(?:href|src|srcset|action|formaction|poster|data)="([^"]*)"/g)].map(
		(m) => m[1] ?? "",
	);
}

describe("Markdown", () => {
	it("renders headings, emphasis, lists, code, tables and task lists", () => {
		const html = render(
			[
				"## Objective",
				"",
				"Resume an **interrupted** import with `--resume`.",
				"",
				"- [x] Record the last batch.",
				"- [ ] Resume without duplicates.",
				"",
				"| a | b |",
				"| - | - |",
				"| 1 | 2 |",
				"",
				"```ts",
				"const x = 1;",
				"```",
				"",
				"~~old~~",
			].join("\n"),
		);
		expect(html).toMatch(/<h2 id="md-objective"[^>]*>Objective<a href="#md-objective"/);
		expect(html).toContain("<strong");
		expect(html).toContain(">--resume</code>");
		expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled=""[^>]*checked=""/);
		expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled=""/);
		expect(html).toContain("<table");
		// Highlighted, so the code's words are split into token spans.
		expect(html.replace(/<[^>]+>/g, "")).toContain("const x = 1;");
		expect(html).toContain("<del");
	});

	it("shows raw HTML as text, never as elements", () => {
		const html = render(
			[
				"<script>window.ran = true</script>",
				"",
				'<img src="https://evil.example/x.png" onerror="window.ran = true">',
				"",
				'<iframe src="https://evil.example/"></iframe>',
				"",
				'Inline <b onclick="window.ran = true">bold</b> and <style>body{display:none}</style>.',
			].join("\n"),
		);
		expect(html).not.toMatch(/<(script|img|iframe|b|style)[\s>]/);
		expect(html).toContain("&lt;script&gt;window.ran = true&lt;/script&gt;");
		expect(html).toContain("&lt;iframe");
		// Shown as text, so the words are there, escaped; never as an attribute.
		expect(html).toContain("onerror=&quot;");
		expect(html).not.toMatch(/\son(error|click)="/);
		expect(urls(html)).toStrictEqual([]);
	});

	it("never loads an image: it shows the alt text and the address as text", () => {
		const html = render(
			[
				"![Diagram](https://example.com/d.png)",
				"",
				"![Local](./images/a.png)",
				"",
				"![Inline](data:image/png;base64,AAAA)",
				"",
				"![Ref][pic]",
				"",
				"[pic]: https://example.com/ref.png",
			].join("\n"),
		);
		expect(html).not.toMatch(/<img[\s>]/);
		expect(urls(html)).toStrictEqual([]);
		expect(html).toContain("Diagram");
		expect(html).toContain("https://example.com/d.png");
		expect(html).toContain("./images/a.png");
	});

	it("keeps http, https and mailto links, opening a new tab with no opener or referrer", () => {
		const html = render(
			"[docs](https://shipfr.dev/docs), [plain](http://example.com), [mail](mailto:a@example.com)",
		);
		expect(urls(html)).toStrictEqual([
			"https://shipfr.dev/docs",
			"http://example.com/",
			"mailto:a@example.com",
		]);
		for (const link of html.match(/<a [^>]*>/g) ?? []) {
			expect(link).toContain('target="_blank"');
			expect(link).toContain('rel="noopener noreferrer"');
		}
	});

	it("links a bare URL the way GFM does, with the same rules", () => {
		const html = render("See https://shipfr.dev/start and www.example.com for more.");
		expect(urls(html)).toStrictEqual(["https://shipfr.dev/start", "http://www.example.com/"]);
		expect(html).toContain('rel="noopener noreferrer"');
	});

	it("turns every other link into plain text: script, encoded script, data, file, relative", () => {
		const html = render(
			[
				"[a](javascript:alert(1))",
				"[b](JaVaScRiPt:alert(1))",
				"[c](javascript&#58;alert(1))",
				"[d](&#106;avascript:alert(1))",
				"[e](java%0Ascript:alert(1))",
				"[f](%6Aavascript:alert(1))",
				"[g](<java\tscript:alert(1)>)",
				"[h](data:text/html;base64,PHNjcmlwdD4=)",
				"[i](vbscript:msgbox)",
				"[j](file:///etc/passwd)",
				"[k](../ATL-12.md)",
				"[l](//evil.example/x)",
				"<javascript:alert(1)>",
			].join("\n\n"),
		);
		expect(urls(html)).toStrictEqual([]);
		expect(html).not.toMatch(/<a[\s>]/);
		for (const label of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]) {
			expect(html).toContain(`>${label}</span>`);
		}
	});
});

describe("Markdown code highlighting", () => {
	it("highlights a fence in a pinned language with highlight.js classes, offline", () => {
		const html = render(["```ts", 'const answer: number = 42; // the "answer"', "```"].join("\n"));
		expect(html).toContain("hljs language-ts");
		expect(html).toMatch(/<span class="hljs-keyword">const<\/span>/);
		expect(html).toMatch(/<span class="hljs-number">42<\/span>/);
		expect(html).toMatch(/<span class="hljs-comment">/);
		expect(html).not.toMatch(/style=/);
	});

	it("knows the pinned languages and their aliases", () => {
		const names = highlightedLanguages();
		for (const name of ["typescript", "javascript", "bash", "json", "yaml", "python", "rust"]) {
			expect(names).toContain(name);
		}
		for (const alias of [
			"ts",
			"tsx",
			"js",
			"sh",
			"shell",
			"html",
			"yml",
			"toml",
			"py",
			"rs",
			"md",
		]) {
			expect(render([`~~~${alias}`, "x", "~~~"].join("\n")), alias).toContain("hljs");
		}
	});

	it("leaves a fence in another language, or none, as plain text and never guesses", () => {
		for (const fence of ["```cobol", "```", "```<script>"]) {
			const html = render([fence, "IDENTIFICATION DIVISION. const x = 1;", "```"].join("\n"));
			expect(html, fence).not.toContain("hljs");
			expect(html).toContain("IDENTIFICATION DIVISION. const x = 1;");
		}
	});

	it("keeps HTML inside highlighted code as text", () => {
		const html = render(
			["```html", '<script>window.ran = true</script><img src="x" onerror="y">', "```"].join("\n"),
		);
		expect(html).not.toMatch(/<(script|img)[\s>]/);
		expect(urls(html)).toStrictEqual([]);
	});
});

describe("Markdown diagrams", () => {
	it("holds a mermaid fence's place for its diagram, drawn once the page runs", () => {
		for (const fence of ["```mermaid", "```Mermaid", "~~~mermaid"]) {
			const html = render([fence, "flowchart TD", "  A --> B", fence.slice(0, 3)].join("\n"));
			expect(html, fence).toContain('data-diagram="loading"');
			expect(html).toContain("Drawing diagram…");
			expect(html).not.toContain("<pre");
		}
	});

	it("draws in documents too, and leaves every other fence a code block", () => {
		expect(renderDocument(["```mermaid", "sequenceDiagram", "```"].join("\n"))).toContain(
			'data-diagram="loading"',
		);
		const html = render(["```mermaidjs", "flowchart TD", "```"].join("\n"));
		expect(html).not.toContain("data-diagram");
		expect(html).toContain("<pre");
	});

	it("leaves inline code that says mermaid as code", () => {
		expect(render("Use `mermaid` fences.")).not.toContain("data-diagram");
	});
});

describe("Markdown documents", () => {
	it("opens a relative link to another listed document in the app", () => {
		const html = renderDocument(
			"See [the guide](../guide.md#setup), [c](c%20d.md) and [self](./b.md).",
		);
		expect(urls(html)).toStrictEqual([
			"/projects/ATL/docs/docs/guide.md#setup",
			"/projects/ATL/docs/docs/guides/c%20d.md",
			"/projects/ATL/docs/docs/guides/b.md",
		]);
		for (const link of html.match(/<a [^>]*>/g) ?? []) {
			expect(link).toContain("data-doc-link");
			expect(link).not.toContain("target=");
		}
	});

	it("links a section of the same document, and each heading's anchor to its own section (SHIP-305.2)", () => {
		const html = renderDocument("## Set up\n\nSee [below](#use) and [up](b.md#set-up).\n\n## Use");
		expect(html).toMatch(
			/<a href="\/projects\/ATL\/docs\/docs\/guides\/b.md#use" data-doc-link=""/,
		);
		expect(html).toMatch(
			/<a href="\/projects\/ATL\/docs\/docs\/guides\/b.md#set-up" data-doc-link=""/,
		);
		expect(html).toMatch(
			/<h2 id="md-set-up"[^>]*>Set up<a href="\/projects\/ATL\/docs\/docs\/guides\/b.md#set-up" data-heading-anchor=""/,
		);
		// An issue body keeps the anchor that only scrolls.
		expect(render("## Set up")).toMatch(/<a href="#md-set-up" data-heading-anchor=""/);
	});

	it("keeps any other relative link as text, and the issue rules for the rest", () => {
		const html = renderDocument(
			[
				"[missing](missing.md)",
				"[up](../../../etc/passwd)",
				"[code](../src/index.ts)",
				"[abs](/docs/guide.md)",
				"[js](javascript:alert(1))",
				"[web](https://shipfr.dev)",
			].join("\n\n"),
		);
		expect(urls(html)).toStrictEqual(["https://shipfr.dev/"]);
		for (const label of ["missing", "up", "code", "abs", "js"])
			expect(html).toContain(`>${label}</span>`);
	});

	it("renders images as chips and raw HTML as text in a document too", () => {
		const html = renderDocument(
			'![Diagram](../img/a.png)\n\n<img src="https://evil.example/x.png">\n\n<iframe src="https://evil.example"></iframe>',
		);
		expect(html).not.toMatch(/<(img|iframe)[\s>]/);
		expect(urls(html)).toStrictEqual([]);
	});

	it("sets a document at the reading size and an issue body at the UI size", () => {
		expect(renderDocument("# Title")).toContain("max-w-[72ch] text-[15px]");
		expect(render("# Title")).not.toContain("72ch");
	});
});

describe("safeHref", () => {
	it("allows only absolute http, https and mailto addresses", () => {
		expect(safeHref("https://shipfr.dev")).toBe("https://shipfr.dev/");
		expect(safeHref("mailto:a@example.com")).toBe("mailto:a@example.com");
		expect(safeHref("  javascript:alert(1)")).toBeNull();
		expect(safeHref("java\nscript:alert(1)")).toBeNull();
		expect(safeHref("\u0000javascript:alert(1)")).toBeNull();
		expect(safeHref("/projects/ATL")).toBeNull();
		expect(safeHref("")).toBeNull();
		expect(safeHref(undefined)).toBeNull();
	});
});
