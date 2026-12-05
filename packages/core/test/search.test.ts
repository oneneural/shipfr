import type { Outcome, SearchResult, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { idKeyOf } from "../src/index-files.ts";
import { exactOf, parseTerms } from "../src/search-query.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryGit,
	MemoryRegistry,
	memoryPorts,
	RESEARCH_UID,
} from "./memory-ports.ts";

// SHIP-13.3, ADR 0011: search brings the index up to date with the files it is about to answer from (reading only
// the files whose stamps changed), answers exact IDs and paths first, and writes nothing but the index.

const ROOT = "/dev/atlas";
const OTHER = "/dev/research";
const ADDED = "2026-11-01T09:00:00Z";

const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"    exclude:",
	"      - drafts",
];

function workspace() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS))
		.issue(
			ROOT,
			"ATL-1-recover-imports.md",
			issueText(1, { title: '"Recover interrupted imports"' }, ["labels:", "  - backend"]),
		)
		.issue(ROOT, "ATL-2-login.md", issueText(2, { title: '"Login page"' }))
		.document(ROOT, "docs/recovery.md", "# Import recovery\n\nAn interrupted café import.\n")
		.document(ROOT, "docs/drafts/secret.md", "# Secret\n\nzebra\n")
		.descriptor(OTHER, descriptorText(RESEARCH_UID, "RES", "Research"))
		.issue(
			OTHER,
			"RES-1-imports.md",
			issueText(1, {
				uid: '"019b3fa1-2ce8-7000-8000-0000000000f1"',
				id: '"RES-1"',
				project_uid: `"${RESEARCH_UID}"`,
				title: '"Study imports"',
			}),
		);
	const registry = new MemoryRegistry().with(
		{ uid: ATLAS_UID, path: ROOT, added_at: ADDED },
		{ uid: RESEARCH_UID, path: OTHER, added_at: ADDED },
	);
	const ports = memoryPorts(content, registry);
	return { ports, content, api: createShipfr(ports) };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const where = (result: SearchResult): string[] =>
	result.hits.map((hit) =>
		hit.kind === "issue" ? (hit.id ?? hit.file) : hit.kind === "comment" ? hit.id : hit.path,
	);

