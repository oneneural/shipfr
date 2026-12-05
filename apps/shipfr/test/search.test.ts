import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
	Envelope,
	IndexRebuild,
	IndexStatus,
	Outcome,
	SearchResult,
	WebOpen,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-13.3, ADR 0011: search over issues and mounted documents, from the CLI, the service, MCP and HTTP, through an
// index.sqlite that is only ever a copy of the files: always brought up to date before it answers, and rebuilt or
// bypassed, never trusted, when it is not ShipFR's current index.

type M = ReturnType<typeof machine>;

/** Atlas with a docs mount, a draft its exclusions leave out, and a link inside the mount to that draft. */
async function atlasWithDocs(m: M): Promise<string> {
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs", "drafts"), { recursive: true });
	writeFileSync(
		join(atlas, "docs", "sessions.md"),
		"# Sessions\n\nA session lasts 30 days. Sign-in uses a one-time code sent by email.\n",
	);
	writeFileSync(join(atlas, "docs", "café.md"), "# Café notes\n\nThe crème brûlée review.\n");
	writeFileSync(join(atlas, "docs", "drafts", "secret.md"), "# Secret\n\nzebra password\n");
	symlinkSync(join("drafts", "secret.md"), join(atlas, "docs", "link.md"));
	symlinkSync("drafts", join(atlas, "docs", "linked"));
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	expect((await m.run(["doc", "mount", "docs", "--exclude", "drafts"], atlas)).code).toBe(0);
	return atlas;
}

const where = (result: SearchResult): string[] =>
	result.hits.map((hit) =>
		hit.kind === "issue" ? (hit.id ?? hit.file) : hit.kind === "comment" ? hit.id : hit.path,
	);

async function search(m: M, cwd: string, ...args: string[]): Promise<SearchResult> {
	return success<SearchResult>(await m.run(["search", ...args, "--json"], cwd)).data;
}

const INDEX = (m: M): string => join(m.data, "index.sqlite");

