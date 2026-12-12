import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hostname, platform } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { PortFailure } from "@shipfr/core";
import { type FileOps, heldOnWindows, plainFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";

export interface LockHolder {
	readonly pid: number;
	readonly host: string;
	readonly created_at: string;
	readonly token: string;
}

export interface LockOptions {
	/**
	 * How long to wait for one live holder before giving up with `store.locked`. The wait starts again each time the
	 * lock changes hands, up to `LONGEST_WAITS` times this in all.
	 */
	readonly timeoutMs?: number;
	readonly retryMs?: number;
	/** Removes the lock file; tests pass a failing one. Tried once a pass, never retried (see `removeIfToken`). */
	readonly unlink?: (path: string) => Promise<void>;
	/** Creates the lock file; tests pass a failing one. */
	readonly open?: FileOps["open"];
	/** Whose rules: on win32 a create refused as held waits as for a live holder. Default: this system's. */
	readonly platform?: NodeJS.Platform;
	/** The time now in milliseconds, for the deadline; tests pass a fake clock. */
	readonly now?: () => number;
}

/**
 * How many timeouts a waiter waits in all while the lock keeps changing hands. The lock polls and isn't first come,
 * first served, so a writer that takes it again as soon as it lets go can keep another out for several of its writes:
 * the wait is for one holder, but never endless.
 */
const LONGEST_WAITS = 10;

/**
 * Runs `work` holding an exclusive lock file at `path`: created with O_EXCL and holding the owner's pid, host and a
 * token. A lock left by a process on this host that no longer runs is broken; a live one is waited for, then
 * reported as `store.locked`; a new holder, one that took the lock as the last let go, is waited for afresh, within
 * `LONGEST_WAITS` timeouts in all. Only the owner's token releases the lock.
 */
export async function withLock<T>(
	path: string,
	work: () => Promise<T>,
	{
		timeoutMs = 2000,
		retryMs = 25,
		unlink = plainFileOps.unlink,
		open: create = plainFileOps.open,
		platform: os = platform(),
		now = Date.now,
	}: LockOptions = {},
): Promise<T> {
	const holder: LockHolder = {
		pid: process.pid,
		host: hostname(),
		created_at: new Date().toISOString(),
		token: randomBytes(8).toString("hex"),
	};
	const start = now();
	const longest = start + timeoutMs * LONGEST_WAITS;
	let deadline = start + timeoutMs;
	let seen: string | null = null;
	for (;;) {
		if (await tryCreate(path, holder, create, os)) break;
		const current = await readHolder(path);
		const stale = current !== null && isStale(current);
		// A stale lock that can't be removed (Windows refuses while another program has it open) waits as a live one;
		// the next pass reads its holder again before trying once more.
		if (stale && (await removeIfToken(path, current.token, unlink))) continue;
		if (current !== null && current.token !== seen) {
			// Another token: the holder waited for let go, and this one took the lock first. The wait is for it now.
			if (seen !== null) deadline = Math.min(now() + timeoutMs, longest);
			seen = current.token;
		}
		if (now() >= deadline) {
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
		await removeIfToken(path, holder.token, unlink);
	}
}

/**
 * Creates the lock holding `holder`; false when another process has it. On Windows that includes a lock being deleted
 * (`heldOnWindows`): two writers taking turns meet it whenever one opens the name as the other releases it.
 */
async function tryCreate(
	path: string,
	holder: LockHolder,
	create: FileOps["open"],
	os: NodeJS.Platform,
): Promise<boolean> {
	let handle: Awaited<ReturnType<FileOps["open"]>>;
	try {
		handle = await create(path, "wx", 0o644);
	} catch (error) {
		if (errorCode(error) === "EEXIST" || heldOnWindows(error, os)) return false;
		throw ioFailure("create the lock", path, error);
	}
	try {
		await handle.writeFile(new TextEncoder().encode(`${JSON.stringify(holder)}\n`));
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

/**
 * Removes the lock if it still holds `token`. False only when that removal failed; the lock is still there.
 *
 * One unlink, never the held-file retry, on every system: a retry would unlink without reading the token again, so
 * once the file was let go it could remove the lock another writer had just made in its place. `withLock`'s loop
 * reads the holder again before each try.
 */
async function removeIfToken(
	path: string,
	token: string,
	unlink: (path: string) => Promise<void>,
): Promise<boolean> {
	const current = await readHolder(path);
	if (current?.token !== token) return true;
	return unlink(path).then(
		() => true,
		(error: unknown) => errorCode(error) === "ENOENT",
	);
}
