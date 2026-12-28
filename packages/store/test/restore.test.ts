import { createHash, createHmac } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TrustRecord } from "@shipfr/contracts";
import type { ClaimDecision, ClaimRecord } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { expectMode } from "../../../test/private.ts";
import {
	createFileRuntimeStore,
	createRestoreFolders,
	createTrustedKeys,
	type FileRuntimeStore,
	RUNTIME_FILE,
} from "../src/index.ts";
import { trustedKeysFor } from "../src/trusted-keys.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-345.4, ADR 0032: the store's half of a restore. The runtime rows go in once, in one transaction, and the epoch
// moves on each time; the target is written through a hidden folder one rename makes it, never over files; a trusted
// key is 0400 beside its record, and verifies only the reviews its record lists.

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER = "019b3fa1-2ce8-7000-8000-000000000002";
const issue = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;
const TOKEN = "t".repeat(43);
const AT = "2026-12-01T10:00:00.000Z";
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 53 + 7) & 0xff));
const KEY_ID = createHash("sha256").update(KEY).digest("hex").slice(0, 16);

const stores: FileRuntimeStore[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function open(data: string): FileRuntimeStore {
	const store = createFileRuntimeStore(data);
	stores.push(store);
	return store;
}

const record = (extra: Partial<ClaimRecord> = {}): ClaimRecord => ({
	generation: 1,
	epoch: 1,
	state: "held",
	actor: "ship-cl",
	via: "cli",
	agent: "ship-cl",
	session: null,
	leaseMs: 3_600_000,
	claimedAt: AT,
	renewedAt: AT,
	expiresAt: "2026-12-01T11:00:00.000Z",
	endedAt: null,
	endedBy: null,
	...extra,
});
const keep = (put: ClaimRecord) => (): ClaimDecision<null> => ({
	put,
	grant: true,
	seen: AT,
	endLeasesAt: null,
	result: null,
});

/** A source machine's rows of PROJECT: two claims, an epoch moved to 2, and one execution. */
async function sourceRows() {
	const data = tempFolder();
	const writer = open(data);
	await writer.updateClaim({ projectUid: PROJECT, issueUid: issue(1) }, TOKEN, keep(record()));
	await writer.updateClaim({ projectUid: PROJECT, issueUid: issue(3) }, TOKEN, keep(record()));
	await writer.rotateEpoch(PROJECT, { reason: "reset", by: "dana", at: AT });
	writer.close();
	const db = new DatabaseSync(join(data, RUNTIME_FILE));
	db.prepare(
		`INSERT INTO executions (uid, project_uid, issue_uid, id, file, generation, agent, session, started_at,
			last_seen_at, ended_at, outcome, worktree_path, common_dir) VALUES (?, ?, ?, 'ATL-1-e1', 'ATL-1-e1.md', 1,
			'ship-cl', NULL, ?, ?, NULL, NULL, NULL, NULL)`,
	).run(issue(901), PROJECT, issue(1), AT, AT);
	db.close();
	const read = await open(data).readBackupRows(PROJECT);
	if (read.kind !== "read") throw new Error(read.message);
	return read;
}

function count(data: string, table: string, project = PROJECT): number {
	const db = new DatabaseSync(join(data, RUNTIME_FILE), { readOnly: true });
	try {
		const row = db
			.prepare(`SELECT count(*) AS n FROM ${table} WHERE project_uid = ?`)
			.get(project) as { n: number };
		return row.n;
	} finally {
		db.close();
	}
}

describe("importing a backup's runtime rows", () => {
	const rotation = { at: "2026-12-08T09:00:00.000Z", by: "restore" };

	it("inserts the rows once and moves the epoch on by one with reason reset, so no claim is live", async () => {
		const rows = await sourceRows();
		const data = tempFolder();
		const target = open(data);
		expect(target.schema).toBe(rows.schema);
		expect(await target.importBackupRows(PROJECT, rows, rotation)).toStrictEqual({
			inserted: true,
			epoch: { before: 2, after: 3 },
		});
		expect(count(data, "claims")).toBe(2);
		expect(count(data, "executions")).toBe(1);
		const db = new DatabaseSync(join(data, RUNTIME_FILE), { readOnly: true });
		const epochs = db
			.prepare(
				"SELECT epoch, reason, rotated_by FROM claim_epochs WHERE project_uid = ? ORDER BY epoch",
			)
			.all(PROJECT)
			.map((row) => ({ ...row }));
		db.close();
		expect(epochs.at(-1)).toStrictEqual({ epoch: 3, reason: "reset", rotated_by: "restore" });
		// The claims stand as history, every one under an epoch that has ended.
		const claim = await target.readClaim({ projectUid: PROJECT, issueUid: issue(1) });
		if (claim.kind !== "read") throw new Error("unreadable");
		expect(claim.record?.epoch).toBe(1);
		expect(claim.epoch).toBe(3);
		expect(claim.executions.map((execution) => execution.id)).toStrictEqual(["ATL-1-e1"]);
	});

	it("keeps the store's own rows of the project and inserts none, moving the epoch on again", async () => {
		const rows = await sourceRows();
		const data = tempFolder();
		const target = open(data);
		await target.importBackupRows(PROJECT, rows, rotation);
		expect(await target.importBackupRows(PROJECT, rows, rotation)).toStrictEqual({
			inserted: false,
			epoch: { before: 3, after: 4 },
		});
		expect(count(data, "claims")).toBe(2);
		expect(count(data, "executions")).toBe(1);
	});

	it("inserts beside another project's rows, which it never touches", async () => {
		const rows = await sourceRows();
		const data = tempFolder();
		const target = open(data);
		await target.updateClaim({ projectUid: OTHER, issueUid: issue(2) }, TOKEN, keep(record()));
		expect((await target.importBackupRows(PROJECT, rows, rotation)).inserted).toBe(true);
		expect(count(data, "claims", OTHER)).toBe(1);
		expect(count(data, "claim_epochs", OTHER)).toBe(0);
	});

	it("refuses rows it can't insert as restore.invalid_backup and leaves no row of them", async () => {
		const rows = await sourceRows();
		const broken = {
			...rows,
			claims: rows.claims.map(({ state: _state, ...row }) => ({ ...row, state: null })),
		};
		const data = tempFolder();
		const target = open(data);
		const failure = await target.importBackupRows(PROJECT, broken, rotation).then(
			() => null,
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(PortFailure);
		expect((failure as PortFailure).error).toMatchObject({
			code: "restore.invalid_backup",
			details: { reason: "no_manifest", problem: "runtime_rows" },
		});
		expect(count(data, "claim_epochs")).toBe(0);
		expect(count(data, "claims")).toBe(0);
	});
});

describe("a restore's folders", () => {
	it("writes through a hidden folder beside the target that one rename makes it", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		const folders = createRestoreFolders(tempFolder());
		expect(await folders.inspect(target)).toStrictEqual({ kind: "missing" });
		const staging = await folders.stage(target);
		expect(relative(home, staging.path)).toMatch(/^\.atlas\.restore-[0-9a-f]{8}$/);
		const bytes = new TextEncoder().encode("# Atlas\n");
		const sha = await staging.file(".shipfr/project.md", bytes, AT);
		expect(sha).toBe(createHash("sha256").update(bytes).digest("hex"));
		await staging.folder("docs/empty");
		expect(existsSync(target)).toBe(false);
		expect(await staging.commit()).toBe("committed");
		expect(readFileSync(join(target, ".shipfr/project.md"), "utf8")).toBe("# Atlas\n");
		expect(statSync(join(target, ".shipfr/project.md")).mtime.toISOString()).toBe(AT);
		expect(statSync(join(target, "docs/empty")).isDirectory()).toBe(true);
		expect(readdirSync(home)).toStrictEqual(["atlas"]);
		expect(await folders.hash(target, ".shipfr/project.md")).toBe(sha);
		expect(await folders.hash(target, "missing.md")).toBeNull();
	});

	it("never renames over a folder that holds files, and removes its own", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		const folders = createRestoreFolders(tempFolder());
		const staging = await folders.stage(target);
		await staging.file("a.md", new TextEncoder().encode("a\n"), AT);
		mkdirSync(target);
		writeFileSync(join(target, "mine.md"), "mine\n");
		expect(await staging.commit()).toBe("exists");
		expect(readdirSync(home)).toStrictEqual(["atlas"]);
		expect(readdirSync(target)).toStrictEqual(["mine.md"]);
	});

	it("inspects a folder's files and tells a link or another kind apart", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		mkdirSync(join(target, "docs"), { recursive: true });
		writeFileSync(join(target, "docs/a.md"), "abc");
		symlinkSync("/etc/hosts", join(target, "link.md"));
		const folders = createRestoreFolders(tempFolder());
		expect(await folders.inspect(target)).toStrictEqual({
			kind: "folder",
			entries: [
				{ path: "docs/a.md", kind: "file", size: 3 },
				{ path: "link.md", kind: "other", size: expect.any(Number) },
			],
		});
		expect(await folders.hash(target, "link.md")).toBeNull();
		writeFileSync(join(home, "plain"), "");
		expect(await folders.inspect(join(home, "plain"))).toStrictEqual({ kind: "other" });
	});

	it("reads a restored file only through plain folders, and tells a missing or too large one apart", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		mkdirSync(join(target, ".shipfr/issues"), { recursive: true });
		writeFileSync(join(target, ".shipfr/issues/a.md"), "abc");
		const folders = createRestoreFolders(tempFolder());
		const read = await folders.read(target, ".shipfr/issues/a.md", 64);
		expect(read.kind === "file" ? new TextDecoder().decode(read.bytes) : read.kind).toBe("abc");
		expect(await folders.read(target, ".shipfr/issues/a.md", 2)).toStrictEqual({
			kind: "too_large",
			size: 3,
		});
		expect(await folders.read(target, ".shipfr/issues/none.md", 64)).toStrictEqual({
			kind: "missing",
		});
		symlinkSync(join(target, ".shipfr/issues/a.md"), join(target, ".shipfr/issues/link.md"));
		expect(await folders.read(target, ".shipfr/issues/link.md", 64)).toStrictEqual({
			kind: "missing",
		});
		// A parent folder swapped for a link to a folder outside the target is never read through.
		const outside = tempFolder();
		mkdirSync(join(outside, "issues"));
		writeFileSync(join(outside, "issues/a.md"), "secret");
		rmSync(join(target, ".shipfr/issues"), { recursive: true });
		symlinkSync(join(outside, "issues"), join(target, ".shipfr/issues"));
		expect(await folders.read(target, ".shipfr/issues/a.md", 64)).toStrictEqual({
			kind: "missing",
		});
		expect(await folders.hash(target, ".shipfr/issues/a.md")).toBeNull();
		rmSync(join(target, ".shipfr"), { recursive: true });
		symlinkSync(outside, join(target, ".shipfr"));
		expect(await folders.read(target, ".shipfr/issues/a.md", 64)).toStrictEqual({
			kind: "missing",
		});
		expect(await folders.hash(target, ".shipfr/issues/a.md")).toBeNull();
	});

	it("clears only the temporary folders an earlier run left beside the target", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		mkdirSync(join(home, ".atlas.restore-0a1b2c3d", "docs"), { recursive: true });
		mkdirSync(join(home, ".atlas.restore-nothex00"));
		mkdirSync(join(home, ".other.restore-0a1b2c3d"));
		writeFileSync(join(home, ".atlas.restore-01234567"), "a file, not a folder");
		expect(await createRestoreFolders(tempFolder()).clearLeftovers(target)).toBe(1);
		expect(readdirSync(home).sort()).toStrictEqual([
			".atlas.restore-01234567",
			".atlas.restore-nothex00",
			".other.restore-0a1b2c3d",
		]);
	});

	it("tells how the disk holds names without writing, from the nearest folder there (SHIP-498)", async () => {
		const home = tempFolder();
		mkdirSync(join(home, "Probe"));
		const folds = existsSync(join(home, "pROBE"));
		const before = snapshot(home);
		for (const target of [join(home, "atlas"), join(home, "not", "there", "atlas")]) {
			const folders = createRestoreFolders(tempFolder(), { platform: "linux" });
			expect(await folders.names(target)).toEqual({
				windows: false,
				tellsApart: { case: !folds, normalization: true },
			});
		}
		expect(snapshot(home)).toStrictEqual(before);
	});

	it("asks an empty folder's parents, and doesn't guess where the disk may normalise names (SHIP-498)", async () => {
		const outer = tempFolder();
		mkdirSync(join(outer, "Probe"));
		const folds = existsSync(join(outer, "pROBE"));
		const home = join(outer, "Probe", "1");
		mkdirSync(home);
		const names = (platform: NodeJS.Platform) =>
			createRestoreFolders(tempFolder(), { platform }).names(join(home, "atlas"));
		expect(await names("darwin")).toEqual({
			windows: false,
			tellsApart: { case: !folds, normalization: null },
		});
		expect((await names("win32")).windows).toBe(true);
	});

	it("refuses a path that would leave the temporary folder", async () => {
		const home = tempFolder();
		const staging = await createRestoreFolders(tempFolder()).stage(join(home, "atlas"));
		for (const path of ["../escape.md", "/abs.md", "a//b.md", "a\\b.md"]) {
			await expect(staging.file(path, new Uint8Array(), AT)).rejects.toBeInstanceOf(PortFailure);
		}
		await staging.discard();
		expect(readdirSync(home)).toStrictEqual([]);
	});
});