describe("shipfr search", () => {
	it("finds issues and documents by their words, with a snippet, and an exact ID or path first", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);

		const human = await m.run(["search", "one-time", "code"], atlas);
		expect(human).toMatchObject({ code: 0, stderr: "" });
		expect(human.stdout).toMatch(
			/^ATL-42 {2}Add email sign-in › Goal {2}\(To Do\)\n {4}.*one-time code.*\n/m,
		);
		expect(human.stdout).toMatch(/^docs\/sessions\.md {2}Sessions\n/m);
		expect(human.stdout).toMatch(/2 matches\.\n$/);

		const json = await search(m, atlas, "one-time code");
		expect(json).toMatchObject({
			query: "one-time code",
			scope: "project",
			total: 2,
			index: "file",
		});
		const issue = json.hits.find((h) => h.kind === "issue");
		expect(issue).toMatchObject({
			kind: "issue",
			match: "text",
			id: "ATL-42",
			uid: "019b3fa1-2ce8-7000-8000-000000000042",
			status: "todo",
			file: ".shipfr/issues/ATL-42-add-email-sign-in.md",
			project: { key: "ATL" },
		});
		const [start, end] = issue?.highlights[0] ?? [0, 0];
		expect(issue?.snippet.slice(start, end).toLowerCase()).toMatch(/one|time|code/);
		expect(issue?.snippet).not.toContain("\n");

		const byId = await search(m, atlas, "atl-042");
		expect(byId.hits[0]).toMatchObject({ match: "id", id: "ATL-42" });
		const byPath = await search(m, atlas, "DOCS/Sessions.md");
		expect(byPath.hits[0]).toMatchObject({
			kind: "document",
			match: "path",
			path: "docs/sessions.md",
		});
		expect(where(await search(m, atlas, "creme brulee"))).toStrictEqual(["docs/café.md"]);
		expect(where(await search(m, atlas, "sess"))).toContain("docs/sessions.md");
	});

	it("answers no match with exit 0, and refuses bad input with exit 2", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const none = await m.run(["search", "nothing-like-this"], atlas);
		expect(none).toMatchObject({ code: 0, stdout: 'No matches for "nothing-like-this" in ATL.\n' });
		for (const args of [
			["search", "x", "--limit", "0"],
			["search", "x", "--limit", "abc"],
			["search", "x", "--all", "--project", "ATL"],
			["search", " "],
		]) {
			const run = await m.run([...args, "--json"], atlas);
			expect(run.code, args.join(" ")).toBe(2);
			expect(failed(run).error.code).toBe("invalid_input");
			expect(failed(run).command).toBe("search");
		}
		for (const query of ['"NEAR(" * -x a:b ^', "AND OR NOT", "'; DROP TABLE entries; --", '"""']) {
			expect((await m.run(["search", query, "--json"], atlas)).code, query).toBe(0);
		}
	});

	it("never shows text from a file the mount leaves out, even through a link inside the mount", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		expect((await search(m, atlas, "zebra")).hits).toStrictEqual([]);
		expect((await search(m, atlas, "docs/link.md")).hits).toStrictEqual([]);
		expect((await search(m, atlas, "secret")).hits).toStrictEqual([]);
		const shown = await m.run(["doc", "show", "docs/link.md", "--json"], atlas);
		expect(failed(shown).error).toMatchObject({
			code: "not_found.document",
			details: { reason: "excluded" },
		});
		expect(readFileSync(INDEX(m)).includes(Buffer.from("zebra"))).toBe(false);
	});

	it("is never stale: a change by ShipFR, by hand, a new file and a deletion all show at once", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		expect(where(await search(m, atlas, "porcupine"))).toStrictEqual([]);

		await m.run(["issue", "edit", "ATL-43", "--title", "Show porcupine dates"], atlas);
		expect(where(await search(m, atlas, "porcupine"))).toStrictEqual(["ATL-43"]);

		appendFileSync(
			join(atlas, ".shipfr", "issues", "ATL-9-write-the-readme.md"),
			"\nA porcupine paragraph.\n",
		);
		writeFileSync(join(atlas, "docs", "new.md"), "# New\n\nporcupine facts\n");
		expect(where(await search(m, atlas, "porcupine")).sort()).toStrictEqual([
			"ATL-43",
			"ATL-9",
			"docs/new.md",
		]);

		rmSync(join(atlas, "docs", "new.md"));
		writeFileSync(join(atlas, "docs", "sessions.md"), "# Sessions\n\nNothing about it now.\n");
		expect(where(await search(m, atlas, "porcupine")).sort()).toStrictEqual(["ATL-43", "ATL-9"]);
		expect(where(await search(m, atlas, "one-time"))).toStrictEqual(["ATL-42"]);
	});

	it("searches one project inside it, and every project outside any or with --all", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const messy = m.project("messy");
		await m.run(["project", "add"], messy);
		const inside = await search(m, atlas, "the");
		expect(inside.scope).toBe("project");
		expect(new Set(inside.hits.map((h) => h.project.key))).toStrictEqual(new Set(["ATL"]));
		for (const [cwd, args] of [
			[atlas, ["--all"]],
			[m.home, []],
		] as const) {
			const all = await search(m, cwd, "the", ...args);
			expect(all.scope).toBe("workspace");
			expect(all.projects.map((p) => p.key).sort()).toStrictEqual(["ATL", "MSY"]);
			expect(new Set(all.hits.map((h) => h.project.key))).toStrictEqual(new Set(["ATL", "MSY"]));
		}
		const human = await m.run(["search", "sessions", "--all"], m.home);
		expect(human.stdout).toMatch(/^ATL:docs\/sessions\.md {2}Sessions$/m);
		const other = await search(m, atlas, "the", "--project", "MSY");
		expect(new Set(other.hits.map((h) => h.project.key))).toStrictEqual(new Set(["MSY"]));
	});

	it("gives the same results with the index deleted, and never changes a project file or runtime.sqlite", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		await m.run(["issue", "claim", "ATL-42", "--actor", "ship-cl"], atlas);
		const runtime = join(m.data, "runtime.sqlite");
		expect(existsSync(runtime)).toBe(true);
		const project = snapshot(join(m.home, "dev"));
		const runtimeBefore = snapshot(runtime);
		const queries = ["session", "code", "ATL-42", "docs/café.md", "trip", "crème"];
		const first = [];
		for (const query of queries) first.push(await search(m, atlas, query));
		expect(existsSync(INDEX(m))).toBe(true);
		rmSync(INDEX(m));
		for (const [i, query] of queries.entries()) {
			expect(await search(m, atlas, query), query).toStrictEqual(first[i]);
		}
		expect(snapshot(join(m.home, "dev"))).toStrictEqual(project);
		expect(snapshot(runtime)).toStrictEqual(runtimeBefore);
		expect(statSync(INDEX(m)).mode & 0o777).toBe(0o600);
	});
});

