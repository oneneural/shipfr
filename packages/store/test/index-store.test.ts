import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { IndexEntry, IndexQuery, IndexSession } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createFileSearchIndex, INDEX_FILE, INDEX_SCHEMA_VERSION } from "../src/index.ts";
import { marked, unmarked } from "../src/index-store.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-13.3, ADR 0011: index.sqlite is a projection of the files. The store owns its states (missing, older, newer,
// damaged, foreign, not a file), its schema and its SQL; core decides what goes in it.

const P = "019b3fa1-2ce8-7000-8000-000000000001";
const Q = "019b3fa1-2ce8-7000-8000-000000000002";

function entry(path: string, body: string, extra: Partial<IndexEntry> = {}): IndexEntry {
	const issue = path.endsWith(".md") && !path.includes("/");
	return {
		kind: issue ? "issue" : "document",
		path,
		stamp: `s-${body.length}`,
		id: issue ? path.replace(/-.*$/, "").replace(/^(\w+)(\d)/, "$1-$2") : null,
		idKey: null,
		uid: null,
		status: issue ? "todo" : null,
		mount: issue ? null : "docs",
		title: extra.title ?? path,
		searchable: true,
		links: [],
		blockedBy: [],
		parentUid: null,
		headings: [],
		text: { ref: path, title: extra.title ?? path, labels: "", headings: "", body },
		...extra,
	};
}

/** An entry whose body has these headings, as core indexes them: their texts, one per line. */
function headed(e: IndexEntry, ...headings: string[]): IndexEntry {
	return { ...e, text: { ...e.text, headings: headings.join("\n") } };
}

const query = (text: string, extra: Partial<IndexQuery> = {}): IndexQuery => ({
	projectUids: [P],
	terms: text.split(" ").map((word, i, all) => ({ text: word, prefix: i === all.length - 1 })),
	exact: { idKey: null, uid: null, pathFold: text.toLowerCase() },
	limit: 20,
	offset: 0,
	...extra,
});

async function put(session: IndexSession, ...entries: IndexEntry[]): Promise<void> {
	await session.commit({
		updates: [
			{
				projectUid: P,
				indexedAt: "2026-12-03T00:00:00.000Z",
				put: entries.map((e) => ({ entry: e, expected: null })),
				drop: [],
			},
		],
	});
}

function header(path: string): { id: number; version: number } {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const id = Number(
			(db.prepare("PRAGMA application_id").get() as { application_id: number }).application_id,
		);
		const version = Number(
			(db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
		);
		return { id, version };
	} finally {
		db.close();
	}
}