describe("trusted review keys", () => {
	const message = "review message";
	const seal = `hmac-sha256:${createHmac("sha256", KEY).update(message).digest("hex")}`;
	const project = (reviews: TrustRecord["projects"][number]["reviews"], uid = PROJECT) => ({
		uid,
		trusted_at: AT,
		trusted_by: "dana",
		backup_created_at: AT,
		reviews,
	});
	const review = { path: ".shipfr/reviews/ATL-1-r1.md", sha256: "a".repeat(64) };

	it("writes the key at 0400 and its record at 0600 in a 0700 folder, and reads the record back", async () => {
		const data = tempFolder();
		const keys = createTrustedKeys(data);
		await keys.trust(KEY, KEY_ID, project([review]));
		const folder = join(data, "review-keys");
		expectMode(folder, 0o700);
		expectMode(join(folder, `${KEY_ID}.key`), 0o400);
		expectMode(join(folder, `${KEY_ID}.json`), 0o600);
		expect(readFileSync(join(folder, `${KEY_ID}.key`)).equals(KEY)).toBe(true);
		expect(await keys.read(KEY_ID)).toStrictEqual({
			schema_version: 1,
			key_id: KEY_ID,
			projects: [project([review])],
		});
		// The record names the key by its ID, never by its bytes.
		expect(readFileSync(join(folder, `${KEY_ID}.json`), "utf8")).not.toContain(KEY.toString("hex"));
		expect(readFileSync(join(folder, `${KEY_ID}.json`), "utf8")).not.toContain(
			KEY.toString("base64"),
		);
	});

	it("replaces the project's entry on a second trust and keeps other projects and unknown fields", async () => {
		const data = tempFolder();
		const keys = createTrustedKeys(data);
		await keys.trust(KEY, KEY_ID, project([review], OTHER));
		const path = join(data, "review-keys", `${KEY_ID}.json`);
		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		writeFileSync(path, JSON.stringify({ ...raw, note: "kept" }));
		await keys.trust(KEY, KEY_ID, project([]));
		const second = { path: ".shipfr/reviews/ATL-2-r1.md", sha256: "b".repeat(64) };
		await keys.trust(KEY, KEY_ID, project([second, review]));
		const written = JSON.parse(readFileSync(path, "utf8")) as { note: string; projects: unknown[] };
		expect(written.note).toBe("kept");
		expect(written.projects).toStrictEqual([project([review, second]), project([review], OTHER)]);
	});

	it("refuses a key file of other bytes and a key that isn't its ID, writing no record", async () => {
		const data = tempFolder();
		const keys = createTrustedKeys(data);
		await expect(keys.trust(KEY, "0".repeat(16), project([review]))).rejects.toBeInstanceOf(
			PortFailure,
		);
		mkdirSync(join(data, "review-keys"), { recursive: true });
		writeFileSync(join(data, "review-keys", `${KEY_ID}.key`), Buffer.alloc(32, 1));
		const failure = await keys
			.trust(KEY, KEY_ID, project([review]))
			.catch((error: unknown) => error);
		expect((failure as PortFailure).error.code).toBe("io.failure");
		expect(JSON.stringify((failure as PortFailure).error)).not.toContain(KEY.toString("hex"));
		expect(existsSync(join(data, "review-keys", `${KEY_ID}.json`))).toBe(false);
	});

	it("leaves a record it can't read as it is and trusts nothing", async () => {
		const data = tempFolder();
		mkdirSync(join(data, "review-keys"), { recursive: true, mode: 0o700 });
		const path = join(data, "review-keys", `${KEY_ID}.json`);
		writeFileSync(path, "{ not json");
		const keys = createTrustedKeys(data);
		await expect(keys.trust(KEY, KEY_ID, project([review]))).rejects.toBeInstanceOf(PortFailure);
		expect(readFileSync(path, "utf8")).toBe("{ not json");
		expect(await keys.read(KEY_ID)).toBeNull();
	});

	it("verifies a seal only with the key that made it", async () => {
		const keys = createTrustedKeys(tempFolder());
		expect(await keys.verifies(KEY, message, seal)).toBe(true);
		expect(await keys.verifies(Buffer.alloc(32), message, seal)).toBe(false);
		expect(await keys.verifies(KEY, `${message}!`, seal)).toBe(false);
		expect(await keys.verifies(KEY, message, "hmac-sha256:zz")).toBe(false);
	});

	it("gives a key for a seal's check only for the project, path and SHA-256 its record lists", async () => {
		const data = tempFolder();
		await createTrustedKeys(data).trust(KEY, KEY_ID, project([review]));
		const subject = { projectUid: PROJECT, path: review.path, sha256: review.sha256 };
		expect((await trustedKeysFor(data, subject)).map((key) => key.equals(KEY))).toStrictEqual([
			true,
		]);
		expect(await trustedKeysFor(data, { ...subject, projectUid: OTHER })).toStrictEqual([]);
		expect(await trustedKeysFor(data, { ...subject, path: ".shipfr/reviews/x.md" })).toStrictEqual(
			[],
		);
		expect(await trustedKeysFor(data, { ...subject, sha256: "c".repeat(64) })).toStrictEqual([]);
		// A key file that isn't the record's key is never used.
		const keyPath = join(data, "review-keys", `${KEY_ID}.key`);
		writeFileSync(`${keyPath}.new`, Buffer.alloc(32, 2));
		// The key is 0400, which Windows makes read-only, and Windows renames over no read-only file.
		chmodSync(keyPath, 0o600);
		renameSync(`${keyPath}.new`, keyPath);
		expect(await trustedKeysFor(data, subject)).toStrictEqual([]);
		expect(await trustedKeysFor(tempFolder(), subject)).toStrictEqual([]);
	});

	it("parses the records again only when review-keys/ changed (review r1, 10)", async () => {
		const data = tempFolder();
		await createTrustedKeys(data).trust(KEY, KEY_ID, project([review]));
		const subject = { projectUid: PROJECT, path: review.path, sha256: review.sha256 };
		expect(await trustedKeysFor(data, subject)).toHaveLength(1);
		// Spoiled in place, which moves no time of the folder: the parse held from the last read still answers.
		const recordPath = join(data, "review-keys", `${KEY_ID}.json`);
		chmodSync(recordPath, 0o600);
		writeFileSync(recordPath, "{ not json");
		expect(await trustedKeysFor(data, subject)).toHaveLength(1);
		// Any file created or renamed in the folder moves its times, and the records are read again.
		writeFileSync(join(data, "review-keys", "note.txt"), "");
		expect(await trustedKeysFor(data, subject)).toStrictEqual([]);
	});
});

