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
import type { IndexEntry, IndexFilter, IndexQuery, IndexSession } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { expectMode } from "../../../test/private.ts";
import { skipped } from "../../../test/skips.ts";
import { createFileSearchIndex, INDEX_FILE, INDEX_SCHEMA_VERSION } from "../src/index.ts";
import { LINKS, marked, unmarked } from "../src/index-store.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-13.3, ADR 0011: index.sqlite is a projection of the files. The store owns its states (missing, older, newer,
// damaged, foreign, not a file), its schema and its SQL; core decides what goes in it.

const P = "019b3fa1-2ce8-7000-8000-000000000001";
const Q = "019b3fa1-2ce8-7000-8000-000000000002";

/** Why the test that deletes an open index is skipped here; the one after it covers what Windows does instead. */
const NO_OPEN_DELETE =
	process.platform === "win32" ? "Windows deletes no file SQLite holds open" : undefined;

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
		bodyLinks: [],
		wikiLinks: [],
		blockedBy: [],
		parentUid: null,
		headings: [],
		text: { ref: path, title: extra.title ?? path, labels: "", headings: "", body },
		issueType: null,
		assignee: null,
		labels: [],
		place: null,
		unread: [],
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

function pragmaOf(db: DatabaseSync, name: string): unknown {
	return Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0];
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
		expectMode(path, 0o600);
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

	it.skipIf(NO_OPEN_DELETE !== undefined)(
		skipped("opens again when the file is deleted while open", NO_OPEN_DELETE),
		async () => {
			const folder = tempFolder();
			const index = createFileSearchIndex(folder);
			await put(await index.open(), entry("docs/a.md", "an import"));
			rmSync(join(folder, INDEX_FILE));
			const session = await index.open();
			expect(session.mode).toBe("file");
			expect(await session.stamps(P)).toStrictEqual(new Map());
			index.close();
			expect(existsSync(join(folder, INDEX_FILE))).toBe(true);
		},
	);

	// The service keeps the file open, and Windows deletes no open file: a rebuild must empty it in place on the handle
	// it holds, never delete it and make it again (ADR 0036, SHIP-364.8).
	it("rebuilds the file it holds open in place, the same file, never deleted and made again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const index = createFileSearchIndex(folder);
		await put(await index.open(), entry("docs/a.md", "an import"));
		const held = statSync(path);
		const rebuild = await index.open({ rebuild: true });
		expect(rebuild.mode).toBe("file");
		expect(rebuild.notes).toStrictEqual([]);
		await rebuild.commit({ clear: "all", updates: [] });
		await put(rebuild, entry("docs/b.md", "an export"));
		const after = statSync(path);
		expect([after.dev, after.ino]).toStrictEqual([held.dev, held.ino]);
		expect([...(await rebuild.stamps(P)).keys()]).toStrictEqual(["document:docs/b.md"]);
		index.close();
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
			bodyLinks: [],
			bodyLinkLines: [],
			wikiLinks: [],
			wikiLinkLines: [],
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
		expect(INDEX_SCHEMA_VERSION).toBe(INDEX_SCHEMA_VERSION);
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

describe("wiki links (SHIP-330.2, ADR 0027)", () => {
	it("keeps each body's wiki targets raw, as rows of kind wiki, beside its other links", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		await put(
			await index.open(),
			entry("ATL1-one.md", "x", {
				bodyLinks: [{ path: "docs/a.md", line: 2 }],
				wikiLinks: [
					{ target: "decision-34", line: 3 },
					{ target: "Cafe\u0301 notes", line: 4 },
				],
			}),
			entry("docs/a.md", "z", { title: "A", wikiLinks: [{ target: "docs/a.md", line: 1 }] }),
		);
		expect((await index.issueLinks(P))?.get("ATL1-one.md")).toMatchObject({
			bodyLinks: ["docs/a.md"],
			bodyLinkLines: [2],
			wikiLinks: ["decision-34", "Café notes"],
			wikiLinkLines: [3, 4],
		});
		expect((await index.documentLinks(P))?.get("docs/a.md")).toStrictEqual({
			stamp: "s-1",
			title: "A",
			bodyLinks: [],
			bodyLinkLines: [],
			wikiLinks: ["docs/a.md"],
			wikiLinkLines: [1],
		});
		const db = new DatabaseSync(join(folder, INDEX_FILE), { readOnly: true });
		expect(
			db
				.prepare("SELECT kind, path, line FROM links ORDER BY rowid")
				.all()
				.map((row) => ({ ...row })),
		).toStrictEqual([
			{ kind: "body", path: "docs/a.md", line: 2 },
			{ kind: "wiki", path: "decision-34", line: 3 },
			{ kind: "wiki", path: "Café notes", line: 4 },
			{ kind: "wiki", path: "docs/a.md", line: 1 },
		]);
		db.close();
		index.close();
	});

	it("takes a version 8 index, built before wiki links, for an older one: emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		await put(await first.open(), entry("docs/a.md", "z", { title: "A" }));
		first.close();
		const v8 = new DatabaseSync(path);
		v8.exec("PRAGMA user_version = 8;");
		v8.close();
		expect(await createFileSearchIndex(folder).documentLinks(P)).toBeNull();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(await session.stamps(P)).toStrictEqual(new Map());
		index.close();
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});
});