describe("the index file", () => {
	it("is made 0600 with the FTS5 schema, ShipFR's application id and the schema version", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session).toMatchObject({ mode: "file", notes: [] });
		index.close();
		const path = join(folder, INDEX_FILE);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(header(path)).toStrictEqual({ id: 0x53485049, version: INDEX_SCHEMA_VERSION });
		// A rollback journal: no -wal or -shm files beside it.
		expect(readdirSync(folder).sort()).toStrictEqual([INDEX_FILE]);
		expect((await index.inspect()).fts5).toBe(true);
	});

	it("has FTS5 in this Node's SQLite", () => {
		const db = new DatabaseSync(":memory:");
		expect(() =>
			db.exec("CREATE VIRTUAL TABLE t USING fts5(x, tokenize = 'unicode61 remove_diacritics 2')"),
		).not.toThrow();
		db.close();
	});

	it("removes a stale journal before making a new file", async () => {
		const folder = tempFolder();
		writeFileSync(join(folder, `${INDEX_FILE}-journal`), "stale");
		writeFileSync(join(folder, `${INDEX_FILE}-wal`), "stale");
		const index = createFileSearchIndex(folder);
		await index.open();
		index.close();
		expect(readdirSync(folder).sort()).toStrictEqual([INDEX_FILE]);
	});

	it("replaces a damaged file and says so", async () => {
		const folder = tempFolder();
		writeFileSync(
			join(folder, INDEX_FILE),
			"this is not a database, just text that is long enough".repeat(20),
		);
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.mode).toBe("file");
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "damaged" }]);
		index.close();
		expect(header(join(folder, INDEX_FILE)).version).toBe(INDEX_SCHEMA_VERSION);
	});

	it("empties an older version's file in place and builds it again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const old = new DatabaseSync(path);
		old.exec(
			"CREATE TABLE stuff (x); CREATE VIRTUAL TABLE t USING fts5(y); PRAGMA application_id = 1397248073; PRAGMA user_version = 0;",
		);
		old.close();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		await put(session, entry("docs/a.md", "an import"));
		index.close();
		const db = new DatabaseSync(path, { readOnly: true });
		const tables = (
			db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[]
		).map((t) => t.name);
		db.close();
		expect(tables).not.toContain("stuff");
		expect(tables).toContain("entries");
	});

	it("sets up a file another process has only just made, without calling it an earlier version", async () => {
		const folder = tempFolder();
		// What a racing process leaves for a moment: the empty file it made, before its schema is in.
		writeFileSync(join(folder, INDEX_FILE), "", { mode: 0o600 });
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session).toMatchObject({ mode: "file", notes: [] });
		index.close();
		expect(header(join(folder, INDEX_FILE)).version).toBe(INDEX_SCHEMA_VERSION);
	});

	it("opens many at once on a new file, each answering, none calling it older", async () => {
		const folder = tempFolder();
		const indexes = Array.from({ length: 6 }, () => createFileSearchIndex(folder));
		const sessions = await Promise.all(indexes.map((index) => index.open()));
		for (const session of sessions) {
			expect(session.notes.filter((n) => n.reason === "older")).toStrictEqual([]);
		}
		for (const index of indexes) index.close();
	});

	it("leaves a newer version's file alone, searches in memory, and lets rebuild replace it", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const newer = new DatabaseSync(path);
		newer.exec(
			`PRAGMA application_id = 1397248073; PRAGMA user_version = ${INDEX_SCHEMA_VERSION + 1}; CREATE TABLE future (x);`,
		);
		newer.close();
		const before = readFileSync(path);
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.mode).toBe("memory");
		expect(session.notes).toMatchObject([{ kind: "bypassed", reason: "newer" }]);
		await put(session, entry("docs/a.md", "an import"));
		expect(readFileSync(path)).toStrictEqual(before);
		expect((await index.inspect()).file).toMatchObject({
			state: "newer",
			schema_version: INDEX_SCHEMA_VERSION + 1,
		});

		const rebuilt = await index.open({ rebuild: true });
		expect(rebuilt.mode).toBe("file");
		expect(rebuilt.notes).toMatchObject([{ kind: "rebuilt", reason: "newer" }]);
		index.close();
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});

	it("never deletes another program's database: memory with a warning naming it, and rebuild refuses", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const foreign = new DatabaseSync(path);
		foreign.exec("CREATE TABLE notes (x); INSERT INTO notes VALUES ('mine');");
		foreign.close();
		const before = readFileSync(path);
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.mode).toBe("memory");
		expect(session.notes).toMatchObject([
			{ kind: "bypassed", reason: "foreign", message: expect.stringContaining(path) },
		]);
		await expect(index.open({ rebuild: true })).rejects.toMatchObject({
			error: {
				code: "store.index_unavailable",
				details: { reason: "foreign" },
				hint: expect.stringContaining("Move it"),
			},
		});
		expect((await index.inspect()).file.state).toBe("foreign");
		index.close();
		expect(readFileSync(path)).toStrictEqual(before);
	});

	it.each([
		[
			"a symbolic link",
			(path: string, folder: string) => {
				writeFileSync(join(folder, "target"), "x");
				symlinkSync(join(folder, "target"), path);
			},
		],
		["a folder", (path: string) => mkdirSync(path)],
	])("leaves %s at its path alone and searches in memory", async (_name, make) => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		make(path, folder);
		const before = snapshot(folder);
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session).toMatchObject({
			mode: "memory",
			notes: [{ kind: "bypassed", reason: "not_a_file" }],
		});
		await expect(index.open({ rebuild: true })).rejects.toBeInstanceOf(PortFailure);
		expect((await index.inspect()).file.state).toBe("not_a_file");
		index.close();
		expect(snapshot(folder)).toStrictEqual(before);
	});

	it("opens again when the file is deleted while open", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		await put(await index.open(), entry("docs/a.md", "an import"));
		rmSync(join(folder, INDEX_FILE));
		const session = await index.open();
		expect(session.mode).toBe("file");
		expect(await session.stamps(P)).toStrictEqual(new Map());
		index.close();
		expect(existsSync(join(folder, INDEX_FILE))).toBe(true);
	});

	it("inspects without creating, changing or repairing anything", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		expect((await index.inspect()).file).toMatchObject({ state: "missing", size: null });
		expect(readdirSync(folder)).toStrictEqual([]);

		await put(await index.open(), entry("docs/a.md", "an import"));
		index.close();
		const before = snapshot(folder);
		const seen = await createFileSearchIndex(folder).inspect();
		expect(seen.file).toMatchObject({ state: "ok", schema_version: INDEX_SCHEMA_VERSION });
		expect(seen.projects.get(P)?.stamps).toStrictEqual(new Map([["document:docs/a.md", "s-9"]]));
		expect(snapshot(folder)).toStrictEqual(before);

		writeFileSync(join(folder, INDEX_FILE), "garbage".repeat(200));
		const damaged = snapshot(folder);
		expect((await createFileSearchIndex(folder).inspect()).file.state).toBe("damaged");
		expect(snapshot(folder)).toStrictEqual(damaged);
	});

	it("says busy when another process holds the file past the timeout", async () => {
		const folder = tempFolder();
		const first = createFileSearchIndex(folder);
		await first.open();
		first.close();
		const holder = new DatabaseSync(join(folder, INDEX_FILE));
		holder.exec("BEGIN EXCLUSIVE");
		try {
			const index = createFileSearchIndex(folder, { busyTimeoutMs: 50 });
			const session = await index.open();
			// The open itself may find it busy (memory) or a write may (store.locked); either way nothing waits long.
			if (session.mode === "file") {
				await expect(put(session, entry("docs/a.md", "x"))).rejects.toMatchObject({
					error: { code: "store.locked" },
				});
			} else {
				expect(session.notes).toMatchObject([{ kind: "bypassed", reason: "busy" }]);
			}
			index.close();
		} finally {
			holder.exec("ROLLBACK");
			holder.close();
		}
	});
});