describe("a restore's runtime import, against a crafted backup (review r1)", () => {
	const rotation = { at: "2026-12-08T09:00:00.000Z", by: "restore" };

	it("moves the epoch past every imported claim's, so a claim granted past the epoch row isn't live (3)", async () => {
		const rows = await sourceRows();
		const crafted = {
			...rows,
			claims: rows.claims.map((row) => ({
				...row,
				epoch: 3,
				expires_at: "2099-01-01T00:00:00.000Z",
			})),
		};
		const data = tempFolder();
		const target = open(data);
		expect(await target.importBackupRows(PROJECT, crafted, rotation)).toStrictEqual({
			inserted: true,
			epoch: { before: 2, after: 4 },
		});
		const read = await target.readClaim({ projectUid: PROJECT, issueUid: issue(1) });
		if (read.kind !== "read") throw new Error("unreadable");
		expect(read.record?.epoch).toBe(3);
		expect(read.epoch).toBe(4);
	});

	it("never imports a holder's digest or a machine path (3, 8)", async () => {
		const rows = await sourceRows();
		const crafted = {
			...rows,
			claims: rows.claims.map((row) => ({ ...row, holder: "f".repeat(64) })),
			executions: rows.executions.map((row) => ({
				...row,
				worktree_path: "/etc",
				common_dir: "/etc/.git",
			})),
		};
		const data = tempFolder();
		await open(data).importBackupRows(PROJECT, crafted, rotation);
		const db = new DatabaseSync(join(data, RUNTIME_FILE), { readOnly: true });
		const holders = db.prepare("SELECT holder FROM claims WHERE project_uid = ?").all(PROJECT);
		const paths = db
			.prepare("SELECT worktree_path, common_dir FROM executions WHERE project_uid = ?")
			.all(PROJECT);
		db.close();
		expect(holders.map((row) => ({ ...row }))).toStrictEqual([{ holder: "" }, { holder: "" }]);
		expect(paths.map((row) => ({ ...row }))).toStrictEqual([
			{ worktree_path: null, common_dir: null },
		]);
	});

	it("names the execution UIDs another project holds here, before any import (9)", async () => {
		const rows = await sourceRows();
		const data = tempFolder();
		const target = open(data);
		expect(await target.takenExecutions(PROJECT, [issue(901)])).toStrictEqual([]);
		await target.importBackupRows(OTHER, { ...rows, claims: [], claimEpochs: [] }, rotation);
		expect(await target.takenExecutions(PROJECT, [issue(901), issue(999)])).toStrictEqual([
			{ uid: issue(901), project_uid: OTHER },
		]);
		// The project's own rows aren't another's.
		expect(await target.takenExecutions(OTHER, [issue(901)])).toStrictEqual([]);
		expect(await open(tempFolder()).takenExecutions(PROJECT, [issue(901)])).toStrictEqual([]);
	});
});