describe("link lines (SHIP-330.3, ADR 0027)", () => {
	it("takes a version 9 index, whose link lines counted from the body, for an older one: emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		await put(
			await first.open(),
			entry("docs/a.md", "z", { title: "A", bodyLinks: [{ path: "docs/b.md", line: 2 }] }),
		);
		first.close();
		const v9 = new DatabaseSync(path);
		v9.exec("PRAGMA user_version = 9;");
		v9.close();
		expect(await createFileSearchIndex(folder).documentLinks(P)).toBeNull();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(await session.stamps(P)).toStrictEqual(new Map());
		index.close();
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});
});

describe("archived documents (SHIP-330.5, ADR 0027)", () => {
	it("takes a version 10 index, which keeps no archived_at, for an older one: emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		await put(await first.open(), entry("docs/a.md", "z", { title: "A" }));
		first.close();
		const v10 = new DatabaseSync(path);
		v10.exec("PRAGMA user_version = 10;");
		v10.close();
		expect(await createFileSearchIndex(folder).documentLinks(P)).toBeNull();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(await session.stamps(P)).toStrictEqual(new Map());
		index.close();
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});
});

describe("secrets (SHIP-346.4, ADR 0033)", () => {
	// Planted values, joined at run time so the source never holds one whole. Neither is a real credential.
	const github = ["gh", "p_", "Zx9".repeat(12)].join("");
	const token = ["Lq7", "Vb2".repeat(8), "Tq"].join("");

	/** Every text column the index keeps, from every table, as one string. */
	function stored(path: string): string {
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			return ["entries", "links", "texts"]
				.map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()))
				.join("\n");
		} finally {
			db.close();
		}
	}

	it("keeps no secret in any column, so no search finds one and no snippet shows one", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder, { credentials: { live: () => [token] } });
		const session = await index.open();
		const body = `Deploy notes.\n\nUse ${github} for the deploy, or ${token}.\n`;
		await put(
			session,
			entry("docs/deploy.md", body, {
				title: `Deploy ${github}`,
				assignee: github,
				labels: [github],
				links: [`docs/${github}.md`],
				bodyLinks: [{ path: `docs/${token}.md`, line: 3 }],
				wikiLinks: [{ target: github, line: 3 }],
				headings: [{ at: 0, end: 4, text: `Key ${token}` }],
				text: {
					ref: "docs/deploy.md",
					title: `Deploy ${github}`,
					labels: github,
					headings: `Key ${token}`,
					body,
				},
			}),
		);
		const all = stored(join(folder, INDEX_FILE));
		expect(all).toContain("Deploy notes.");
		expect(all).not.toContain(github);
		expect(all).not.toContain(token);
		expect(all).not.toContain("Zx9Zx9");

		for (const term of [github, github.slice(0, 10), token, "Zx9Zx9Zx9"]) {
			const answer = await session.commit({ updates: [], query: query(term) });
			if (answer?.total !== 0) expect({ term, answer }).toBe("no match");
		}
		const deploy = await session.commit({ updates: [], query: query("deploy") });
		expect(deploy?.total).toBe(1);
		const text = JSON.stringify(deploy?.rows);
		expect(text).not.toContain(github);
		expect(text).not.toContain(token);
		// Masked to the same length, so a snippet's highlights stay where they were.
		expect(deploy?.rows[0]?.matches?.body.text).toBe(
			body.replace(github, "•".repeat(github.length)).replace(token, "•".repeat(token.length)),
		);
		index.close();
	});

	it("leaves no byte of a version 11 index's text in the file once it is built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		// A version 11 index kept the token as written: here, an index that doesn't know it as a credential.
		const first = createFileSearchIndex(folder);
		await put(
			await first.open(),
			entry("docs/deploy.md", `Deploy with ${token} today.`, { title: `Key ${token}` }),
		);
		first.close();
		expect(readFileSync(path).includes(token)).toBe(true);
		const v11 = new DatabaseSync(path);
		v11.exec("PRAGMA user_version = 11;");
		v11.close();
		const index = createFileSearchIndex(folder, { credentials: { live: () => [token] } });
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		index.close();
		expect(readFileSync(path).includes(token)).toBe(false);
		expect(readFileSync(path).includes("Deploy with")).toBe(false);
	});

	it("leaves no byte of an entry a version 11 index had already dropped, on its free pages", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		const session = await first.open();
		// A large entry holding the token, then padding after it, then the entry dropped: its pages are free, not gone.
		const big = `Deploy with ${token} today.\n${"Plain words for a long page. ".repeat(600)}`;
		await put(session, entry("docs/deploy.md", big, { stamp: "big" }));
		for (let i = 0; i < 30; i++) {
			await put(session, entry(`docs/pad-${i}.md`, `Padding ${i}. ${"More words. ".repeat(80)}`));
		}
		await session.commit({
			updates: [
				{
					projectUid: P,
					indexedAt: "x",
					put: [],
					drop: [{ key: "document:docs/deploy.md", expected: "big" }],
				},
			],
		});
		first.close();
		const v11 = new DatabaseSync(path);
		const free = Number(pragmaOf(v11, "freelist_count"));
		v11.exec("PRAGMA user_version = 11;");
		v11.close();
		expect(free).toBeGreaterThan(0);
		expect(readFileSync(path).includes(token)).toBe(true);

		const index = createFileSearchIndex(folder, { credentials: { live: () => [token] } });
		expect((await index.open()).notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		index.close();
		expect(readFileSync(path).includes(token)).toBe(false);
		expect(readFileSync(path).includes("Plain words")).toBe(false);
	});

	it("takes a version 11 index, which kept secrets, for an older one: emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		await put(await first.open(), entry("docs/a.md", "z", { title: "A" }));
		first.close();
		const v11 = new DatabaseSync(path);
		v11.exec("PRAGMA user_version = 11;");
		v11.close();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(await session.stamps(P)).toStrictEqual(new Map());
		index.close();
		expect(INDEX_SCHEMA_VERSION).toBeGreaterThanOrEqual(12);
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});
});

