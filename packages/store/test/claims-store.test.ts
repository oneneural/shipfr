import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import type { ClaimDecision, ClaimRecord, ClaimState } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { expectPrivate, NO_MODE_TO_LOOSEN } from "../../../test/private.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import {
	createFileRuntimeStore,
	createHolderTokens,
	type FileRuntimeStore,
	HOLDERS_FOLDER,
	nodeFolderGuard,
	RUNTIME_FILE,
} from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-37, SHIP-41: claims in runtime.sqlite (schema v3), with only a digest of the holder's token; the CLI's tokens
// in 0600 files.

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const ISSUE = "019b3fa1-2ce8-7000-8000-000000000042";
const KEY = { projectUid: PROJECT, issueUid: ISSUE };
const TOKEN = "t".repeat(43);
const OTHER_TOKEN = "u".repeat(43);

const stores: FileRuntimeStore[] = [];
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

/** A decision that keeps `put` (or nothing) and answers with the state it was given. */
function keep(
	put: ClaimRecord | null,
	grant: boolean,
	extra: Partial<ClaimDecision<ClaimState>> = {},
): (state: ClaimState) => ClaimDecision<ClaimState> {
	return (state) => ({
		put,
		grant,
		seen: "2026-12-02T10:00:00.000Z",
		endLeasesAt: null,
		result: state,
		...extra,
	});
}

const EPOCH_1 = { epoch: 1, rotatedAt: null, reason: null, by: null };

const mode = (path: string): number => statSync(path).mode & 0o777;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