describe("rows the store couldn't read back", () => {
	const HUGE = 2 ** 52 + 1;

	it("passes what a store wrote", async () => {
		expect(await open(tempFolder()).refusedRows(PROJECT, await sourceRows())).toStrictEqual([]);
	});

	it("names every one before an import, and makes no store", async () => {
		const rows = await sourceRows();
		const [first, second] = rows.claims;
		const data = tempFolder();
		const refused = await open(data).refusedRows(PROJECT, {
			claimEpochs: rows.claimEpochs.map((row) => ({ ...row, epoch: HUGE })),
			claims: [
				{ ...first, generation: 2 ** 60 },
				{ ...second, actor: null },
			],
			executions: rows.executions.map((row) => ({ ...row, outcome: "exploded" })),
		});
		expect(refused).toStrictEqual([
			{ table: "claims", uid: second?.issue_uid, why: expect.stringContaining("claims.actor") },
			{ table: "claim_epochs", uid: null, why: `its epoch is ${HUGE}` },
			{ table: "claims", uid: first?.issue_uid, why: `its generation is ${2n ** 60n}` },
			{ table: "executions", uid: issue(901), why: 'its outcome is "exploded"' },
		]);
		expect(existsSync(join(data, RUNTIME_FILE))).toBe(false);
	});

	it.each([
		["a generation of 0", { generation: 0 }],
		["a negative generation", { generation: -5 }],
		["a generation it couldn't count on from", { generation: Number.MAX_SAFE_INTEGER }],
		["a lease past what a number holds", { lease_ms: 2 ** 62 }],
		["an unknown state", { state: "stolen" }],
	])("refuses a claim with %s", async (_name, change) => {
		const rows = await sourceRows();
		const claims = rows.claims.map((row, i) => (i === 0 ? { ...row, ...change } : row));
		const refused = await open(tempFolder()).refusedRows(PROJECT, { ...rows, claims });
		expect(refused).toMatchObject([{ table: "claims", uid: claims[0]?.issue_uid }]);
	});

	it("refuses one claim given twice", async () => {
		const rows = await sourceRows();
		const claims = [...rows.claims, ...rows.claims.slice(0, 1)];
		const refused = await open(tempFolder()).refusedRows(PROJECT, { ...rows, claims });
		expect(refused).toMatchObject([{ table: "claims", uid: claims[0]?.issue_uid }]);
	});
});

