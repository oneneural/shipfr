import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { type FileOps, nodeFileOps, onceOf, type WriteHandle } from "./file-ops.ts";
import { errorCode } from "./io-failure.ts";

/**
 * A new temporary file name beside `path`, so a rename or link stays on one filesystem: `.<name>.<pid>.<8 hex>.tmp`.
 * Names starting with `.` are never read as issues.
 */
export function tempPath(path: string): string {
	return join(
		dirname(path),
		`.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
	);
}

/** Writes `bytes` to a new temporary file beside `path` and flushes it. On any failure the temporary file is removed. */
async function writeTemp(
	temp: string,
	bytes: Uint8Array,
	ops: FileOps,
	mode: number | undefined,
): Promise<string> {
	// Created with the final mode when one is given, so a private file is never readable by others, even briefly.
	const handle = await ops.open(temp, "wx", mode ?? 0o644);
	try {
		await handle.writeFile(bytes);
		// Set explicitly, so the umask can't change a mode being kept.
		if (mode !== undefined) await handle.chmod(mode);
		await handle.sync();
	} catch (error) {
		await closeQuietly(handle);
		await ops.unlink(temp).catch(() => undefined);
		throw error;
	}
	try {
		await handle.close();
	} catch (error) {
		await ops.unlink(temp).catch(() => undefined);
		throw error;
	}
	return temp;
}

async function closeQuietly(handle: WriteHandle): Promise<void> {
	await handle.close().catch(() => undefined);
}

/** Flushes a folder's entries, so a rename or link survives a crash. Some platforms can't; that is not an error. */
export async function syncFolder(folder: string, ops: FileOps): Promise<void> {
	let handle: WriteHandle | undefined;
	try {
		handle = await ops.open(folder, "r");
		await handle.sync();
	} catch {
		// Windows can't open a folder for syncing. By now the rename is done, so the new file is in place.
	} finally {
		if (handle !== undefined) await closeQuietly(handle);
	}
}

export interface ReplaceOptions {
	/** The mode the new file gets (`0o644` less the umask when omitted). */
	readonly mode?: number;
	/** The temporary file to write, from `tempPath(path)`; a new one when omitted. */
	readonly temp?: string;
	/** Runs after the new bytes are flushed and before the rename; returning false cancels the replace. */
	readonly beforeRename?: () => Promise<boolean>;
	readonly ops?: FileOps;
}

/**
 * Replaces `path` with `bytes` so a crash leaves either the old file or the new one: temp, fsync, rename, folder
 * fsync. Returns false, with nothing replaced, when `beforeRename` cancels. On any failure the old file is left as
 * it was and the temporary file is removed.
 */
export async function replaceFile(
	path: string,
	bytes: Uint8Array,
	{ mode, temp: chosen, beforeRename, ops = nodeFileOps }: ReplaceOptions = {},
): Promise<boolean> {
	const temp = await writeTemp(chosen ?? tempPath(path), bytes, ops, mode);
	try {
		if (beforeRename !== undefined && !(await beforeRename())) {
			await ops.unlink(temp).catch(() => undefined);
			return false;
		}
		await ops.rename(temp, path);
	} catch (error) {
		await ops.unlink(temp).catch(() => undefined);
		throw error;
	}
	await syncFolder(dirname(path), ops);
	return true;
}

/**
 * Creates `path` with `bytes` only if nothing is there, all or nothing, so the name is only ever absent or holds the
 * complete bytes. Returns false when `path` already exists.
 *
 * Two temporary files (`temps`, new ones when omitted) get the same bytes, each fsynced. The first is hard-linked to the name, which fails if a file
 * appeared in the meantime, so nothing is overwritten. The second then replaces it by a rename, unless the name no
 * longer holds the linked file: on macOS a file that was ever hard-linked gives no watch event when it is deleted
 * (SHIP-11.6), so the file left in place must be one that never was. When that rename fails, or someone changed the
 * name first, the linked file stays (complete) and the copy is removed.
 */
export async function createFile(
	path: string,
	bytes: Uint8Array,
	ops: FileOps = nodeFileOps,
	temps: readonly [claim: string, copy: string] = [tempPath(path), tempPath(path)],
): Promise<boolean> {
	const claim = await writeTemp(temps[0], bytes, ops, undefined);
	let copy: string;
	try {
		copy = await writeTemp(temps[1], bytes, ops, undefined);
	} catch (error) {
		await ops.unlink(claim).catch(() => undefined);
		throw error;
	}
	// The cleanup after the link is best effort and runs under the project lock: each call is tried once, never
	// waiting out the held-file retry (the file is complete either way).
	const once = onceOf(ops);
	try {
		const linked = await sameFile(claim);
		try {
			await ops.link(claim, path);
		} catch (error) {
			if (errorCode(error) === "EEXIST") return false;
			throw error;
		}
		await once.unlink(claim).catch(() => undefined);
		if (linked !== null && (await sameFile(path)) === linked) {
			await once.rename(copy, path).catch(() => undefined);
		}
	} finally {
		await once.unlink(claim).catch(() => undefined);
		await once.unlink(copy).catch(() => undefined);
	}
	await syncFolder(dirname(path), ops);
	return true;
}

/** A file's device, inode, size and modification time, or null when there is none: whether a name still holds it. */
async function sameFile(path: string): Promise<string | null> {
	try {
		const info = await lstat(path, { bigint: true });
		return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`;
	} catch {
		return null;
	}
}

