import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClaimDecision, ClaimRecord, ClaimState } from "@shipfr/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFileRuntimeStore, type FileRuntimeStore, RUNTIME_FILE } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-273.2: a project's claims in one read, for lists and ready work. Every SQLite handle the store opens is
// counted, so a test can say how many times a read opened runtime.sqlite.

const opens = vi.hoisted(() => ({ readOnly: 0, writable: 0 }));

vi.mock("node:sqlite", async (importOriginal) => {
	const sqlite = await importOriginal<typeof import("node:sqlite")>();
	class CountedDatabase extends sqlite.DatabaseSync {
		constructor(path: string, options?: ConstructorParameters<typeof sqlite.DatabaseSync>[1]) {
			super(path, options ?? {});
			if (options?.readOnly === true) opens.readOnly += 1;
			else opens.writable += 1;
		}
	}
	return { ...sqlite, DatabaseSync: CountedDatabase };
});

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER_PROJECT = "019b3fa1-2ce8-7000-8000-000000000002";
const issue = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;
const TOKEN = "t".repeat(43);

const stores: FileRuntimeStore[] = [];
beforeEach(() => {
	opens.readOnly = 0;
	opens.writable = 0;
});
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function open(dataFolder: string): FileRuntimeStore {
	const store = createFileRuntimeStore(dataFolder);
	stores.push(store);
	return store;
}

function record(extra: Partial<ClaimRecord> = {}): ClaimRecord {
	return {
		generation: 1,
		epoch: 1,
		state: "held",
		actor: "ship-cl",
		via: "cli",
		agent: null,
		session: null,
		leaseMs: 3_600_000,
		claimedAt: "2026-12-02T10:00:00.000Z",
		renewedAt: "2026-12-02T10:00:00.000Z",
		expiresAt: "2026-12-02T11:00:00.000Z",
		endedAt: null,
		endedBy: null,
		...extra,
	};
}

function keep(put: ClaimRecord): (state: ClaimState) => ClaimDecision<null> {
	return () => ({
		put,
		grant: true,
		seen: "2026-12-02T10:00:00.000Z",
		endLeasesAt: null,
		result: null,
	});
}

/** A data folder whose runtime.sqlite another process wrote: claims in two projects, one released. */
async function seeded(): Promise<string> {
	const data = tempFolder();
	const writer = createFileRuntimeStore(data);
	await writer.updateClaim({ projectUid: PROJECT, issueUid: issue(1) }, TOKEN, keep(record()));
	await writer.updateClaim(
		{ projectUid: PROJECT, issueUid: issue(2) },
		TOKEN,
		keep(record({ actor: "ship-cx", via: "mcp claude-code" })),
	);
	await writer.updateClaim(
		{ projectUid: PROJECT, issueUid: issue(3) },
		TOKEN,
		keep(record({ state: "released", endedAt: "2026-12-02T10:30:00.000Z", endedBy: "ship-cl" })),
	);
	await writer.updateClaim(
		{ projectUid: OTHER_PROJECT, issueUid: issue(4) },
		TOKEN,
		keep(record()),
	);
	writer.close();
	opens.readOnly = 0;
	opens.writable = 0;
	return data;
}

describe("reading a project's claims at once", () => {
	it("reads every held claim of the project in one read-only open, leaving the file's bytes as they were", async () => {
		const data = await seeded();
		const path = join(data, RUNTIME_FILE);
		const before = readFileSync(path);
		const reader = open(data);
		const read = await reader.readClaims(PROJECT);
		expect(read).toStrictEqual({
			kind: "read",
			records: new Map([
				[issue(1), record()],
				[issue(2), record({ actor: "ship-cx", via: "mcp claude-code" })],
			]),
			highWater: "2026-12-02T10:00:00.000Z",
			epoch: 1,
		});
		expect(opens).toStrictEqual({ readOnly: 1, writable: 0 });
		// The handle is kept: the next list opens nothing.
		await reader.readClaims(OTHER_PROJECT);
		expect(opens).toStrictEqual({ readOnly: 1, writable: 0 });
		reader.close();
		expect(readFileSync(path)).toStrictEqual(before);
	});

	it("never creates runtime.sqlite, and opens nothing when it doesn't exist", async () => {
		const data = tempFolder();
		const store = open(data);
		expect(await store.readClaims(PROJECT)).toStrictEqual({
			kind: "read",
			records: new Map(),
			highWater: null,
			epoch: 1,
		});
		expect(existsSync(join(data, RUNTIME_FILE))).toBe(false);
		expect(opens).toStrictEqual({ readOnly: 0, writable: 0 });
	});

	it("finds none in a file from before claims (schema 2), and never migrates it", async () => {
		const data = tempFolder();
		const path = join(data, RUNTIME_FILE);
		const { DatabaseSync } = await import("node:sqlite");
		const make = new DatabaseSync(path);
		make.exec(
			"PRAGMA application_id = 1397248082; PRAGMA user_version = 2; CREATE TABLE receipts (key TEXT); CREATE TABLE writes (id INTEGER)",
		);
		make.close();
		opens.writable = 0;
		const store = open(data);
		expect(await store.readClaims(PROJECT)).toStrictEqual({
			kind: "read",
			records: new Map(),
			highWater: null,
			epoch: 1,
		});
		store.close();
		const check = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...check.prepare("PRAGMA user_version").get() }).toStrictEqual({ user_version: 2 });
		} finally {
			check.close();
		}
		expect(opens.writable).toBe(0);
	});

	it("uses the writable handle once this process has written, opening nothing more", async () => {
		const data = tempFolder();
		const store = open(data);
		await store.updateClaim({ projectUid: PROJECT, issueUid: issue(1) }, TOKEN, keep(record()));
		expect(opens).toStrictEqual({ readOnly: 0, writable: 1 });
		const read = await store.readClaims(PROJECT);
		expect(read.kind === "read" && [...read.records.keys()]).toStrictEqual([issue(1)]);
		expect(opens).toStrictEqual({ readOnly: 0, writable: 1 });
	});

	it("answers unavailable for a file that isn't ShipFR's, and leaves it alone", async () => {
		const data = tempFolder();
		const path = join(data, RUNTIME_FILE);
		writeFileSync(path, "not a database ".repeat(400));
		const before = readFileSync(path);
		const read = await open(data).readClaims(PROJECT);
		expect(read.kind).toBe("unavailable");
		expect(read.kind === "unavailable" && read.message).toContain(path);
		expect(readFileSync(path)).toStrictEqual(before);
	});
});
