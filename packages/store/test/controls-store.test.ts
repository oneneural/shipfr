import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ControlAnswerRow, ControlRow, ControlWritten, WriteEntry } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFileRuntimeStore,
	type FileRuntimeStore,
	RUNTIME_FILE,
	RUNTIME_SCHEMA_VERSION,
} from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-749, ADR 0030's amendment: the controls given on this machine, their answers and the start a retry's key opened,
// in tables of their own beside the versioned schema, recorded in the transaction that ends the write of their file.

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER = "019b3fa1-2ce8-7000-8000-000000000002";
const ISSUE = "019b3fa1-2ce8-7000-8000-000000000011";
const NOW = new Date("2026-12-28T10:00:00.000Z");
const NONE = { kind: "read", controls: [], answers: [] };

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
	operation: "control.create",
	key: null,
	issueUid: ISSUE,
	issueId: "ATL-1",
	file: "ATL-1-e1-c1.md",
	expectedRevision: null,
	newRevision: "sha256:1",
	temps: [],
	planned: null,
	startedAt: NOW.toISOString(),
};

const control = (n: number, extra: Partial<ControlRow> = {}): ControlRow => ({
	projectUid: PROJECT,
	uid: `019b3fa1-2ce8-7000-8000-0000000000a${n}`,
	issueUid: ISSUE,
	executionUid: "019b3fa1-2ce8-7000-8000-0000000000e1",
	id: `ATL-1-e1-c${n}`,
	kind: "retry",
	actor: "dana",
	agent: null,
	via: "web",
	createdAt: `2026-12-28T09:00:0${n}Z`,
	startedAs: null,
	...extra,
});

const answer = (n: number, extra: Partial<ControlAnswerRow> = {}): ControlAnswerRow => ({
	projectUid: PROJECT,
	uid: `019b3fa1-2ce8-7000-8000-0000000000b${n}`,
	issueUid: ISSUE,
	controlUid: control(n).uid,
	controlId: control(n).id,
	outcome: "accepted",
	runner: "herdr",
	actor: "dana",
	agent: "claude-1",
	via: "mcp claude-code",
	createdAt: `2026-12-28T09:10:0${n}Z`,
	...extra,
});

const started = (n: number, startedAs: string, projectUid = PROJECT): ControlWritten => ({
	kind: "start",
	projectUid,
	id: `ATL-1-e1-c${n}`,
	startedAs,
});

/** Each in a write of its own, from its entry to its end. */
async function write(store: FileRuntimeStore, ...all: ControlWritten[]): Promise<void> {
	for (const controlled of all) {
		const id = await store.beginWrite(entry);
		await store.endWrite(id, { key: null, receipt: null, controlled }, NOW);
	}
}

const given = (row: ControlRow): ControlWritten => ({ kind: "control", control: row });
const answered = (row: ControlAnswerRow): ControlWritten => ({ kind: "answer", answer: row });

function sql(folder: string, text: string): void {
	const db = new DatabaseSync(join(folder, RUNTIME_FILE));
	db.exec(text);
	db.close();
}

function versionAndTables(folder: string): [number, string[]] {
	const db = new DatabaseSync(join(folder, RUNTIME_FILE), { readOnly: true });
	try {
		const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
			user_version: number;
		};
		const tables = db
			.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'control%'")
			.all() as { name: string }[];
		return [version, tables.map((one) => one.name).sort()];
	} finally {
		db.close();
	}
}

