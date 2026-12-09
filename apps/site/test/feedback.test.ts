import { expect, test } from "vitest";
import { docsFeedback, SITE } from "../src/data/site.ts";

// SHIP-374: every page has a quiet "Send feedback" link, a plain link built at build time. Outside the docs it opens
// GitHub's issue chooser; on a docs page, the bug form with the page's address in "What happened" (the form's `actual`
// field, SHIP-373's prefill contract: a field's id in the query prefills it).

test("sends feedback from the landing pages to the issue chooser", () => {
	expect(SITE.feedback).toBe("https://github.com/oneneural/shipfr/issues/new/choose");
});

test("sends feedback from a docs page to the bug form, prefilled with the page's address", () => {
	const href = new URL(docsFeedback("/docs/quickstart/"));
	expect(`${href.origin}${href.pathname}`).toBe("https://github.com/oneneural/shipfr/issues/new");
	expect([...href.searchParams]).toEqual([
		["template", "bug_report.yml"],
		["actual", "Page: https://shipfr.dev/docs/quickstart/\n\n"],
	]);
	expect(href.search).not.toContain("+");
});

test("gives the page's address on shipfr.dev, whatever host built it", () => {
	const href = new URL(docsFeedback("/docs/reference/cli/"));
	expect(href.searchParams.get("actual")).toBe("Page: https://shipfr.dev/docs/reference/cli/\n\n");
});