describe("writes and queries", () => {
	it("applies a change only where the index still has what the search saw", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		await put(session, entry("docs/a.md", "first"));
		const update = (body: string, expected: string | null) =>
			session.commit({
				updates: [
					{
						projectUid: P,
						indexedAt: "2026-12-03T00:00:01.000Z",
						put: [{ entry: entry("docs/a.md", body, { stamp: body }), expected }],
						drop: [],
					},
				],
			});
		await update("stale", null); // expected none, but one is there: skipped
		expect(await session.stamps(P)).toStrictEqual(new Map([["document:docs/a.md", "s-5"]]));
		await update("newer", "s-5");
		expect(await session.stamps(P)).toStrictEqual(new Map([["document:docs/a.md", "newer"]]));
		await session.commit({
			updates: [
				{
					projectUid: P,
					indexedAt: "x",
					put: [],
					drop: [{ key: "document:docs/a.md", expected: "old" }],
				},
			],
		});
		expect((await session.stamps(P)).size).toBe(1);
		await session.commit({
			updates: [
				{
					projectUid: P,
					indexedAt: "x",
					put: [],
					drop: [{ key: "document:docs/a.md", expected: "newer" }],
				},
			],
		});
		expect((await session.stamps(P)).size).toBe(0);
		index.close();
	});

	it("answers exact paths first, then text best first, with highlighted snippets, within the projects asked", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		await put(
			session,
			entry("docs/import.md", "Nothing here mentions it twice.", { title: "Importing data" }),
			entry(
				"docs/other.md",
				"A long body that, somewhere in   the\nmiddle, talks about an interrupted café import.",
			),
			entry("docs/unsearchable.md", "import", { searchable: false }),
		);
		await session.commit({
			updates: [
				{
					projectUid: Q,
					indexedAt: "x",
					put: [{ entry: entry("docs/q.md", "import in another project"), expected: null }],
					drop: [],
				},
			],
		});
		const answer = await session.commit({ updates: [], query: query("import") });
		expect(answer?.rows.map((r) => r.path)).toStrictEqual(["docs/import.md", "docs/other.md"]);
		expect(answer?.total).toBe(2);
		const other = answer?.rows[1];
		// The whole body as indexed, white space kept, for core to cut the snippet from.
		expect(other?.matches?.body.text).toBe(
			"A long body that, somewhere in   the\nmiddle, talks about an interrupted café import.",
		);
		const [start, end] = other?.matches?.body.highlights[0] ?? [0, 0];
		expect(other?.matches?.body.text.slice(start, end)).toBe("import");
		expect(answer?.rows[0]?.matches?.title.highlights).toStrictEqual([[0, 9]]);

		const cafe = await session.commit({ updates: [], query: query("cafe") });
		expect(cafe?.rows.map((r) => r.path)).toStrictEqual(["docs/other.md"]);

		const exact = await session.commit({ updates: [], query: query("DOCS/OTHER.md") });
		expect(exact?.exact.map((r) => r.path)).toStrictEqual(["docs/other.md"]);
		expect(exact?.exact[0]?.matches).toBeNull();

		const both = await session.commit({
			updates: [],
			query: query("import", { projectUids: [P, Q] }),
		});
		expect(both?.total).toBe(3);
		index.close();
	});

	it("treats every query term as text, whatever it holds", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		await put(session, entry("docs/a.md", 'say "NEAR" AND OR NOT * a:b'));
		for (const text of ['"', "NEAR(", "AND", "*", "a:b", "'; DROP TABLE entries; --", "x"]) {
			const answer = await session.commit({
				updates: [],
				query: { ...query("x"), terms: [{ text, prefix: true }] },
			});
			expect(answer).not.toBeNull();
		}
		expect((await session.stamps(P)).size).toBe(1);
		index.close();
	});

	it("counts and forgets projects", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		await put(session, entry("ATL1-one.md", "x"), entry("docs/a.md", "y"));
		expect(await session.count(P)).toStrictEqual({ issues: 1, documents: 1 });
		await session.commit({ keepOnly: [Q], updates: [] });
		expect(await session.count(P)).toStrictEqual({ issues: 0, documents: 0 });
		await put(session, entry("docs/a.md", "y"));
		await session.commit({ clear: "all", updates: [] });
		expect((await index.inspect()).projects.size).toBe(0);
		index.close();
	});
});