describe("the controls given on this machine", () => {
	it("are read by project or by issue, with their answers, and stay across a reopen", async () => {
		const folder = tempFolder();
		const store = open(folder);
		const elsewhere = control(3, { issueUid: OTHER });
		await write(store, given(control(2)), given(control(1, { kind: "cancel" })), given(elsewhere));
		await write(store, given(control(4, { projectUid: OTHER })), answered(answer(1)));
		await write(store, answered(answer(2, { outcome: "refused", runner: null, agent: null })));
		const mine = [control(1, { kind: "cancel" }), control(2)];
		const answers = [answer(1), answer(2, { outcome: "refused", runner: null, agent: null })];
		for (const one of [store, open(folder)]) {
			expect(await one.readControls({ projectUid: PROJECT, issueUid: ISSUE })).toStrictEqual({
				kind: "read",
				controls: mine,
				answers,
			});
			expect(await one.readControls({ projectUid: PROJECT })).toStrictEqual({
				kind: "read",
				controls: [...mine, elsewhere],
				answers,
			});
		}
	});

	it("keep the first attempt that a retry's key started, a cancel none", async () => {
		const store = open(tempFolder());
		await write(store, given(control(1)), given(control(2, { kind: "cancel" })));
		await write(store, started(1, "ATL-1-e2", OTHER), started(3, "ATL-1-e2"));
		await write(store, started(1, "ATL-1-e2"), started(1, "ATL-1-e3"), started(2, "ATL-1-e2"));
		expect(await store.readControls({ projectUid: PROJECT })).toMatchObject({
			controls: [{ startedAs: "ATL-1-e2" }, { startedAs: null }],
		});
	});

	it("are recorded only as their entry ends, never twice, and together with it", async () => {
		const folder = tempFolder();
		const store = open(folder);
		const id = await store.beginWrite(entry);
		expect(await store.readControls({ projectUid: PROJECT })).toStrictEqual(NONE);
		const end = { key: null, receipt: null };
		await store.endWrite(id, { ...end, controlled: given(control(1)) }, NOW);
		await store.endWrite(id, { ...end, controlled: given(control(2)) }, NOW);
		await write(store, given(control(1, { actor: "lee" })));
		const one = { kind: "read", controls: [control(1)], answers: [] };
		expect(await store.readControls({ projectUid: PROJECT })).toStrictEqual(one);
		sql(
			folder,
			"CREATE TRIGGER no_answer BEFORE INSERT ON control_answers BEGIN SELECT RAISE(ABORT, 'no'); END",
		);
		const open1 = await store.beginWrite(entry);
		await expect(
			store.endWrite(open1, { ...end, controlled: answered(answer(1)) }, NOW),
		).rejects.toThrow();
		expect((await store.interruptedWrites(PROJECT)).map((row) => row.id)).toStrictEqual([open1]);
	});

	it("are none in a file without the tables, which a read leaves as it is and a write makes, its version the same", async () => {
		const folder = tempFolder();
		const first = open(folder);
		await write(first, given(control(1)));
		first.close();
		// The file closes a turn later.
		await new Promise((resolve) => setImmediate(resolve));
		// As an earlier release of the same schema version leaves the file.
		sql(folder, "DROP TABLE controls; DROP TABLE control_answers");
		const before = snapshot(folder);
		const reading = open(folder);
		expect(await reading.readControls({ projectUid: PROJECT })).toStrictEqual(NONE);
		reading.close();
		expect(snapshot(folder)[`./${RUNTIME_FILE}`]).toBe(before[`./${RUNTIME_FILE}`]);
		expect(versionAndTables(folder)).toStrictEqual([RUNTIME_SCHEMA_VERSION, []]);
		await write(open(folder), given(control(1)));
		expect(versionAndTables(folder)).toStrictEqual([
			RUNTIME_SCHEMA_VERSION,
			["control_answers", "controls"],
		]);
	});

	it.each([
		["UPDATE controls SET kind = 'perhaps'"],
		["UPDATE control_answers SET outcome = 'perhaps'"],
	])("can't be read from a row ShipFR couldn't have written: %s", async (change) => {
		const folder = tempFolder();
		const store = open(folder);
		await write(store, given(control(1)), answered(answer(1)));
		sql(folder, change);
		expect(await store.readControls({ projectUid: PROJECT })).toMatchObject({
			kind: "unavailable",
		});
	});
});