describe("a store that holds rows it can't read", () => {
	/** PROJECT's rows and one claim of OTHER, then `sql` run on the file as a restore of before the check would leave it. */
	async function damaged(sql: string) {
		const data = tempFolder();
		const writer = open(data);
		await writer.importBackupRows(PROJECT, await sourceRows(), { at: AT, by: "restore" });
		await writer.updateClaim({ projectUid: OTHER, issueUid: issue(2) }, TOKEN, keep(record()));
		writer.close();
		const db = new DatabaseSync(join(data, RUNTIME_FILE));
		expect(db.prepare(sql).run().changes).toBeGreaterThan(0);
		db.close();
		return { data, store: open(data) };
	}
	const ask = { reason: "reset", by: "dana", at: AT } as const;

	it.each([
		["claim_epochs", `UPDATE claim_epochs SET epoch = ${2n ** 53n}`, null],
		[
			"claims",
			`UPDATE claims SET generation = ${2n ** 60n} WHERE issue_uid = '${issue(1)}'`,
			issue(1),
		],
		["executions", "UPDATE executions SET outcome = 'exploded'", issue(901)],
	])(
		"names the row in %s with the way out, and mends that project alone",
		async (table, sql, uid) => {
			const { data, store } = await damaged(sql);
			const key = { projectUid: PROJECT, issueUid: issue(1) };
			const failure = await store.updateClaim(key, TOKEN, keep(record())).then(
				() => null,
				(error: unknown) => error,
			);
			expect((failure as PortFailure).error).toMatchObject({
				code: "store.runtime_invalid",
				message: expect.stringContaining(`of project ${PROJECT}`),
				hint: expect.stringContaining(`\`shipfr project reset-claims --project ${PROJECT}\``),
			});
			await expect(store.rotateEpoch(OTHER, ask)).resolves.toMatchObject({ epoch: 2 });

			const mended = await store.rotateEpoch(PROJECT, { ...ask, mend: true });
			expect(mended.removed).toMatchObject([{ table, uid }]);
			expect(count(data, "claims", OTHER)).toBe(1);
			expect(count(data, "claims")).toBe(table === "claims" ? 1 : 2);
			expect(count(data, "executions")).toBe(table === "executions" ? 0 : 1);
			await store.updateClaim(key, TOKEN, keep(record({ generation: 2, epoch: mended.epoch })));
			expect(await store.readClaim(key)).toMatchObject({ kind: "read", epoch: mended.epoch });
			expect((await store.rotateEpoch(PROJECT, { ...ask, mend: true })).removed).toStrictEqual([]);
		},
	);

	it("names the dispatch key that goes with an attempt, and leaves the start", async () => {
		const { data, store } = await damaged("UPDATE executions SET outcome = 'exploded'");
		const db = new DatabaseSync(join(data, RUNTIME_FILE));
		db.prepare(
			"INSERT INTO execution_starts (project_uid, uid, actor, via, dispatch_key) VALUES (?, ?, 'dana', 'cli', 'nightly-1')",
		).run(PROJECT, issue(901));
		db.close();
		const { removed } = await store.rotateEpoch(PROJECT, { ...ask, mend: true });
		expect(removed).toStrictEqual([
			{
				table: "executions",
				uid: issue(901),
				why: 'its outcome is "exploded"',
				id: "ATL-1-e1",
				file: "ATL-1-e1.md",
				dispatchKey: "nightly-1",
			},
		]);
		expect(count(data, "execution_starts")).toBe(1);
	});
});

