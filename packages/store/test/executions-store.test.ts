import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ClaimDecision, ClaimRecord, ClaimState, NewIssueFile, WritePlan } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFileContentStore,
	createFileRuntimeStore,
	type FileRuntimeStore,
	RUNTIME_FILE,
} from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// ADR 0014, SHIP-277.3: execution files in .shipfr/executions/ and their rows in runtime.sqlite.

const NAME = "ATL-44-e1.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-000000000e01", quote: true },
		{ key: "id", value: "ATL-44-e1", quote: true },
		{ key: "generation", value: 1 },
	],
	body: "",
};
const CREATED =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000000e01"\nid: "ATL-44-e1"\ngeneration: 1\n---\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "executions");

describe("execution files on disk", () => {
	it("creates the folder and the file, lists and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listExecutionFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect(await store.createExecutionFile(root, NAME, FILE)).toStrictEqual({
			kind: "created",
			revision: revisionOf(new TextEncoder().encode(CREATED)),
		});
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(await store.createExecutionFile(root, NAME, FILE)).toStrictEqual({ kind: "exists" });
		writeFileSync(join(folder(root), ".ATL-44-e1.md.swp"), "x");
		writeFileSync(join(folder(root), "notes.txt"), "x");
		expect(await store.listExecutionFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		const read = await store.readExecutionFile(root, NAME);
		expect(read).toMatchObject({ kind: "read", source: { ok: true, data: { id: "ATL-44-e1" } } });
		expect(await store.readExecutionFile(root, "ATL-44-e2.md")).toStrictEqual({ kind: "missing" });
		expect(await store.readExecutionFile(root, "../project.md")).toMatchObject({
			kind: "unreadable",
		});
	});

	it("reads every file's text unparsed, and none through a symbolic link (ADR 0030)", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.readExecutionTexts(root)).toStrictEqual({ kind: "read", files: [] });
		await store.createExecutionFile(root, NAME, FILE);
		writeFileSync(join(folder(root), "ATL-44-e2.md"), "not frontmatter at all");
		writeFileSync(join(folder(root), ".ATL-44-e1.md.swp"), "x");
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), "ATL-44-e3.md"));
		expect(await store.readExecutionTexts(root)).toStrictEqual({
			kind: "read",
			files: [
				{ name: NAME, text: CREATED },
				{ name: "ATL-44-e2.md", text: "not frontmatter at all" },
				{ name: "ATL-44-e3.md", text: null },
			],
		});
	});

	it("doesn't follow a symbolic link", async () => {
		const root = project();
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await createFileContentStore().readExecutionFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("appends an entry after the last byte, journaled first, and ends the file once", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createExecutionFile(root, NAME, FILE);
		const plans: WritePlan[] = [];
		const journal = { begin: async (plan: WritePlan) => void plans.push(plan) };
		const first = await store.appendExecutionFile(
			root,
			NAME,
			{
				entry: { heading: "Progress 1", facts: [["At", "2026-12-03T10:05:00Z"]], text: "Read it." },
				expectedRevision: revisionOf(readFileSync(join(folder(root), NAME))),
			},
			journal,
		);
		expect(first.kind).toBe("written");
		const ended = await store.appendExecutionFile(root, NAME, {
			entry: {
				heading: "Ended",
				facts: [
					["At", "2026-12-03T10:10:00Z"],
					["Reason", "released"],
				],
			},
			end: { ended_at: "2026-12-03T10:10:00Z", outcome: "released" },
			expectedRevision: revisionOf(readFileSync(join(folder(root), NAME))),
		});
		expect(ended.kind).toBe("written");
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(
			`${CREATED.replace("generation: 1\n", 'generation: 1\nended_at: "2026-12-03T10:10:00Z"\noutcome: released\n')}\n## Progress 1\n\n- At: 2026-12-03T10:05:00Z\n\nRead it.\n\n## Ended\n\n- At: 2026-12-03T10:10:00Z\n- Reason: released\n`,
		);
		expect(plans).toHaveLength(1);
		expect(plans[0]).toMatchObject({ file: NAME, edited: [] });
		expect(readdirSync(folder(root))).toStrictEqual([NAME]);
	});

	it("writes nothing for a stale revision, a missing file or one that would pass 1 MiB", async () => {
		const root = project();
		const store = createFileContentStore();
		const entry = { heading: "Progress 1", facts: [["At", "2026-12-03T10:05:00Z"]] as const };
		expect(
			await store.appendExecutionFile(root, NAME, { entry, expectedRevision: "sha256:0" }),
		).toStrictEqual({ kind: "missing" });
		await store.createExecutionFile(root, NAME, FILE);
		const before = snapshot(root);
		const stale = await store.appendExecutionFile(root, NAME, {
			entry,
			expectedRevision: "sha256:0",
		});
		expect(stale).toStrictEqual({
			kind: "stale",
			currentRevision: revisionOf(readFileSync(join(folder(root), NAME))),
		});
		const big = await store.appendExecutionFile(root, NAME, {
			entry: { ...entry, text: "x".repeat(1024 * 1024) },
			expectedRevision: revisionOf(readFileSync(join(folder(root), NAME))),
		});
		expect(big).toMatchObject({ kind: "too_large" });
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("refuses a read-only file, untouched", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createExecutionFile(root, NAME, FILE);
		chmodSync(join(folder(root), NAME), 0o444);
		const failure = await store
			.appendExecutionFile(root, NAME, {
				entry: { heading: "Progress 1", facts: [["At", "2026-12-03T10:05:00Z"]] },
				expectedRevision: revisionOf(readFileSync(join(folder(root), NAME))),
			})
			.catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(PortFailure);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});

	it("settles an interrupted write by removing its temporary files", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createExecutionFile(root, NAME, FILE);
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), "partial");
		await store.settleExecutionWrite(root, { file: NAME, temps: [temp] }, "back");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});
});

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const ISSUE = "019b3fa1-2ce8-7000-8000-000000000044";
const KEY = { projectUid: PROJECT, issueUid: ISSUE };
const TOKEN = "t".repeat(43);
const AT = "2026-12-03T10:00:00.000Z";