/**
 * The first half of `createFile`, for a file that must land with another write or not at all (an override's review
 * with its issue edit, ADR 0026): both temporary files are written and the first is linked to `path`, never over an
 * existing file (false, with nothing left behind). The copy stays, so `finishPlacedFile` completes the create once the
 * other write has landed, and `unplaceFile` takes it back if that write didn't; a crash in between leaves a temporary
 * file with the same bytes, which proves the name holds this write's file.
 */
export async function placeFile(
	path: string,
	bytes: Uint8Array,
	ops: FileOps,
	temps: readonly [claim: string, copy: string],
): Promise<boolean> {
	const claim = await writeTemp(temps[0], bytes, ops, undefined);
	try {
		await writeTemp(temps[1], bytes, ops, undefined);
	} catch (error) {
		await ops.unlink(claim).catch(() => undefined);
		throw error;
	}
	try {
		await ops.link(claim, path);
	} catch (error) {
		await ops.unlink(claim).catch(() => undefined);
		await ops.unlink(temps[1]).catch(() => undefined);
		if (errorCode(error) === "EEXIST") return false;
		throw error;
	}
	await syncFolder(dirname(path), ops);
	return true;
}

/** The second half of `createFile` after `placeFile`: the copy takes the name, and the claim goes. */
export async function finishPlacedFile(
	path: string,
	ops: FileOps,
	temps: readonly [claim: string, copy: string],
): Promise<void> {
	const linked = await sameFile(temps[0]);
	await ops.unlink(temps[0]).catch(() => undefined);
	if (linked !== null && (await sameFile(path)) === linked) {
		await ops.rename(temps[1], path).catch(() => undefined);
	}
	await ops.unlink(temps[1]).catch(() => undefined);
	await syncFolder(dirname(path), ops);
}

/** Takes back a file `placeFile` linked, when the write it went with didn't land: the name and both temporary files. */
export async function unplaceFile(
	path: string,
	ops: FileOps,
	temps: readonly [claim: string, copy: string],
): Promise<void> {
	const linked = await sameFile(temps[0]);
	if (linked !== null && (await sameFile(path)) === linked)
		await ops.unlink(path).catch(() => undefined);
	await ops.unlink(temps[0]).catch(() => undefined);
	await ops.unlink(temps[1]).catch(() => undefined);
	await syncFolder(dirname(path), ops);
}
