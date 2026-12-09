import { expect, test } from "vitest";
import { docsFeedback, SITE } from "../src/data/site.ts";

// SHIP-374: every page has a quiet "Send feedback" link, a plain link built at build time. Outside the docs it opens
// GitHub's issue chooser; on a docs page, the Docs feedback form (.github/ISSUE_TEMPLATE/docs.yml) with the page's
// address in its "Page" field (the `page` id: a field's id in the query prefills it).

test("sends feedback from the landing pages to the issue chooser", () => {
	expect(SITE.feedback).toBe("https://github.com/oneneural/shipfr/issues/new/choose");
});

test("sends feedback from a docs page to the docs form, prefilled with the page's address", () => {
	const href = new URL(docsFeedback("/docs/quickstart/"));
	expect(`${href.origin}${href.pathname}`).toBe("https://github.com/oneneural/shipfr/issues/new");
	expect([...href.searchParams]).toEqual([
		["template", "docs.yml"],
		["page", "https://shipfr.dev/docs/quickstart/"],
	]);
});

test("encodes the address so it stays one field", () => {
	const href = docsFeedback("/docs/a b/café/");
	expect(href).toBe(
		"https://github.com/oneneural/shipfr/issues/new?template=docs.yml&page=https%3A%2F%2Fshipfr.dev%2Fdocs%2Fa%2520b%2Fcaf%25C3%25A9%2F",
	);
	expect(new URL(href).searchParams.get("page")).toBe("https://shipfr.dev/docs/a%20b/caf%C3%A9/");
	expect([...new URL(docsFeedback("/docs/a&b=c+d/")).searchParams.keys()]).toEqual([
		"template",
		"page",
	]);
});