const stores: FileRuntimeStore[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function open(data: string): FileRuntimeStore {
	const store = createFileRuntimeStore(data);
	stores.push(store);
	return store;
}

const claim: ClaimRecord = {
	generation: 1,
	epoch: 1,
	state: "held",
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: null,
	leaseMs: 3_600_000,
	claimedAt: AT,
	renewedAt: AT,
	expiresAt: "2026-12-03T11:00:00.000Z",
	endedAt: null,
	endedBy: null,
};

const row = {
	uid: "019b3fa1-2ce8-7000-8000-000000000e01",
	issueUid: ISSUE,
	id: "ATL-44-e1",
	file: ".shipfr/executions/ATL-44-e1.md",
	generation: 1,
	agent: "ship-cl",
	session: null,
	startedAt: AT,
	lastSeenAt: AT,
	endedAt: null,
	outcome: null,
	worktreePath: null,
	commonDir: null,
};

function decide(
	executions: ClaimDecision<null>["executions"],
	put: ClaimRecord | null = claim,
	seen = AT,
): (state: ClaimState) => ClaimDecision<null> {
	return () => ({
		put,
		grant: put !== null,
		seen,
		endLeasesAt: null,
		result: null,
		...(executions === undefined ? {} : { executions }),
	});
}

describe("execution rows in runtime.sqlite", () => {
	it("records the row in the claim's transaction, touches it, ends it once, and reads it back", async () => {
		const data = tempFolder();
		const store = open(data);
		await store.updateClaim(KEY, TOKEN, decide({ start: row, end: [], touch: [] }));
		expect((await store.readFence(KEY, TOKEN)).executions).toStrictEqual([row]);
		const later = "2026-12-03T10:20:00.000Z";
		await store.updateClaim(
			KEY,
			null,
			decide({ start: null, end: [], touch: [row.uid] }, null, later),
		);
		await store.touchExecution(row.uid, "2026-12-03T10:25:00.000Z");
		expect(
			(await store.readClaim(KEY)).kind === "read" && (await store.readClaim(KEY)),
		).toMatchObject({
			executions: [{ lastSeenAt: "2026-12-03T10:25:00.000Z" }],
		});
		const end = { uid: row.uid, endedAt: "2026-12-03T10:30:00.000Z", outcome: "released" as const };
		await store.updateClaim(KEY, null, decide({ start: null, end: [end], touch: [] }, null));
		await store.updateClaim(
			KEY,
			null,
			decide({ start: null, end: [{ ...end, endedAt: AT, outcome: "revoked" }], touch: [] }, null),
		);
		// Touching an ended one changes nothing.
		await store.touchExecution(row.uid, "2026-12-03T11:00:00.000Z");
		const read = await open(data).readExecutions(PROJECT);
		expect(read).toMatchObject({
			kind: "read",
			executions: [
				{
					...row,
					lastSeenAt: "2026-12-03T10:25:00.000Z",
					endedAt: end.endedAt,
					outcome: "released",
				},
			],
			highWater: AT,
			epoch: { epoch: 1 },
		});
		expect(read.kind === "read" && read.claims.get(ISSUE)).toMatchObject({ actor: "dana" });
	});

	it("keeps where a live execution works on this machine, from its start, a later read and a told place (ADR 0030)", async () => {
		const data = tempFolder();
		const store = open(data);
		const place = { worktreePath: "/work/wt17", commonDir: "/code/atlas/.git" };
		await store.updateClaim(
			KEY,
			TOKEN,
			decide({ start: { ...row, ...place }, end: [], touch: [] }),
		);
		expect((await store.readFence(KEY, TOKEN)).executions).toStrictEqual([{ ...row, ...place }]);
		await store.placeExecution(row.uid, { worktreePath: "/work/wt18", commonDir: place.commonDir });
		expect(await open(data).readExecutions(PROJECT)).toMatchObject({
			executions: [{ worktreePath: "/work/wt18", commonDir: place.commonDir }],
		});
		// A told place clears it: the attempt works somewhere this machine can't name.
		await store.placeExecution(row.uid, null);
		expect(await open(data).readExecutions(PROJECT)).toMatchObject({
			executions: [{ worktreePath: null, commonDir: null }],
		});
		// An ended execution keeps where it last was.
		await store.placeExecution(row.uid, place);
		const end = { uid: row.uid, endedAt: "2026-12-03T10:30:00.000Z", outcome: "released" as const };
		await store.updateClaim(KEY, null, decide({ start: null, end: [end], touch: [] }, null));
		await store.placeExecution(row.uid, {
			worktreePath: "/elsewhere",
			commonDir: "/elsewhere/.git",
		});
		expect(await open(data).readExecutions(PROJECT)).toMatchObject({
			executions: [{ ...place, endedAt: end.endedAt }],
		});
	});

	it("reads a schema 5 file's executions without where they work, and never migrates it (ADR 0030)", async () => {
		const data = tempFolder();
		const writer = open(data);
		await writer.updateClaim(KEY, TOKEN, decide({ start: row, end: [], touch: [] }));
		writer.close();
		// The file as a build before schema 6 left it: no worktree_path or common_dir.
		const path = join(data, RUNTIME_FILE);
		const db = new DatabaseSync(path);
		db.exec(
			"ALTER TABLE executions DROP COLUMN worktree_path; ALTER TABLE executions DROP COLUMN common_dir; PRAGMA user_version = 5;",
		);
		db.close();
		const reader = open(data);
		expect(await reader.readExecutions(PROJECT)).toMatchObject({
			kind: "read",
			executions: [{ ...row, worktreePath: null, commonDir: null }],
		});
		reader.close();
		// Still schema 5, its columns as they were: a read never migrates.
		const check = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...check.prepare("PRAGMA user_version").get() }).toStrictEqual({ user_version: 5 });
			const columns = check
				.prepare("SELECT name FROM pragma_table_info('executions')")
				.all()
				.map((column) => column.name);
			expect(columns).not.toContain("worktree_path");
		} finally {
			check.close();
		}
	});

	it("keeps each runner's latest check-in by name and instance, and reads a schema 6 file as having none (ADR 0030)", async () => {
		const data = tempFolder();
		// Nothing was ever written: reading creates nothing.
		expect(await open(data).readRunnerCheckins(PROJECT)).toStrictEqual({
			kind: "read",
			checkins: [],
		});
		expect(existsSync(join(data, RUNTIME_FILE))).toBe(false);
		const store = open(data);
		expect(await store.checkInRunner(PROJECT, "herdr", "", AT)).toBeNull();
		const later = "2026-12-03T10:05:00.000Z";
		expect(await store.checkInRunner(PROJECT, "herdr", "", later)).toBe(AT);
		expect(await store.checkInRunner(PROJECT, "herdr", "pane-2", later)).toBeNull();
		expect(
			await store.checkInRunner("019b3fa1-2ce8-7000-8000-000000000002", "herdr", "", AT),
		).toBeNull();
		store.close();
		expect(await open(data).readRunnerCheckins(PROJECT)).toStrictEqual({
			kind: "read",
			checkins: [
				{ runner: "herdr", instance: "", seenAt: later },
				{ runner: "herdr", instance: "pane-2", seenAt: later },
			],
		});
		// The file as a build before schema 7 left it: no check-ins, and a read never migrates it.
		const path = join(data, RUNTIME_FILE);
		const db = new DatabaseSync(path);
		db.exec("DROP TABLE runner_checkins; PRAGMA user_version = 6;");
		db.close();
		expect(await open(data).readRunnerCheckins(PROJECT)).toStrictEqual({
			kind: "read",
			checkins: [],
		});
		const check = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...check.prepare("PRAGMA user_version").get() }).toStrictEqual({ user_version: 6 });
		} finally {
			check.close();
		}
		// The first check-in brings it up to schema 7.
		expect(await open(data).checkInRunner(PROJECT, "herdr", "", later)).toBeNull();
		const after = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...after.prepare("PRAGMA user_version").get() }).toStrictEqual({ user_version: 7 });
		} finally {
			after.close();
		}
	});

	it("moves a live row with a resume's new grant, in one transaction, and never an ended one", async () => {
		const data = tempFolder();
		const store = open(data);
		await store.updateClaim(KEY, TOKEN, decide({ start: row, end: [], touch: [] }));
		const next = "n".repeat(43);
		const session = "019b3fa1-2ce8-7000-8000-000000000a02";
		const later = "2026-12-03T10:20:00.000Z";
		const resume = { uid: row.uid, generation: 2, agent: "ship-cl", session };
		await store.updateClaim(
			KEY,
			next,
			decide(
				{ start: null, end: [], touch: [], resume },
				{ ...claim, generation: 2, session },
				later,
			),
		);
		const fence = await store.readFence(KEY, next);
		expect(fence).toMatchObject({ holds: true, heldGeneration: 2, record: { generation: 2 } });
		expect(fence.executions).toStrictEqual([{ ...row, generation: 2, session, lastSeenAt: later }]);
		// The old token held generation 1: it is told it was superseded.
		expect(await store.readFence(KEY, TOKEN)).toMatchObject({ holds: false, heldGeneration: 1 });
		const end = { uid: row.uid, endedAt: later, outcome: "released" as const };
		await store.updateClaim(KEY, null, decide({ start: null, end: [end], touch: [] }, null));
		await store.updateClaim(
			KEY,
			TOKEN,
			decide({ start: null, end: [], touch: [], resume: { ...resume, generation: 3 } }, null),
		);
		expect((await store.readFence(KEY, null)).executions).toMatchObject([
			{ generation: 2, outcome: "released" },
		]);
	});

	it("keeps nothing when the claim's decision fails", async () => {
		const data = tempFolder();
		const store = open(data);
		await expect(
			store.updateClaim(KEY, TOKEN, () => {
				throw new Error("rule");
			}),
		).rejects.toThrow("rule");
		expect(await store.readExecutions(PROJECT)).toMatchObject({ executions: [] });
	});

	it("gives the project's open appends to execution files, with the revision each puts in place", async () => {
		const data = tempFolder();
		const store = open(data);
		const entry = {
			projectUid: PROJECT,
			operation: "execution.append" as const,
			key: null,
			issueUid: KEY.issueUid,
			issueId: null,
			file: "ATL-42-e1.md",
			expectedRevision: "sha256:00",
			newRevision: "sha256:01",
			temps: [],
			planned: null,
			startedAt: "2026-12-02T10:00:00.000Z",
		};
		await store.beginWrite({ ...entry, operation: "issue.submit", file: "ATL-42-login.md" });
		await store.beginWrite({ ...entry, operation: "execution.start", file: "ATL-42-e2.md" });
		const id = await store.beginWrite(entry);
		const appending = new Map([["ATL-42-e1.md", "sha256:01"]]);
		expect(await store.readExecutions(PROJECT)).toMatchObject({ appending });
		expect(await store.readClaim(KEY)).toMatchObject({ appending });
		// As a process that only reads sees it.
		expect(await open(data).readExecutions(PROJECT)).toMatchObject({ appending });
		await store.endWrite(id, { key: null, receipt: null }, new Date("2026-12-02T10:00:01.000Z"));
		expect(await store.readExecutions(PROJECT)).toMatchObject({ appending: new Map() });
	});

	it("reads executions without creating runtime.sqlite", async () => {
		const data = tempFolder();
		const before = snapshot(data);
		expect(await open(data).readExecutions(PROJECT)).toStrictEqual({
			kind: "read",
			executions: [],
			claims: new Map(),
			appending: new Map(),
			highWater: null,
			epoch: { epoch: 1, rotatedAt: null, reason: null, by: null },
		});
		expect(snapshot(data)).toStrictEqual(before);
	});
});