describe("links (SHIP-13.4)", () => {
	it("keeps each issue's links with it: replaced with the entry, dropped with it, cleared with its project", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		await put(
			session,
			entry("ATL1-one.md", "x", { links: ["docs/a.md", "docs/cafe\u0301.md"], uid: "u1" }),
			entry("ATL2-two.md", "y", { links: ["docs/a.md"] }),
			entry("docs/a.md", "z"),
		);
		const links = await index.issueLinks(P);
		expect(links?.get("ATL1-one.md")).toStrictEqual({
			stamp: "s-1",
			id: "ATL-1",
			uid: "u1",
			title: "ATL1-one.md",
			status: "todo",
			links: ["docs/a.md", "docs/café.md"],
			blockedBy: [],
			parentUid: null,
		});
		expect(links?.get("ATL2-two.md")?.links).toStrictEqual(["docs/a.md"]);
		expect(links?.has("docs/a.md")).toBe(false);

		await session.commit({
			updates: [
				{
					projectUid: P,
					indexedAt: "2026-12-03T00:00:00.000Z",
					put: [{ entry: entry("ATL1-one.md", "xx", { links: [] }), expected: "s-1" }],
					drop: [{ key: "issue:ATL2-two.md", expected: "s-1" }],
				},
			],
		});
		const after = await index.issueLinks(P);
		expect([...(after?.keys() ?? [])]).toStrictEqual(["ATL1-one.md"]);
		expect(after?.get("ATL1-one.md")?.links).toStrictEqual([]);
		const db = new DatabaseSync(join(folder, INDEX_FILE), { readOnly: true });
		const count = (): number =>
			Number((db.prepare("SELECT count(*) AS n FROM links").get() as { n: number }).n);
		expect(count()).toBe(0);
		await put(session, entry("ATL3-three.md", "x", { links: ["docs/a.md"] }));
		expect(count()).toBe(1);
		await session.commit({ clear: [P], updates: [] });
		expect(count()).toBe(0);
		db.close();
		index.close();
	});

	it("reads links without creating, changing or repairing anything; null with no usable file", async () => {
		const folder = tempFolder();
		expect(await createFileSearchIndex(folder).issueLinks(P)).toBeNull();
		expect(readdirSync(folder)).toStrictEqual([]);

		const index = createFileSearchIndex(folder);
		await put(await index.open(), entry("ATL1-one.md", "x", { links: ["docs/a.md"] }));
		index.close();
		const before = snapshot(folder);
		expect((await createFileSearchIndex(folder).issueLinks(P))?.size).toBe(1);
		expect(await createFileSearchIndex(folder).issueLinks(Q)).toStrictEqual(new Map());
		expect(snapshot(folder)).toStrictEqual(before);

		writeFileSync(join(folder, INDEX_FILE), "garbage".repeat(200));
		const damaged = snapshot(folder);
		expect(await createFileSearchIndex(folder).issueLinks(P)).toBeNull();
		expect(snapshot(folder)).toStrictEqual(damaged);
	});

	it("takes a version 1 index (no links) for an older one: emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const v1 = new DatabaseSync(path);
		v1.exec(
			"CREATE TABLE projects (uid TEXT PRIMARY KEY, indexed_at TEXT NOT NULL); CREATE TABLE entries (id INTEGER PRIMARY KEY); PRAGMA application_id = 1397248073; PRAGMA user_version = 1;",
		);
		v1.close();
		expect(INDEX_SCHEMA_VERSION).toBe(6);
		expect(await createFileSearchIndex(folder).issueLinks(P)).toBeNull();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		await put(session, entry("ATL1-one.md", "x", { links: ["docs/a.md"] }));
		expect((await index.issueLinks(P))?.get("ATL1-one.md")?.links).toStrictEqual(["docs/a.md"]);
		index.close();
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});
});