describe("search", () => {
	it("finds issues and documents by their words, case and accents ignored", async () => {
		const { api } = workspace();
		const result = value(await api.search({ scope: { cwd: ROOT }, query: "CAFE" }));
		expect(where(result)).toStrictEqual(["docs/recovery.md"]);
		expect(result).toMatchObject({ scope: "project", total: 1, offset: 0, index: "file" });
		expect(result.projects.map((p) => p.key)).toStrictEqual(["ATL"]);
		expect(where(value(await api.search({ scope: { cwd: ROOT }, query: "imp" })))).toStrictEqual([
			"ATL-1",
			"docs/recovery.md",
		]);
	});

	it("puts an exact ID, UID or path first, once, with its own match", async () => {
		const { api } = workspace();
		const byId = value(await api.search({ scope: { cwd: ROOT }, query: "atl-01" }));
		expect(byId.hits[0]).toMatchObject({
			kind: "issue",
			match: "id",
			id: "ATL-1",
			title: "Recover interrupted imports",
			status: "todo",
			file: ".shipfr/issues/ATL-1-recover-imports.md",
		});
		const uid = "019b3fa1-2ce8-7000-8000-000000000002";
		expect(
			value(await api.search({ scope: { cwd: ROOT }, query: uid.toUpperCase() })).hits,
		).toMatchObject([{ match: "id", id: "ATL-2" }]);
		const byPath = value(await api.search({ scope: { cwd: ROOT }, query: "docs/RECOVERY.md" }));
		expect(byPath.hits).toMatchObject([
			{ kind: "document", match: "path", path: "docs/recovery.md" },
		]);
		expect(byPath.total).toBe(1);
	});

	it("never indexes a file the mount's exclusions leave out", async () => {
		const { api, content } = workspace();
		expect(value(await api.search({ scope: { cwd: ROOT }, query: "zebra" })).hits).toStrictEqual(
			[],
		);
		expect(content.documentCalls).not.toContain("readDocument docs/drafts/secret.md");
	});

	it("reads only the files whose stamps changed since the last search", async () => {
		const { api, content } = workspace();
		await api.search({ scope: { cwd: ROOT }, query: "import" });
		const reads = (): string[] => [
			...content.issueReads.splice(0),
			...content.documentCalls.splice(0).filter((c) => c.startsWith("readDocument")),
		];
		reads();
		expect(value(await api.search({ scope: { cwd: ROOT }, query: "import" })).total).toBe(2);
		expect(reads()).toStrictEqual([]);

		content.issue(ROOT, "ATL-2-login.md", issueText(2, { title: '"Login page for imports"' }));
		const after = value(await api.search({ scope: { cwd: ROOT }, query: "import" }));
		expect(where(after)).toContain("ATL-2");
		expect(reads()).toStrictEqual(["ATL-2-login.md"]);

		content.issues.get(ROOT)?.delete("ATL-1-recover-imports.md");
		content.documents.delete(`${ROOT}/docs/recovery.md`);
		expect(where(value(await api.search({ scope: { cwd: ROOT }, query: "import" })))).toStrictEqual(
			["ATL-2"],
		);
		expect(reads()).toStrictEqual([]);
	});

	it("searches every project with all, and outside any project, naming each hit's project", async () => {
		const { api } = workspace();
		for (const input of [
			{ scope: { cwd: ROOT }, query: "imports", all: true },
			{ scope: { cwd: "/elsewhere" }, query: "imports" },
		]) {
			const result = value(await api.search(input));
			expect(result.scope).toBe("workspace");
			expect(result.projects.map((p) => p.key)).toStrictEqual(["ATL", "RES"]);
			expect(result.hits.map((h) => `${h.project.key}:${h.title}`).sort()).toStrictEqual([
				"ATL:Recover interrupted imports",
				"RES:Study imports",
			]);
		}
		expect(
			where(value(await api.search({ scope: { cwd: ROOT }, query: "imports" }))),
		).toStrictEqual(["ATL-1"]);
		expect(
			where(value(await api.search({ scope: { cwd: "/", project: "RES" }, query: "imports" }))),
		).toStrictEqual(["RES-1"]);
	});

	it("forgets a project that is no longer registered on a workspace search", async () => {
		const { api, ports } = workspace();
		await api.search({ scope: { cwd: "/" }, query: "imports" });
		expect([...ports.index.entries.keys()].sort()).toStrictEqual([ATLAS_UID, RESEARCH_UID].sort());
		ports.registry.entries = ports.registry.entries.filter((e) => e.uid !== RESEARCH_UID);
		await api.search({ scope: { cwd: "/" }, query: "imports" });
		expect([...ports.index.entries.keys()]).toStrictEqual([ATLAS_UID]);
	});

	it("pages with limit and offset, total counting every hit", async () => {
		const { api } = workspace();
		const first = value(await api.search({ scope: { cwd: ROOT }, query: "imp", limit: 1 }));
		expect(first).toMatchObject({ total: 2, offset: 0 });
		expect(where(first)).toStrictEqual(["ATL-1"]);
		const second = value(
			await api.search({ scope: { cwd: ROOT }, query: "imp", limit: 1, offset: 1 }),
		);
		expect(where(second)).toStrictEqual(["docs/recovery.md"]);
		expect(second.offset).toBe(1);
	});

	it("shows plain text under the nearest heading, never Markdown syntax (SHIP-311.1)", async () => {
		const { api, content } = workspace();
		content.document(
			ROOT,
			"docs/runbook.md",
			"# Runbook\n\nStart here.\n\n## Restoring a *backup*\n\n- Run `shipfr index rebuild` after the [zebra-proof](https://example.com) restore.\n",
		);
		const result = value(await api.search({ scope: { cwd: ROOT }, query: "zebra proof" }));
		expect(result.hits).toMatchObject([
			{
				kind: "document",
				path: "docs/runbook.md",
				title: "Runbook",
				heading: "Restoring a backup",
				snippet: "Run shipfr index rebuild after the zebra-proof restore.",
				archived: false,
			},
		]);
		const [hit] = result.hits;
		expect(hit?.highlights.map(([s, e]) => hit.snippet.slice(s, e))).toStrictEqual([
			"zebra",
			"proof",
		]);

		// The title's own heading is no section to name; an exact path shows the body after it.
		const intro = value(await api.search({ scope: { cwd: ROOT }, query: "start" }));
		expect(intro.hits).toMatchObject([{ path: "docs/runbook.md", heading: null }]);
		const exact = value(await api.search({ scope: { cwd: ROOT }, query: "docs/runbook.md" }));
		expect(exact.hits[0]).toMatchObject({ match: "path", heading: null });
		expect(exact.hits[0]?.snippet.startsWith("Start here. Restoring a backup Run shipfr")).toBe(
			true,
		);
	});

	it("marks the hits of an archived project, which a search of it still finds (ADR 0013)", async () => {
		const { content } = workspace();
		const registry = new MemoryRegistry().with(
			{ uid: ATLAS_UID, path: ROOT, added_at: ADDED, archived_at: "2026-12-01T00:00:00Z" },
			{ uid: RESEARCH_UID, path: OTHER, added_at: ADDED },
		);
		const api = createShipfr(memoryPorts(content, registry));
		const one = value(await api.search({ scope: { cwd: ROOT }, query: "imports" }));
		expect(one.hits.map((hit) => [where({ ...one, hits: [hit] })[0], hit.archived])).toStrictEqual([
			["ATL-1", true],
		]);
		const every = value(
			await api.search({ scope: { cwd: "/elsewhere" }, query: "imports", archived: true }),
		);
		expect(every.hits.map((hit) => [hit.project.key, hit.archived])).toStrictEqual([
			["ATL", true],
			["RES", false],
		]);
		const left = value(await api.search({ scope: { cwd: "/elsewhere" }, query: "imports" }));
		expect(left.hits.map((hit) => hit.project.key)).toStrictEqual(["RES"]);
		expect(left.archived_left_out).toBe(1);
	});

	it.each([
		[{ query: "" }, "query"],
		[{ query: "   " }, "query"],
		[{ query: "x".repeat(501) }, "query"],
		[{ query: "a\0b" }, "query"],
		[{ query: "a", limit: 0 }, "limit"],
		[{ query: "a", limit: 101 }, "limit"],
		[{ query: "a", limit: 1.5 }, "limit"],
		[{ query: "a", offset: -1 }, "offset"],
		[{ query: "a", all: true, project: "ATL" }, "all"],
	])("refuses %j before reading anything", async (input, field) => {
		const { api, ports, content } = workspace();
		const { project, ...rest } = input as { project?: string; query: string };
		const outcome = await api.search({
			scope: project === undefined ? { cwd: ROOT } : { cwd: ROOT, project },
			...rest,
		});
		expect(error(outcome)).toMatchObject({ code: "invalid_input", details: { field } });
		expect(ports.index.opens).toStrictEqual([]);
		expect(content.issueReads).toStrictEqual([]);
	});

	it("takes words, phrases and characters with meaning to SQLite as plain text", async () => {
		const { api } = workspace();
		for (const query of ['"NEAR(" * -x a:b ^', '"', "AND OR NOT", "*", "'; DROP TABLE x; --"]) {
			expect(await api.search({ scope: { cwd: ROOT }, query })).toMatchObject({ ok: true });
		}
		expect(
			where(value(await api.search({ scope: { cwd: ROOT }, query: '"interrupted imports"' }))),
		).toStrictEqual(["ATL-1"]);
	});

	it("writes nothing but the index: no project file, no descriptor, no runtime store", async () => {
		const { api, ports, content } = workspace();
		await api.search({ scope: { cwd: "/" }, query: "imports" });
		expect(content.issueWrites).toStrictEqual([]);
		expect(content.issueCreates).toStrictEqual([]);
		expect(content.descriptorWrites).toStrictEqual([]);
		expect(content.writes).toBe(0);
		expect(ports.registry.writes).toBe(0);
		expect(ports.runtime.calls ?? []).toStrictEqual([]);
		expect(ports.locks.held.size).toBe(0);
	});

	it("passes the index's notes on as warnings", async () => {
		const { api, ports } = workspace();
		ports.index.notes = [
			{ kind: "bypassed", reason: "newer", message: "/data/index.sqlite is newer." },
		];
		expect(await api.search({ scope: { cwd: ROOT }, query: "imports" })).toMatchObject({
			ok: true,
			warnings: [
				{ code: "index.bypassed", severity: "warning", message: "/data/index.sqlite is newer." },
			],
		});
	});

	it("runs again on an index in memory when the file stays busy, and says so", async () => {
		const { api, ports } = workspace();
		ports.index.failCommits.push(
			new PortFailure({ code: "store.locked", message: "The search index is busy." }),
		);
		const outcome = await api.search({ scope: { cwd: ROOT }, query: "imports" });
		expect(outcome).toMatchObject({
			ok: true,
			value: { index: "memory", total: 1 },
			warnings: [{ code: "index.bypassed", message: expect.stringContaining("in memory") }],
		});
		expect(ports.index.opens).toStrictEqual([
			{ rebuild: false, memory: false },
			{ rebuild: false, memory: true },
		]);
	});

	it("searches a project paused by a branch switch, with its warning (ADR 0008)", async () => {
		const content = new MemoryContent()
			.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
			.issue(ROOT, "ATL-1-one.md", issueText(1, { title: '"Recover imports"' }));
		const ports = memoryPorts(
			content,
			new MemoryRegistry().with({
				uid: ATLAS_UID,
				path: ROOT,
				added_at: ADDED,
				git: { common_dir: `${ROOT}/.git`, branch: "refs/heads/main" },
			}),
		);
		const main = ports.git.add(ROOT, `${ROOT}/.git`, "main");
		MemoryGit.switch(main, null);
		const outcome = await createShipfr(ports).search({ scope: { cwd: ROOT }, query: "imports" });
		expect(outcome).toMatchObject({ ok: true, warnings: [{ code: "project.branch_switched" }] });
		expect(where(value(outcome))).toStrictEqual(["ATL-1"]);
	});

	it("refuses a named project whose folder is gone, and lists it as unavailable in a workspace search", async () => {
		const { api, ports } = workspace();
		ports.content.descriptors.delete(OTHER);
		const outcome = await api.search({ scope: { cwd: "/", project: RESEARCH_UID }, query: "x" });
		expect(error(outcome).code).toBe("project.unavailable");
		expect(ports.index.opens).toStrictEqual([]);
		const all = value(await api.search({ scope: { cwd: "/" }, query: "imports" }));
		expect(all.projects.map((p) => p.key)).toStrictEqual(["ATL"]);
		expect(all.unavailable).toStrictEqual([{ uid: RESEARCH_UID, path: OTHER }]);
		expect(where(all)).toStrictEqual(["ATL-1"]);
	});
});

