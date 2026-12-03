import type { WorkflowState } from "@shipfr/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type IssueRefs, type IssueRefTarget, Markdown } from "../src/components/markdown.tsx";
import { referencedKeys, slugify, splitIssueRefs } from "../src/components/markdown-extras.ts";
import { bodyCriteria } from "../src/criteria.ts";
import { PRESET_STATES } from "../src/statuses.ts";
import { BODY, CRITERIA } from "./criteria-fixture.ts";

const STATES: readonly WorkflowState[] = PRESET_STATES;

/** ATL and WEB are registered; ATL-12 and WEB-3 exist. */
const KNOWN: Readonly<Record<string, IssueRefTarget>> = {
	"ATL-12": {
		id: "ATL-12",
		title: "Share a trip",
		status: "in_progress",
		states: STATES,
		href: "/projects/ATL/issues/ATL-12",
	},
	"WEB-3": {
		id: "WEB-3",
		title: "Sign in",
		status: "done",
		states: STATES,
		href: "/projects/WEB/issues/WEB-3",
	},
};
const REFS: IssueRefs = {
	keys: new Set(["ATL", "WEB", "AC"]),
	find: (id) => KNOWN[id] ?? null,
	open: () => {},
};

const render = (text: string, issueRefs?: IssueRefs): string =>
	renderToStaticMarkup(
		createElement(Markdown, { text, ...(issueRefs === undefined ? {} : { issueRefs }) }),
	);

/** Every `href` and `src` value in rendered HTML. */
function urls(html: string): string[] {
	return [...html.matchAll(/\s(?:href|src|srcset|action|formaction|poster|data)="([^"]*)"/g)].map(
		(m) => m[1] ?? "",
	);
}

/** The text a reader sees: tags dropped, entities as they read. */
function visible(html: string): string {
	return html
		.replace(/<[^>]+>/g, "")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&amp;", "&");
}

describe("issue IDs", () => {
	it("cuts text at the IDs of registered projects only", () => {
		const keys = new Set(["ATL", "WEB"]);
		expect(splitIssueRefs("See ATL-12, WEB-3 and FOO-1.", keys)).toStrictEqual([
			{ text: "See " },
			{ id: "ATL-12", key: "ATL" },
			{ text: ", " },
			{ id: "WEB-3", key: "WEB" },
			{ text: " and FOO-1." },
		]);
		// Part of a longer word, a leading zero, lower case: not an ID.
		for (const text of ["XATL-12", "ATL-12a", "ATL-012", "atl-12", "ATL_12", "_ATL-12"]) {
			expect(splitIssueRefs(text, keys), text).toStrictEqual([{ text }]);
		}
		expect(referencedKeys("WEB-1 ATL-2 WEB-3 FOO-4", keys)).toStrictEqual(["WEB", "ATL"]);
	});

	it("links a known ID to its issue with its live status", () => {
		const html = render("Waits on ATL-12 and WEB-3.", REFS);
		expect(html).toMatch(
			/<a href="\/projects\/ATL\/issues\/ATL-12" data-issue-ref="ATL-12" title="Share a trip"/,
		);
		expect(visible(html)).toContain("ATL-12· In Progress");
		expect(visible(html)).toContain("WEB-3· Done");
		expect(html).not.toContain("target=");
	});

	it("keeps an unknown ID, an unregistered key, and any ID in code or a link as plain text", () => {
		const html = render(
			[
				"ATL-99 and FOO-1.",
				"",
				"Inline `ATL-12` and [a link to ATL-12](https://example.com/ATL-12).",
				"",
				"```",
				"ATL-12",
				"```",
				"",
				"<ATL-12>",
			].join("\n"),
			REFS,
		);
		expect(html).not.toContain("data-issue-ref");
		expect(urls(html)).toStrictEqual(["https://example.com/ATL-12"]);
		expect(visible(html)).toContain("ATL-99 and FOO-1.");
	});

	it("shows every ID as plain text without the page's issues", () => {
		const html = render("ATL-12");
		expect(html).not.toContain("<a");
		expect(visible(html)).toBe("ATL-12");
	});

	it("links IDs in headings, lists, tables and emphasis", () => {
		const html = render("## ATL-12\n\n- *ATL-12*\n\n| a |\n| - |\n| ATL-12 |", REFS);
		expect(html.match(/data-issue-ref="ATL-12"/g)).toHaveLength(3);
	});

	it("never takes a criterion's own ID for an issue, even when a project's key is AC", () => {
		const html = renderToStaticMarkup(
			createElement(Markdown, {
				text: BODY.replace("signing in.", "signing in, as in ATL-12."),
				criteria: bodyCriteria(CRITERIA, 10),
				issueRefs: REFS,
			}),
		);
		expect(html).not.toContain('data-issue-ref="AC-');
		expect(html).toContain('data-issue-ref="ATL-12"');
		// The criterion still shows its ID apart and its text without it.
		expect(html).toMatch(
			/>AC-1<\/span><span class="min-w-0">The link opens the trip without signing in, as in /,
		);
	});
});

