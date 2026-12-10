import { randomBytes } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { link, lstat, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserKeyInvalidReason, Outcome, WebKey } from "@shipfr/contracts";
import { syncFolder, tempPath } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode } from "./io-failure.ts";
import { makeDataFolder } from "./windows-acl.ts";

/** The browser key's file in the data folder (ADR 0033). */
export const BROWSER_KEY_FILE = "browser.key";

/** The key's length: 32 random bytes, as the file holds them. */
const KEY_BYTES = 32;

/** The browser key, for `GET /v1/web/key`. */
export interface BrowserKey {
	/** The key, made with the first call; `store.browser_key_invalid` when the file can't be used. */
	read(): Promise<Outcome<WebKey>>;
}

/**
 * The key the web app seals its private cookies with (ADR 0033): `browser.key` in the data folder, 32 random bytes,
 * mode 0600, made with the first read: written and flushed under a temporary name, then linked to its own, so two
 * services racing for the first key end with the same one (as `review.key`). A file that isn't a regular file of 32
 * bytes owned by `ownerUid` (when given) is never used, repaired or replaced: the page keeps its preferences in
 * memory until the person removes it.
 */
export function createBrowserKey(
	dataFolder: string,
	{
		ownerUid,
		noFollow = true,
	}: {
		readonly ownerUid?: number;
		/** False opens the file as Windows does, without `O_NOFOLLOW`, so a test sees the `lstat` alone refuse a link. */
		readonly noFollow?: boolean;
	} = {},
): BrowserKey {
	const path = join(dataFolder, BROWSER_KEY_FILE);
	const flags = noFollow ? OPEN_FLAGS : OPEN_FLAGS & ~(constants.O_NOFOLLOW ?? 0);
	return {
		async read() {
			try {
				let key = await readKey(path, ownerUid, flags);
				if (key === null) {
					await makeDataFolder(dataFolder);
					key = (await createKey(path)) ?? (await readKey(path, ownerUid, flags));
				}
				if (key === null) return invalid(path, "unreadable", "vanished while it was read");
				if (typeof key === "string") return invalid(path, key, WHAT[key]);
				return { ok: true, value: { key: key.toString("base64url") }, warnings: [] };
			} catch (error) {
				return invalid(
					path,
					"unreadable",
					`can't be read or made (${errorCode(error) ?? "error"})`,
				);
			}
		},
	};
}

const WHAT: Readonly<Record<BrowserKeyInvalidReason, string>> = {
	not_a_file: "is not a regular file",
	wrong_size: `doesn't hold a ${KEY_BYTES}-byte key`,
	not_owned: "belongs to another user",
	unreadable: "can't be read",
};

/**
 * Opens without following a link (`O_NOFOLLOW`) or waiting on a FIFO (`O_NONBLOCK`), so what is checked, read and
 * set back to 0600 is the one file the descriptor holds, never a file a link swapped in between. Windows has neither
 * flag, so the path is first looked at without following it (`lstat`), and the file opened must be the one looked at.
 */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The key; null when there is no file; the reason when the file can't be used. */
async function readKey(
	path: string,
	ownerUid: number | undefined,
	flags: number,
): Promise<Buffer | BrowserKeyInvalidReason | null> {
	// A link, a folder or anything but a regular file is refused before it is opened: on Windows, where a link would
	// be followed, and a FIFO, a socket or a device never opened at all.
	let seen: BigIntStats;
	try {
		seen = await lstat(path, { bigint: true });
	} catch (error) {
		if (errorCode(error) === "ENOENT") return null;
		throw error;
	}
	if (!seen.isFile()) return "not_a_file";
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(path, flags);
	} catch (error) {
		const code = errorCode(error);
		// Gone since the lstat: no file, as if it was never there.
		if (code === "ENOENT") return null;
		// A link (`O_NOFOLLOW`) or a folder swapped in since the lstat.
		if (code === "ELOOP" || code === "EISDIR" || code === "EMLINK") return "not_a_file";
		throw error;
	}
	try {
		const info = await handle.stat({ bigint: true });
		// Not the file the lstat saw: something was swapped in between (a link, on Windows, followed by the open).
		if (!info.isFile() || info.ino !== seen.ino || info.dev !== seen.dev) return "not_a_file";
		if (ownerUid !== undefined && info.uid !== BigInt(ownerUid)) return "not_owned";
		if (info.size !== BigInt(KEY_BYTES)) return "wrong_size";
		// One byte more than a key, so a file that grew since the stat is caught.
		const buffer = Buffer.alloc(KEY_BYTES + 1);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		if (bytesRead !== KEY_BYTES) return "wrong_size";
		// Only now that it is known to be a key: a looser mode is set back to 0600, on this file.
		if ((info.mode & 0o077n) !== 0n) await handle.chmod(0o600);
		return buffer.subarray(0, KEY_BYTES);
	} finally {
		await handle.close();
	}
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

function invalid(path: string, reason: BrowserKeyInvalidReason, what: string): Outcome<never> {
	return {
		ok: false,
		error: {
			code: "store.browser_key_invalid",
			message: `${path} ${what}, so the web app keeps your recent lists and the names you go by for this page only.`,
			hint: `Remove ${path}: ShipFR makes a new key with the next page load, and the browser's private preferences start empty.`,
			details: { path, reason },
		},
	};
}
