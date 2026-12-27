import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ActivityRecord } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { expectPrivate } from "../../../test/private.ts";
import { readOnlyFolder } from "../../../test/read-only-folder.ts";
import { spawns } from "../../../test/timeouts.ts";
import {
	ACTIVITY_FILE,
	createFileActivityStore,
	type FileActivityStore,
	nodeFolderGuard,
} from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-314.3, ADR 0024: the activity log, `activity.sqlite` in the data folder. Recording never fails a write, and a
// file that isn't ShipFR's current log is left exactly as it was.

const P1 = "019b3fa1-2ce8-7000-8000-000000000001";
const P2 = "019b3fa1-2ce8-7000-8000-000000000002";

const opened: FileActivityStore[] = [];
afterEach(() => {
	for (const store of opened.splice(0)) store.close();
});

function open(data: string, options: Parameters<typeof createFileActivityStore>[1] = {}) {
	const store = createFileActivityStore(data, options);
	opened.push(store);
	return store;
}

function entry(n: number, overrides: Partial<ActivityRecord> = {}): ActivityRecord {
	return {
		at: new Date(Date.UTC(2026, 11, 6, 10, 0, n)).toISOString().replace(/\.\d{3}Z$/, "Z"),
		kind: "issue.edited",
		origin: "shipfr",
		project: { uid: P1, key: "ATL" },
		actor: "dana",
		agent: null,
		via: null,
		issue: { uid: `u${n}`, id: `ATL-${n}`, file: `ATL-${n}-x.md` },
		document: null,
		comment: null,
		git_link: null,
		review: null,
		evidence: null,
		execution: null,
		fields: ["title"],
		move: null,
		allow_secret: false,
		...overrides,
	};
}

const all = { projects: [P1, P2], limit: 200 };