describe("callouts", () => {
	it("draws GitHub's five callouts with their labels, in any case", () => {
		const html = render(
			["NOTE", "tip", "Important", "WARNING", "CAUTION"]
				.map((kind) => `> [!${kind}]\n> Text for ${kind}.`)
				.join("\n\n"),
		);
		for (const [kind, label] of [
			["note", "Note"],
			["tip", "Tip"],
			["important", "Important"],
			["warning", "Warning"],
			["caution", "Caution"],
		]) {
			expect(html).toMatch(new RegExp(`data-callout="${kind}"[^>]*>.*?${label}</p>`));
		}
		expect(html).not.toContain("[!");
		expect(html).not.toContain("<blockquote");
	});

	it("keeps any other block quote a quote, and the marker when it isn't alone on the first line", () => {
		const html = render("> plain\n\n> [!NOTE] inline\n\n> [!OTHER]\n> x");
		expect(html).not.toContain("data-callout");
		expect(html.match(/<blockquote/g)).toHaveLength(3);
		expect(html).toContain("[!NOTE] inline");
	});

	it("keeps the callout's Markdown, links and IDs", () => {
		const html = render("> [!TIP]\n> Use **bold**, `code` and ATL-12.\n>\n> - a list", REFS);
		expect(html).toContain("<strong");
		expect(html).toContain('data-issue-ref="ATL-12"');
		expect(html).toContain("<ul");
	});
});

