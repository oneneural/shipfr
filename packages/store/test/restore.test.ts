import { createHash, createHmac } from "node:crypto";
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
import { DatabaseSync } from "node:sqlite";
import type { TrustRecord } from "@shipfr/contracts";
import type { ClaimDecision, ClaimRecord } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFileRuntimeStore,
	createRestoreFolders,
	createTrustedKeys,
	type FileRuntimeStore,
	RUNTIME_FILE,
} from "../src/index.ts";
import { trustedKeysFor } from "../src/trusted-keys.ts";
import { tempFolder } from "./temp.ts";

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
		const folders = createRestoreFolders();
		expect(await folders.inspect(target)).toStrictEqual({ kind: "missing" });
		const staging = await folders.stage(target);
		expect(staging.path).toMatch(/\/\.atlas\.restore-[0-9a-f]{8}$/);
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
		const folders = createRestoreFolders();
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
		const folders = createRestoreFolders();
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

	it("clears only the temporary folders an earlier run left beside the target", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		mkdirSync(join(home, ".atlas.restore-0a1b2c3d", "docs"), { recursive: true });
		mkdirSync(join(home, ".atlas.restore-nothex00"));
		mkdirSync(join(home, ".other.restore-0a1b2c3d"));
		writeFileSync(join(home, ".atlas.restore-01234567"), "a file, not a folder");
		expect(await createRestoreFolders().clearLeftovers(target)).toBe(1);
		expect(readdirSync(home).sort()).toStrictEqual([
			".atlas.restore-01234567",
			".atlas.restore-nothex00",
			".other.restore-0a1b2c3d",
		]);
	});

	it("refuses a path that would leave the temporary folder", async () => {
		const home = tempFolder();
		const staging = await createRestoreFolders().stage(join(home, "atlas"));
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
		expect(statSync(folder).mode & 0o777).toBe(0o700);
		expect(statSync(join(folder, `${KEY_ID}.key`)).mode & 0o777).toBe(0o400);
		expect(statSync(join(folder, `${KEY_ID}.json`)).mode & 0o777).toBe(0o600);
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
		chmodSync(keyPath, 0o600);
		writeFileSync(keyPath, Buffer.alloc(32, 2));
		expect(await trustedKeysFor(data, subject)).toStrictEqual([]);
		expect(await trustedKeysFor(tempFolder(), subject)).toStrictEqual([]);
	});
});