describe("an index.sqlite that isn't ShipFR's current index", () => {
	it("replaces garbage, and says so, with the same results", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const expected = await search(m, atlas, "session");
		writeFileSync(INDEX(m), "garbage, not a database ".repeat(100));
		const run = await m.run(["search", "session", "--json"], atlas);
		const envelope = success<SearchResult>(run);
		expect(envelope.data).toStrictEqual(expected);
		expect(envelope.meta.warnings).toMatchObject([{ code: "index.rebuilt" }]);
		expect(
			success<SearchResult>(await m.run(["search", "session", "--json"], atlas)).meta.warnings,
		).toStrictEqual([]);
	});

	it("leaves a newer ShipFR's index alone, searching in memory; rebuild replaces it", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const expected = await search(m, atlas, "session");
		const db = new DatabaseSync(INDEX(m));
		db.exec("PRAGMA user_version = 99");
		db.close();
		const before = snapshot(m.data);
		const run = success<SearchResult>(await m.run(["search", "session", "--json"], atlas));
		expect({ ...run.data, index: "file" }).toStrictEqual(expected);
		expect(run.data.index).toBe("memory");
		expect(run.meta.warnings).toMatchObject([
			{ code: "index.bypassed", message: expect.stringContaining("newer") },
		]);
		expect(snapshot(m.data)).toStrictEqual(before);
		const human = await m.run(["search", "session"], atlas);
		expect(human.stderr).toContain("warning:");

		const rebuilt = success<IndexRebuild>(await m.run(["index", "rebuild", "--json"], atlas));
		expect(rebuilt.data.index).toBe("file");
		expect(rebuilt.meta.warnings).toMatchObject([{ code: "index.rebuilt" }]);
		expect(
			success<SearchResult>(await m.run(["search", "session", "--json"], atlas)).data.index,
		).toBe("file");
	});

	it("never deletes another program's database: it warns naming the file, and rebuild refuses", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		mkdirSync(m.data, { recursive: true });
		const db = new DatabaseSync(INDEX(m));
		db.exec("CREATE TABLE mine (x); INSERT INTO mine VALUES ('keep me');");
		db.close();
		const before = snapshot(m.data);
		const run = success<SearchResult>(await m.run(["search", "session", "--json"], atlas));
		expect(where(run.data).sort()).toStrictEqual(["ATL-31", "docs/sessions.md"]);
		expect(run.meta.warnings).toMatchObject([
			{ code: "index.bypassed", message: expect.stringContaining(INDEX(m)) },
		]);
		const refused = await m.run(["index", "rebuild", "--json"], atlas);
		expect(refused.code).toBe(6);
		expect(failed(refused).error).toMatchObject({
			code: "store.index_unavailable",
			details: { reason: "foreign" },
			hint: expect.stringContaining("Move it"),
		});
		const status = success<IndexStatus>(await m.run(["index", "status", "--json"], atlas));
		expect(status.data.file.state).toBe("foreign");
		expect(snapshot(m.data)).toStrictEqual(before);
	});

	it("leaves a symbolic link at its path alone, searching in memory", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const elsewhere = join(m.home, "elsewhere.sqlite");
		writeFileSync(elsewhere, "");
		symlinkSync(elsewhere, INDEX(m));
		const run = success<SearchResult>(await m.run(["search", "session", "--json"], atlas));
		expect(run.data.index).toBe("memory");
		expect(run.meta.warnings).toMatchObject([{ code: "index.bypassed" }]);
		expect(readFileSync(elsewhere, "utf8")).toBe("");
	});
});

describe("shipfr index", () => {
	it("reports each project's state without writing, and rebuilds all or one project", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const messy = m.project("messy");
		await m.run(["project", "add"], messy);
		const missing = success<IndexStatus>(await m.run(["index", "status", "--json"], atlas));
		expect(missing.data.file).toMatchObject({ state: "missing", size: null });
		expect(missing.data.fts5).toBe(true);
		expect(missing.data.projects.map((p) => [p.project.key, p.state])).toStrictEqual([
			["ATL", "empty"],
			["MSY", "empty"],
		]);
		expect(existsSync(INDEX(m))).toBe(false);

		await m.run(["search", "x"], atlas);
		appendFileSync(join(atlas, "docs", "sessions.md"), "More.\n");
		const status = success<IndexStatus>(await m.run(["index", "status", "--json"], atlas));
		expect(status.data.file.state).toBe("ok");
		expect(status.data.projects).toMatchObject([
			{ project: { key: "ATL" }, state: "stale", issues: 5, documents: 2, out_of_date: 1 },
			{ project: { key: "MSY" }, state: "empty" },
		]);
		const human = await m.run(["index", "status"], atlas);
		expect(human.stdout).toMatch(
			/ATL {2}Atlas {2}stale {2}5 issues {2}2 documents {2}1 out of date\n/,
		);

		const one = success<IndexRebuild>(
			await m.run(["index", "rebuild", "--project", "MSY", "--json"], atlas),
		);
		expect(one.data.projects.map((p) => p.project.key)).toStrictEqual(["MSY"]);
		const all = await m.run(["index", "rebuild"], atlas);
		expect(all.code).toBe(0);
		expect(all.stdout).toMatch(/^Rebuilt the search index .*index\.sqlite in \d+ ms\.\n/);
		expect(all.stdout).toMatch(/ATL {2}Atlas {2}5 issues, 2 documents/);
		const fresh = success<IndexStatus>(await m.run(["index", "status", "--json"], atlas));
		expect(fresh.data.projects.map((p) => p.state)).toStrictEqual(["fresh", "fresh"]);
	});
});

