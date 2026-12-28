import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
	ControlRow,
	ExecutionRecord,
	ExecutionStartRecord,
	StartWritten,
	WriteEntry,
} from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFileRuntimeStore,
	type FileRuntimeStore,
	RUNTIME_FILE,
	RUNTIME_SCHEMA_VERSION,
} from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-751, ADR 0014's amendment: what each attempt was started with on this machine, in a table of its own beside the
// versioned schema, recorded in the transaction that ends the write of its file, and read with the attempt's row.

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER = "019b3fa1-2ce8-7000-8000-000000000002";
const ISSUE = "019b3fa1-2ce8-7000-8000-000000000011";
const ISSUE_2 = "019b3fa1-2ce8-7000-8000-000000000012";
const AT = "2026-12-28T10:00:00.000Z";
const END = { key: null, receipt: null };
const RETRY = "ATL-1-e1-c1";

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
	operation: "execution.start",
	key: null,
	issueUid: ISSUE,
	issueId: "ATL-1",
	file: "ATL-1-e1.md",
	expectedRevision: null,
	newRevision: "sha256:1",
	temps: [],
	planned: null,
	startedAt: AT,
};

const attempt = (n: number, issueUid = ISSUE): ExecutionRecord => ({
	uid: `019b3fa1-2ce8-7000-8000-0000000000e${n}`,
	issueUid,
	id: `ATL-1-e${n}`,
	file: `.shipfr/executions/ATL-1-e${n}.md`,
	generation: n,
	agent: null,
	session: null,
	startedAt: AT,
	lastSeenAt: AT,
	endedAt: null,
	outcome: null,
	worktreePath: null,
	commonDir: null,
});

const PLAIN: ExecutionStartRecord = {
	actor: "agent-1",
	via: "cli",
	runner: null,
	dispatchKey: null,
	retryOf: null,
};

async function claim(store: FileRuntimeStore, row: ExecutionRecord, projectUid = PROJECT) {
	await store.updateClaim({ projectUid, issueUid: row.issueUid }, null, () => ({
		put: null,
		grant: false,
		seen: AT,
		endLeasesAt: null,
		result: null,
		executions: { start: row, end: [], touch: [] },
	}));
}

/** The attempt's row, then its file's write with what it was started with. */
async function start(
	store: FileRuntimeStore,
	row: ExecutionRecord,
	extra: Partial<StartWritten> = {},
): Promise<void> {
	await claim(store, row, extra.projectUid);
	const started = { projectUid: PROJECT, issueUid: row.issueUid, uid: row.uid, ...PLAIN, ...extra };
	await store.endWrite(await store.beginWrite(entry), { ...END, started }, new Date(AT));
}

async function retry(store: FileRuntimeStore, n: number, extra: Partial<ControlRow> = {}) {
	const control: ControlRow = {
		projectUid: PROJECT,
		uid: `019b3fa1-2ce8-7000-8000-0000000000a${n}`,
		issueUid: ISSUE,
		executionUid: attempt(1).uid,
		id: RETRY,
		kind: "retry",
		actor: "dana",
		agent: null,
		via: "web",
		createdAt: `2026-12-28T09:00:0${n}Z`,
		...extra,
	};
	const controlled = { kind: "control" as const, control };
	await store.endWrite(await store.beginWrite(entry), { ...END, controlled }, new Date(AT));
}

async function startedAs(store: FileRuntimeStore, projectUid = PROJECT) {
	const read = await store.readControls({ projectUid });
	if (read.kind !== "read") throw new Error(read.message);
	return read.controls.map((one) => one.startedAs);
}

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
		const table = db
			.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'execution_starts'")
			.get();
		return [version, table !== undefined];
	} finally {
		db.close();
	}
}