describe("collapsible sections", () => {
	it("renders <details> with a <summary> as a section, Markdown inside", () => {
		const html = render(
			[
				"<details>",
				"<summary>More about it</summary>",
				"",
				"Some **bold** text.",
				"",
				"</details>",
			].join("\n"),
		);
		expect(html).toMatch(
			/<details class="[^"]*"><summary class="[^"]*">.*More about it<\/summary>/,
		);
		expect(html).toContain("<strong");
		expect(html).toContain("</details>");
		expect(visible(html)).not.toContain("<details>");
	});

	it("reads <details open>, a summary on its own block, nested sections and sections in lists", () => {
		const html = render(
			[
				"<details open><summary>Outer</summary>",
				"",
				"<details>",
				"",
				"<summary>Inner</summary>",
				"",
				"Deep.",
				"",
				"</details>",
				"",
				"</details>",
				"",
				"- item",
				"",
				"  <details>",
				"  <summary>In a list</summary>",
				"",
				"  Listed.",
				"",
				"  </details>",
			].join("\n"),
		);
		expect(html.match(/<details[\s>]/g)).toHaveLength(3);
		expect(html).toMatch(/<details open="" class/);
		expect(html).toMatch(
			/<details open="".*<details class.*Inner.*Deep\..*<\/details><\/details>/s,
		);
		expect(html).toMatch(/<li[^>]*>.*<details.*In a list.*Listed\..*<\/details>/s);
	});

	it("renders a section without a summary, which the browser labels itself", () => {
		const html = render("<details>\n\nHidden.\n\n</details>");
		expect(html).toMatch(/<details class="[^"]*"><p[^>]*>Hidden\.<\/p><\/details>/);
	});

	it("leaves an unclosed section, a stray close and any other shape as text", () => {
		for (const text of [
			"<details>\n<summary>Never closed</summary>\n\nBody.",
			"</details>",
			'<details class="x">\n<summary>Attr</summary>\n\nBody.\n\n</details>',
			"<details>\n<summary>Text runs on\n\nBody.\n\n</details>",
		]) {
			const html = render(text);
			expect(html, text).not.toMatch(/<(details|summary)[\s>]/);
		}
	});

	it("is the only raw HTML read: everything else stays text, with no element or attribute from the file", () => {
		const html = render(
			[
				'<details onclick="window.ran = true" open>',
				"<summary>Handler</summary>",
				"",
				"x",
				"",
				"</details>",
				"",
				"<details>",
				"<summary><script>window.ran = true</script></summary>",
				"",
				"x",
				"",
				"</details>",
				"",
				"<details>",
				"<summary>Safe</summary>",
				"",
				"<script>window.ran = true</script>",
				"",
				'<img src="https://evil.example/x.png" onerror="window.ran = true">',
				"",
				'[js](javascript:alert(1)) <a href="javascript:alert(1)">raw</a>',
				"",
				'<iframe src="https://evil.example/"></iframe> <style>body{display:none}</style>',
				"",
				"</details>",
			].join("\n"),
		);
		// One section is read (the last); nothing else becomes an element.
		expect(html.match(/<details[\s>]/g)).toHaveLength(1);
		expect(html.match(/<summary[\s>]/g)).toHaveLength(1);
		expect(html).not.toMatch(/<(script|img|iframe|style|a|b)[\s>]/);
		expect(html).not.toMatch(/\son[a-z]+="/);
		expect(urls(html)).toStrictEqual([]);
		expect(visible(html)).toContain('<details onclick="window.ran = true" open>');
		expect(visible(html)).toContain("<script>window.ran = true</script>");
		expect(html).toContain(">js</span>");
	});
});

describe("code and headings", () => {
	it("gives every code block a Copy button, a real button that Tab reaches", () => {
		const html = render("```ts\nconst x = 1;\n```\n\n```\nplain\n```");
		expect(
			html.match(/<button type="button" data-copy-code="" aria-label="Copy code"/g),
		).toHaveLength(2);
		expect(html).not.toMatch(/data-copy-code=""[^>]*tabindex="-1"/);
	});

	it("gives headings GitHub's slugs as prefixed IDs, with anchor links to them", () => {
		const html = render(
			"# Getting started\n\n## Set up `shipfr`!\n\n## Getting started\n\n### ATL-12 notes",
			REFS,
		);
		expect(html).toContain('<h1 id="md-getting-started"');
		expect(html).toContain('<h2 id="md-set-up-shipfr"');
		expect(html).toContain('<h2 id="md-getting-started-1"');
		expect(html).toContain('<h3 id="md-atl-12-notes"');
		expect(urls(html).filter((url) => url.startsWith("#"))).toStrictEqual([
			"#md-getting-started",
			"#md-set-up-shipfr",
			"#md-getting-started-1",
			"#md-atl-12-notes",
		]);
	});

	it("slugs as GitHub does", () => {
		const seen = new Map<string, number>();
		expect(slugify("Hello, World!", seen)).toBe("hello-world");
		expect(slugify("Hello, World!", seen)).toBe("hello-world-1");
		expect(slugify("Hello World", seen)).toBe("hello-world-2");
		expect(slugify("Ünïcode café", seen)).toBe("ünïcode-café");
		expect(slugify("snake_case  two", seen)).toBe("snake_case--two");
		expect(slugify("!!!", seen)).toBe("");
	});
});
