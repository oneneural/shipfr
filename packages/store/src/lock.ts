import { randomBytes } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { PortFailure } from "@shipfr/core";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";

export interface LockHolder {
	readonly pid: number;
	readonly host: string;
	readonly created_at: string;
	readonly token: string;
}

export interface LockOptions {
	/** How long to wait for a live holder before giving up with `store.locked`. */
	readonly timeoutMs?: number;
	readonly retryMs?: number;
}

/**
 * Runs `work` holding an exclusive lock file at `path`: created with O_EXCL and holding the owner's pid, host and a
 * token. A lock left by a process on this host that no longer runs is broken; a live one is waited for, then
 * reported as `store.locked`. Only the owner's token releases the lock.
 */
export async function withLock<T>(
	path: string,
	work: () => Promise<T>,
	{ timeoutMs = 2000, retryMs = 25 }: LockOptions = {},
): Promise<T> {
	const holder: LockHolder = {
		pid: process.pid,
		host: hostname(),
		created_at: new Date().toISOString(),
		token: randomBytes(8).toString("hex"),
	};
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (await tryCreate(path, holder)) break;
		const current = await readHolder(path);
		const stale = current !== null && isStale(current);
		// A stale lock that can't be removed (Windows refuses while another program has it open) waits as a live one.
		if (stale && (await removeIfToken(path, current.token))) continue;
		if (Date.now() >= deadline) {
			const who =
				current === null
					? ""
					: ` (pid ${current.pid} on ${current.host}, since ${current.created_at}${stale ? ", no longer running" : ""})`;
			throw new PortFailure({
				code: "store.locked",
				message: `${stale ? "A ShipFR process that no longer runs left" : "Another ShipFR process holds"} ${path}${who}.`,
				hint: "Try again in a moment. If no ShipFR process is running, delete the lock file.",
				details: { path, ...(current === null ? {} : { pid: current.pid, host: current.host }) },
			});
		}
		await sleep(retryMs);
	}
	try {
		return await work();
	} finally {
		await removeIfToken(path, holder.token);
	}
}

async function tryCreate(path: string, holder: LockHolder): Promise<boolean> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(path, "wx", 0o644);
	} catch (error) {
		if (errorCode(error) === "EEXIST") return false;
		throw ioFailure("create the lock", path, error);
	}
	try {
		await handle.writeFile(`${JSON.stringify(holder)}\n`);
	} finally {
		await handle.close();
	}
	return true;
}

/** The lock's holder, or null when the file is gone or not yet fully written (treated as live). */
async function readHolder(path: string): Promise<LockHolder | null> {
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		return isHolder(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function isHolder(value: unknown): value is LockHolder {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.pid === "number" &&
		typeof v.host === "string" &&
		typeof v.created_at === "string" &&
		typeof v.token === "string"
	);
}

/** A lock is stale only when its holder ran on this host and that process is gone. */
export function isStale(holder: LockHolder): boolean {
	return holder.host === hostname() && !isProcessAlive(holder.pid);
}

/**
 * True while a process with this pid exists on this host (signal 0 checks without sending anything). A process that
 * exists but belongs to another user counts as alive.
 */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return errorCode(error) !== "ESRCH";
	}
}

/** Removes the lock if it still holds `token`. False only when that removal failed; the lock is still there. */
async function removeIfToken(path: string, token: string): Promise<boolean> {
	const current = await readHolder(path);
	if (current?.token !== token) return true;
	return nodeFileOps.unlink(path).then(
		() => true,
		(error: unknown) => errorCode(error) === "ENOENT",
	);
}
