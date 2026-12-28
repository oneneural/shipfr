import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DecisionRecord, WriteEntry } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFileRuntimeStore,
	type FileRuntimeStore,
	RUNTIME_FILE,
	RUNTIME_SCHEMA_VERSION,
} from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-710, ADR 0026's amendment: the decisions given on this machine, in a table of their own beside the versioned
// schema, recorded in the transaction that ends the write of their review.

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER = "019b3fa1-2ce8-7000-8000-000000000002";
const ISSUE = "019b3fa1-2ce8-7000-8000-000000000011";
const KEY = { projectUid: PROJECT, issueUid: ISSUE };
const NOW = new Date("2026-12-28T10:00:00.000Z");
const NONE = { kind: "read", decisions: [] };

const stores: FileRuntimeStore[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function open(folder: string): FileRuntimeStore {
	const store = createFileRuntimeStore(folder);
	stores.push(store);
	return store;
}

const entry: WriteEntry = {
	projectUid: PROJECT,
	operation: "review.add",
	key: null,
	issueUid: ISSUE,
	issueId: "ATL-1",
	file: "ATL-1-r1.md",
	expectedRevision: null,
	newRevision: "sha256:1",
	temps: [],
	planned: null,
	startedAt: NOW.toISOString(),
};

const row = (n: number, extra: Partial<DecisionRecord> = {}): DecisionRecord => ({
	projectUid: PROJECT,
	uid: `019b3fa1-2ce8-7000-8000-0000000000a${n}`,
	issueUid: ISSUE,
	id: `ATL-1-r${n}`,
	decision: "approved",
	planRevision: "sha256:abc",
	actor: "dana",
	createdAt: `2026-12-28T09:00:0${n}Z`,
	...extra,
});

/** A write of `rows`, from its entry to its end. */
async function decide(store: FileRuntimeStore, ...rows: DecisionRecord[]): Promise<string> {
	const id = await store.beginWrite(entry);
	await store.endWrite(id, { key: null, receipt: null, decided: rows }, NOW);
	return id;
}

/** Runs SQL on the file, as another program would. */
function sql(folder: string, text: string): void {
	const db = new DatabaseSync(join(folder, RUNTIME_FILE));
	db.exec(text);
	db.close();
}

function versionAndTable(folder: string): [number, boolean] {
	const db = new DatabaseSync(join(folder, RUNTIME_FILE), { readOnly: true });
	try {
		const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
			user_version: number;
		};
		const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'decisions'").get();
		return [version, table !== undefined];
	} finally {
		db.close();
	}
}

describe("the decisions given on this machine", () => {
	it("are recorded with the write's end, read by issue, oldest first, and stay across a reopen", async () => {
		const folder = tempFolder();
		const store = open(folder);
		await decide(store, row(2, { decision: "changes_requested" }));
		await decide(store, row(1), row(3, { decision: "reopened", planRevision: null }));
		await decide(store, row(4, { projectUid: OTHER }), row(5, { issueUid: OTHER }));
		const all = [
			row(1),
			row(2, { decision: "changes_requested" }),
			row(3, { decision: "reopened", planRevision: null }),
		];
		expect(await store.readDecisions(KEY)).toStrictEqual({ kind: "read", decisions: all });
		expect(await open(folder).readDecisions(KEY)).toStrictEqual({ kind: "read", decisions: all });
	});

	it("are recorded only as their entry ends: not before, not for one that is gone, never twice", async () => {
		const store = open(tempFolder());
		const id = await store.beginWrite(entry);
		expect(await store.readDecisions(KEY)).toStrictEqual(NONE);
		const end = { key: null, receipt: null, decided: [row(1)] };
		await store.endWrite(id, end, NOW);
		await store.endWrite(id, { ...end, decided: [row(2)] }, NOW);
		await decide(store, row(1, { actor: "lee" }));
		expect(await store.readDecisions(KEY)).toStrictEqual({ kind: "read", decisions: [row(1)] });
	});

	it("and the entry's end land together or not at all", async () => {
		const folder = tempFolder();
		const store = open(folder);
		const id = await store.beginWrite(entry);
		sql(
			folder,
			"CREATE TRIGGER no_decision BEFORE INSERT ON decisions BEGIN SELECT RAISE(ABORT, 'no'); END",
		);
		await expect(
			store.endWrite(id, { key: null, receipt: null, decided: [row(1)] }, NOW),
		).rejects.toThrow();
		expect((await store.interruptedWrites(PROJECT)).map((one) => one.id)).toStrictEqual([id]);
		expect(await store.readDecisions(KEY)).toStrictEqual(NONE);
	});

	it("are none in a file without the table, which a read leaves as it is and a write makes, its version the same", async () => {
		const folder = tempFolder();
		const first = open(folder);
		await decide(first);
		first.close();
		// The file closes a turn later.
		await new Promise((resolve) => setImmediate(resolve));
		// As an earlier release of the same schema version leaves the file.
		sql(folder, "DROP TABLE decisions");
		const before = snapshot(folder);
		const reading = open(folder);
		expect(await reading.readDecisions(KEY)).toStrictEqual(NONE);
		reading.close();
		expect(snapshot(folder)[`./${RUNTIME_FILE}`]).toBe(before[`./${RUNTIME_FILE}`]);
		expect(versionAndTable(folder)).toStrictEqual([RUNTIME_SCHEMA_VERSION, false]);
		await decide(open(folder), row(1));
		expect(versionAndTable(folder)).toStrictEqual([RUNTIME_SCHEMA_VERSION, true]);
	});

	it("have their table in a file brought up from an earlier schema version", async () => {
		const folder = tempFolder();
		const first = open(folder);
		await decide(first);
		first.close();
		await new Promise((resolve) => setImmediate(resolve));
		sql(folder, "DROP TABLE decisions; DROP TABLE runner_checkins; PRAGMA user_version = 6");
		expect(await open(folder).readDecisions(KEY)).toStrictEqual(NONE);
		expect(versionAndTable(folder)).toStrictEqual([6, false]);
		const store = open(folder);
		await decide(store, row(1));
		expect(versionAndTable(folder)).toStrictEqual([RUNTIME_SCHEMA_VERSION, true]);
		expect(await store.readDecisions(KEY)).toStrictEqual({ kind: "read", decisions: [row(1)] });
	});

	it("are none where nothing was ever written, and asking creates nothing", async () => {
		const folder = tempFolder();
		expect(await open(folder).readDecisions(KEY)).toStrictEqual(NONE);
		expect(Object.keys(snapshot(folder))).toStrictEqual(["."]);
	});

	it("can't be read from a row ShipFR couldn't have written", async () => {
		const folder = tempFolder();
		const store = open(folder);
		await decide(store, row(1));
		sql(folder, "UPDATE decisions SET decision = 'perhaps'");
		expect(await store.readDecisions(KEY)).toMatchObject({ kind: "unavailable" });
	});
});
