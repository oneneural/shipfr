import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DocumentHit, Envelope, SearchHit, SearchResult } from "@shipfr/contracts";
import { INDEX_SCHEMA_VERSION } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { machine, success } from "./harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-311.1: a search result says why it matched. Snippets are plain text with the matched words marked, a document
// hit names its heading, an exact ID or path comes first and then titles, headings and bodies, the more linked first
// between equals, and an archived project's hits are marked. The fixture `finder` mentions "recovery" once per item,
// each in a different place, so the order is known.

type M = ReturnType<typeof machine>;

async function finder(m: M): Promise<string> {
	const path = m.project("finder");
	expect((await m.run(["project", "add"], path)).code).toBe(0);
	return path;
}

async function search(m: M, cwd: string, ...args: string[]): Promise<SearchResult> {
	return success<SearchResult>(await m.run(["search", ...args, "--json"], cwd)).data;
}

const name = (hit: SearchHit): string =>
	hit.kind === "issue" ? (hit.id ?? hit.file) : hit.kind === "comment" ? hit.id : hit.path;

/** The words a hit's highlights mark in its snippet. */
const marked = (hit: SearchHit | undefined): string[] =>
	hit?.highlights.map(([start, end]) => hit.snippet.slice(start, end)) ?? [];

const document = (result: SearchResult, path: string): DocumentHit | undefined =>
	result.hits.find((hit): hit is DocumentHit => hit.kind === "document" && hit.path === path);