describe("the lookup by UID (SHIP-300.3)", () => {
	it("keeps each issue's blocked_by and parent_uid, replaced with the entry", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		await put(
			session,
			entry("ATL1-one.md", "x", { uid: "u1", blockedBy: ["u2", "u3"] }),
			entry("ATL2-two.md", "y", { uid: "u2", parentUid: "u1" }),
			entry("docs/a.md", "z"),
		);
		const rows = await index.issueLinks(P);
		expect(rows?.get("ATL1-one.md")).toMatchObject({ blockedBy: ["u2", "u3"], parentUid: null });
		expect(rows?.get("ATL2-two.md")).toMatchObject({ blockedBy: [], parentUid: "u1" });
		await session.commit({
			updates: [
				{
					projectUid: P,
					indexedAt: "2026-12-05T00:00:00.000Z",
					put: [{ entry: entry("ATL1-one.md", "xx", { uid: "u1" }), expected: "s-1" }],
					drop: [],
				},
			],
		});
		expect((await index.issueLinks(P))?.get("ATL1-one.md")?.blockedBy).toStrictEqual([]);
		index.close();
	});

	it("leaves out a row whose blocked_by can't be read, so that file is read instead", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		await put(
			await index.open(),
			entry("ATL1-one.md", "x", { uid: "u1" }),
			entry("ATL2-two.md", "y", { uid: "u2" }),
		);
		index.close();
		const db = new DatabaseSync(join(folder, INDEX_FILE));
		db.prepare("UPDATE entries SET blocked_by = ? WHERE path = ?").run("[1, 2", "ATL1-one.md");
		db.prepare("UPDATE entries SET blocked_by = ? WHERE path = ?").run("[1]", "ATL2-two.md");
		db.close();
		expect([...((await createFileSearchIndex(folder).issueLinks(P))?.keys() ?? [])]).toStrictEqual(
			[],
		);
	});

	it("takes a version 3 index (no blocked_by) for an older one: unusable for reads, emptied by the next open", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const v3 = new DatabaseSync(path);
		v3.exec(
			"CREATE TABLE projects (uid TEXT PRIMARY KEY, indexed_at TEXT NOT NULL); CREATE TABLE entries (id INTEGER PRIMARY KEY, project_uid TEXT, kind TEXT, path TEXT, stamp TEXT); PRAGMA application_id = 1397248073; PRAGMA user_version = 3;",
		);
		v3.close();
		expect(await createFileSearchIndex(folder).issueLinks(P)).toBeNull();
		const session = await createFileSearchIndex(folder).open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});
});