describe("index status and rebuild", () => {
	it("reports each project fresh, stale or empty, reading no file and writing nothing", async () => {
		const { api, ports, content } = workspace();
		expect(value(await api.indexStatus({ scope: { cwd: ROOT } })).projects).toMatchObject([
			{ project: { key: "ATL" }, state: "empty", issues: 0, documents: 0 },
			{ project: { key: "RES" }, state: "empty" },
		]);
		await api.search({ scope: { cwd: "/" }, query: "x" });
		content.issue(ROOT, "ATL-2-login.md", issueText(2, { title: '"Changed"' }));
		content.issueReads.splice(0);
		content.documentCalls.splice(0);
		const commits = ports.index.commits.length;
		const status = value(await api.indexStatus({ scope: { cwd: ROOT } }));
		expect(status.projects).toMatchObject([
			{ project: { key: "ATL" }, state: "stale", issues: 2, documents: 1, out_of_date: 1 },
			{ project: { key: "RES" }, state: "fresh", issues: 1, documents: 0, out_of_date: 0 },
		]);
		expect(status.fts5).toBe(true);
		expect(ports.index.commits.length).toBe(commits);
		expect(ports.index.opens.length).toBe(1);
		expect(content.issueReads).toStrictEqual([]);
		expect(content.documentCalls.filter((c) => c.startsWith("readDocument"))).toStrictEqual([]);
		expect(
			value(await api.indexStatus({ scope: { cwd: "/", project: "RES" } })).projects.map(
				(p) => p.project.key,
			),
		).toStrictEqual(["RES"]);
	});

	it("rebuilds everything, or one project's part, from the files", async () => {
		const { api, ports } = workspace();
		const all = value(await api.rebuildIndex({ scope: { cwd: ROOT } }));
		expect(all.projects).toMatchObject([
			{ project: { key: "ATL" }, issues: 2, documents: 1 },
			{ project: { key: "RES" }, issues: 1, documents: 0 },
		]);
		expect(all.index).toBe("file");
		expect(ports.index.commits.at(-1)?.clear).toBe("all");
		expect(ports.index.opens.at(-1)).toStrictEqual({ rebuild: true, memory: false });

		const one = value(await api.rebuildIndex({ scope: { cwd: "/", project: "RES" } }));
		expect(one.projects.map((p) => p.project.key)).toStrictEqual(["RES"]);
		expect(ports.index.commits.at(-1)?.clear).toStrictEqual([RESEARCH_UID]);
		expect(ports.index.entries.get(ATLAS_UID)?.size).toBe(3);
	});
});