/** Markdown syntax a plain snippet never holds. */
const SYNTAX = /[#*`|]|\]\(|^\s*[-+] /u;

describe("search results say why they matched (SHIP-311.1)", () => {
	it("ranks an exact ID or path first, then titles, headings and bodies, the more linked first between equals", async () => {
		const m = machine();
		const cwd = await finder(m);
		const order = (await search(m, cwd, "recovery")).hits.map(name);
		expect(order.slice(0, 3)).toStrictEqual([
			// Every word in the title.
			"FND-1",
			// In a heading.
			"FND-2",
			// In a body, with two links: a linked document and a prerequisite.
			"FND-3",
		]);
		// One link each (it blocks FND-3; FND-3 links it), then none: bm25 orders each pair.
		expect(new Set(order.slice(3, 5))).toStrictEqual(new Set(["FND-4", "docs/runbook.md"]));
		expect(new Set(order.slice(5))).toStrictEqual(new Set(["FND-5", "docs/guide.md"]));

		const byId = await search(m, cwd, "fnd-04");
		expect(byId.hits[0]).toMatchObject({ match: "id", id: "FND-4" });
		const byPath = await search(m, cwd, "DOCS/runbook.md");
		expect(byPath.hits[0]).toMatchObject({ match: "path", path: "docs/runbook.md", heading: null });
		expect(byPath.hits[0]?.snippet).toBe(
			"Read this first. Restoring a backup Follow the recovery steps, then run shipfr index rebuild.",
		);
	});

	it("shows plain snippets with the matched words marked, and a document's heading, in the CLI and MCP", async () => {
		const m = machine();
		const cwd = await finder(m);
		const result = await search(m, cwd, "recovery");
		for (const hit of result.hits) {
			expect(hit.snippet, name(hit)).not.toMatch(SYNTAX);
			expect(hit.snippet, name(hit)).not.toContain("\n");
			expect(
				marked(hit).map((word) => word.toLowerCase()),
				name(hit),
			).toContain("recovery");
			expect(hit.archived).toBe(false);
		}
		expect(document(result, "docs/runbook.md")).toMatchObject({
			title: "Runbook",
			heading: "Restoring a backup",
			snippet: "Follow the recovery steps, then run shipfr index rebuild.",
		});
		expect(document(result, "docs/guide.md")).toMatchObject({
			title: "Guide",
			heading: null,
			snippet: "Step What 1 recovery drill",
		});
		expect(result.hits.find((hit) => name(hit) === "FND-2")).toMatchObject({
			title: "Plan the backup",
			status: "todo",
			status_label: "To Do",
			status_category: "unstarted",
			heading: "Recovery",
			snippet: "Recovery Run the restore on a spare machine.",
		});
		// A state the presets don't have: its label is the project's workflow's, not its slug.
		expect(result.hits.find((hit) => name(hit) === "FND-5")).toMatchObject({
			status: "someday",
			status_label: "Someday maybe",
			status_category: "backlog",
		});

		const human = await m.run(["search", "recovery"], cwd);
		expect(human).toMatchObject({ code: 0, stderr: "" });
		expect(human.stdout).toMatch(/^FND-1 {2}Recovery checklist {2}\(To Do\)\n/m);
		expect(human.stdout).toMatch(
			/^docs\/runbook\.md {2}Runbook › Restoring a backup\n {4}Follow the recovery steps, then run shipfr index rebuild\.\n/m,
		);
		expect(human.stdout).toMatch(/^FND-2 {2}Plan the backup › Recovery {2}\(To Do\)\n/m);
		expect(human.stdout).toMatch(/^FND-5 {2}Tidy the repo {2}\(Someday maybe\)\n/m);
		expect(human.stdout).not.toContain("(someday)");
		expect(human.stdout).toMatch(/7 matches\.\n$/);

		const mcp = (await mcpCall(m, cwd, "search", { query: "recovery" })) as {
			structuredContent: Envelope<SearchResult & { next_cursor: string | null }>;
		};
		const page = mcp.structuredContent;
		expect(page.ok && { ...page.data, next_cursor: undefined }).toStrictEqual({
			...result,
			next_cursor: undefined,
		});
	});

	it("marks an archived project's hits in each client, and still finds them", async () => {
		const m = machine();
		const cwd = await finder(m);
		expect((await m.run(["project", "archive", "FND"], cwd)).code).toBe(0);

		const inside = await search(m, cwd, "recovery");
		expect(inside.total).toBe(7);
		expect(inside.hits.every((hit) => hit.archived)).toBe(true);
		const human = await m.run(["search", "recovery"], cwd);
		expect(human.stdout).toMatch(/^FND-1 {2}Recovery checklist {2}\(To Do\) {2}archived\n/m);
		expect(human.stdout).toMatch(
			/^docs\/runbook\.md {2}Runbook › Restoring a backup {2}archived\n/m,
		);

		const everywhere = await search(m, m.home, "recovery");
		expect(everywhere).toMatchObject({ total: 0, archived_left_out: 1 });
		const withArchived = await search(m, m.home, "recovery", "--archived");
		expect(withArchived.total).toBe(7);
		expect(withArchived.hits.every((hit) => hit.archived)).toBe(true);

		const mcp = (await mcpCall(m, m.home, "search", {
			query: "recovery",
			all: true,
			archived: true,
		})) as { structuredContent: Envelope<SearchResult> };
		const page = mcp.structuredContent;
		expect(page.ok && page.data.hits.map((hit) => [name(hit), hit.archived])).toStrictEqual(
			withArchived.hits.map((hit) => [name(hit), true]),
		);
	});

	it("rebuilds an index of the old shape on its own, with nothing lost", async () => {
		const m = machine();
		const cwd = await finder(m);
		const queries = ["recovery", "FND-3", "docs/guide.md", "backup", "spare machine"];
		const expected = [];
		for (const query of queries) expected.push(await search(m, cwd, query));

		// Schema 5's shape: no headings, and its version.
		const db = new DatabaseSync(join(m.data, "index.sqlite"));
		db.exec("ALTER TABLE entries DROP COLUMN headings; PRAGMA user_version = 5;");
		db.close();

		const rebuilt = success<SearchResult>(await m.run(["search", "recovery", "--json"], cwd));
		expect(rebuilt.meta.warnings).toMatchObject([{ code: "index.rebuilt" }]);
		expect(rebuilt.data).toStrictEqual(expected[0]);
		for (const [i, query] of queries.entries()) {
			const again = success<SearchResult>(await m.run(["search", query, "--json"], cwd));
			expect(again.meta.warnings, query).toStrictEqual([]);
			expect(again.data, query).toStrictEqual(expected[i]);
		}
		const check = new DatabaseSync(join(m.data, "index.sqlite"), { readOnly: true });
		expect(check.prepare("PRAGMA user_version").get()).toMatchObject({
			user_version: INDEX_SCHEMA_VERSION,
		});
		check.close();
	});
});
