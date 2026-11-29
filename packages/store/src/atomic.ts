import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { type FileOps, nodeFileOps, type WriteHandle } from "./file-ops.ts";
import { errorCode } from "./io-failure.ts";

/** A temporary file beside `path`, so a rename or link stays on one filesystem. Names starting with `.` are never read as issues. */
function tempPath(path: string): string {
	return join(
		dirname(path),
		`.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
	);
}

/** Writes `bytes` to a new temporary file beside `path` and flushes it. On any failure the temporary file is removed. */
async function writeTemp(
	path: string,
	bytes: Uint8Array,
	ops: FileOps,
	mode: number | undefined,
): Promise<string> {
	const temp = tempPath(path);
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
async function syncFolder(folder: string, ops: FileOps): Promise<void> {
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
	{ mode, beforeRename, ops = nodeFileOps }: ReplaceOptions = {},
): Promise<boolean> {
	const temp = await writeTemp(path, bytes, ops, mode);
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
 * Creates `path` with `bytes` only if nothing is there, all or nothing: temp, fsync, then a hard link, which fails
 * if a file appeared in the meantime. Returns false when `path` already exists.
 */
export async function createFile(
	path: string,
	bytes: Uint8Array,
	ops: FileOps = nodeFileOps,
): Promise<boolean> {
	const temp = await writeTemp(path, bytes, ops, undefined);
	try {
		await ops.link(temp, path);
	} catch (error) {
		if (errorCode(error) === "EEXIST") return false;
		throw error;
	} finally {
		await ops.unlink(temp).catch(() => undefined);
	}
	await syncFolder(dirname(path), ops);
	return true;
}
