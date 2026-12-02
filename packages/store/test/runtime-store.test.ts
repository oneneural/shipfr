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
import { fileURLToPath } from "node:url";
import type { KeyRequest } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFileRuntimeStore,
	type FileRuntimeStore,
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

describe("the runtime store", () => {
	it("creates nothing until the first keyed write, then runtime.sqlite at 0600 in a 0700 folder, with its schema", async () => {
		const data = join(tempFolder(), "shipfr");
		const store = open(data);
		expect(existsSync(data)).toBe(false);
		expect(await store.reserveKey(request("k1"))).toStrictEqual({ kind: "new" });
		const path = join(data, RUNTIME_FILE);
		expect(store.path).toBe(path);
		expect(mode(data)).toBe(0o700);
		expect(mode(path)).toBe(0o600);
		expect(mode(`${path}-wal`)).toBe(0o600);
		expect(mode(`${path}-shm`)).toBe(0o600);
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...db.prepare("PRAGMA user_version").get() }).toStrictEqual({ user_version: 1 });
			expect({ ...db.prepare("PRAGMA application_id").get() }).toStrictEqual({
				application_id: 0x53485052,
			});
			expect({ ...db.prepare("PRAGMA journal_mode").get() }).toStrictEqual({
				journal_mode: "wal",
			});
		} finally {
			db.close();
		}
		expect(RUNTIME_SCHEMA_VERSION).toBe(1);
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

	it("sets a looser mode back to 0600", async () => {
		const data = tempFolder();
		const path = join(data, RUNTIME_FILE);
		const first = open(data);
		await first.reserveKey(request("k1"));
		first.close();
		chmodSync(path, 0o644);
		await open(data).reserveKey(request("k2"));
		expect(mode(path)).toBe(0o600);
	});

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
					db.exec("PRAGMA application_id = 1397248082; PRAGMA user_version = 2; CREATE TABLE t(x)");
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
					for (let i = 0; i < 500; i += 1) db.exec(`INSERT INTO t VALUES ('${"x".repeat(100)}')`);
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

	it("gives one key to one of two processes taking it at once", async () => {
		const data = tempFolder();
		// Bring the schema up first, so both racers find the same file.
		const store = open(data);
		await store.reserveKey(request("setup"));
		store.close();
		const module = fileURLToPath(new URL("../src/index.ts", import.meta.url));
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