describe("claims in runtime.sqlite", () => {
	it("grants, keeps only the token's digest, and knows the holder again", async () => {
		const data = tempFolder();
		const store = open(data);
		const first = await store.updateClaim(KEY, TOKEN, keep(record(), true));
		expect(first).toStrictEqual({
			record: null,
			holds: false,
			highWater: null,
			epoch: EPOCH_1,
			heldGeneration: null,
			executions: [],
		});
		const again = await store.updateClaim(KEY, TOKEN, keep(null, false));
		expect(again).toStrictEqual({
			record: record(),
			holds: true,
			highWater: "2026-12-02T10:00:00.000Z",
			epoch: EPOCH_1,
			heldGeneration: 1,
			executions: [],
		});
		expect((await store.updateClaim(KEY, OTHER_TOKEN, keep(null, false))).holds).toBe(false);
		expect((await store.updateClaim(KEY, null, keep(null, false))).holds).toBe(false);
		store.close();

		const db = new DatabaseSync(join(data, RUNTIME_FILE), { readOnly: true });
		try {
			const row = db.prepare("SELECT holder FROM claims").get() as { holder: string };
			expect(row.holder).toBe(sha256(TOKEN));
		} finally {
			db.close();
		}
		for (const name of readdirSync(data)) {
			if (name.startsWith(RUNTIME_FILE)) {
				expect(readFileSync(join(data, name)).includes(TOKEN)).toBe(false);
			}
		}
	});

	it("a renewal keeps the holder; a new grant takes the new token", async () => {
		const data = tempFolder();
		const store = open(data);
		await store.updateClaim(KEY, TOKEN, keep(record(), true));
		await store.updateClaim(KEY, OTHER_TOKEN, keep(record({ generation: 1, actor: "x" }), false));
		expect((await store.updateClaim(KEY, TOKEN, keep(null, false))).holds).toBe(true);
		await store.updateClaim(KEY, OTHER_TOKEN, keep(record({ generation: 2 }), true));
		expect((await store.updateClaim(KEY, TOKEN, keep(null, false))).holds).toBe(false);
		const state = await store.updateClaim(KEY, OTHER_TOKEN, keep(null, false));
		expect(state.holds).toBe(true);
		expect(state.record?.generation).toBe(2);
	});

	it("ends every running lease at once when asked, and keeps the latest time seen", async () => {
		const data = tempFolder();
		const store = open(data);
		const other = { projectUid: PROJECT, issueUid: "019b3fa1-2ce8-7000-8000-000000000043" };
		await store.updateClaim(KEY, TOKEN, keep(record(), true));
		await store.updateClaim(other, TOKEN, keep(record({ state: "released" }), true));
		await store.updateClaim(
			KEY,
			null,
			keep(null, false, {
				endLeasesAt: "2026-12-02T09:00:00.000Z",
				seen: "2026-12-02T09:00:00.000Z",
			}),
		);
		const read = await store.readClaim(KEY);
		expect(read).toStrictEqual({
			kind: "read",
			executions: [],
			appending: new Map(),
			record: record({ expiresAt: "2026-12-02T09:00:00.000Z" }),
			highWater: "2026-12-02T09:00:00.000Z",
			epoch: 1,
		});
		// A released claim keeps its end.
		const released = await store.readClaim(other);
		expect(released.kind === "read" && released.record?.expiresAt).toBe("2026-12-02T11:00:00.000Z");
	});

	it("passes a failure of the rule on as it is, and keeps nothing", async () => {
		const data = tempFolder();
		const store = open(data);
		const bug = new Error("bug in the rule");
		await expect(
			store.updateClaim(KEY, TOKEN, () => {
				throw bug;
			}),
		).rejects.toBe(bug);
		expect(await store.readClaim(KEY)).toStrictEqual({
			kind: "read",
			executions: [],
			appending: new Map(),
			record: null,
			highWater: null,
			epoch: 1,
		});
	});

	it("gives one claim to one of two processes claiming at once, 20 of 20", spawns, async () => {
		const data = tempFolder();
		const setup = open(data);
		await setup.readClaim(KEY);
		await setup.updateClaim(KEY, TOKEN, keep(null, false));
		setup.close();
		// A file URL: import() takes no bare Windows path (D:\...), only a URL (SHIP-364.12).
		const module = new URL("../src/index.ts", import.meta.url).href;
		const issues = 20;
		const start = Date.now() + 400;
		const racer = (token: string): Promise<string> => {
			const script = `
				const { createFileRuntimeStore } = await import(${JSON.stringify(module)});
				const store = createFileRuntimeStore(${JSON.stringify(data)});
				while (Date.now() < ${start}) {}
				const out = [];
				for (let i = 0; i < ${issues}; i += 1) {
					const key = { projectUid: ${JSON.stringify(PROJECT)}, issueUid: "issue-" + i };
					out.push(await store.updateClaim(key, ${JSON.stringify(token)}, (state) => {
						const now = new Date().toISOString();
						if (state.record !== null) return { put: null, grant: false, seen: now, endLeasesAt: null, result: "held" };
						const put = { generation: 1, state: "held", actor: ${JSON.stringify(token)}, via: "cli", leaseMs: 60000,
							claimedAt: now, renewedAt: now, expiresAt: now, endedAt: null, endedBy: null };
						return { put, grant: true, seen: now, endLeasesAt: null, result: "claimed" };
					}));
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
		const [a, b] = await Promise.all([racer(TOKEN), racer(OTHER_TOKEN)]);
		const left = JSON.parse(a || "[]") as string[];
		const right = JSON.parse(b || "[]") as string[];
		expect(left).toHaveLength(issues);
		expect(right).toHaveLength(issues);
		for (let i = 0; i < issues; i += 1) {
			expect([left[i], right[i]].sort()).toStrictEqual(["claimed", "held"]);
		}
	});
});

describe("processes opening a new runtime.sqlite at once", spawns, () => {
	it("all get it set up, with one claim between them and no store.locked or foreign file", async () => {
		// A file URL: import() takes no bare Windows path (D:\...), only a URL (SHIP-364.12).
		const module = new URL("../src/index.ts", import.meta.url).href;
		for (let round = 0; round < 5; round += 1) {
			// No file yet: every process races to create, check and migrate it, as a first claim can (no project lock).
			const data = tempFolder();
			const start = Date.now() + 400;
			const racer = (n: number): Promise<string> => {
				const script = `
					const { createFileRuntimeStore } = await import(${JSON.stringify(module)});
					const store = createFileRuntimeStore(${JSON.stringify(data)});
					while (Date.now() < ${start}) {}
					try {
						const result = await store.updateClaim(${JSON.stringify(KEY)}, "${String(n).repeat(43)}", (state) => {
							const now = new Date().toISOString();
							if (state.record !== null) return { put: null, grant: false, seen: now, endLeasesAt: null, result: "held" };
							const put = { generation: 1, state: "held", actor: "p${n}", via: "cli", leaseMs: 60000,
								claimedAt: now, renewedAt: now, expiresAt: now, endedAt: null, endedBy: null };
							return { put, grant: true, seen: now, endLeasesAt: null, result: "claimed" };
						});
						console.log(result);
					} catch (error) {
						console.log(error?.error?.code ?? String(error));
					}
					store.close();
				`;
				const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
					stdio: ["ignore", "pipe", "inherit"],
				});
				let output = "";
				child.stdout.on("data", (chunk: Buffer) => {
					output += chunk.toString("utf8");
				});
				return once(child, "exit").then(() => output.trim());
			};
			const results = await Promise.all([1, 2, 3, 4, 5, 6].map(racer));
			expect(results.sort()).toStrictEqual(["claimed", "held", "held", "held", "held", "held"]);
		}
	});
});

describe("reading claims", () => {
	it("never creates runtime.sqlite", async () => {
		const data = tempFolder();
		const store = open(data);
		expect(await store.readClaim(KEY)).toStrictEqual({
			kind: "read",
			executions: [],
			appending: new Map(),
			record: null,
			highWater: null,
			epoch: 1,
		});
		expect(existsSync(join(data, RUNTIME_FILE))).toBe(false);
	});

	it("reads another process's claims read-only, leaving the file's bytes as they were", async () => {
		const data = tempFolder();
		const writer = open(data);
		await writer.updateClaim(KEY, TOKEN, keep(record(), true));
		writer.close();
		await new Promise((resolve) => setTimeout(resolve, 20));
		const path = join(data, RUNTIME_FILE);
		const before = readFileSync(path);
		const reader = open(data);
		expect(await reader.readClaim(KEY)).toStrictEqual({
			kind: "read",
			executions: [],
			appending: new Map(),
			record: record(),
			highWater: "2026-12-02T10:00:00.000Z",
			epoch: 1,
		});
		reader.close();
		expect(readFileSync(path)).toStrictEqual(before);
	});

	it("finds no claims in a file from before them (schema 2), and never brings it up", async () => {
		const data = tempFolder();
		const path = join(data, RUNTIME_FILE);
		const writer = open(data);
		await writer.readClaim(KEY);
		await writer.beginWrite({
			projectUid: PROJECT,
			operation: "issue.create",
			key: null,
			issueUid: null,
			issueId: null,
			file: "ATL-1-a.md",
			expectedRevision: null,
			newRevision: "sha256:00",
			temps: [],
			planned: null,
			startedAt: "2026-12-02T10:00:00.000Z",
		});
		writer.close();
		const db = new DatabaseSync(path);
		db.exec(
			"DROP TABLE claims; DROP TABLE claim_clock; DROP TABLE claim_epochs; DROP TABLE claim_holders; PRAGMA user_version = 2;",
		);
		db.close();
		const reader = open(data);
		expect(await reader.readClaim(KEY)).toStrictEqual({
			kind: "read",
			executions: [],
			appending: new Map(),
			record: null,
			highWater: null,
			epoch: 1,
		});
		reader.close();
		const check = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...check.prepare("PRAGMA user_version").get() }).toStrictEqual({ user_version: 2 });
		} finally {
			check.close();
		}
	});

	it.each<[string, (path: string) => void]>([
		["a file that isn't a database", (path) => writeFileSync(path, "not a database ".repeat(400))],
		[
			"a newer schema",
			(path) => {
				const db = new DatabaseSync(path);
				db.exec("PRAGMA application_id = 1397248082; PRAGMA user_version = 5; CREATE TABLE t(x)");
				db.close();
			},
		],
		[
			"another program's database",
			(path) => {
				const db = new DatabaseSync(path);
				db.exec("PRAGMA application_id = 7; CREATE TABLE notes(text)");
				db.close();
			},
		],
		[
			"a folder",
			(path) => {
				mkdirSync(path);
			},
		],
	])("answers unavailable for %s, and leaves it alone", async (_name, make) => {
		const data = tempFolder();
		const path = join(data, RUNTIME_FILE);
		make(path);
		const store = open(data);
		const read = await store.readClaim(KEY);
		expect(read.kind).toBe("unavailable");
		expect(read.kind === "unavailable" && read.message).toContain(path);
	});
});

describe("holder tokens", () => {
	it("makes one token per actor, 0600 in a 0700 folder, and gives the same one again", async () => {
		const data = tempFolder();
		const tokens = createHolderTokens(data);
		const first = await tokens.tokenFor("ship-cl");
		const again = await tokens.tokenFor("ship-cl");
		const other = await tokens.tokenFor("ship-cx");
		expect(first.ok && first.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(again).toStrictEqual(first);
		expect(other.ok && other.value).not.toBe(first.ok && first.value);
		const folder = join(data, HOLDERS_FOLDER);
		await expectPrivate(folder, 0o700, nodeFolderGuard.read);
		const file = join(folder, sha256("ship-cl"));
		await expectPrivate(file, 0o600, nodeFolderGuard.read);
		expect(readdirSync(folder).sort()).toStrictEqual([sha256("ship-cl"), sha256("ship-cx")].sort());
	});

	it.skipIf(NO_MODE_TO_LOOSEN !== undefined)(
		skipped("sets a looser file back to 0600", NO_MODE_TO_LOOSEN),
		async () => {
			const data = tempFolder();
			const tokens = createHolderTokens(data);
			await tokens.tokenFor("ship-cl");
			const file = join(data, HOLDERS_FOLDER, sha256("ship-cl"));
			chmodSync(file, 0o644);
			await tokens.tokenFor("ship-cl");
			expect(mode(file)).toBe(0o600);
		},
	);

	it.each<[string, (file: string, data: string) => void]>([
		["a link", (file, data) => symlinkSync(join(data, "elsewhere"), file)],
		["a folder", (file) => mkdirSync(file)],
		["no token", (file) => writeFileSync(file, "garbage", { mode: 0o600 })],
	])("refuses a file that is %s, and leaves it", async (_name, make) => {
		const data = tempFolder();
		mkdirSync(join(data, HOLDERS_FOLDER), { mode: 0o700 });
		const file = join(data, HOLDERS_FOLDER, sha256("ship-cl"));
		make(file, data);
		const outcome = await createHolderTokens(data).tokenFor("ship-cl");
		expect(outcome.ok).toBe(false);
		expect(!outcome.ok && outcome.error.code).toBe("io.failure");
		expect(!outcome.ok && outcome.error.message).toContain(file);
	});

	it(
		"gives two processes asking for a new actor's token at once the same token",
		spawns,
		async () => {
			const data = tempFolder();
			// A file URL: import() takes no bare Windows path (D:\...), only a URL (SHIP-364.12).
			const module = new URL("../src/index.ts", import.meta.url).href;
			const start = Date.now() + 400;
			const racer = (): Promise<string> => {
				const script = `
				const { createHolderTokens } = await import(${JSON.stringify(module)});
				const tokens = createHolderTokens(${JSON.stringify(data)});
				while (Date.now() < ${start}) {}
				const out = [];
				for (let i = 0; i < 10; i += 1) out.push((await tokens.tokenFor("actor-" + i)).value);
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
			const [a, b] = await Promise.all([racer(), racer()]);
			const left = JSON.parse(a || "[]") as string[];
			expect(left).toHaveLength(10);
			expect(JSON.parse(b || "[]")).toStrictEqual(left);
			expect(readdirSync(join(data, HOLDERS_FOLDER))).toHaveLength(10);
		},
	);
});

// SHIP-39, SHIP-40: schema v4, the claim epoch per project and the last generation each holder was granted.
describe("fencing in runtime.sqlite", () => {
	const OTHER_PROJECT = "019b3fa1-2ce8-7000-8000-000000000002";

	it("peeks at the same fence for a dry run, read only, creating nothing (SHIP-300.6)", async () => {
		const data = tempFolder();
		const none = await open(data).peekFence(KEY, TOKEN);
		expect(none).toStrictEqual({
			record: null,
			holds: false,
			highWater: null,
			epoch: EPOCH_1,
			heldGeneration: null,
			executions: [],
		});
		expect(existsSync(join(data, RUNTIME_FILE))).toBe(false);
		const writer = open(data);
		await writer.updateClaim(KEY, TOKEN, keep(record(), true));
		await writer.updateClaim(KEY, OTHER_TOKEN, keep(record({ generation: 2 }), true));
		// The writer's own handle, and another process that has written nothing.
		for (const token of [TOKEN, OTHER_TOKEN, null]) {
			const fence = await writer.readFence(KEY, token);
			expect(await writer.peekFence(KEY, token)).toStrictEqual(fence);
			expect(await open(data).peekFence(KEY, token)).toStrictEqual(fence);
		}
		writer.close();
	});

	it("reads what a fenced edit checks in one snapshot: the claim, the holder, its last generation, the epoch", async () => {
		const data = tempFolder();
		const store = open(data);
		await store.updateClaim(KEY, TOKEN, keep(record(), true));
		await store.updateClaim(KEY, OTHER_TOKEN, keep(record({ generation: 2 }), true));
		expect(await store.readFence(KEY, TOKEN)).toStrictEqual({
			record: record({ generation: 2 }),
			holds: false,
			highWater: "2026-12-02T10:00:00.000Z",
			epoch: EPOCH_1,
			heldGeneration: 1,
			executions: [],
		});
		expect(await store.readFence(KEY, OTHER_TOKEN)).toMatchObject({
			holds: true,
			heldGeneration: 2,
			executions: [],
		});
		expect(await store.readFence(KEY, null)).toMatchObject({ holds: false, heldGeneration: null });
		store.close();
		// Only digests are kept, in both tables.
		const bytes = readFileSync(join(data, RUNTIME_FILE)).toString("latin1");
		expect(bytes).not.toContain(TOKEN);
		expect(bytes).not.toContain(OTHER_TOKEN);
		const db = new DatabaseSync(join(data, RUNTIME_FILE), { readOnly: true });
		try {
			expect(
				db
					.prepare("SELECT holder, generation FROM claim_holders ORDER BY generation")
					.all()
					.map((row) => ({ ...row })),
			).toStrictEqual([
				{ holder: sha256(TOKEN), generation: 1 },
				{ holder: sha256(OTHER_TOKEN), generation: 2 },
			]);
		} finally {
			db.close();
		}
	});

	it("moves one project to its next epoch, counting the live claims it ended, and keeps it", async () => {
		const data = tempFolder();
		const store = open(data);
		const second = { projectUid: PROJECT, issueUid: "019b3fa1-2ce8-7000-8000-000000000043" };
		const third = { projectUid: PROJECT, issueUid: "019b3fa1-2ce8-7000-8000-000000000044" };
		const elsewhere = { projectUid: OTHER_PROJECT, issueUid: ISSUE };
		await store.updateClaim(KEY, TOKEN, keep(record(), true));
		await store.updateClaim(second, TOKEN, keep(record({ state: "released" }), true));
		await store.updateClaim(
			third,
			TOKEN,
			keep(record({ expiresAt: "2026-12-02T10:30:00.000Z" }), true),
		);
		await store.updateClaim(elsewhere, TOKEN, keep(record(), true));
		// At 10:45 the third claim's lease is over and the second was released: one was live.
		expect(
			await store.rotateEpoch(PROJECT, {
				reason: "recovery",
				by: null,
				at: "2026-12-02T10:45:00.000Z",
			}),
		).toStrictEqual({ epoch: 2, ended: 1 });
		expect(
			await store.rotateEpoch(PROJECT, {
				reason: "reset",
				by: "dana",
				at: "2026-12-02T10:50:00.000Z",
			}),
		).toStrictEqual({ epoch: 3, ended: 0 });
		store.close();

		const again = open(data);
		expect((await again.readFence(KEY, TOKEN)).epoch).toStrictEqual({
			epoch: 3,
			rotatedAt: "2026-12-02T10:50:00.000Z",
			reason: "reset",
			by: "dana",
		});
		expect((await again.readFence(elsewhere, TOKEN)).epoch).toStrictEqual(EPOCH_1);
		// The claim rows stay as they were: a claim from an earlier epoch is over by the rule, not rewritten.
		const read = await again.readClaim(KEY);
		expect(read).toStrictEqual({
			kind: "read",
			executions: [],
			appending: new Map(),
			record: record(),
			highWater: "2026-12-02T10:00:00.000Z",
			epoch: 3,
		});
	});

	it("brings a schema 3 file up to the current schema, keeping its claims in epoch 1 and recording their holders", async () => {
		const data = tempFolder();
		const path = join(data, RUNTIME_FILE);
		const first = open(data);
		await first.updateClaim(KEY, TOKEN, keep(record({ generation: 3 }), true));
		first.close();
		// Back to schema 3, as v0.4 pre-releases before fencing wrote it.
		const back = new DatabaseSync(path);
		back.exec(
			"DROP TABLE executions; DROP TABLE runner_checkins; ALTER TABLE claims DROP COLUMN agent; ALTER TABLE claims DROP COLUMN session; DROP TABLE claim_epochs; DROP TABLE claim_holders; ALTER TABLE claims DROP COLUMN epoch; PRAGMA user_version = 3;",
		);
		back.close();

		// A read neither migrates it nor fails on the missing column: every claim is in epoch 1.
		const reader = open(data);
		expect(await reader.readClaim(KEY)).toStrictEqual({
			kind: "read",
			executions: [],
			appending: new Map(),
			record: record({ generation: 3 }),
			highWater: "2026-12-02T10:00:00.000Z",
			epoch: 1,
		});
		reader.close();
		const version = (): unknown => {
			const check = new DatabaseSync(path, { readOnly: true });
			try {
				return { ...check.prepare("PRAGMA user_version").get() };
			} finally {
				check.close();
			}
		};
		expect(version()).toStrictEqual({ user_version: 3 });

		const writer = open(data);
		expect(await writer.readFence(KEY, TOKEN)).toStrictEqual({
			record: record({ generation: 3 }),
			holds: true,
			highWater: "2026-12-02T10:00:00.000Z",
			epoch: EPOCH_1,
			heldGeneration: 3,
			executions: [],
		});
		writer.close();
		expect(version()).toStrictEqual({ user_version: 7 });
	});

	it("keeps a claim's agent profile and session, and reads a schema 4 file's claims without them (ADR 0014)", async () => {
		const data = tempFolder();
		const path = join(data, RUNTIME_FILE);
		const store = open(data);
		const attributed = record({
			agent: "ship-cl",
			session: "019b3fa1-2ce8-7000-8000-0000000000ab",
		});
		await store.updateClaim(KEY, TOKEN, keep(attributed, true));
		expect(await store.readClaim(KEY)).toMatchObject({ kind: "read", record: attributed });
		// A renewal keeps them: only a grant sets who holds it.
		await store.updateClaim(
			KEY,
			TOKEN,
			keep({ ...attributed, renewedAt: "2026-12-02T10:30:00.000Z" }, false),
		);
		expect(await store.readClaim(KEY)).toMatchObject({ record: { agent: "ship-cl" } });
		store.close();

		// Back to schema 4, as v0.7 wrote it: a read neither migrates it nor fails on the missing columns.
		const back = new DatabaseSync(path);
		back.exec(
			"DROP TABLE executions; DROP TABLE runner_checkins; ALTER TABLE claims DROP COLUMN agent; ALTER TABLE claims DROP COLUMN session; PRAGMA user_version = 4;",
		);
		back.close();
		const reader = open(data);
		expect(await reader.readClaim(KEY)).toMatchObject({
			kind: "read",
			record: { actor: "ship-cl", agent: null, session: null },
		});
		reader.close();
		const writer = open(data);
		await writer.readFence(KEY, TOKEN);
		writer.close();
		const check = new DatabaseSync(path, { readOnly: true });
		try {
			expect({ ...check.prepare("PRAGMA user_version").get() }).toStrictEqual({ user_version: 7 });
			expect(
				check
					.prepare("SELECT name FROM pragma_table_info('executions') ORDER BY cid")
					.all()
					.map((row) => row.name),
			).toStrictEqual([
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
			]);
		} finally {
			check.close();
		}
	});

	it("takes along only the claim an interrupted write was made under", async () => {
		const at = "2026-12-02T10:45:00.000Z";
		const rotate = async (
			more: Partial<ClaimRecord>,
			writeBegan: string,
			issueUid = KEY.issueUid,
		) => {
			const store = open(tempFolder());
			await store.updateClaim(KEY, TOKEN, keep(record(more), true));
			const keptOne = { issueUid, writeBegan };
			const rotated = await store.rotateEpoch(PROJECT, {
				reason: "recovery",
				by: null,
				at,
				keep: [keptOne, keptOne],
			});
			const read = await store.readClaim(KEY);
			return { ...rotated, claim: read.kind === "read" ? read.record?.epoch : null };
		};
		const claimedAt = record().claimedAt;
		const later = "2026-12-02T10:40:00.000Z";
		expect(await rotate({}, later)).toStrictEqual({ epoch: 2, ended: 0, claim: 2 });
		expect(await rotate({}, claimedAt)).toStrictEqual({ epoch: 2, ended: 0, claim: 2 });
		// Granted since the write began, over by then, released, or on another issue: it ends as every claim.
		expect(await rotate({ claimedAt: later }, claimedAt)).toStrictEqual({
			epoch: 2,
			ended: 1,
			claim: 1,
		});
		expect(await rotate({ expiresAt: at }, later)).toStrictEqual({ epoch: 2, ended: 0, claim: 1 });
		expect(await rotate({ epoch: 7 }, later)).toMatchObject({ ended: 0, claim: 7 });
		expect(await rotate({}, later, "01997c58-0000-7000-8000-0000000000ff")).toStrictEqual({
			epoch: 2,
			ended: 1,
			claim: 1,
		});
	});

	it("refuses an epoch row ShipFR didn't write", async () => {
		const data = tempFolder();
		const store = open(data);
		await store.rotateEpoch(PROJECT, {
			reason: "reset",
			by: "dana",
			at: "2026-12-02T10:00:00.000Z",
		});
		store.close();
		const db = new DatabaseSync(join(data, RUNTIME_FILE));
		// The CHECK keeps SQLite from writing it, so the row is forged with the check off.
		db.exec("PRAGMA ignore_check_constraints = ON; UPDATE claim_epochs SET reason = 'other';");
		db.close();
		const again = open(data);
		await expect(again.readFence(KEY, TOKEN)).rejects.toMatchObject({
			error: { code: "store.runtime_invalid", details: { reason: "damaged" } },
		});
	});
});

describe("an actor's existing token", () => {
	it("is read without creating the folder or a file, and is the one tokenFor made", async () => {
		const data = tempFolder();
		const tokens = createHolderTokens(data);
		expect(await tokens.existingToken("ship-cl")).toStrictEqual({
			ok: true,
			value: null,
			warnings: [],
		});
		expect(existsSync(join(data, HOLDERS_FOLDER))).toBe(false);
		const made = await tokens.tokenFor("ship-cl");
		expect(made.ok).toBe(true);
		expect(await tokens.existingToken("ship-cl")).toStrictEqual(made);
		expect(await tokens.existingToken("ship-cx")).toStrictEqual({
			ok: true,
			value: null,
			warnings: [],
		});
		expect(readdirSync(join(data, HOLDERS_FOLDER))).toHaveLength(1);
	});

	it("refuses a holders path that is not a folder", async () => {
		const data = tempFolder();
		writeFileSync(join(data, HOLDERS_FOLDER), "x");
		const read = await createHolderTokens(data).existingToken("ship-cl");
		expect(read.ok).toBe(false);
	});
});