describe("what an attempt was started with", () => {
	it("is read with its row, by project, by issue and under a claim, across a reopen", async () => {
		const folder = tempFolder();
		const store = open(folder);
		const full: ExecutionStartRecord = {
			actor: "agent-1",
			via: "mcp claude-code",
			runner: { name: "herdr", instance: "pane 1", controls: ["cancel", "retry"] },
			dispatchKey: "job-1",
			retryOf: "ATL-1-e0",
		};
		const bare = { ...PLAIN, runner: { name: "herdr", instance: null, controls: [] } };
		await start(store, attempt(1), full);
		await start(store, attempt(2, ISSUE_2), bare);
		// Killed before its file landed, or an older ShipFR's.
		await claim(store, attempt(3));
		const first = { ...attempt(1), started: full };
		for (const one of [store, open(folder)]) {
			const all = await one.readExecutions(PROJECT);
			const byId =
				all.kind === "read" ? [...all.executions].sort((a, b) => a.generation - b.generation) : [];
			expect(byId).toStrictEqual([first, { ...attempt(2, ISSUE_2), started: bare }, attempt(3)]);
			const read = await one.readClaim({ projectUid: PROJECT, issueUid: ISSUE });
			expect(read.kind === "read" && read.executions).toStrictEqual([first, attempt(3)]);
			const fence = await one.readFence({ projectUid: PROJECT, issueUid: ISSUE }, null);
			expect(fence.executions).toStrictEqual([first, attempt(3)]);
		}
		await store.updateClaim({ projectUid: PROJECT, issueUid: ISSUE }, null, (state) => {
			expect(state.executions).toStrictEqual([first, attempt(3)]);
			return { put: null, grant: false, seen: AT, endLeasesAt: null, result: null };
		});
	});

	it("is recorded only as its file's write ends, once, and together with it", async () => {
		const folder = tempFolder();
		const store = open(folder);
		await start(store, attempt(1), { dispatchKey: "job-1" });
		const again = { projectUid: PROJECT, issueUid: ISSUE, uid: attempt(1).uid, ...PLAIN };
		await store.endWrite(await store.beginWrite(entry), { ...END, started: again }, new Date(AT));
		await claim(store, attempt(2));
		const other = { ...again, uid: attempt(2).uid };
		// An entry another process settled already.
		await store.endWrite("999", { ...END, started: other }, new Date(AT));
		const read = await store.readExecutions(PROJECT);
		expect(
			read.kind === "read" && read.executions.map((one) => one.started?.dispatchKey),
		).toStrictEqual(["job-1", undefined]);
		sql(
			folder,
			"CREATE TRIGGER no_start BEFORE INSERT ON execution_starts BEGIN SELECT RAISE(ABORT, 'no'); END",
		);
		const id = await store.beginWrite(entry);
		await expect(store.endWrite(id, { ...END, started: other }, new Date(AT))).rejects.toThrow();
		expect((await store.interruptedWrites(PROJECT)).map((row) => row.id)).toStrictEqual([id]);
	});

	it("is none in a file without the table, which a read leaves as it is and a write makes, its version the same", async () => {
		const folder = tempFolder();
		const first = open(folder);
		await claim(first, attempt(1));
		await retry(first, 1);
		first.close();
		// The file closes a turn later.
		await new Promise((resolve) => setImmediate(resolve));
		// As an earlier release of the same schema version leaves the file.
		sql(folder, "DROP TABLE execution_starts");
		const before = snapshot(folder);
		const reading = open(folder);
		const read = await reading.readExecutions(PROJECT);
		expect(read.kind === "read" && read.executions).toStrictEqual([attempt(1)]);
		expect(await startedAs(reading)).toStrictEqual([null]);
		reading.close();
		expect(snapshot(folder)[`./${RUNTIME_FILE}`]).toBe(before[`./${RUNTIME_FILE}`]);
		expect(versionAndTable(folder)).toStrictEqual([RUNTIME_SCHEMA_VERSION, false]);
		await start(open(folder), attempt(2));
		expect(versionAndTable(folder)).toStrictEqual([RUNTIME_SCHEMA_VERSION, true]);
	});

	it("isn't in a backup, nor anywhere in its rows", async () => {
		const store = open(tempFolder());
		await start(store, attempt(1), { dispatchKey: "job-1" });
		expect(JSON.stringify(await store.readBackupRows(PROJECT))).not.toContain("job-1");
	});
});

describe("the attempt a retry was started as", () => {
	it("is the first started with its ID as key, in its project, and none for a cancel", async () => {
		const store = open(tempFolder());
		await retry(store, 1);
		await retry(store, 2, { id: "ATL-1-e1-c2", kind: "cancel" });
		await start(store, attempt(1), { projectUid: OTHER, dispatchKey: RETRY });
		await start(store, attempt(2), { dispatchKey: "ATL-1-e1-c2" });
		expect(await startedAs(store)).toStrictEqual([null, null]);
		await start(store, attempt(3), { dispatchKey: RETRY });
		await start(store, attempt(4), { dispatchKey: RETRY });
		expect(await startedAs(store)).toStrictEqual(["ATL-1-e3", null]);
	});

	it("is none that an attempt from before the retry has the key of, whatever the clocks say", async () => {
		const store = open(tempFolder());
		await start(store, attempt(1), { dispatchKey: RETRY });
		await retry(store, 1, { createdAt: "2026-12-01T09:00:00Z" });
		expect(await startedAs(store)).toStrictEqual([null]);
	});

	it("is its own issue's, of two retries with one ID", async () => {
		const store = open(tempFolder());
		await retry(store, 1);
		await retry(store, 2, { issueUid: ISSUE_2 });
		await start(store, attempt(2), { dispatchKey: RETRY });
		expect(await startedAs(store)).toStrictEqual(["ATL-1-e2", null]);
	});
});
