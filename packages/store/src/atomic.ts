import { randomBytes } from "node:crypto";
import { link, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errorCode } from "./io-failure.ts";

/** A temporary file beside `path`, so a rename or link stays on one filesystem. */
function tempPath(path: string): string {
	return join(
		dirname(path),
		`.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
	);
}

async function writeTemp(path: string, bytes: Uint8Array): Promise<string> {
	const temp = tempPath(path);
	const handle = await open(temp, "wx", 0o644);
	try {
		await handle.writeFile(bytes);
		await handle.sync();
	} finally {
		await handle.close();
	}
	return temp;
}

/** Flushes a folder's entries, so a rename or link survives a crash. Some platforms can't; that is not an error. */
async function syncFolder(folder: string): Promise<void> {
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(folder, "r");
		await handle.sync();
	} catch {
		// Windows can't open a folder for syncing.
	} finally {
		await handle?.close();
	}
}

/** Replaces `path` with `bytes` so a crash leaves either the old file or the new one: temp, fsync, rename. */
export async function replaceFile(path: string, bytes: Uint8Array): Promise<void> {
	const temp = await writeTemp(path, bytes);
	try {
		await rename(temp, path);
	} catch (error) {
		await unlink(temp).catch(() => undefined);
		throw error;
	}
	await syncFolder(dirname(path));
}

/**
 * Creates `path` with `bytes` only if nothing is there, all or nothing: temp, fsync, then a hard link, which fails
 * if a file appeared in the meantime. Returns false when `path` already exists.
 */
export async function createFile(path: string, bytes: Uint8Array): Promise<boolean> {
	const temp = await writeTemp(path, bytes);
	try {
		await link(temp, path);
	} catch (error) {
		if (errorCode(error) === "EEXIST") return false;
		throw error;
	} finally {
		await unlink(temp).catch(() => undefined);
	}
	await syncFolder(dirname(path));
	return true;
}
