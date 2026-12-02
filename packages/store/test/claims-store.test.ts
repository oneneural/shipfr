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
import { fileURLToPath } from "node:url";
import type { ClaimDecision, ClaimRecord, ClaimState } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFileRuntimeStore,
	createHolderTokens,
	type FileRuntimeStore,
	HOLDERS_FOLDER,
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
		state: "held",
		actor: "ship-cl",
		via: "cli",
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

const mode = (path: string): number => statSync(path).mode & 0o777;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

describe("claims in runtime.sqlite", () => {
	it("grants, keeps only the token's digest, and knows the holder again", async () => {
		const data = tempFolder();
		const store = open(data);
		const first = await store.updateClaim(KEY, TOKEN, keep(record(), true));
		expect(first).toStrictEqual({ record: null, holds: false, highWater: null });
		const again = await store.updateClaim(KEY, TOKEN, keep(null, false));
		expect(again).toStrictEqual({
			record: record(),
			holds: true,
			highWater: "2026-12-02T10:00:00.000Z",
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
			record: record({ expiresAt: "2026-12-02T09:00:00.000Z" }),
			highWater: "2026-12-02T09:00:00.000Z",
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
			record: null,
			highWater: null,
		});
	});

	it("gives one claim to one of two processes claiming at once, 20 of 20", async () => {
		const data = tempFolder();
		const setup = open(data);
		await setup.readClaim(KEY);
		await setup.updateClaim(KEY, TOKEN, keep(null, false));
		setup.close();
		const module = fileURLToPath(new URL("../src/index.ts", import.meta.url));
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

describe("processes opening a new runtime.sqlite at once", () => {
	it("all get it set up, with one claim between them and no store.locked or foreign file", async () => {
		const module = fileURLToPath(new URL("../src/index.ts", import.meta.url));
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
			record: null,
			highWater: null,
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
			record: record(),
			highWater: "2026-12-02T10:00:00.000Z",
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
		db.exec("DROP TABLE claims; DROP TABLE claim_clock; PRAGMA user_version = 2;");
		db.close();
		const reader = open(data);
		expect(await reader.readClaim(KEY)).toStrictEqual({
			kind: "read",
			record: null,
			highWater: null,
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
				db.exec("PRAGMA application_id = 1397248082; PRAGMA user_version = 4; CREATE TABLE t(x)");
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
		expect(mode(folder)).toBe(0o700);
		const file = join(folder, sha256("ship-cl"));
		expect(mode(file)).toBe(0o600);
		expect(readdirSync(folder).sort()).toStrictEqual([sha256("ship-cl"), sha256("ship-cx")].sort());
	});

	it("sets a looser file back to 0600", async () => {
		const data = tempFolder();
		const tokens = createHolderTokens(data);
		await tokens.tokenFor("ship-cl");
		const file = join(data, HOLDERS_FOLDER, sha256("ship-cl"));
		chmodSync(file, 0o644);
		await tokens.tokenFor("ship-cl");
		expect(mode(file)).toBe(0o600);
	});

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

	it("gives two processes asking for a new actor's token at once the same token", async () => {
		const data = tempFolder();
		const module = fileURLToPath(new URL("../src/index.ts", import.meta.url));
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
	});
});