describe("a fork's links (ADR 0037, C6)", () => {
	it("takes a version 12 index, which split links by the file's project, for an older one: emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		await put(await first.open(), entry("docs/a.md", "z", { title: "A" }));
		first.close();
		const v12 = new DatabaseSync(path);
		v12.exec("PRAGMA user_version = 12;");
		v12.close();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(await session.stamps(P)).toStrictEqual(new Map());
		index.close();
		expect(INDEX_SCHEMA_VERSION).toBe(13);
		expect(header(path).version).toBe(13);
	});
});

describe("body links (SHIP-330.1, ADR 0027)", () => {
	it("keeps each body's links apart from an issue's documents, with their lines, replaced with the entry", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		await put(
			session,
			entry("ATL1-one.md", "x", {
				links: ["docs/a.md"],
				bodyLinks: [
					{ path: "docs/a.md", line: 3 },
					{ path: "docs/cafe\u0301.md", line: 5 },
				],
			}),
			entry("docs/a.md", "z", { title: "A", bodyLinks: [{ path: "docs/b.md", line: 1 }] }),
			entry("docs/b.md", "zz", { title: "B" }),
		);
		const issues = await index.issueLinks(P);
		expect(issues?.get("ATL1-one.md")).toMatchObject({
			links: ["docs/a.md"],
			bodyLinks: ["docs/a.md", "docs/café.md"],
			bodyLinkLines: [3, 5],
		});
		expect(await index.documentLinks(P)).toStrictEqual(
			new Map([
				[
					"docs/a.md",
					{
						stamp: "s-1",
						title: "A",
						bodyLinks: ["docs/b.md"],
						bodyLinkLines: [1],
						wikiLinks: [],
						wikiLinkLines: [],
					},
				],
				[
					"docs/b.md",
					{
						stamp: "s-2",
						title: "B",
						bodyLinks: [],
						bodyLinkLines: [],
						wikiLinks: [],
						wikiLinkLines: [],
					},
				],
			]),
		);
		const db = new DatabaseSync(join(folder, INDEX_FILE), { readOnly: true });
		expect(
			db
				.prepare("SELECT kind, path, line FROM links ORDER BY rowid")
				.all()
				.map((row) => ({ ...row })),
		).toStrictEqual([
			{ kind: "documents", path: "docs/a.md", line: null },
			{ kind: "body", path: "docs/a.md", line: 3 },
			{ kind: "body", path: "docs/café.md", line: 5 },
			{ kind: "body", path: "docs/b.md", line: 1 },
		]);
		db.close();

		await session.commit({
			updates: [
				{
					projectUid: P,
					indexedAt: "2026-12-06T00:00:00.000Z",
					put: [{ entry: entry("docs/a.md", "zzz", { title: "A" }), expected: "s-1" }],
					drop: [{ key: "document:docs/b.md", expected: "s-2" }],
				},
			],
		});
		expect(await index.documentLinks(P)).toStrictEqual(
			new Map([
				[
					"docs/a.md",
					{
						stamp: "s-3",
						title: "A",
						bodyLinks: [],
						bodyLinkLines: [],
						wikiLinks: [],
						wikiLinkLines: [],
					},
				],
			]),
		);
		index.close();
	});

	it("reads document links without creating, changing or repairing anything; null with no usable file", async () => {
		const folder = tempFolder();
		expect(await createFileSearchIndex(folder).documentLinks(P)).toBeNull();
		expect(readdirSync(folder)).toStrictEqual([]);
		const index = createFileSearchIndex(folder);
		await put(
			await index.open(),
			entry("docs/a.md", "z", { bodyLinks: [{ path: "docs/b.md", line: 2 }] }),
		);
		index.close();
		const before = snapshot(folder);
		expect(
			(await createFileSearchIndex(folder).documentLinks(P))?.get("docs/a.md")?.bodyLinks,
		).toStrictEqual(["docs/b.md"]);
		expect(await createFileSearchIndex(folder).documentLinks(Q)).toStrictEqual(new Map());
		expect(snapshot(folder)).toStrictEqual(before);
		writeFileSync(join(folder, INDEX_FILE), "garbage".repeat(200));
		expect(await createFileSearchIndex(folder).documentLinks(P)).toBeNull();
	});

	it("takes a version 7 index (links without a kind) for an older one: unusable for reads, emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		await put(await first.open(), entry("ATL1-one.md", "x", { links: ["docs/a.md"] }));
		first.close();
		const v7 = new DatabaseSync(path);
		v7.exec(
			"DROP TABLE links; CREATE TABLE links (entry_id INTEGER NOT NULL, path TEXT NOT NULL, UNIQUE (entry_id, path)); PRAGMA user_version = 7;",
		);
		v7.close();
		expect(await createFileSearchIndex(folder).issueLinks(P)).toBeNull();
		expect(await createFileSearchIndex(folder).documentLinks(P)).toBeNull();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(await session.stamps(P)).toStrictEqual(new Map());
		await put(session, entry("docs/a.md", "z", { bodyLinks: [{ path: "docs/b.md", line: 1 }] }));
		expect((await index.documentLinks(P))?.get("docs/a.md")?.bodyLinks).toStrictEqual([
			"docs/b.md",
		]);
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
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		index.close();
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

	it("counts links from the link's own index, never by walking the project's entries for each match (SHIP-148)", async () => {
		const folder = tempFolder();
		const index = createFileSearchIndex(folder);
		await put(
			await index.open(),
			entry("docs/linked.md", "x"),
			entry("ATL1-a.md", "x", { uid: "u1", links: ["docs/linked.md"], blockedBy: ["u2"] }),
			entry("ATL2-b.md", "x", { uid: "u2" }),
		);
		index.close();
		const db = new DatabaseSync(join(folder, INDEX_FILE), { readOnly: true });
		const plan = (
			db.prepare(`EXPLAIN QUERY PLAN SELECT ${LINKS} AS n FROM entries e`).all() as {
				detail: string;
			}[]
		).map((row) => row.detail);
		const counts = db
			.prepare(`SELECT e.path, ${LINKS} AS n FROM entries e ORDER BY e.path`)
			.all() as { path: string; n: number }[];
		db.close();
		// A scan of `entries` by project for each row made a workspace search of 10,000 issues take 400 ms, not 6 ms.
		expect(plan).toContain("SEARCH d USING INDEX deps_uid (uid=?)");
		expect(plan).toContain("SEARCH l USING INDEX links_path (path=?)");
		expect(plan.filter((detail) => /^SEARCH o .*project_uid/.test(detail))).toStrictEqual([]);
		expect(counts.map((row) => [row.path, Number(row.n)])).toStrictEqual([
			["ATL1-a.md", 2],
			["ATL2-b.md", 1],
			["docs/linked.md", 1],
		]);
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
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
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
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		index.close();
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

describe("filters (SHIP-311.2)", () => {
	const none: IndexFilter = {
		kinds: null,
		statuses: null,
		type: null,
		labels: [],
		assignee: null,
		uids: null,
		facets: null,
	};
	const filter = (extra: Partial<IndexFilter>): IndexFilter => ({ ...none, ...extra });
	const issue = (n: number, extra: Partial<IndexEntry> = {}): IndexEntry =>
		entry(`ATL${n}-issue.md`, `backup step ${n}`, {
			id: `ATL-${n}`,
			idKey: `ATL-${n}`,
			uid: `u${n}`,
			title: `Issue ${n}`,
			place: `n${String(n).padStart(3, "0")}`,
			...extra,
		});
	const fixture = (): IndexEntry[] => [
		issue(1, { status: "todo", issueType: "bug", assignee: "Ada", labels: ["Search", "cli"] }),
		issue(2, { status: "done", issueType: "feature", assignee: "ada", labels: ["search"] }),
		issue(3, { status: "todo", issueType: "feature", assignee: "Bo", labels: ["web"] }),
		// Ranked first in its project's manual order, though its number is the highest.
		issue(4, { status: "review", issueType: "bug", labels: ["search", "web"], place: "a" }),
		// Its labels and type can't be read: those filters keep it.
		issue(5, { status: null, issueType: null, unread: ["status", "type", "labels"] }),
		entry("docs/backup.md", "backup guide", { title: "Backup" }),
		{
			...entry("ATL-1-c1.md", "a backup comment", { title: null }),
			kind: "comment",
			id: "ATL-1-c1",
			status: null,
		},
	];
	const paths = (rows: readonly { path: string }[] | undefined): string[] =>
		(rows ?? []).map((row) => row.path);
	const ask = async (
		session: IndexSession,
		text: string,
		f: IndexFilter,
		extra: Partial<IndexQuery> = {},
	) =>
		session.commit({
			updates: [],
			query:
				text === ""
					? query("", {
							terms: [],
							exact: { idKey: null, uid: null, pathFold: "" },
							filter: f,
							list: true,
							...extra,
						})
					: query(text, { filter: f, ...extra }),
		});

	it("keeps each filter's matches, alone and together, documents and comments out with an issue filter", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		await put(session, ...fixture());
		const kinds = await ask(session, "backup", filter({ kinds: ["document", "comment"] }));
		expect(new Set(paths(kinds?.rows))).toStrictEqual(new Set(["docs/backup.md", "ATL-1-c1.md"]));
		expect(kinds?.kinds).toStrictEqual({ issue: 5, document: 1, comment: 1 });
		expect(kinds?.total).toBe(2);

		const type = await ask(session, "backup", filter({ type: "bug" }));
		expect(new Set(paths(type?.rows))).toStrictEqual(
			new Set(["ATL1-issue.md", "ATL4-issue.md", "ATL5-issue.md"]),
		);
		expect(type?.kinds).toStrictEqual({ issue: 3, document: 0, comment: 0 });
		expect(type?.types).toStrictEqual(["bug", "feature"]);

		const status = await ask(
			session,
			"backup",
			filter({ statuses: [{ projectUid: P, slugs: ["todo", "review"] }] }),
		);
		// ATL-5 has no status it can read: kept.
		expect(new Set(paths(status?.rows))).toStrictEqual(
			new Set(["ATL1-issue.md", "ATL3-issue.md", "ATL4-issue.md", "ATL5-issue.md"]),
		);
		const otherProject = await ask(
			session,
			"backup",
			filter({ statuses: [{ projectUid: Q, slugs: ["todo"] }] }),
		);
		expect(paths(otherProject?.rows)).toStrictEqual(["ATL5-issue.md"]);

		const labels = await ask(session, "backup", filter({ labels: ["search", "web"] }));
		expect(new Set(paths(labels?.rows))).toStrictEqual(new Set(["ATL4-issue.md", "ATL5-issue.md"]));
		const assignee = await ask(session, "backup", filter({ assignee: "ada" }));
		expect(new Set(paths(assignee?.rows))).toStrictEqual(
			new Set(["ATL1-issue.md", "ATL2-issue.md"]),
		);
		const uids = await ask(session, "backup", filter({ uids: ["u3", "u9"] }));
		expect(paths(uids?.rows)).toStrictEqual(["ATL3-issue.md"]);

		const together = await ask(
			session,
			"backup",
			filter({
				type: "feature",
				labels: ["search"],
				assignee: "ada",
				statuses: [{ projectUid: P, slugs: ["done"] }],
			}),
		);
		expect(paths(together?.rows)).toStrictEqual(["ATL2-issue.md"]);
		expect(together?.total).toBe(1);
		index.close();
	});

	it("filters exact rows too, and lists what a filter keeps when there are no words", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		await put(session, ...fixture());
		const byId = (f: IndexFilter) =>
			session.commit({
				updates: [],
				query: query("ATL-3", {
					exact: { idKey: "ATL-3", uid: null, pathFold: "atl-3" },
					filter: f,
				}),
			});
		expect(paths((await byId(filter({ type: "feature" })))?.exact)).toStrictEqual([
			"ATL3-issue.md",
		]);
		expect(paths((await byId(filter({ type: "bug" })))?.exact)).toStrictEqual([]);

		const listed = await ask(session, "", filter({ kinds: ["issue", "document"] }));
		// Issues in the manual order (place), then documents by path.
		expect(paths(listed?.rows)).toStrictEqual([
			"ATL4-issue.md",
			"ATL1-issue.md",
			"ATL2-issue.md",
			"ATL3-issue.md",
			"ATL5-issue.md",
			"docs/backup.md",
		]);
		expect(listed?.total).toBe(6);
		expect(listed?.kinds).toStrictEqual({ issue: 5, document: 1, comment: 1 });
		const paged = await ask(session, "", filter({ type: "feature" }), { limit: 1, offset: 1 });
		expect(paths(paged?.rows)).toStrictEqual(["ATL3-issue.md"]);
		expect(paged?.total).toBe(3);
		index.close();
	});

	it("counts each filter's values among the matches, each without its own filter", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		await put(session, ...fixture());
		const answer = await ask(
			session,
			"backup",
			filter({
				type: "bug",
				labels: ["search"],
				facets: {
					holders: [
						{ name: "ship-cl9", uids: ["u1", "u2"] },
						{ name: "bo", uids: ["u3"] },
					],
				},
			}),
		);
		expect(new Set(paths(answer?.rows))).toStrictEqual(
			new Set(["ATL1-issue.md", "ATL4-issue.md", "ATL5-issue.md"]),
		);
		expect(answer?.facets).toStrictEqual({
			// Under type bug and label search: ATL-1 todo, ATL-4 review (ATL-5 has none).
			status: [
				{ value: "review", count: 1 },
				{ value: "todo", count: 1 },
			],
			// Under label search only: ATL-1, ATL-4 bug; ATL-2 feature.
			type: [
				{ value: "bug", count: 2 },
				{ value: "feature", count: 1 },
			],
			// Under both, labels counted among the matches.
			label: [
				{ value: "search", count: 2 },
				{ value: "cli", count: 1 },
				{ value: "web", count: 1 },
			],
			assignee: [{ value: "Ada", count: 1 }],
			holder: [{ value: "ship-cl9", count: 1 }],
		});
		index.close();
	});

	it("takes a version 6 index (no filter columns) for an older one: emptied and built again", async () => {
		const folder = tempFolder();
		const path = join(folder, INDEX_FILE);
		const first = createFileSearchIndex(folder);
		await put(await first.open(), ...fixture());
		first.close();
		const v6 = new DatabaseSync(path);
		v6.exec("ALTER TABLE entries DROP COLUMN unread; PRAGMA user_version = 6;");
		v6.close();
		const index = createFileSearchIndex(folder);
		const session = await index.open();
		expect(session.notes).toMatchObject([{ kind: "rebuilt", reason: "older" }]);
		expect(await session.stamps(P)).toStrictEqual(new Map());
		await put(session, ...fixture());
		const answer = await ask(session, "backup", filter({ type: "feature" }));
		expect(new Set(paths(answer?.rows))).toStrictEqual(
			new Set(["ATL2-issue.md", "ATL3-issue.md", "ATL5-issue.md"]),
		);
		index.close();
		expect(header(path).version).toBe(INDEX_SCHEMA_VERSION);
	});

	it("filters 2,500 issues within five times the CPU time of the same search unfiltered", async () => {
		const index = createFileSearchIndex(tempFolder());
		const session = await index.open();
		const many = Array.from({ length: 2500 }, (_, i) =>
			issue(i + 1, {
				status: ["todo", "done", "review"][i % 3] ?? "todo",
				issueType: i % 2 === 0 ? "bug" : "feature",
				assignee: `agent-${i % 7}`,
				labels: [`area-${i % 5}`, `kind-${i % 3}`],
			}),
		);
		await put(session, ...many);
		const cpu = async (f: IndexFilter | undefined): Promise<number> => {
			const start = process.cpuUsage();
			for (let i = 0; i < 5; i++) {
				await session.commit({
					updates: [],
					query: query("backup step", f === undefined ? {} : { filter: f }),
				});
			}
			const used = process.cpuUsage(start);
			return used.user + used.system;
		};
		await cpu(undefined);
		const plain = await cpu(undefined);
		const filtered = await cpu(
			filter({
				type: "bug",
				labels: ["area-1"],
				assignee: "agent-3",
				statuses: [{ projectUid: P, slugs: ["todo", "review"] }],
				facets: { holders: [{ name: "a", uids: ["u1", "u2"] }] },
			}),
		);
		// The filter's facets count every match several times over, where the plain search reads one page: about 3 times
		// its CPU since the plain search stopped walking each project's entries per match (SHIP-148, 150 times faster).
		// A filter whose cost grew with the matches squared would be far past 5.
		expect(filtered).toBeLessThan(plain * 5);
		index.close();
		// Indexing 2,500 entries and timing fifteen searches takes longer than Vitest's 5 s on a busy machine.
	}, 60_000);
});
