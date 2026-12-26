import { describe, expect, it } from "vitest";
import { referencesIn, wikiAnswer } from "../src/components/editor-lookups.ts";
import { codeSpans } from "../src/components/highlight.ts";
import type { IssueRefs, WikiTarget } from "../src/components/markdown.tsx";

/** What the document's page tells the Markdown editor, by the rules of a rendered body. */

const refs = (wiki: WikiTarget | null = null): IssueRefs =>
	({
		keys: new Set(["ATL"]),
		records: new Set(["decision-3"]),
		find: (id: string) =>
			id === "ATL-12" ? { href: "/x", title: "Sign in", status: null, states: [] } : null,
		findRecord: () => ({ href: "/y", title: "Use SQLite", status: "accepted" }),
		findWiki: () => wiki,
		open: () => {},
	}) as unknown as IssueRefs;

describe("what the editor looks up", () => {
	it("finds the IDs the page can name, at their places in the text", () => {
		const text = "see ATL-12, ATL-99, OTH-1 and decision-3";
		const found = referencesIn(text, refs());
		expect(found.map(({ from, to }) => text.slice(from, to))).toEqual(["ATL-12", "decision-3"]);
		expect(found.map(({ title, status }) => [title, status])).toEqual([
			["Sign in", "No status"],
			["Use SQLite", "accepted"],
		]);
	});

	it("says where a wiki link leads, or why nowhere", () => {
		expect(wikiAnswer("plan", refs())).toBeNull();
		expect(
			wikiAnswer("plan", refs({ kind: "document", path: "a.md", title: "Plan", href: () => "" })),
		).toEqual({ title: "Plan" });
		expect(wikiAnswer("plan", refs({ kind: "missing" }))).toEqual({
			missing: "No document of this project is “plan”.",
		});
		expect(wikiAnswer("plan", refs({ kind: "ambiguous", paths: ["a.md", "b/a.md"] }))).toEqual({
			missing: "“plan” names more than one document: a.md, b/a.md.",
		});
	});

	it("colours code in order, and leaves an unknown language plain", () => {
		const code = "const a = 'x'; // end\n";
		const spans = codeSpans("ts", code);
		expect(code.slice(spans[0]?.from, spans[0]?.to)).toBe("const");
		let at = 0;
		for (const { from, to } of spans) {
			expect(from).toBeGreaterThanOrEqual(at);
			at = to;
		}
		expect(codeSpans("constructor", code)).toEqual([]);
	});
});