describe("ranking and snippets (SHIP-311.1)", () => {
	it("ranks the ID, path or title first, then headings and labels, then the rest, more links first between equals", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		await put(
			session,
			entry("docs/body.md", "recovery recovery recovery", { title: "Body" }),
			headed(
				entry("docs/heading.md", "Recovery\nSteps to follow.", { title: "Heading" }),
				"Recovery",
			),
			entry("docs/title.md", "Nothing.", { title: "Recovery guide" }),
			entry("docs/linked.md", "recovery once", { title: "Linked" }),
			entry("ATL1-plain.md", "recovery once and then a few more words", {
				uid: "u1",
				title: "Plain",
			}),
			entry("ATL2-linked.md", "recovery once", {
				uid: "u2",
				title: "Linked issue",
				links: ["docs/linked.md"],
				blockedBy: ["u3"],
			}),
			entry("ATL3-blocker.md", "recovery once", { uid: "u3", title: "Blocker" }),
			entry("ATL4-labelled.md", "recovery mentioned", {
				uid: "u4",
				title: "Labelled",
				links: ["docs/elsewhere.md"],
				text: {
					ref: "ATL-4",
					title: "Labelled",
					labels: "recovery",
					headings: "",
					body: "recovery mentioned",
				},
			}),
		);
		const answer = await session.commit({ updates: [], query: query("recovery") });
		expect(answer?.rows.map((r) => r.path)).toStrictEqual([
			"docs/title.md",
			// Headings and labels, the more linked first.
			"ATL4-labelled.md",
			"docs/heading.md",
			// The rest: 2 links (a document and a blocker), then 1 each (blocks ATL-2, linked by ATL-2), then none.
			"ATL2-linked.md",
			"ATL3-blocker.md",
			"docs/linked.md",
			"docs/body.md",
			"ATL1-plain.md",
		]);

		// Every word must be in the title for the title's rank: "guide" only in a body is the rest.
		await put(session, entry("docs/split.md", "the guide", { title: "Recovery" }));
		const two = await session.commit({ updates: [], query: query("recovery guide") });
		expect(two?.rows.map((r) => r.path)).toStrictEqual(["docs/title.md", "docs/split.md"]);
		index.close();
	});

	it("pages the whole answer, exact rows first, and marks only the rows of the page", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		await put(session, ...["a", "b", "c", "d", "e"].map((n) => entry(`docs/${n}.md`, "common")));
		const page = async (offset: number, limit: number) => {
			const answer = await session.commit({
				updates: [],
				query: {
					...query("common", { offset, limit }),
					exact: { idKey: null, uid: null, pathFold: "docs/c.md" },
				},
			});
			return {
				exact: answer?.exact.map((r) => r.path),
				rows: answer?.rows.map((r) => r.path),
				total: answer?.total,
			};
		};
		expect(await page(0, 2)).toStrictEqual({ exact: ["docs/c.md"], rows: ["docs/a.md"], total: 4 });
		expect(await page(1, 2)).toStrictEqual({
			exact: ["docs/c.md"],
			rows: ["docs/a.md", "docs/b.md"],
			total: 4,
		});
		expect(await page(3, 5)).toStrictEqual({
			exact: ["docs/c.md"],
			rows: ["docs/d.md", "docs/e.md"],
			total: 4,
		});
		expect(await page(0, 1)).toStrictEqual({ exact: ["docs/c.md"], rows: [], total: 4 });
		index.close();
	});

	it("gives back each row's headings and its whole body marked", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		const body = `Intro\n${"word ".repeat(300)}\nThe backup is here.`;
		const at = body.indexOf("The backup");
		await put(session, {
			...headed(entry("docs/long.md", body), "Intro"),
			headings: [{ at: 0, end: 5, text: "Intro" }],
		});
		const answer = await session.commit({ updates: [], query: query("backup") });
		const row = answer?.rows[0];
		expect(row?.headings).toStrictEqual([{ at: 0, end: 5, text: "Intro" }]);
		expect(row?.matches?.body).toStrictEqual({ text: body, highlights: [[at + 4, at + 10]] });
		expect(row?.head).toBe(body.slice(0, 400));
		index.close();
	});

	it("takes a version 5 index (bodies with their syntax, no headings) for an older one: emptied by the next open", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const v5 = new DatabaseSync(path);
		v5.exec(
			"CREATE TABLE projects (uid TEXT PRIMARY KEY, indexed_at TEXT NOT NULL); CREATE TABLE entries (id INTEGER PRIMARY KEY, project_uid TEXT, kind TEXT, path TEXT, stamp TEXT); CREATE VIRTUAL TABLE texts USING fts5(ref, title, labels, body); PRAGMA application_id = 1397248073; PRAGMA user_version = 5;",
		);
		v5.close();
		expect(await createFileSearchIndex(folder).issueLinks(P)).toBeNull();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		await put(session, headed(entry("docs/a.md", "Recovery\nsteps"), "Recovery"));
		const answer = await session.commit({ updates: [], query: query("recovery") });
		expect(answer?.rows.map((r) => r.path)).toStrictEqual(["docs/a.md"]);
		index.close();
		expect(header(path).version).toBe(6);
	});
});