describe("a restore's target, against another run (review r1, 7)", () => {
	it("never renames over an empty folder made after the check", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		const staging = await createRestoreFolders(tempFolder()).stage(target);
		await staging.file("a.md", new TextEncoder().encode("a\n"), AT);
		mkdirSync(target);
		expect(await staging.commit()).toBe("exists");
		expect(readdirSync(target)).toStrictEqual([]);
		expect(readdirSync(home)).toStrictEqual(["atlas"]);
	});

	it("runs one restore of a target at a time, so one never clears another's temporary folder", async () => {
		const data = tempFolder();
		const home = tempFolder();
		const target = join(home, "atlas");
		const folders = createRestoreFolders(data);
		const order: string[] = [];
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered: () => void = () => undefined;
		const inside = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const first = folders.withTargetLock(target, async () => {
			const staging = await folders.stage(target);
			order.push("first staged");
			expect(readdirSync(join(data, "locks"))).toStrictEqual([
				expect.stringMatching(/^restore-[0-9a-f]{16}\.lock$/),
			]);
			entered();
			await held;
			expect(existsSync(staging.path)).toBe(true);
			order.push("first done");
			await staging.discard();
		});
		await inside;
		const second = folders.withTargetLock(target, async () => {
			order.push("second cleared");
			await folders.clearLeftovers(target);
		});
		// The second waits on the lock file; let the first finish.
		release();
		await Promise.all([first, second]);
		expect(order).toStrictEqual(["first staged", "first done", "second cleared"]);
		// Another target's lock is another file: it never waits on this one.
		await folders.withTargetLock(join(home, "web"), async () => undefined);
	});
});
