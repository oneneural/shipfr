import type { Envelope, SearchHit, SearchResult } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-311.2: a search narrows by kind, type, status, label, assignee and claim holder, alone or with words, in the CLI
// and MCP, and refuses an unknown status or type with the known ones listed. The fixture `finder`: FND-1 bug (Ada; ops,
// cli), FND-2 feature (ada; ops), FND-3 feature (docs), FND-4 chore done (bo; ops, web), FND-5 in Someday maybe, and two
// documents; each mentions "recovery".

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

const names = (result: SearchResult): string[] => result.hits.map(name);

describe("search filters (SHIP-311.2)", () => {
	it("narrows by each filter, with words, and says documents were left out", async () => {
		const m = machine();
		const cwd = await finder(m);
		const docs = await search(m, cwd, "recovery", "--kind", "document");
		expect(new Set(names(docs))).toStrictEqual(new Set(["docs/runbook.md", "docs/guide.md"]));
		expect(docs).toMatchObject({
			kinds: { issue: 5, document: 2, comment: 0 },
			kinds_left_out: [],
			total: 2,
		});

		const bugs = await search(m, cwd, "recovery", "--type", "BUG");
		expect(names(bugs)).toStrictEqual(["FND-1"]);
		expect(bugs).toMatchObject({
			filters: { type: "bug" },
			kinds: { issue: 1, document: 0, comment: 0 },
			kinds_left_out: ["document", "comment"],
		});
		expect(new Set(names(await search(m, cwd, "recovery", "--label", "OPS")))).toStrictEqual(
			new Set(["FND-1", "FND-2", "FND-4"]),
		);
		expect(names(await search(m, cwd, "recovery", "--assignee", "ada"))).toStrictEqual([
			"FND-1",
			"FND-2",
		]);
		// By slug, by the workflow's label, and by category.
		expect(names(await search(m, cwd, "recovery", "--status", "done"))).toStrictEqual(["FND-4"]);
		expect(names(await search(m, cwd, "recovery", "--status", "someday maybe"))).toStrictEqual([
			"FND-5",
		]);
		const backlog = await search(m, cwd, "recovery", "--status", "backlog");
		expect(names(backlog)).toStrictEqual(["FND-5"]);
		expect(backlog.filters).toMatchObject({
			status: "backlog",
			statuses: [{ project: "FND", slugs: ["someday"] }],
		});
	});

	it("combines filters, and lists what they keep with no words, in the project's order", async () => {
		const m = machine();
		const cwd = await finder(m);
		const both = await search(m, cwd, "recovery", "--label", "ops,web", "--type", "chore");
		expect(names(both)).toStrictEqual(["FND-4"]);
		expect(names(await search(m, cwd, "--label", "ops", "--status", "todo"))).toStrictEqual([
			"FND-1",
			"FND-2",
		]);
		const listed = await search(m, cwd, "--type", "feature");
		expect(listed).toMatchObject({ query: "", total: 2 });
		expect(names(listed)).toStrictEqual(["FND-2", "FND-3"]);
		// An exact ID passes the filters, or isn't shown.
		expect(names(await search(m, cwd, "FND-3", "--type", "feature"))).toStrictEqual(["FND-3"]);
		expect(names(await search(m, cwd, "FND-3", "--type", "bug"))).toStrictEqual([]);

		const human = await m.run(["search", "--label", "ops", "--assignee", "ADA"], cwd);
		expect(human).toMatchObject({ code: 0, stderr: "" });
		expect(human.stdout).toMatch(/^FND-1 {2}Recovery checklist {2}\(To Do\)\n/m);
		expect(human.stdout).toContain("2 matches with label ops, assignee ADA.\n");
		expect(human.stdout).toContain(
			"Documents and comments left out: these filters are about issues.\n",
		);
		const none = await m.run(["search", "recovery", "--kind", "document", "--type", "bug"], cwd);
		expect(none.stdout).toBe(
			'No matches for "recovery" in FND with kind document, type bug.\nDocuments left out: these filters are about issues.\n',
		);
	});

	it("keeps the issues an actor's live claim holds", async () => {
		const m = machine();
		const cwd = await finder(m);
		expect(
			(await m.runWith({ SHIPFR_ACTOR: "ship-cl9" }, ["issue", "claim", "FND-3"], cwd)).code,
		).toBe(0);
		expect(names(await search(m, cwd, "recovery", "--claimed-by", "SHIP-CL9"))).toStrictEqual([
			"FND-3",
		]);
		expect(names(await search(m, cwd, "--claimed-by", "nobody"))).toStrictEqual([]);
	});

	it("refuses an unknown status or type with the known ones listed, and a search with neither words nor filters", async () => {
		const m = machine();
		const cwd = await finder(m);
		const status = failed(
			await m.run(["search", "recovery", "--status", "shipped", "--json"], cwd),
		);
		expect(status.error).toMatchObject({ code: "invalid_input", details: { field: "status" } });
		expect(status.error.message).toBe(
			'"shipped" is not a status. Use one of someday, todo, done (or Someday maybe, To Do, Done), or a category: backlog, unstarted, started, review, done, canceled.',
		);
		const type = failed(await m.run(["search", "--type", "epic", "--json"], cwd));
		expect(type.error).toMatchObject({
			code: "invalid_input",
			message: '"epic" is not a type of any issue in FND. Use one of bug, chore, feature.',
			details: { field: "type", allowed: ["bug", "chore", "feature"] },
		});
		const kind = await m.run(["search", "recovery", "--kind", "page"], cwd);
		expect(kind.code).not.toBe(0);
		expect(kind.stderr).toContain('"page" is not a kind. Use one of issue, document, comment.');
		const empty = await m.run(["search"], cwd);
		expect(empty.code).not.toBe(0);
		expect(empty.stderr).toContain("The search query is empty.");
	});

	it("gives MCP the same filters and the same answer", async () => {
		const m = machine();
		const cwd = await finder(m);
		const cli = await search(m, cwd, "recovery", "--label", "ops", "--status", "todo");
		const mcp = (await mcpCall(m, cwd, "search", {
			query: "recovery",
			label: ["ops"],
			status: "todo",
		})) as { structuredContent: Envelope<SearchResult & { next_cursor: string | null }> };
		const page = mcp.structuredContent;
		expect(page.ok && { ...page.data, next_cursor: undefined }).toStrictEqual({
			...cli,
			next_cursor: undefined,
		});
		const listed = (await mcpCall(m, cwd, "search", { type: "feature" })) as {
			structuredContent: Envelope<SearchResult>;
		};
		expect(listed.structuredContent.ok && names(listed.structuredContent.data)).toStrictEqual([
			"FND-2",
			"FND-3",
		]);
		const refused = (await mcpCall(m, cwd, "search", { status: "shipped" })) as {
			structuredContent: Envelope<SearchResult>;
		};
		expect(refused.structuredContent).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { field: "status" } },
		});
	});
});
