import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { REVIEW_KEYS_FOLDER, TRUST_RECORD_VERSION, type TrustRecord } from "@shipfr/contracts";
import { PortFailure, type SealSubject, type TrustedKeys } from "@shipfr/core";
import { replaceFile, syncFolder } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { withLock } from "./lock.ts";
import { makeDataFolder } from "./windows-acl.ts";

// Trusted review keys (ADR 0032's amendment to ADR 0026): `review-keys/` in the data folder, mode 0700, holding for
// each key `<key_id>.key` (its 32 bytes, 0400) and `<key_id>.json` (its trust record: the projects and reviews it may
// verify). A key verifies a review only while its record lists the project's UID and the review's path and SHA-256.
// Keys never leave this module but to be checked or written: no message, error or detail holds them.

/** A key's length: 32 random bytes, as `review.key` holds them. */
const KEY_BYTES = 32;

/** A key's ID: the first 16 hexadecimal digits of its SHA-256. */
const KEY_ID = /^[0-9a-f]{16}$/;

/** A seal as a review file holds it. */
const SEAL = /^hmac-sha256:[0-9a-f]{64}$/;

/** The longest trust record read: a record listing every review of many projects is far smaller. */
const RECORD_MAX_BYTES = 16 * 1024 * 1024;

/** The fingerprint a key is known by: never the key. */
function keyIdOf(key: Uint8Array): string {
	return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** Whether `key` makes `seal` of `message`, in constant time. */
export function sealVerifies(key: Uint8Array, message: string, seal: string): boolean {
	if (!SEAL.test(seal)) return false;
	const wanted = Buffer.from(
		`hmac-sha256:${createHmac("sha256", key).update(message, "utf8").digest("hex")}`,
		"utf8",
	);
	const given = Buffer.from(seal, "utf8");
	return wanted.length === given.length && timingSafeEqual(wanted, given);
}

/** `review-keys/` for the CLI's trust and for the seals' check. */
export function createTrustedKeys(dataFolder: string): TrustedKeys {
	const folder = join(dataFolder, REVIEW_KEYS_FOLDER);
	return {
		read: (keyId) => readRecord(folder, keyId),
		async verifies(key, message, seal) {
			return key.length === KEY_BYTES && sealVerifies(key, message, seal);
		},
		async trust(key, keyId, project) {
			if (key.length !== KEY_BYTES || keyIdOf(key) !== keyId || !KEY_ID.test(keyId)) {
				throw new PortFailure({
					code: "internal",
					message: "The key to trust doesn't match its key ID, so nothing was written.",
					details: { key_id: keyId },
				});
			}
			try {
				await makeDataFolder(dataFolder);
				await mkdir(folder, { mode: 0o700 }).catch((error: unknown) => {
					if (errorCode(error) !== "EEXIST") throw error;
				});
				const info = await lstat(folder);
				if (!info.isDirectory()) {
					throw new PortFailure({
						code: "io.failure",
						message: `${folder} is not a folder, so no key was trusted. Nothing was written.`,
						hint: "Move it aside, then trust the backup's key again.",
						details: { path: folder },
					});
				}
				if ((info.mode & 0o7777) !== 0o700) await chmod(folder, 0o700);
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", folder, error);
			}
			await withLock(join(dataFolder, "review-keys.lock"), async () => {
				await placeKey(folder, keyId, key);
				await writeRecord(folder, keyId, project);
			});
		},
	};
}

/** Creates `<key_id>.key` exclusively at 0400, flushed; an existing one must be a regular file of the same bytes. */
async function placeKey(folder: string, keyId: string, key: Uint8Array): Promise<void> {
	const path = join(folder, `${keyId}.key`);
	try {
		const handle = await open(path, "wx", 0o400);
		try {
			await handle.writeFile(key);
			await handle.chmod(0o400);
			await handle.sync();
		} finally {
			await handle.close();
		}
		await syncFolder(folder, nodeFileOps);
		return;
	} catch (error) {
		if (errorCode(error) !== "EEXIST") throw ioFailure("write", path, error);
	}
	// An earlier run wrote it: it is used only when it holds this key.
	const held = await readKeyFile(path);
	if (held === null || !Buffer.from(held).equals(Buffer.from(key))) {
		throw new PortFailure({
			code: "io.failure",
			message: `${path} is there and doesn't hold the backup's key, so no key was trusted. Nothing was written.`,
			hint: "Move it aside, then trust the backup's key again.",
			details: { path },
		});
	}
}

/** Writes `<key_id>.json` with this project's entry in place of an earlier one, keeping what it doesn't know. */
async function writeRecord(
	folder: string,
	keyId: string,
	project: TrustRecord["projects"][number],
): Promise<void> {
	const path = join(folder, `${keyId}.json`);
	let raw: Record<string, unknown> = {};
	let bytes: Buffer | null = null;
	try {
		bytes = await readFile(path);
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw ioFailure("read", path, error);
	}
	if (bytes !== null) {
		const parsed = parseRecord(bytes, keyId);
		if (parsed === null) {
			throw new PortFailure({
				code: "io.failure",
				message: `${path} isn't a trust record ShipFR reads, so it was left as it is and no key was trusted.`,
				hint: "Move it aside, then trust the backup's key again.",
				details: { path },
			});
		}
		raw = parsed.raw;
	}
	const others = (Array.isArray(raw.projects) ? raw.projects : []).filter(
		(entry) => !(isObject(entry) && entry.uid === project.uid),
	);
	const reviews = [...project.reviews]
		.map((review) => ({ path: review.path, sha256: review.sha256 }))
		.sort((a, b) => compare(a.path, b.path));
	const projects = [...others, { ...project, reviews }].sort((a, b) =>
		compare(String((a as { uid?: unknown }).uid ?? ""), String((b as { uid?: unknown }).uid ?? "")),
	);
	const { schema_version: _version, key_id: _key, projects: _projects, ...rest } = raw;
	const record = { schema_version: TRUST_RECORD_VERSION, key_id: keyId, projects, ...rest };
	try {
		await replaceFile(path, new TextEncoder().encode(`${JSON.stringify(record, null, 2)}\n`), {
			mode: 0o600,
		});
	} catch (error) {
		throw ioFailure("write", path, error);
	}
}

/** A trust record and its raw object; null when it isn't one this ShipFR reads. */
function parseRecord(
	bytes: Uint8Array,
	keyId: string,
): { record: TrustRecord; raw: Record<string, unknown> } | null {
	let data: unknown;
	try {
		data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		return null;
	}
	if (!isObject(data)) return null;
	if (data.schema_version !== TRUST_RECORD_VERSION || data.key_id !== keyId) return null;
	if (!Array.isArray(data.projects)) return null;
	const projects: TrustRecord["projects"][number][] = [];
	for (const entry of data.projects) {
		if (!isObject(entry) || typeof entry.uid !== "string" || !Array.isArray(entry.reviews)) {
			return null;
		}
		const reviews: { path: string; sha256: string }[] = [];
		for (const review of entry.reviews) {
			if (
				!isObject(review) ||
				typeof review.path !== "string" ||
				typeof review.sha256 !== "string"
			) {
				return null;
			}
			reviews.push({ path: review.path, sha256: review.sha256 });
		}
		projects.push({
			uid: entry.uid,
			trusted_at: typeof entry.trusted_at === "string" ? entry.trusted_at : "",
			trusted_by: typeof entry.trusted_by === "string" ? entry.trusted_by : "",
			backup_created_at: typeof entry.backup_created_at === "string" ? entry.backup_created_at : "",
			reviews,
		});
	}
	return {
		record: { schema_version: TRUST_RECORD_VERSION, key_id: keyId, projects },
		raw: data,
	};
}

/** A key's trust record; null when there is none, or the record or the key file can't be used. */
async function readRecord(folder: string, keyId: string): Promise<TrustRecord | null> {
	if (!KEY_ID.test(keyId)) return null;
	const path = join(folder, `${keyId}.json`);
	try {
		const info = await lstat(path);
		if (!info.isFile() || info.size > RECORD_MAX_BYTES) return null;
		return parseRecord(await readFile(path), keyId)?.record ?? null;
	} catch {
		return null;
	}
}

/** A key file's 32 bytes when it is a regular file of exactly that many; null otherwise. */
async function readKeyFile(path: string): Promise<Buffer | null> {
	try {
		const info = await lstat(path);
		if (!info.isFile() || info.size !== KEY_BYTES) return null;
		const bytes = await readFile(path);
		return bytes.length === KEY_BYTES ? bytes : null;
	} catch {
		return null;
	}
}

/** A key's record and bytes, as one read of `review-keys/` found them. */
interface Trusted {
	readonly record: TrustRecord;
	readonly key: Buffer;
}

/** Each data folder's trusted keys, kept while `review-keys/` keeps its modification and change times. */
const cache = new Map<string, { readonly stamp: string; readonly keys: readonly Trusted[] }>();

/** The folder's times, which every write here moves: a key or record is only ever created or renamed into it. */
async function stampOf(folder: string): Promise<string | null> {
	try {
		const info = await lstat(folder, { bigint: true });
		return info.isDirectory() ? `${info.ino}:${info.mtimeNs}:${info.ctimeNs}` : null;
	} catch {
		return null;
	}
}

/** Every usable key: a record that parses and a regular file of 32 bytes whose fingerprint is its name. */
async function readAll(folder: string): Promise<readonly Trusted[]> {
	let names: string[];
	try {
		names = await readdir(folder);
	} catch {
		return [];
	}
	const keys: Trusted[] = [];
	for (const name of names.sort()) {
		const id = /^([0-9a-f]{16})\.json$/.exec(name)?.[1];
		if (id === undefined) continue;
		const record = await readRecord(folder, id);
		if (record === null) continue;
		const key = await readKeyFile(join(folder, `${id}.key`));
		if (key !== null && keyIdOf(key) === id) keys.push({ record, key });
	}
	return keys;
}

/**
 * The trusted keys whose records list this subject's project, path and SHA-256 (ADR 0032): each key file a regular
 * file of 32 bytes whose fingerprint is its name. The records are read again only when `review-keys/` changed, so a
 * seal check doesn't parse every record each time, and a trust counts at once. None on any error.
 */
export async function trustedKeysFor(
	dataFolder: string,
	subject: SealSubject,
): Promise<readonly Buffer[]> {
	const folder = join(dataFolder, REVIEW_KEYS_FOLDER);
	const stamp = await stampOf(folder);
	if (stamp === null) {
		cache.delete(folder);
		return [];
	}
	let held = cache.get(folder);
	if (held?.stamp !== stamp) {
		held = { stamp, keys: await readAll(folder) };
		// Kept only if nothing moved while reading, so a write during the read is seen next time.
		if ((await stampOf(folder)) === stamp) cache.set(folder, held);
		else cache.delete(folder);
	}
	return held.keys
		.filter(({ record }) =>
			record.projects.some(
				(project) =>
					project.uid === subject.projectUid &&
					project.reviews.some(
						(review) => review.path === subject.path && review.sha256 === subject.sha256,
					),
			),
		)
		.map(({ key }) => key);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