describe("the query", () => {
	it("splits words and phrases, the last word a prefix, dropping parts with no letter or digit", () => {
		expect(parseTerms('import "café crash" rec')).toStrictEqual([
			{ text: "import", prefix: false },
			{ text: "café crash", prefix: false },
			{ text: "rec", prefix: true },
		]);
		expect(parseTerms('"unclosed phrase')).toStrictEqual([
			{ text: "unclosed phrase", prefix: false },
		]);
		expect(parseTerms("* - ^ :")).toStrictEqual([]);
		expect(parseTerms("café")).toStrictEqual([{ text: "café", prefix: true }]);
	});

	it("names an ID with any case and leading zeros, a UID, and a folded path", () => {
		expect(idKeyOf("atl-007")).toBe("ATL-7");
		expect(idKeyOf("ATL-42")).toBe("ATL-42");
		expect(idKeyOf("import")).toBeNull();
		expect(exactOf(" Docs/Guide.md ", idKeyOf)).toStrictEqual({
			idKey: null,
			uid: null,
			pathFold: "docs/guide.md",
		});
		expect(exactOf("019B3FA1-2CE8-7000-8000-000000000001", idKeyOf).uid).toBe(
			"019b3fa1-2ce8-7000-8000-000000000001",
		);
	});
});