describe("every client", () => {
	it("answers the same in-process, through the service, over MCP and over HTTP with the token or the cookie", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const queries = ["session", "ATL-42", "zebra", "creme"];
		const inProcess = [];
		for (const query of queries) inProcess.push(await search(m, atlas, query));

		const service = await startService(m);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service record");
		const opened = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!opened.ok) throw new Error(JSON.stringify(opened));
		const signIn = await fetch(opened.data.url, {
			redirect: "manual",
			headers: { connection: "close" },
		});
		await signIn.body?.cancel();
		const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] as string;
		const post = async (route: string, headers: Record<string, string>, body: unknown) => {
			const response = await fetch(`${service.address}${route}`, {
				method: "POST",
				headers: { connection: "close", "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
			});
			return { status: response.status, outcome: (await response.json()) as Outcome<unknown> };
		};
		const browser = { cookie, origin: service.address, "sec-fetch-site": "same-origin" };

		for (const [i, query] of queries.entries()) {
			const expected = inProcess[i];
			const viaService = JSON.parse(
				shipfr(["search", query, "--json"], atlas, m).stdout,
			) as Envelope<SearchResult>;
			expect(viaService.ok && viaService.data, `service: ${query}`).toStrictEqual(expected);
			const mcp = (await mcpCall(m, atlas, "search", { query })) as {
				structuredContent: Envelope<SearchResult & { next_cursor: string | null }>;
			};
			const page = mcp.structuredContent;
			expect(page.ok && { ...page.data, next_cursor: undefined }, `mcp: ${query}`).toStrictEqual({
				...expected,
				next_cursor: undefined,
			});
			const body = { scope: { cwd: atlas }, query };
			const token = await post("/v1/search", { authorization: `Bearer ${record.token}` }, body);
			expect(token.outcome.ok && token.outcome.value, `http token: ${query}`).toStrictEqual(
				expected,
			);
			const fromBrowser = await post("/v1/search", browser, body);
			expect(
				fromBrowser.outcome.ok && fromBrowser.outcome.value,
				`http cookie: ${query}`,
			).toStrictEqual(expected);
		}
		expect((await post("/v1/indexStatus", browser, { scope: { cwd: atlas } })).status).toBe(200);
		expect((await post("/v1/rebuildIndex", browser, { scope: { cwd: atlas } })).status).toBe(403);
		expect(
			(
				await post(
					"/v1/rebuildIndex",
					{ authorization: `Bearer ${record.token}` },
					{ scope: { cwd: atlas } },
				)
			).status,
		).toBe(200);
	});

	it("answers correctly when two processes refresh the index at once", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const env = { PATH: process.env.PATH ?? "", HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" };
		const run = (args: string[]) =>
			new Promise<{ code: number | null; stdout: string }>((resolve) => {
				const child = spawn(process.execPath, [bin, ...args], { cwd: atlas, env });
				let stdout = "";
				child.stdout.on("data", (chunk: Buffer) => {
					stdout += chunk.toString("utf8");
				});
				child.on("close", (code) => resolve({ code, stdout }));
			});
		const warnings = new Set<string>();
		for (let round = 0; round < 6; round += 1) {
			writeFileSync(
				join(atlas, "docs", `round-${round}.md`),
				`# Round ${round}\n\nmarmot${round}\n`,
			);
			const answers = await Promise.all([
				run(["search", `marmot${round}`, "--json"]),
				run(["search", `marmot${round}`, "--all", "--json"]),
				...(round % 2 === 0 ? [run(["index", "rebuild", "--json"])] : []),
			]);
			for (const answer of answers.slice(0, 2)) {
				expect(answer.code).toBe(0);
				const envelope = JSON.parse(answer.stdout) as Envelope<SearchResult>;
				if (!envelope.ok) throw new Error(answer.stdout);
				expect(where(envelope.data)).toStrictEqual([`docs/round-${round}.md`]);
				for (const w of envelope.meta.warnings) warnings.add(`${w.code}: ${w.message}`);
			}
		}
		// What a busy file did, for the record: each search either waited or answered from memory.
		process.stderr.write(
			`concurrent searches: warnings seen: ${[...warnings].join(" | ") || "none"}\n`,
		);
		const after = success<IndexStatus>(await m.run(["index", "status", "--json"], atlas));
		expect(after.data.projects[0]?.state).toBe("fresh");
	});
});