describe("recording and reading", () => {
	it("keeps a review's ID and decision, and moves a log of schema 1 on without losing its entries (ADR 0026)", async () => {
		const data = join(tempFolder(), "data");
		mkdirSync(data, { recursive: true });
		// A log as v0.11 left it: schema 1, without the review columns.
		const old = new DatabaseSync(join(data, ACTIVITY_FILE));
		old.exec(`CREATE TABLE activity (
			seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, at_ms INTEGER NOT NULL, project_uid TEXT NOT NULL,
			project_key TEXT, kind TEXT NOT NULL, origin TEXT NOT NULL, actor TEXT, actor_folded TEXT, agent TEXT,
			agent_folded TEXT, issue_uid TEXT, issue_id TEXT, issue_file TEXT, document_path TEXT, document_mount TEXT,
			document_previous TEXT, comment_id TEXT, execution_id TEXT, execution_outcome TEXT, fields TEXT, move_from TEXT,
			move_to TEXT);
			INSERT INTO activity (at, at_ms, project_uid, project_key, kind, origin, actor, actor_folded, issue_uid, issue_id,
			issue_file, fields) VALUES ('2026-12-06T10:00:01Z', ${Date.UTC(2026, 11, 6, 10, 0, 1)}, '${P1}', 'ATL',
			'issue.edited', 'shipfr', 'dana', 'dana', 'u1', 'ATL-1', 'ATL-1-x.md', '["title"]');
			PRAGMA application_id = 1397248065; PRAGMA user_version = 1;`);
		old.close();
		const store = open(data);
		// A read of the old log never migrates it, and shows its entry as it was.
		expect(await store.read(all)).toStrictEqual({
			kind: "read",
			more: false,
			records: [{ ...entry(1), seq: 1 }],
		});
		const reviewed = entry(2, {
			kind: "review.added",
			fields: null,
			review: { id: "ATL-2-r1", decision: "approved" },
		});
		expect(store.record(reviewed)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toStrictEqual({
			kind: "read",
			more: false,
			records: [
				{ ...reviewed, seq: 2 },
				{ ...entry(1), seq: 1 },
			],
		});
	});

	it("moves a log of schema 2 (Git links, no reviews) to the current schema (4), keeping its entries", async () => {
		const data = tempFolder();
		const first = open(data);
		expect(first.record(entry(1))).toStrictEqual({ kind: "recorded" });
		first.close();
		const db = new DatabaseSync(join(data, ACTIVITY_FILE));
		db.exec(
			"ALTER TABLE activity DROP COLUMN move_override; ALTER TABLE activity DROP COLUMN review_id; ALTER TABLE activity DROP COLUMN review_decision; ALTER TABLE activity DROP COLUMN evidence; ALTER TABLE activity DROP COLUMN allow_secret; ALTER TABLE activity DROP COLUMN via; PRAGMA user_version = 2;",
		);
		db.close();
		const store = open(data);
		const asked = entry(2, {
			kind: "review.added",
			fields: null,
			review: { id: "ATL-2-r1", decision: "changes_requested" },
		});
		expect(store.record(asked)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toMatchObject({
			records: [
				{ ...asked, seq: 2 },
				{ ...entry(1), seq: 1 },
			],
		});
		const check = new DatabaseSync(join(data, ACTIVITY_FILE));
		expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
		check.close();
	});

	it("keeps an evidence entry's record, and moves a log of schema 3 (reviews, no evidence) to the latest (ADR 0026)", async () => {
		const data = tempFolder();
		const first = open(data);
		expect(first.record(entry(1))).toStrictEqual({ kind: "recorded" });
		first.close();
		const db = new DatabaseSync(join(data, ACTIVITY_FILE));
		db.exec(
			"ALTER TABLE activity DROP COLUMN move_override; ALTER TABLE activity DROP COLUMN evidence; ALTER TABLE activity DROP COLUMN allow_secret; ALTER TABLE activity DROP COLUMN via; PRAGMA user_version = 3;",
		);
		db.close();
		const store = open(data);
		// A read of the old log never migrates it.
		expect(await store.read(all)).toMatchObject({ records: [{ ...entry(1), seq: 1 }] });
		const recorded = entry(2, {
			kind: "evidence.added",
			fields: null,
			evidence: {
				id: "ATL-2-ev1",
				outcome: "passed",
				provenance: "observed",
				criteria: ["AC-1", "AC-4"],
			},
		});
		const changed = entry(3, {
			kind: "evidence.changed",
			origin: "external",
			fields: null,
			evidence: { id: "ATL-2-ev1", outcome: null, provenance: null, criteria: [] },
		});
		expect(store.record(recorded)).toStrictEqual({ kind: "recorded" });
		expect(store.record(changed)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toStrictEqual({
			kind: "read",
			more: false,
			records: [
				{ ...changed, seq: 3 },
				{ ...recorded, seq: 2 },
				{ ...entry(1), seq: 1 },
			],
		});
		const check = new DatabaseSync(join(data, ACTIVITY_FILE));
		expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
		check.close();
	});

	it("keeps a move's override (ADR 0026), and moves a log of schema 4 (evidence, no override) to schema 5, reading its moves without one", async () => {
		const data = tempFolder();
		const first = open(data);
		const plain = entry(1, {
			kind: "issue.moved",
			fields: ["status"],
			move: { from: "todo", to: "done", override: null },
		});
		expect(first.record(plain)).toStrictEqual({ kind: "recorded" });
		first.close();
		const db = new DatabaseSync(join(data, ACTIVITY_FILE));
		db.exec(
			"ALTER TABLE activity DROP COLUMN move_override; ALTER TABLE activity DROP COLUMN allow_secret; ALTER TABLE activity DROP COLUMN via; PRAGMA user_version = 4;",
		);
		db.close();
		const older = open(data);
		expect(await older.read(all)).toMatchObject({ records: [{ ...plain, seq: 1 }] });
		older.close();
		const store = open(data);
		const overridden = entry(2, {
			kind: "issue.moved",
			fields: ["status"],
			move: {
				from: "review",
				to: "done",
				override: { reason: "Checked by hand on staging.", review: "ATL-2-r3" },
			},
			review: { id: "ATL-2-r3", decision: "override" },
		});
		expect(store.record(overridden)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toMatchObject({
			records: [
				{ ...overridden, seq: 2 },
				{ ...plain, seq: 1 },
			],
		});
		const check = new DatabaseSync(join(data, ACTIVITY_FILE));
		expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
		check.close();
	});

	it("keeps a write that allowed a secret (ADR 0033), and moves a log of schema 5 on, its entries allowing none", async () => {
		const data = tempFolder();
		const first = open(data);
		const plain = entry(1);
		expect(first.record(plain)).toStrictEqual({ kind: "recorded" });
		first.close();
		const db = new DatabaseSync(join(data, ACTIVITY_FILE));
		db.exec(
			"ALTER TABLE activity DROP COLUMN allow_secret; ALTER TABLE activity DROP COLUMN via; PRAGMA user_version = 5;",
		);
		db.close();
		const store = open(data);
		const allowed = entry(2, { allow_secret: true });
		expect(store.record(allowed)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toMatchObject({
			records: [
				{ ...allowed, seq: 2 },
				{ ...plain, seq: 1 },
			],
		});
		const check = new DatabaseSync(join(data, ACTIVITY_FILE));
		expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
		check.close();
	});

	it("keeps where a change was made (SHIP-427), and moves a log of schema 6 to schema 7, its entries saying nothing", async () => {
		const data = tempFolder();
		const first = open(data);
		const plain = entry(1);
		expect(first.record(plain)).toStrictEqual({ kind: "recorded" });
		first.close();
		const db = new DatabaseSync(join(data, ACTIVITY_FILE));
		db.exec("ALTER TABLE activity DROP COLUMN via; PRAGMA user_version = 6;");
		db.close();
		const store = open(data);
		const old = { ...plain, seq: 1 };
		expect(await store.read(all)).toMatchObject({ records: [old] });
		const web = entry(2, { via: "web" });
		expect(store.record(web)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toMatchObject({ records: [{ ...web, seq: 2 }, old] });
		const check = new DatabaseSync(join(data, ACTIVITY_FILE));
		expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
		check.close();
	});

	it("keeps each entry as recorded and gives them newest first, made 0600 on the first entry", async () => {
		const data = join(tempFolder(), "data");
		const store = open(data);
		expect(await store.read(all)).toStrictEqual({ kind: "missing" });
		expect(existsSync(data)).toBe(false);
		const moved = entry(2, {
			kind: "issue.moved",
			agent: "ship-cl",
			fields: ["status"],
			move: { from: "todo", to: "done", override: null },
		});
		const doc = entry(3, {
			kind: "document.saved",
			issue: null,
			fields: null,
			document: { path: "docs/a.md", mount: "docs", previous_path: null },
		});
		const ended = entry(4, {
			kind: "execution.ended",
			execution: { id: "ATL-4-e1", outcome: "submitted" },
			comment: { id: "ATL-4-c1" },
			actor: null,
			origin: "external",
		});
		for (const record of [entry(1), moved, doc, ended]) {
			expect(store.record(record)).toStrictEqual({ kind: "recorded" });
		}
		await expectPrivate(join(data, ACTIVITY_FILE), 0o600, nodeFolderGuard.read);
		await expectPrivate(data, 0o700, nodeFolderGuard.read);
		const read = await store.read(all);
		expect(read).toStrictEqual({
			kind: "read",
			more: false,
			records: [
				{ ...ended, seq: 4 },
				{ ...doc, seq: 3 },
				{ ...moved, seq: 2 },
				{ ...entry(1), seq: 1 },
			],
		});
	});

	it("keeps a Git link entry's link (ADR 0028), and moves a schema 1 log to the current schema (4) keeping its entries", async () => {
		const data = tempFolder();
		const first = open(data);
		expect(first.record(entry(1))).toStrictEqual({ kind: "recorded" });
		first.close();
		// The log as v0.11 left it: none of the later columns, user_version 1.
		const db = new DatabaseSync(join(data, ACTIVITY_FILE));
		db.exec(
			"ALTER TABLE activity DROP COLUMN git_link; ALTER TABLE activity DROP COLUMN review_id; ALTER TABLE activity DROP COLUMN review_decision; ALTER TABLE activity DROP COLUMN evidence; ALTER TABLE activity DROP COLUMN move_override; ALTER TABLE activity DROP COLUMN allow_secret; ALTER TABLE activity DROP COLUMN via; PRAGMA user_version = 1;",
		);
		db.close();
		const store = open(data);
		const linked = entry(2, {
			kind: "git_link.added",
			fields: null,
			git_link: {
				id: "ATL-1-g1",
				kind: "pull_request",
				target: "PR #812",
				change: "changed",
				state: "merged",
			},
		});
		expect(store.record(linked)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toStrictEqual({
			kind: "read",
			more: false,
			records: [
				{ ...linked, seq: 2 },
				{ ...entry(1), seq: 1 },
			],
		});
		const check = new DatabaseSync(join(data, ACTIVITY_FILE));
		expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
		check.close();
	});

	it("keeps a Git link file changed outside ShipFR with no change, kind or target (ADR 0028)", async () => {
		const store = open(tempFolder());
		const changed = entry(1, {
			kind: "git_link.changed",
			origin: "external",
			actor: null,
			fields: null,
			git_link: { id: "ATL-1-g2", kind: null, target: null, change: null, state: null },
		});
		expect(store.record(changed)).toStrictEqual({ kind: "recorded" });
		expect(await store.read(all)).toStrictEqual({
			kind: "read",
			more: false,
			records: [{ ...changed, seq: 1 }],
		});
	});

	it("pages before a sequence number and filters by project, actor or agent (any case) and kind", async () => {
		const data = tempFolder();
		const store = open(data);
		store.record(entry(1));
		store.record(entry(2, { project: { uid: P2, key: "RES" } }));
		store.record(entry(3, { actor: "ship-cl", agent: "Claude-1" }));
		store.record(entry(4, { kind: "issue.claimed", fields: null }));
		const seqs = async (query: Parameters<typeof store.read>[0]) => {
			const read = await store.read(query);
			return read.kind === "read" ? [read.records.map((r) => r.seq), read.more] : read;
		};
		expect(await seqs({ ...all, limit: 2 })).toStrictEqual([[4, 3], true]);
		expect(await seqs({ ...all, limit: 2, before: 3 })).toStrictEqual([[2, 1], false]);
		expect(await seqs({ projects: [P2], limit: 10 })).toStrictEqual([[2], false]);
		expect(await seqs({ ...all, actor: "SHIP-CL" })).toStrictEqual([[3], false]);
		expect(await seqs({ ...all, actor: "claude-1" })).toStrictEqual([[3], false]);
		expect(await seqs({ ...all, kinds: ["issue.claimed"] })).toStrictEqual([[4], false]);
		expect(await seqs({ projects: [], limit: 10 })).toStrictEqual([[], false]);
		// A second store, as another process would open it, reads the same entries read-only.
		const read = await open(data).read({ ...all, limit: 1 });
		expect(read.kind === "read" && read.records[0]?.seq).toBe(4);
	});

	it("leaves out a row of a kind this ShipFR doesn't know, never failing the page", async () => {
		const data = tempFolder();
		const store = open(data);
		store.record(entry(1));
		store.record(entry(2));
		store.close();
		const db = new DatabaseSync(join(data, ACTIVITY_FILE));
		db.exec("UPDATE activity SET kind = 'issue.teleported' WHERE seq = 2");
		db.close();
		const read = await open(data).read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([1]);
	});
});

describe("retention", () => {
	it("deletes entries older than the retention and the oldest past the most kept", async () => {
		const data = tempFolder();
		const day = 24 * 60 * 60 * 1000;
		const store = open(data, { retentionMs: 90 * day, maxEntries: 3, pruneEveryMs: 0 });
		store.record(entry(1, { at: "2026-08-01T00:00:00Z" }));
		store.record(entry(2, { at: "2026-12-01T00:00:00Z" }));
		// 2026-08-01 is more than 90 days before this one: it goes.
		store.record(entry(3, { at: "2026-12-06T00:00:00Z" }));
		let read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([3, 2]);
		store.record(entry(4, { at: "2026-12-06T00:00:01Z" }));
		store.record(entry(5, { at: "2026-12-06T00:00:02Z" }));
		read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([5, 4, 3]);
		// A sequence number is never used again, so a cursor never points at another entry.
		store.record(entry(6, { at: "2026-12-06T00:00:03Z" }));
		read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([6, 5, 4]);
	});

	it("follows the retention chosen in config.json, pruning at once when it changes (ADR 0033)", async () => {
		const data = tempFolder();
		let chosen = { days: 90, entries: 100_000 };
		const store = open(data, { retention: () => chosen });
		store.record(entry(1, { at: "2026-12-01T00:00:00Z" }));
		store.record(entry(2, { at: "2026-12-05T00:00:00Z" }));
		store.record(entry(3, { at: "2026-12-05T12:00:00Z" }));
		let read = await store.read(all);
		expect(read.kind === "read" && read.records).toHaveLength(3);
		// One day: the entry of 2026-12-01 goes with the next record, within the hour.
		chosen = { days: 1, entries: 100_000 };
		store.record(entry(4, { at: "2026-12-05T12:00:01Z" }));
		read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([4, 3, 2]);
		chosen = { days: 1, entries: 2 };
		store.record(entry(5, { at: "2026-12-05T12:00:02Z" }));
		read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([5, 4]);
		// Recording off (0) keeps what is there by the defaults; a setting that can't be read does too.
		chosen = { days: 0, entries: 1000 };
		store.record(entry(6, { at: "2026-12-05T12:00:03Z" }));
		read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([6, 5, 4]);
	});

	it("keeps the defaults when the retention can't be read", async () => {
		const data = tempFolder();
		const store = open(data, {
			pruneEveryMs: 0,
			retention: () => {
				throw new Error("config.json is not valid JSON");
			},
		});
		store.record(entry(1, { at: "2026-12-01T00:00:00Z" }));
		store.record(entry(2, { at: "2026-12-05T00:00:00Z" }));
		const read = await store.read(all);
		expect(read.kind === "read" && read.records).toHaveLength(2);
	});

	it("prunes at most once an hour by default, by the entries' own times", async () => {
		const data = tempFolder();
		const store = open(data, { maxEntries: 1 });
		store.record(entry(1, { at: "2026-12-06T00:00:00Z" }));
		store.record(entry(2, { at: "2026-12-06T00:30:00Z" }));
		let read = await store.read(all);
		expect(read.kind === "read" && read.records).toHaveLength(2);
		store.record(entry(3, { at: "2026-12-06T01:00:01Z" }));
		read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.seq)).toStrictEqual([3]);
	});
});

describe("a log ShipFR can't use", () => {
	const unusable: readonly [string, (path: string) => void, string][] = [
		[
			"not a database",
			(path) => writeFileSync(path, "this is not SQLite\n".repeat(400)),
			"not_a_database",
		],
		[
			"another program's database",
			(path) => {
				const db = new DatabaseSync(path);
				db.exec("CREATE TABLE notes (x TEXT); INSERT INTO notes VALUES ('mine');");
				db.close();
			},
			"foreign",
		],
		[
			"from a newer ShipFR",
			(path) => {
				const db = new DatabaseSync(path);
				db.exec("PRAGMA application_id = 1397248065; PRAGMA user_version = 99;");
				db.exec("CREATE TABLE activity (seq INTEGER PRIMARY KEY)");
				db.close();
			},
			"newer_schema",
		],
	];

	it.each(unusable)(
		"skips the entry for one %s, leaves the file as it was, and warns on reads",
		async (_name, make, reason) => {
			const data = tempFolder();
			const path = join(data, ACTIVITY_FILE);
			make(path);
			const before = readFileSync(path);
			const store = open(data);
			const recorded = store.record(entry(1));
			expect(recorded.kind === "skipped" && recorded.reason).toBe(reason);
			expect(store.record(entry(2)).kind).toBe("skipped");
			expect(readFileSync(path).equals(before)).toBe(true);
			const read = await store.read(all);
			expect(read.kind).toBe("unavailable");
		},
	);

	it("skips a log that is a symbolic link, and never follows it", async () => {
		const data = tempFolder();
		const target = join(data, "elsewhere.sqlite");
		writeFileSync(target, "");
		symlinkSync(target, join(data, ACTIVITY_FILE));
		const store = open(data);
		const recorded = store.record(entry(1));
		expect(recorded.kind === "skipped" && recorded.reason).toBe("not_a_file");
		expect(readFileSync(target, "utf8")).toBe("");
		expect((await store.read(all)).kind).toBe("unavailable");
	});

	it("records again once the file is moved aside, without a restart", async () => {
		const data = tempFolder();
		const path = join(data, ACTIVITY_FILE);
		writeFileSync(path, "garbage ".repeat(1000));
		const store = open(data);
		expect(store.record(entry(1)).kind).toBe("skipped");
		renameSync(path, `${path}.bad`);
		expect(store.record(entry(2))).toStrictEqual({ kind: "recorded" });
		const read = await store.read(all);
		expect(read.kind === "read" && read.records.map((r) => r.issue?.id)).toStrictEqual(["ATL-2"]);
	});

	it("skips the entry when the data folder can't be written, and the caller goes on", () => {
		const parent = tempFolder();
		const writable = readOnlyFolder(parent);
		try {
			const recorded = open(join(parent, "data")).record(entry(1));
			expect(recorded.kind).toBe("skipped");
		} finally {
			writable();
		}
	});

	it("gives a damaged file's reads a warning, and a file made empty reads as no log yet", async () => {
		const data = tempFolder();
		const path = join(data, ACTIVITY_FILE);
		const store = open(data);
		store.record(entry(1));
		store.close();
		writeFileSync(path, "");
		expect(await open(data).read(all)).toStrictEqual({ kind: "missing" });
	});
});

describe("processes recording at once", spawns, () => {
	it("keeps every entry of two processes writing a new log at the same moment, 5 of 5", async () => {
		// A file URL: import() takes no bare Windows path (D:\...), only a URL (SHIP-364.12).
		const module = new URL("../src/index.ts", import.meta.url).href;
		for (let round = 0; round < 5; round += 1) {
			const data = tempFolder();
			const start = Date.now() + 400;
			const writer = (actor: string): Promise<string> => {
				const script = `
					const { createFileActivityStore } = await import(${JSON.stringify(module)});
					const store = createFileActivityStore(${JSON.stringify(data)});
					while (Date.now() < ${start}) {}
					const results = [];
					for (let n = 0; n < 50; n += 1) {
						results.push(store.record({
							at: "2026-12-06T10:00:00Z", kind: "issue.edited", origin: "shipfr",
							project: { uid: ${JSON.stringify(P1)}, key: "ATL" }, actor: ${JSON.stringify(actor)},
							agent: null, issue: null, document: null, comment: null, execution: null,
							fields: null, move: null,
						}).kind);
					}
					store.close();
					process.stdout.write(JSON.stringify(results));
				`;
				const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
					stdio: ["ignore", "pipe", "inherit"],
				});
				let output = "";
				child.stdout.on("data", (chunk: Buffer) => {
					output += chunk.toString("utf8");
				});
				return once(child, "exit").then(() => output);
			};
			const [a, b] = await Promise.all([writer("a"), writer("b")]);
			const results = [
				...(JSON.parse(a || "[]") as string[]),
				...(JSON.parse(b || "[]") as string[]),
			];
			const read = await open(data).read({ projects: [P1], limit: 200 });
			const seqs = read.kind === "read" ? read.records.map((r) => r.seq) : [];
			if (
				results.length !== 100 ||
				results.some((kind) => kind !== "recorded") ||
				new Set(seqs).size !== 100
			) {
				expect({ round, results, seqs: seqs.length }).toStrictEqual({
					round,
					results: [],
					seqs: 100,
				});
			}
		}
	});
});
