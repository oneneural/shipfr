import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { crc32 } from "node:zlib";
import type { ClaimDecision, ClaimRecord } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { expectMode, expectPrivate, keptMode } from "../../../test/private.ts";
import {
	createBackupFolder,
	createBackupKeyReader,
	createFileRuntimeStore,
	createZipWriter,
	type FileRuntimeStore,
	nodeFolderGuard,
	RUNTIME_FILE,
} from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-345.3, ADR 0032: the store's half of backups. A backup's file is 0600 and its key entry 0600, `backups/` is
// 0700, `backup list` reads only `backup.json`, the key leaves only as bytes for its entry, and the runtime rows are
// read without creating or migrating `runtime.sqlite`.

const encoder = new TextEncoder();
const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER = "019b3fa1-2ce8-7000-8000-000000000002";
const issue = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;
const TOKEN = "t".repeat(43);
const AT = "2026-12-01T10:00:00.000Z";
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 53 + 7) & 0xff));

const stores: FileRuntimeStore[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

/** The Unix mode of each entry, from a zip's central directory. */
function modesOf(zip: Uint8Array): Map<string, number> {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	const end = zip.length - 22;
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const modes = new Map<string, number>();
	for (let i = 0; i < count; i++) {
		const nameLength = view.getUint16(at + 28, true);
		const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
		modes.set(name, (view.getUint32(at + 38, true) >>> 16) & 0o7777);
		at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
	}
	return modes;
}

async function writeZip(
	target: string,
	entries: { path: string; bytes: Uint8Array | null; mode?: number }[],
	options: { private?: boolean } = {},
): Promise<void> {
	const opened = await createZipWriter().open(target, options);
	if (opened.kind !== "opened") throw new Error("exists");
	for (const entry of entries) await opened.sink.add({ ...entry, modifiedAt: AT });
	const committed = await opened.sink.commit();
	if (committed.kind !== "written") throw new Error("exists");
}

/** A stored (method 0) zip of one entry, as another tool might write it. */
function storedZip(name: string, bytes: Uint8Array): Uint8Array {
	const nameBytes = encoder.encode(name);
	const local = new Uint8Array(30 + nameBytes.length);
	const l = new DataView(local.buffer);
	l.setUint32(0, 0x04034b50, true);
	l.setUint16(4, 20, true);
	l.setUint32(14, crc32(bytes), true);
	l.setUint32(18, bytes.length, true);
	l.setUint32(22, bytes.length, true);
	l.setUint16(26, nameBytes.length, true);
	local.set(nameBytes, 30);
	const central = new Uint8Array(46 + nameBytes.length);
	const c = new DataView(central.buffer);
	c.setUint32(0, 0x02014b50, true);
	c.setUint32(16, crc32(bytes), true);
	c.setUint32(20, bytes.length, true);
	c.setUint32(24, bytes.length, true);
	c.setUint16(28, nameBytes.length, true);
	central.set(nameBytes, 46);
	const end = new Uint8Array(22);
	const e = new DataView(end.buffer);
	e.setUint32(0, 0x06054b50, true);
	e.setUint16(8, 1, true);
	e.setUint16(10, 1, true);
	e.setUint32(12, central.length, true);
	e.setUint32(16, local.length + bytes.length, true);
	return new Uint8Array([...local, ...bytes, ...central, ...end]);
}

describe("a backup's zip", () => {
	it("is created at mode 0600 when private, with its key entry at 0600 and other entries as an archive's", async () => {
		const folder = tempFolder();
		const target = join(folder, "ATL.zip");
		await writeZip(
			target,
			[
				{ path: "atlas/", bytes: null },
				{ path: "atlas/a.md", bytes: encoder.encode("# A\n") },
				{ path: "shipfr-backup/review.key", bytes: new Uint8Array(KEY), mode: 0o600 },
			],
			{ private: true },
		);
		expectMode(target, 0o600);
		const modes = modesOf(new Uint8Array(readFileSync(target)));
		expect(modes.get("atlas/a.md")).toBe(0o644);
		expect(modes.get("atlas/")).toBe(0o755);
		expect(modes.get("shipfr-backup/review.key")).toBe(0o600);

		// An archive stays as it was: 0644 less the umask, never 0600 on purpose.
		const archive = join(folder, "atlas.zip");
		await writeZip(archive, [{ path: "atlas/a.md", bytes: encoder.encode("# A\n") }]);
		expect(statSync(archive).mode & 0o600).toBe(0o600);
		expect(statSync(archive).mode & 0o044).not.toBe(0);
	});
});

describe("the data folder's backups/", () => {
	it("is made at mode 0700, inside a data folder made if missing, and made again without harm", async () => {
		const data = join(tempFolder(), "shipfr");
		const backups = createBackupFolder(data);
		expect(backups.path).toBe(join(data, "backups"));
		expect(await backups.list()).toStrictEqual([]);
		expect(existsSync(data)).toBe(false);
		await backups.ensure();
		await expectPrivate(backups.path, 0o700, nodeFolderGuard.read);
		await backups.ensure();
		expect(statSync(backups.path).isDirectory()).toBe(true);
	});

	it("sets an existing folder with a looser or narrower mode back to 0700, and answers its real path", async () => {
		const data = tempFolder();
		const path = join(data, "backups");
		for (const mode of [0o755, 0o777, 0o500]) {
			mkdirSync(path, { recursive: true });
			chmodSync(path, mode);
			expect(await createBackupFolder(data).ensure()).toBe(realpathSync(path));
			expect(statSync(path).mode & 0o7777).toBe(keptMode(0o700));
		}
	});

	it("refuses a backups/ that is a link to a folder", async () => {
		const data = tempFolder();
		const elsewhere = join(tempFolder(), "elsewhere");
		mkdirSync(elsewhere, { mode: 0o755 });
		symlinkSync(elsewhere, join(data, "backups"));
		await expect(createBackupFolder(data).ensure()).rejects.toBeInstanceOf(PortFailure);
		expectMode(elsewhere, 0o755);
	});

	it("refuses a backups that isn't a folder", async () => {
		const data = tempFolder();
		writeFileSync(join(data, "backups"), "not a folder");
		await expect(createBackupFolder(data).ensure()).rejects.toBeInstanceOf(PortFailure);
	});

	it("lists each zip with its backup.json read alone, and why a file isn't a readable backup", async () => {
		const data = tempFolder();
		const backups = createBackupFolder(data);
		await backups.ensure();
		const manifest = encoder.encode(
			`${JSON.stringify({ shipfr_backup: 1, pad: "x".repeat(500) })}\n`,
		);
		await writeZip(
			join(backups.path, "ATL-1.zip"),
			[
				{ path: "atlas/a.md", bytes: encoder.encode("# A\n") },
				{ path: "shipfr-backup/", bytes: null },
				{ path: "shipfr-backup/backup.json", bytes: manifest },
			],
			{ private: true },
		);
		writeFileSync(
			join(backups.path, "stored.zip"),
			storedZip("shipfr-backup/backup.json", manifest),
		);
		writeFileSync(join(backups.path, "junk.zip"), "not a zip at all");
		await writeZip(join(backups.path, "archive.zip"), [
			{ path: "atlas/shipfr-export.json", bytes: encoder.encode("{}\n") },
		]);
		writeFileSync(join(backups.path, "notes.txt"), "ignored");
		writeFileSync(join(backups.path, ".ATL-2.zip.tmp"), "ignored");
		mkdirSync(join(backups.path, "folder.zip"));
		const listed = await backups.list();
		expect(listed.map((file) => [file.name, file.manifest.kind])).toStrictEqual([
			["ATL-1.zip", "read"],
			["archive.zip", "unreadable"],
			["junk.zip", "unreadable"],
			["stored.zip", "read"],
		]);
		const read = (name: string) => listed.find((file) => file.name === name)?.manifest;
		expect(read("ATL-1.zip")).toStrictEqual({ kind: "read", bytes: manifest });
		expect(read("stored.zip")).toStrictEqual({ kind: "read", bytes: manifest });
		expect(read("junk.zip")).toStrictEqual({ kind: "unreadable", why: "it is not a zip file" });
		expect(read("archive.zip")).toStrictEqual({
			kind: "unreadable",
			why: "it has no shipfr-backup/backup.json",
		});
		expect(listed[0]?.size).toBe(statSync(join(backups.path, "ATL-1.zip")).size);
	});
});

describe("the review key for a backup", () => {
	it("is none without a file, and never makes one", async () => {
		const data = tempFolder();
		expect(await createBackupKeyReader(data).readKey()).toStrictEqual({ kind: "none" });
		expect(existsSync(join(data, "review.key"))).toBe(false);
	});

	it("gives the bytes and the first 16 hex digits of their SHA-256", async () => {
		const data = tempFolder();
		writeFileSync(join(data, "review.key"), KEY, { mode: 0o600 });
		const read = await createBackupKeyReader(data).readKey();
		expect(read).toStrictEqual({
			kind: "read",
			bytes: new Uint8Array(KEY),
			keyId: createHash("sha256").update(KEY).digest("hex").slice(0, 16),
		});
	});

	it("refuses a file that isn't a 32-byte key, without its bytes in the error", async () => {
		const data = tempFolder();
		const short = KEY.subarray(0, 31);
		writeFileSync(join(data, "review.key"), short);
		const failure = await createBackupKeyReader(data)
			.readKey()
			.then(
				() => null,
				(error: unknown) => error,
			);
		expect(failure).toBeInstanceOf(PortFailure);
		const text = JSON.stringify((failure as PortFailure).error);
		for (const form of ["hex", "base64", "base64url"] as const) {
			expect(text).not.toContain(short.toString(form));
		}
		expect((failure as PortFailure).error.message).toContain("32-byte key");
	});
});

describe("a project's runtime rows for a backup", () => {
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

	it("has none and creates nothing without runtime.sqlite", async () => {
		const data = tempFolder();
		expect(await open(data).readBackupRows(PROJECT)).toStrictEqual({
			kind: "read",
			schema: 7,
			claimEpochs: [],
			claims: [],
			executions: [],
		});
		expect(existsSync(join(data, RUNTIME_FILE))).toBe(false);
	});

	it("reads the project's raw rows sorted by key, never a holder's digest, a token or a machine path", async () => {
		const data = tempFolder();
		const writer = open(data);
		await writer.updateClaim({ projectUid: PROJECT, issueUid: issue(3) }, TOKEN, keep(record()));
		await writer.updateClaim({ projectUid: PROJECT, issueUid: issue(1) }, TOKEN, keep(record()));
		await writer.updateClaim({ projectUid: OTHER, issueUid: issue(2) }, TOKEN, keep(record()));
		await writer.rotateEpoch(PROJECT, { reason: "reset", by: "dana", at: AT });
		writer.close();
		const db = new DatabaseSync(join(data, RUNTIME_FILE));
		const insert = db.prepare(
			`INSERT INTO executions (uid, project_uid, issue_uid, id, file, generation, agent, session, started_at,
				last_seen_at, ended_at, outcome, worktree_path, common_dir) VALUES (?, ?, ?, ?, ?, 1, 'ship-cl', NULL, ?, ?,
				NULL, NULL, '/work/wt1', '/code/atlas/.git')`,
		);
		insert.run(issue(902), PROJECT, issue(1), "ATL-1-e2", "ATL-1-e2.md", AT, AT);
		insert.run(issue(901), PROJECT, issue(1), "ATL-1-e1", "ATL-1-e1.md", AT, AT);
		insert.run(issue(903), OTHER, issue(2), "WEB-2-e1", "WEB-2-e1.md", AT, AT);
		db.close();

		const read = await open(data).readBackupRows(PROJECT);
		if (read.kind !== "read") throw new Error(read.message);
		expect(read.schema).toBe(7);
		expect(read.claimEpochs).toStrictEqual([
			{ project_uid: PROJECT, epoch: 2, rotated_at: AT, reason: "reset", rotated_by: "dana" },
		]);
		expect(read.claims.map((row) => row.issue_uid)).toStrictEqual([issue(1), issue(3)]);
		expect(Object.keys(read.claims[0] ?? {})).toStrictEqual([
			"project_uid",
			"issue_uid",
			"generation",
			"state",
			"actor",
			"via",
			"lease_ms",
			"claimed_at",
			"renewed_at",
			"expires_at",
			"ended_at",
			"ended_by",
			"epoch",
			"agent",
			"session",
		]);
		// The holder's digest stays this machine's (review r1, 3): only the token's owner could use it, but it never travels.
		const digest = createHash("sha256").update(TOKEN).digest("hex");
		expect(JSON.stringify(read)).not.toContain(digest);
		expect(JSON.stringify(read)).not.toContain(TOKEN);
		expect(read.executions.map((row) => row.uid)).toStrictEqual([issue(901), issue(902)]);
		expect(read.executions[0]).toMatchObject({ worktree_path: null, common_dir: null });
		expect(JSON.stringify(read)).not.toContain("/work/wt1");
		// The store keeps its machine paths: only the backup's copy is without them.
		const after = new DatabaseSync(join(data, RUNTIME_FILE), { readOnly: true });
		const kept = after
			.prepare("SELECT worktree_path FROM executions WHERE uid = ?")
			.get(issue(901));
		expect({ ...kept }).toStrictEqual({ worktree_path: "/work/wt1" });
		after.close();
	});
});
