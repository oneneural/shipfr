import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import type { KeyRequest, WriteEntry } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { expectPrivate, NO_MODE_TO_LOOSEN } from "../../../test/private.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import {
	createFileRuntimeStore,
	type FileRuntimeStore,
	nodeFolderGuard,
	RECEIPT_RETENTION_MS,
	RUNTIME_FILE,
	RUNTIME_SCHEMA_VERSION,
} from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER = "019b3fa1-2ce8-7000-8000-000000000002";
const NOW = new Date("2026-12-02T10:00:00.000Z");
const RECEIPT = { ok: true, value: { issue: { id: "ATL-1" } }, warnings: [] } as const;

const stores: FileRuntimeStore[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function open(dataFolder: string, retentionMs?: number): FileRuntimeStore {
	const store = createFileRuntimeStore(
		dataFolder,
		retentionMs === undefined ? {} : { retentionMs },
	);
	stores.push(store);
	return store;
}

function request(key: string, extra: Partial<KeyRequest> = {}): KeyRequest {
	return {
		key,
		operation: "issue.create",
		projectUid: PROJECT,
		request: '{"input":{"title":"T"}}',
		now: NOW,
		...extra,
	};
}

const mode = (path: string): number => statSync(path).mode & 0o777;

async function failureOf(work: Promise<unknown>): Promise<PortFailure> {
	try {
		await work;
	} catch (error) {
		if (error instanceof PortFailure) return error;
		throw error;
	}
	throw new Error("expected a PortFailure");
}

/** Every table and column of schema 7, the last before the rule below; add a released schema's new ones, change none. */
const RELEASED: Readonly<Record<string, readonly string[]>> = {
	claim_clock: ["id", "high_water"],
	claim_epochs: ["project_uid", "epoch", "rotated_at", "reason", "rotated_by"],
	claim_holders: ["project_uid", "issue_uid", "holder", "generation"],
	claims: [
		"project_uid",
		"issue_uid",
		"generation",
		"state",
		"actor",
		"via",
		"holder",
		"lease_ms",
		"claimed_at",
		"renewed_at",
		"expires_at",
		"ended_at",
		"ended_by",
		"epoch",
		"agent",
		"session",
	],
	executions: [
		"uid",
		"project_uid",
		"issue_uid",
		"id",
		"file",
		"generation",
		"agent",
		"session",
		"started_at",
		"last_seen_at",
		"ended_at",
		"outcome",
		"worktree_path",
		"common_dir",
	],
	receipts: [
		"key",
		"operation",
		"project_uid",
		"fingerprint",
		"state",
		"receipt",
		"created_at",
		"completed_at",
	],
	runner_checkins: ["project_uid", "runner", "instance", "seen_at"],
	writes: [
		"id",
		"project_uid",
		"operation",
		"idempotency_key",
		"issue_uid",
		"issue_id",
		"file",
		"expected_revision",
		"new_revision",
		"temps",
		"planned",
		"state",
		"current_revision",
		"started_at",
		"blocked_at",
	],
};

describe("a migration only adds (ADR 0035, SHIP-421)", () => {
	it("keeps every released table and column, and gives each new column a default an older release can leave out", async () => {
		const data = tempFolder();
		await open(data).reserveKey(request("k1"));
		const db = new DatabaseSync(join(data, RUNTIME_FILE), { readOnly: true });
		try {
			for (const [table, released] of Object.entries(RELEASED)) {
				const columns = db.prepare("SELECT * FROM pragma_table_info(?)").all(table) as {
					name: string;
					notnull: number;
					dflt_value: unknown;
				}[];
				const names = columns.map(({ name }) => name);
				expect(released.filter((name) => !names.includes(name))).toStrictEqual([]);
				const needed = columns.filter(({ notnull, dflt_value }) => notnull && dflt_value === null);
				expect(
					needed.map(({ name }) => name).filter((name) => !released.includes(name)),
				).toStrictEqual([]);
			}
		} finally {
			db.close();
		}
	});

	it("lets a service that has the file open go on, when a newer release's command migrates it", async () => {
		const data = tempFolder();
		const running = open(data);
		await running.reserveKey(request("k1"));
		const newer = new DatabaseSync(join(data, RUNTIME_FILE));
		newer.exec(
			`BEGIN; ALTER TABLE receipts ADD COLUMN later TEXT; CREATE TABLE later (x); PRAGMA user_version = ${RUNTIME_SCHEMA_VERSION + 1}; COMMIT`,
		);
		newer.close();
		expect((await running.reserveKey(request("k1"))).kind).toBe("pending");
		expect(await running.reserveKey(request("k2"))).toStrictEqual({ kind: "new" });
		// Started again, the older release refuses the file, and says what to do.
		await expect(open(data).reserveKey(request("k3"))).rejects.toMatchObject({
			error: { code: "store.runtime_invalid", hint: "Update ShipFR." },
		});
	});
});

describe("the runtime store", () => {
	it("creates nothing until the first write, then runtime.sqlite at 0600 in a 0700 folder, with its schema", async () => {
		const data = join(tempFolder(), "shipfr");
		const store = open(data);
		expect(existsSync(data)).toBe(false);
		expect(await store.reserveKey(request("k1"))).toStrictEqual({ kind: "new" });
		const path = join(data, RUNTIME_FILE);
		expect(store.path).toBe(path);
		await expectPrivate(data, 0o700, nodeFolderGuard.read);
		await expectPrivate(path, 0o600, nodeFolderGuard.read);
		await expectPrivate(`${path}-wal`, 0o600, nodeFolderGuard.read);
		await expectPrivate(`${path}-shm`, 0o600, nodeFolderGuard.read);
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...db.prepare("PRAGMA user_version").get() }).toStrictEqual({
				user_version: RUNTIME_SCHEMA_VERSION,
			});
			expect({ ...db.prepare("PRAGMA application_id").get() }).toStrictEqual({
				application_id: 0x53485052,
			});
			expect({ ...db.prepare("PRAGMA journal_mode").get() }).toStrictEqual({
				journal_mode: "wal",
			});
		} finally {
			db.close();
		}
		expect(RUNTIME_SCHEMA_VERSION).toBe(7);
	});

	it("answers new, pending, done and reused, and keeps receipts across a reopen", async () => {
		const data = tempFolder();
		const store = open(data);
		expect(await store.reserveKey(request("k1"))).toStrictEqual({ kind: "new" });
		expect(await store.reserveKey(request("k1"))).toStrictEqual({
			kind: "pending",
			createdAt: NOW.toISOString(),
		});
		await store.completeKey("k1", RECEIPT, NOW);
		expect(await store.reserveKey(request("k1"))).toStrictEqual({ kind: "done", receipt: RECEIPT });
		for (const other of [
			{ request: '{"input":{"title":"U"}}' },
			{ projectUid: OTHER, request: '{"input":{"title":"U"}}' },
			{ operation: "issue.edit" as const, request: "{}" },
		]) {
			expect(await store.reserveKey(request("k1", other))).toStrictEqual({
				kind: "reused",
				operation: "issue.create",
				createdAt: NOW.toISOString(),
			});
		}
		store.close();
		const again = open(data);
		expect(await again.reserveKey(request("k1"))).toStrictEqual({ kind: "done", receipt: RECEIPT });
	});

	it("frees a pending key on release, but never a finished one", async () => {
		const store = open(tempFolder());
		await store.reserveKey(request("k1"));
		await store.releaseKey("k1");
		expect(await store.reserveKey(request("k1"))).toStrictEqual({ kind: "new" });
		await store.completeKey("k1", RECEIPT, NOW);
		await store.releaseKey("k1");
		expect((await store.reserveKey(request("k1"))).kind).toBe("done");
	});

	it("prunes receipts older than the retention when a key is taken", async () => {
		expect(RECEIPT_RETENTION_MS).toBe(7 * 24 * 60 * 60 * 1000);
		const store = open(tempFolder(), 60_000);
		await store.reserveKey(request("old"));
		await store.completeKey("old", RECEIPT, NOW);
		const within = new Date(NOW.getTime() + 60_000);
		expect((await store.reserveKey(request("old", { now: within }))).kind).toBe("done");
		const after = new Date(NOW.getTime() + 60_001);
		await store.reserveKey(request("other", { now: after }));
		// Expired: the same key now counts as new.
		expect(await store.reserveKey(request("old", { now: after }))).toStrictEqual({ kind: "new" });
		expect((await store.reserveKey(request("other", { now: after }))).kind).toBe("pending");
	});

	it.skipIf(NO_MODE_TO_LOOSEN !== undefined)(
		skipped("sets a looser mode back to 0600", NO_MODE_TO_LOOSEN),
		async () => {
			const data = tempFolder();
			const path = join(data, RUNTIME_FILE);
			const first = open(data);
			await first.reserveKey(request("k1"));
			first.close();
			chmodSync(path, 0o644);
			await open(data).reserveKey(request("k2"));
			expect(mode(path)).toBe(0o600);
		},
	);

	describe("refuses, never recreates or writes,", () => {
		const cases: [string, (path: string) => void, string][] = [
			[
				"a file that isn't a database",
				(path) => writeFileSync(path, "not a database ".repeat(400)),
				"not_a_database",
			],
			[
				"a newer schema",
				(path) => {
					const db = new DatabaseSync(path);
					db.exec(
						`PRAGMA application_id = 1397248082; PRAGMA user_version = ${RUNTIME_SCHEMA_VERSION + 1}; CREATE TABLE t(x)`,
					);
					db.close();
				},
				"newer_schema",
			],
			[
				"another program's database",
				(path) => {
					const db = new DatabaseSync(path);
					db.exec("CREATE TABLE notes(text)");
					db.close();
				},
				"foreign",
			],
			[
				"a damaged database",
				(path) => {
					const db = new DatabaseSync(path);
					db.exec("PRAGMA application_id = 1397248082; PRAGMA user_version = 1; CREATE TABLE t(x)");
					// One transaction: 500 separate ones sync the disk 500 times, which took over 5 s on a busy machine.
					db.exec("BEGIN");
					for (let i = 0; i < 500; i += 1) db.exec(`INSERT INTO t VALUES ('${"x".repeat(100)}')`);
					db.exec("COMMIT");
					db.close();
					const bytes = readFileSync(path);
					bytes.fill(0xff, 4096 * 2, 4096 * 3);
					writeFileSync(path, bytes);
				},
				"damaged",
			],
			["a folder", (path) => mkdirSync(path), "not_a_file"],
			[
				"a symbolic link",
				(path) => {
					writeFileSync(`${path}.real`, "");
					symlinkSync(`${path}.real`, path);
				},
				"not_a_file",
			],
		];
		if (process.getuid?.() !== 0) {
			cases.push([
				"a file it can't read",
				(path) => {
					writeFileSync(path, "");
					chmodSync(path, 0o000);
				},
				"unreadable",
			]);
		}

		for (const [name, make, reason] of cases) {
			it(name, async () => {
				const data = tempFolder();
				const path = join(data, RUNTIME_FILE);
				make(path);
				// A file no one may read can't be hashed: its mode and size are compared instead.
				const look = (): unknown =>
					reason === "unreadable" ? [mode(path), statSync(path).size] : snapshot(data);
				const before = look();
				const failure = await failureOf(open(data).reserveKey(request("k1")));
				expect(failure.error).toMatchObject({
					code: "store.runtime_invalid",
					details: { path, reason },
				});
				expect(failure.error.message).toContain("Nothing was written.");
				expect(look()).toStrictEqual(before);
			});
		}

		it("and opens it once it has been fixed", async () => {
			const data = tempFolder();
			const path = join(data, RUNTIME_FILE);
			writeFileSync(path, "not a database ".repeat(400));
			const store = open(data);
			expect((await failureOf(store.reserveKey(request("k1")))).error.code).toBe(
				"store.runtime_invalid",
			);
			writeFileSync(path, "");
			expect(await store.reserveKey(request("k1"))).toStrictEqual({ kind: "new" });
		});
	});

	describe("the write journal", () => {
		const entry = (extra: Partial<WriteEntry> = {}): WriteEntry => ({
			projectUid: PROJECT,
			operation: "issue.edit",
			key: null,
			issueUid: "019b3fa1-2ce8-7000-8000-0000000000aa",
			issueId: "ATL-1",
			file: "ATL-1-a.md",
			expectedRevision: `sha256:${"a".repeat(64)}`,
			newRevision: `sha256:${"b".repeat(64)}`,
			temps: [".ATL-1-a.md.42.0123abcd.tmp"],
			planned: null,
			startedAt: NOW.toISOString(),
			...extra,
		});

		it("records a write, lists it by project until it ends, and removes it then", async () => {
			const data = tempFolder();
			const store = open(data);
			const id = await store.beginWrite(entry({ planned: { change: "replaced" } }));
			const other = await store.beginWrite(entry({ projectUid: OTHER }));
			expect(id).not.toBe(other);
			expect(await store.interruptedWrites(PROJECT)).toStrictEqual([
				{
					...entry({ planned: { change: "replaced" } }),
					id,
					state: "open",
					currentRevision: null,
					blockedAt: null,
				},
			]);
			// Kept across a reopen, as after a crash.
			store.close();
			const reopened = open(data);
			expect(await reopened.interruptedWrites(PROJECT)).toHaveLength(1);
			await reopened.endWrite(id, { key: null, receipt: null }, NOW);
			expect(await reopened.interruptedWrites(PROJECT)).toStrictEqual([]);
			expect(await reopened.interruptedWrites(OTHER)).toHaveLength(1);
		});

		it.each([
			"git_link.add",
			"review.add",
			"evidence.add",
			"request.ask",
			"request.resolve",
			"control.create",
			"control.ack",
			"project.upgrade",
			"project.fork",
			// ADR 0034, SHIP-357.7: a killed import, issue next, cycle move and workflow create were read as damaged.
			"import.backlog",
			"import.bundle",
			"import.config",
			"import.init",
			"issue.next",
			"cycle.move-unfinished",
			"workflow.create",
		] as const)("reads back a %s entry left by a killed write", async (operation) => {
			const store = open(tempFolder());
			const id = await store.beginWrite(entry({ operation }));
			expect(await store.interruptedWrites(PROJECT)).toMatchObject([{ id, operation }]);
		});

		it("lists the open forks of a folder, whichever new UID they were begun under (ADR 0034)", async () => {
			const store = open(tempFolder());
			const fork = (projectUid: string, folder: string) =>
				entry({
					projectUid,
					operation: "project.fork",
					file: "project.md",
					planned: { folder, from: PROJECT },
				});
			const id = await store.beginWrite(fork(OTHER, "/copy/a"));
			await store.beginWrite(fork(PROJECT, "/copy/b"));
			await store.beginWrite(entry({ planned: { folder: "/copy/a" } }));
			expect(await store.openForks("/copy/a")).toMatchObject([
				{ id, projectUid: OTHER, operation: "project.fork", state: "open" },
			]);
			await store.endWrite(id, { key: null, receipt: null }, NOW);
			expect(await store.openForks("/copy/a")).toStrictEqual([]);
		});

		it("completes the key with the receipt, or frees it, as it removes the entry", async () => {
			const store = open(tempFolder());
			await store.reserveKey(request("k1"));
			const first = await store.beginWrite(entry({ key: "k1" }));
			await store.endWrite(first, { key: "k1", receipt: RECEIPT }, NOW);
			expect(await store.reserveKey(request("k1"))).toStrictEqual({
				kind: "done",
				receipt: RECEIPT,
			});
			await store.reserveKey(request("k2"));
			const second = await store.beginWrite(entry({ key: "k2" }));
			await store.endWrite(second, { key: "k2", receipt: null }, NOW);
			expect(await store.reserveKey(request("k2"))).toStrictEqual({ kind: "new" });
			expect(await store.interruptedWrites(PROJECT)).toStrictEqual([]);
		});

		it("blocks an entry with the revision found, and drops only a blocked one", async () => {
			const store = open(tempFolder());
			const id = await store.beginWrite(entry());
			await store.dropWrite(id);
			expect(await store.interruptedWrites(PROJECT)).toHaveLength(1);
			const later = new Date(NOW.getTime() + 1000);
			await store.blockWrite(id, `sha256:${"c".repeat(64)}`, later);
			expect(await store.interruptedWrites(PROJECT)).toMatchObject([
				{
					id,
					state: "blocked",
					currentRevision: `sha256:${"c".repeat(64)}`,
					blockedAt: later.toISOString(),
				},
			]);
			await store.dropWrite(id);
			expect(await store.interruptedWrites(PROJECT)).toStrictEqual([]);
		});

		it("brings a schema 1 file up to the current schema, keeping its receipts", async () => {
			const data = tempFolder();
			const path = join(data, RUNTIME_FILE);
			const db = new DatabaseSync(path);
			// Schema 1 as SHIP-12.2 shipped it.
			db.exec(`CREATE TABLE receipts (key TEXT PRIMARY KEY, operation TEXT NOT NULL, project_uid TEXT NOT NULL,
				fingerprint TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pending', 'done')), receipt TEXT,
				created_at TEXT NOT NULL, completed_at TEXT) STRICT;
				CREATE INDEX receipts_by_created_at ON receipts (created_at);
				PRAGMA application_id = 1397248082; PRAGMA user_version = 1;`);
			db.close();
			const first = open(data);
			await first.reserveKey(request("k1"));
			await first.completeKey("k1", RECEIPT, NOW);
			first.close();
			// Back to 1, as a file written by v0.3 would be, with the journal table gone.
			const back = new DatabaseSync(path);
			back.exec(
				"DROP TABLE writes; DROP TABLE claims; DROP TABLE claim_clock; DROP TABLE claim_epochs; DROP TABLE claim_holders; DROP TABLE executions; DROP TABLE runner_checkins; PRAGMA user_version = 1;",
			);
			back.close();
			const store = open(data);
			expect(await store.reserveKey(request("k1"))).toStrictEqual({
				kind: "done",
				receipt: RECEIPT,
			});
			expect(await store.interruptedWrites(PROJECT)).toStrictEqual([]);
			const check = new DatabaseSync(path, { readOnly: true });
			try {
				expect({ ...check.prepare("PRAGMA user_version").get() }).toStrictEqual({
					user_version: RUNTIME_SCHEMA_VERSION,
				});
			} finally {
				check.close();
			}
		});

		it("lists the projects with an open entry, reading only (SHIP-262)", async () => {
			const data = tempFolder();
			// Nothing was ever written: none, and asking creates nothing.
			const empty = snapshot(data);
			expect(await open(data).projectsWithOpenWrites()).toStrictEqual([]);
			expect(snapshot(data)).toStrictEqual(empty);

			const writer = open(data);
			await writer.beginWrite(entry());
			await writer.beginWrite(entry());
			const blocked = await writer.beginWrite(entry({ projectUid: OTHER }));
			await writer.blockWrite(blocked, null, NOW);
			// The writer itself, and another process that has written nothing.
			expect(await writer.projectsWithOpenWrites()).toStrictEqual([PROJECT]);
			writer.close();
			const reader = open(data);
			expect(await reader.projectsWithOpenWrites()).toStrictEqual([PROJECT]);
			// Once the same store writes, it answers from its own handle.
			await reader.beginWrite(entry({ projectUid: OTHER }));
			expect(await reader.projectsWithOpenWrites()).toStrictEqual([PROJECT, OTHER].sort());
		});

		it("peeks at a project's entries for a dry run, read only, creating nothing (SHIP-300.6)", async () => {
			const data = tempFolder();
			const empty = snapshot(data);
			expect(await open(data).peekInterruptedWrites(PROJECT)).toStrictEqual([]);
			expect(snapshot(data)).toStrictEqual(empty);
			const writer = open(data);
			await writer.beginWrite(entry());
			const blocked = await writer.beginWrite(entry());
			await writer.blockWrite(blocked, null, NOW);
			await writer.beginWrite(entry({ projectUid: OTHER }));
			const entries = await writer.interruptedWrites(PROJECT);
			expect(entries).toHaveLength(2);
			expect(await writer.peekInterruptedWrites(PROJECT)).toStrictEqual(entries);
			writer.close();
			expect(await open(data).peekInterruptedWrites(PROJECT)).toStrictEqual(entries);
		});

		it("lists none in a schema 1 file without bringing it up, and refuses a newer one", async () => {
			const data = tempFolder();
			const path = join(data, RUNTIME_FILE);
			const db = new DatabaseSync(path);
			db.exec(`CREATE TABLE receipts (key TEXT PRIMARY KEY) STRICT;
				PRAGMA application_id = 1397248082; PRAGMA user_version = 1;`);
			db.close();
			expect(await open(data).projectsWithOpenWrites()).toStrictEqual([]);
			const check = new DatabaseSync(path, { readOnly: true });
			try {
				expect({ ...check.prepare("PRAGMA user_version").get() }).toStrictEqual({
					user_version: 1,
				});
			} finally {
				check.close();
			}
			const newer = new DatabaseSync(path);
			newer.exec(`PRAGMA user_version = ${RUNTIME_SCHEMA_VERSION + 1};`);
			newer.close();
			expect((await failureOf(open(data).projectsWithOpenWrites())).error).toMatchObject({
				code: "store.runtime_invalid",
				details: { reason: "newer_schema" },
			});
		});

		it("refuses an entry ShipFR couldn't have written as damaged", async () => {
			const data = tempFolder();
			const store = open(data);
			await store.beginWrite(entry());
			store.close();
			const db = new DatabaseSync(join(data, RUNTIME_FILE));
			db.exec("UPDATE writes SET temps = 'not json'");
			db.close();
			expect((await failureOf(open(data).interruptedWrites(PROJECT))).error).toMatchObject({
				code: "store.runtime_invalid",
				details: { reason: "damaged" },
			});
		});
	});

	it("gives one key to one of two processes taking it at once", spawns, async () => {
		const data = tempFolder();
		// Bring the schema up first, so both racers find the same file.
		const store = open(data);
		await store.reserveKey(request("setup"));
		store.close();
		// A file URL: import() takes no bare Windows path (D:\...), only a URL (SHIP-364.12).
		const module = new URL("../src/index.ts", import.meta.url).href;
		const keys = 20;
		const start = Date.now() + 400;
		const racer = (project: string): Promise<string> => {
			const script = `
				const { createFileRuntimeStore } = await import(${JSON.stringify(module)});
				const store = createFileRuntimeStore(${JSON.stringify(data)});
				while (Date.now() < ${start}) {}
				const out = [];
				for (let i = 0; i < ${keys}; i += 1) {
					const state = await store.reserveKey({ key: "race-" + i, operation: "issue.create", projectUid: ${JSON.stringify(project)}, request: ${JSON.stringify(project)}, now: new Date() });
					out.push(state.kind);
				}
				store.close();
				console.log(JSON.stringify(out));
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
		const [a, b] = await Promise.all([racer(PROJECT), racer(OTHER)]);
		const left = JSON.parse(a ?? "[]") as string[];
		const right = JSON.parse(b ?? "[]") as string[];
		expect(left).toHaveLength(keys);
		expect(right).toHaveLength(keys);
		for (let i = 0; i < keys; i += 1) {
			expect([left[i], right[i]].sort()).toStrictEqual(["new", "reused"]);
		}
	});
});
