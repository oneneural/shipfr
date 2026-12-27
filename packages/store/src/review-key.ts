import { createHmac, randomBytes } from "node:crypto";
import { chmod, link, lstat, open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { PortFailure, type ReviewSeals, type SealCheck, type SealSubject } from "@shipfr/core";
import { syncFolder, tempPath } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { sealVerifies, trustedKeysFor } from "./trusted-keys.ts";
import { makeDataFolder } from "./windows-acl.ts";

/** The review key's file in the data folder (ADR 0026). */
export const REVIEW_KEY_FILE = "review.key";

/** The key's length: 32 random bytes, as the file holds them. */
const KEY_BYTES = 32;

/** A seal as a review file holds it. */
const SEAL = /^hmac-sha256:[0-9a-f]{64}$/;

/**
 * The review key's seals (ADR 0026): `review.key` in the data folder, 32 random bytes, mode 0600, made with the first
 * seal: written and flushed under a temporary name, then linked to its own, so two writers racing for the first key
 * end with the same one. It is read again for every seal and check, so a deleted or replaced key counts at once. A
 * file that isn't a regular file of 32 bytes is never used or replaced. The key never leaves this module.
 */
export function createReviewSeals(dataFolder: string): ReviewSeals {
	const path = join(dataFolder, REVIEW_KEY_FILE);
	return {
		async seal(message) {
			try {
				let key = await readKey(path);
				if (key === null) {
					await makeDataFolder(dataFolder);
					key = (await createKey(path)) ?? (await readKey(path));
				}
				if (key === null) throw refused(path, "vanished while it was read");
				return sealWith(key, message);
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("use the review key", path, error);
			}
		},
		check: (message, seal, subject) => checkSeal(dataFolder, message, seal, subject, true),
	};
}

/**
 * The seal check alone, for `doctor` (ADR 0034): as `createReviewSeals`'s, but it never sets a looser key's mode back
 * to 0600, so a check changes no byte or mode in the data folder.
 */
export function createSealChecks(dataFolder: string): Pick<ReviewSeals, "check"> {
	return {
		check: (message, seal, subject) => checkSeal(dataFolder, message, seal, subject, false),
	};
}

async function checkSeal(
	dataFolder: string,
	message: string,
	seal: string,
	subject: SealSubject | undefined,
	repair: boolean,
): Promise<SealCheck> {
	let key: Buffer | null;
	try {
		key = await readKey(join(dataFolder, REVIEW_KEY_FILE), repair);
	} catch {
		key = null;
	}
	// This machine's key, then each trusted key whose record lists the file (ADR 0032): `verified` if one makes the
	// seal, `bad_seal` if one could check it and none does, `no_key` if none could.
	const keys = [
		...(key === null ? [] : [key]),
		...(subject === undefined ? [] : await trustedKeysFor(dataFolder, subject)),
	];
	if (keys.length === 0) return "no_key";
	if (!SEAL.test(seal)) return "bad_seal";
	return keys.some((each) => sealVerifies(each, message, seal)) ? "verified" : "bad_seal";
}

function sealWith(key: Buffer, message: string): string {
	return `hmac-sha256:${createHmac("sha256", key).update(message, "utf8").digest("hex")}`;
}

/**
 * The key; null when there is no file. A file that isn't a regular file of 32 bytes is refused. With `repair`, a
 * looser mode is set back to 0600.
 */
async function readKey(path: string, repair = true): Promise<Buffer | null> {
	let info: Awaited<ReturnType<typeof lstat>>;
	try {
		info = await lstat(path);
	} catch (error) {
		if (errorCode(error) === "ENOENT") return null;
		throw error;
	}
	if (!info.isFile()) throw refused(path, "is not a regular file");
	const key = await readFile(path);
	if (key.length !== KEY_BYTES) throw refused(path, `doesn't hold a ${KEY_BYTES}-byte key`);
	// Only now that it is known to be a key: a looser mode is set back to 0600.
	if (repair && (info.mode & 0o077) !== 0) await chmod(path, 0o600);
	return key;
}

/** Makes a new key at `path`; null when another writer made one first. */
async function createKey(path: string): Promise<Buffer | null> {
	const key = randomBytes(KEY_BYTES);
	const temp = tempPath(path);
	const handle = await open(temp, "wx", 0o600);
	try {
		await handle.writeFile(key);
		await handle.chmod(0o600);
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await link(temp, path);
	} catch (error) {
		if (errorCode(error) === "EEXIST") return null;
		throw error;
	} finally {
		await unlink(temp).catch(() => undefined);
	}
	await syncFolder(join(path, ".."), nodeFileOps);
	return key;
}

function refused(path: string, what: string): PortFailure {
	return new PortFailure({
		code: "io.failure",
		message: `${path} ${what}, so ShipFR can't seal what it writes. Nothing was written.`,
		hint: "Move it aside: ShipFR makes a new key with the next review, answer or control, and those sealed with the old one show as unverified.",
		details: { path },
	});
}