describe("unmarked", () => {
	it("turns the markers into ranges, keeping the text as indexed", () => {
		expect(unmarked("a  \u{e000}big\u{e001}\n\tdeal \u{e000}x\u{e001}")).toStrictEqual({
			text: "a  big\n\tdeal x",
			highlights: [
				[3, 6],
				[13, 14],
			],
		});
		expect(unmarked("")).toStrictEqual({ text: "", highlights: [] });
	});
});

describe("marked", () => {
	it("turns the markers into ranges on one line", () => {
		expect(marked("a  big\n\tdeal x")).toStrictEqual({
			text: "a big deal x",
			highlights: [
				[2, 5],
				[11, 12],
			],
		});
		expect(marked("")).toStrictEqual({ text: "", highlights: [] });
	});
});

describe("comments (SHIP-300.4, ADR 0021)", () => {
	it("takes a version 4 index (no comment columns) for an older one: emptied by the next open", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const v4 = new DatabaseSync(path);
		v4.exec(
			"CREATE TABLE projects (uid TEXT PRIMARY KEY, indexed_at TEXT NOT NULL); CREATE TABLE entries (id INTEGER PRIMARY KEY, project_uid TEXT, kind TEXT, path TEXT, stamp TEXT); PRAGMA application_id = 1397248073; PRAGMA user_version = 4;",
		);
		v4.close();
		const session = await createFileSearchIndex(folder).open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});

	it("answers a comment's words with its issue's ID and title, its author and its time", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		await put(
			session,
			entry("ATL1-one.md", "the issue", { uid: "u-1", title: "Sign in", id: "ATL-1" }),
			entry("ATL-1-c1.md", "the mail provider is flaky", {
				kind: "comment",
				id: "ATL-1-c1",
				uid: "c-1",
				status: null,
				mount: null,
				title: null,
				parentUid: "u-1",
				actor: "dana",
				createdAt: "2026-12-05T03:00:00Z",
			}),
		);
		const answer = await session.commit({ updates: [], query: query("flaky") });
		expect(answer?.rows).toMatchObject([
			{
				kind: "comment",
				path: "ATL-1-c1.md",
				id: "ATL-1-c1",
				comment: {
					issueUid: "u-1",
					issueId: "ATL-1",
					issueTitle: "Sign in",
					actor: "dana",
					createdAt: "2026-12-05T03:00:00Z",
				},
			},
		]);
		index.close();
	});
});
