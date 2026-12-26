import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hostname, platform } from "node:os";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PortFailure } from "@shipfr/core";
import {
	FIRST_WAIT_MS,
	type FileOps,
	HELD_FILE_BOUND_MS,
	heldOnWindows,
	LONGEST_WAIT_MS,
	plainFileOps,
} from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { type LockMachine, type Machine, parseLockMachine, thisMachine } from "./machine.ts";
import { inTurn, isAbandoned, isPrompt, isStillOwn } from "./stale-locks.ts";

export interface LockHolder {
	readonly pid: number;
	readonly host: string;
	readonly created_at: string;
	readonly token: string;
	/** Where it was written (SHIP-399); absent when its writer couldn't tell, or was an older ShipFR. */
	readonly machine?: LockMachine;
}

export interface LockOptions {
	/**
	 * How long to wait for one live holder before giving up with `store.locked`. The wait starts again each time the
	 * lock changes hands, up to `LONGEST_WAITS` times this in all.
	 */
	readonly timeoutMs?: number;
	readonly retryMs?: number;
	/**
	 * How long a writer whose release is refused keeps trying to remove its own lock (`releaseOwn`); `HELD_FILE_BOUND_MS`
	 * when omitted.
	 */
	readonly releaseMs?: number;
	/** Removes the lock file; tests pass a failing one. A stale lock's is tried once a pass (see `removeStale`). */
	readonly unlink?: (path: string) => Promise<void>;
	/** Reads the lock file; tests pass a failing one. */
	readonly read?: (path: string) => Promise<string>;
	/** Creates the lock file; tests pass a failing one. */
	readonly open?: FileOps["open"];
	/** Whose rules: on win32 a create refused as held waits as for a live holder. Default: this system's. */
	readonly platform?: NodeJS.Platform;
	/**
	 * The time now in milliseconds, for the deadline, the release's bound and the age of a lock that can't be read; tests
	 * pass a fake clock.
	 */
	readonly now?: () => number;
	/** This computer, named in the lock and used to judge another's; tests pass their own. */
	readonly machine?: Machine;
}

/**
 * How many timeouts a waiter waits in all while the lock keeps changing hands. The lock polls and isn't first come,
 * first served, so a writer that takes it again as soon as it lets go can keep another out for several of its writes:
 * the wait is for one holder, but never endless.
 */
const LONGEST_WAITS = 10;

/**
 * The locks this process let go of but couldn't remove, by path: the token of each (SHIP-407). This process still runs,
 * so no other may break them; its own next write there does. A token is here only after its release stopped trying, so
 * never while its write runs.
 */
const leftBehind = new Map<string, string>();

/**
 * Takes the lock left behind at `path` out of the record, if `token` is its token: true for one caller only. It is
 * synchronous, so of two writes of this process that read the same token one removes the lock. Were both to try, the
 * second's unlink could delete the lock the first had made in its place.
 */
function takeLeftBehind(path: string, token: string): boolean {
	if (leftBehind.get(path) !== token) return false;
	leftBehind.delete(path);
	return true;
}

/**
 * Runs `work` holding an exclusive lock file at `path`: created with O_EXCL and holding the owner's pid, host, computer
 * and a token. A lock left by a process that no longer runs (`judgeLock`), or left unwritten (`isAbandoned`), is broken
 * by one process at a time (`removeStale`), so two never hold the lock together; any other is waited for, then reported
 * as `store.locked`; a new holder, one that took the lock as the last let go, is waited for afresh, within
 * `LONGEST_WAITS` timeouts in all. Only the owner's token releases the lock. A release that is refused is tried again for
 * `releaseMs`, then left to this process's next write; it never changes what `work` gives or throws.
 */
export async function withLock<T>(
	path: string,
	work: () => Promise<T>,
	{
		timeoutMs = 2000,
		retryMs = 25,
		releaseMs = HELD_FILE_BOUND_MS,
		unlink = plainFileOps.unlink,
		read = readText,
		open: create = plainFileOps.open,
		platform: os = platform(),
		now = Date.now,
		machine = thisMachine,
	}: LockOptions = {},
): Promise<T> {
	// Only what is known already: an uncontended write never starts a process.
	const known = machine.known();
	const holder: LockHolder = {
		pid: process.pid,
		host: hostname(),
		created_at: new Date().toISOString(),
		token: randomBytes(8).toString("hex"),
		...(known === null ? {} : { machine: known }),
	};
	const start = now();
	const longest = start + timeoutMs * LONGEST_WAITS;
	let deadline = start + timeoutMs;
	let seen: string | null = null;
	for (;;) {
		const began = now();
		if (await tryCreate(path, holder, { create, unlink, os, now })) {
			if (isPrompt(began, now())) break;
			// So slow that another may have taken it for one left unwritten, and removed it.
			const until = now() + timeoutMs;
			const own = await isStillOwn(dirname(path), () => holds(path, holder.token, read), {
				until,
				now,
			});
			if (own === true) break;
			// Not known: given up, and removed by the next pass or write as any lock left behind.
			if (own === null) leftBehind.set(path, holder.token);
			deadline = Math.min(until, longest);
			continue;
		}
		const found = await look(path, read);
		const current = found.kind === "held" ? found.holder : null;
		if (current !== null && takeLeftBehind(path, current.token)) {
			if (await removeOwn(path, current.token, read, unlink)) continue;
			// Still refused: waited for as a live one, and known again for the next pass or write.
			if (!leftBehind.has(path)) leftBehind.set(path, current.token);
		}
		if (current !== null && current.token !== seen) {
			// Another token: the holder waited for let go, and this one took the lock first. The wait is for it now.
			if (seen !== null) deadline = Math.min(now() + timeoutMs, longest);
			seen = current.token;
		}
		const late = now() >= deadline;
		let judged: JudgedLock | null = null;
		if (current !== null) {
			const me = machine.known();
			// macOS' tools are asked only where their answer can change what happens: not while a live holder has its
			// wait, which a slow answer would use up.
			const all = late || !isProcessAlive(current.pid) ? await machine.load() : me;
			judged = await judgeLock(current, dirname(path), all, machine);
		}
		const stale =
			judged?.dead === true || (found.kind === "unwritten" && (await isAbandoned(path, now)));
		// A stale lock that can't be removed (Windows refuses while another program has it open), or that another process
		// is removing, waits as a live one; the next pass reads its holder again before trying once more.
		if (stale && (await removeStale(path, current?.token ?? null, { read, unlink, now }))) continue;
		if (late) throw locked(path, current, judged, stale);
		await sleep(retryMs);
	}
	try {
		return await work();
	} finally {
		await releaseOwn(path, holder.token, { releaseMs, read, unlink, now });
	}
}

/**
 * Removes this process's own lock once its write is done. Refused, by any error on any system (on Windows most often
 * another program has the file open), it is tried again with growing waits until `releaseMs` has passed: a lock left
 * with a process that still runs keeps every other writer out. After that the lock is known as left behind. Never
 * throws, and waits only after a refusal.
 */
async function releaseOwn(
	path: string,
	token: string,
	{
		releaseMs,
		read,
		unlink,
		now,
	}: Required<Pick<LockOptions, "releaseMs" | "read" | "unlink" | "now">>,
): Promise<void> {
	const start = now();
	let delay = FIRST_WAIT_MS;
	while (!(await removeOwn(path, token, read, unlink))) {
		const waited = now() - start;
		if (waited >= releaseMs) {
			leftBehind.set(path, token);
			return;
		}
		await sleep(Math.min(delay, releaseMs - waited));
		delay = Math.min(delay * 2, LONGEST_WAIT_MS);
	}
}

/**
 * One try at removing a lock this process wrote, `token` read again first. True when it is gone or no longer this one.
 * False when the read or the unlink was refused, since a lock that couldn't be read may still be there.
 */
async function removeOwn(
	path: string,
	token: string,
	read: (path: string) => Promise<string>,
	unlink: (path: string) => Promise<void>,
): Promise<boolean> {
	try {
		if (parseHolder(await read(path))?.token !== token) return true;
		await unlink(path);
		return true;
	} catch (error) {
		return errorCode(error) === "ENOENT";
	}
}

/** The `store.locked` failure for the lock at `path`, as its holder was last judged. */
function locked(
	path: string,
	holder: LockHolder | null,
	judged: JudgedLock | null,
	stale: boolean,
): PortFailure {
	const details = { path, ...(holder === null ? {} : { pid: holder.pid, host: holder.host }) };
	if (holder !== null && judged !== null && judged.from !== "here") {
		const { written, unless } = elsewhere(holder, judged.from, "process");
		return new PortFailure({
			code: "store.locked",
			message: `${path} was written at ${holder.created_at} ${written}.`,
			hint: `${unless}, delete the lock file, then try again.`,
			details,
		});
	}
	const who =
		holder === null
			? ""
			: ` (pid ${holder.pid} on ${holder.host}, since ${holder.created_at}${stale ? ", no longer running" : ""})`;
	return new PortFailure({
		code: "store.locked",
		message: `${stale ? "A ShipFR process that no longer runs left" : "Another ShipFR process holds"} ${path}${who}.`,
		hint: "Try again in a moment. If no ShipFR process is running, delete the lock file.",
		details,
	});
}

/**
 * Creates the lock holding `holder`; false when another process has it. On Windows that includes a lock being deleted
 * (`heldOnWindows`): two writers taking turns meet it whenever one opens the name as the other releases it.
 */
async function tryCreate(
	path: string,
	holder: LockHolder,
	{
		create,
		unlink,
		os,
		now,
	}: {
		readonly create: FileOps["open"];
		readonly unlink: (path: string) => Promise<void>;
		readonly os: NodeJS.Platform;
		readonly now: () => number;
	},
): Promise<boolean> {
	const began = now();
	let handle: Awaited<ReturnType<FileOps["open"]>>;
	try {
		handle = await create(path, "wx", 0o644);
	} catch (error) {
		if (errorCode(error) === "EEXIST" || heldOnWindows(error, os)) return false;
		throw ioFailure("create the lock", path, error);
	}
	try {
		try {
			await handle.writeFile(new TextEncoder().encode(`${JSON.stringify(holder)}\n`));
		} finally {
			await handle.close();
		}
	} catch (error) {
		// A full disk: the lock goes, or it would keep every writer out. One that took longer may be another's by now, and
		// one that can't be removed is broken once it is old (`isAbandoned`).
		if (isPrompt(began, now())) await unlink(path).catch(() => undefined);
		throw ioFailure("write the lock", path, error);
	}
	return true;
}

/**
 * What is at a lock's path: nothing; a lock with its holder; one left or still being written, empty or cut short;
 * or something that can't be told, a refused read or a whole JSON value that names no holder, which is never broken.
 */
type FoundLock =
	| { readonly kind: "gone" }
	| { readonly kind: "held"; readonly holder: LockHolder }
	| { readonly kind: "unwritten" }
	| { readonly kind: "unknown" };

async function look(path: string, read: (path: string) => Promise<string>): Promise<FoundLock> {
	let text: string;
	try {
		text = await read(path);
	} catch (error) {
		return { kind: errorCode(error) === "ENOENT" ? "gone" : "unknown" };
	}
	const holder = parseHolder(text);
	if (holder !== null) return { kind: "held", holder };
	try {
		JSON.parse(text);
		return { kind: "unknown" };
	} catch {
		return { kind: "unwritten" };
	}
}

/** Whether the lock at `path` has `token`. */
async function holds(
	path: string,
	token: string,
	read: (path: string) => Promise<string>,
): Promise<boolean> {
	const found = await look(path, read);
	return found.kind === "held" && found.holder.token === token;
}

function readText(path: string): Promise<string> {
	return readFile(path, "utf8");
}

/** The holder a lock's text names, or null when it isn't one (still being written). */
function parseHolder(text: string): LockHolder | null {
	try {
		const parsed: unknown = JSON.parse(text);
		if (!isHolder(parsed)) return null;
		const { pid, host, created_at, token } = parsed;
		const machine = parseLockMachine((parsed as { machine?: unknown }).machine);
		return { pid, host, created_at, token, ...(machine === null ? {} : { machine }) };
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

/**
 * Where a lock was written, as seen from here: `here`, where its pid can be looked up; on another `computer`; in another
 * `container` or sandbox, with a process table of its own; or under another host `name`, which may be this computer's
 * earlier one or another computer's.
 */
export type LockFrom = "here" | "computer" | "container" | "name";

export interface JudgedLock {
	/** Its process is certainly gone, so the lock may be broken. */
	readonly dead: boolean;
	readonly from: LockFrom;
	/**
	 * Its service would answer at 127.0.0.1 here if it ran: the lock was written on this computer, in this process's
	 * network. Only then does a refused connection there show that it is gone, its pid another process's now or in a
	 * process table that can't be looked up.
	 */
	readonly answersHere: boolean;
}

/**
 * Whether the process that wrote a lock in `folder` is gone, and where it ran (SHIP-399). `me` is this computer as
 * `machine` knows it. A lock is dead only when that is certain; whatever can't be told is live:
 *
 * - Another computer's (its id differs) never is, even under this host name.
 * - One from another boot of this computer is, whatever its pid and process table: that boot has ended, since a boot id
 *   mounted over the kernel's is never taken for one (`createMachine`). The folder must be on this computer's own disk:
 *   cloned machines share an id too, and could meet on a network's; and a sandbox with a kernel of its own (gVisor,
 *   Kata) has a boot id of its own, and reaches a folder it shares over 9p, FUSE or virtiofs, never an own disk.
 * - One from another process table of the same boot, or where a boot isn't known, can't be looked up here. The tables of
 *   two boots can't be compared: WSL2 and a container get another one at each start.
 * - Any other is when its pid is gone and it was written here: under this host name, or in this very boot and process
 *   table under another name, on this computer's own disk.
 */
export async function judgeLock(
	{ pid, host, machine: its }: Pick<LockHolder, "pid" | "host" | "machine">,
	folder: string,
	me: LockMachine | null,
	{ os, ownDisk }: Pick<Machine, "os" | "ownDisk">,
): Promise<JudgedLock> {
	const differs = (part: keyof LockMachine): boolean =>
		(its?.[part] ?? null) !== null && (me?.[part] ?? null) !== null && its?.[part] !== me?.[part];
	const same = (part: keyof LockMachine): boolean =>
		(its?.[part] ?? null) !== null && its?.[part] === me?.[part];

	if (differs("id")) return { dead: false, from: "computer", answersHere: false };
	const restarted = differs("boot");
	if (same("id") && restarted && (await ownDisk(folder)))
		return { dead: true, from: "here", answersHere: false };
	const named = host === hostname();
	if (!restarted && differs("pids")) {
		// A listener in this very network would accept, whatever its process table.
		const near = same("boot") && same("net") && (named || (same("id") && (await ownDisk(folder))));
		return { dead: false, from: "container", answersHere: near };
	}
	// macOS has one process table.
	const table = same("id") && same("boot") && (os === "darwin" || same("pids"));
	if (!named && !(table && (await ownDisk(folder))))
		return { dead: false, from: "name", answersHere: false };
	return { dead: !isProcessAlive(pid), from: "here", answersHere: restarted || !differs("net") };
}

/**
 * How a message says who wrote a lock that can't be judged from here, and the start of its hint: when its files may be
 * deleted. `what` runs there: a "process", or the "service".
 */
export function elsewhere(
	{ pid, host }: Pick<LockHolder, "pid" | "host">,
	from: Exclude<LockFrom, "here">,
	what: "process" | "service",
): { readonly written: string; readonly unless: string } {
	const its = JSON.stringify(host);
	const by = `by process ${pid} on ${its}`;
	const told = "so ShipFR can't tell whether that process still runs";
	switch (from) {
		case "computer":
			return {
				written: `${by}, another computer by its machine id, ${told}`,
				unless: `If no ShipFR ${what} runs on that computer`,
			};
		case "container":
			return {
				written: `${by}, in another container or sandbox or outside this one, ${told}`,
				unless: `If no ShipFR ${what} runs there any more`,
			};
		case "name":
			return {
				written: `${by}, and this computer is ${JSON.stringify(hostname())}, ${told}`,
				unless: `If ${its} is this computer's earlier name and no ShipFR ${what} is running, or none runs on that computer`,
			};
	}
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
 * Removes a stale lock, another process's: the one with `token`, or with null one left unwritten. False when it is still
 * there, because the removal was refused or another process has the turn.
 *
 * In a turn (`inTurn`), the lock is read again and then unlinked. Whoever else would remove it needs the turn too, and
 * its own process is gone, so what was read is what is unlinked, and never the lock another writer made in its place.
 *
 * One unlink, never the held-file retry, on every system: a turn stays short, and `withLock`'s loop reads the holder
 * again before each try. The owner's release (`releaseOwn`) needs no turn, since no writer breaks a live process's lock.
 */
async function removeStale(
	path: string,
	token: string | null,
	{ read, unlink, now }: Required<Pick<LockOptions, "read" | "unlink" | "now">>,
): Promise<boolean> {
	const turn = await inTurn(dirname(path), async () => {
		const found = await look(path, read);
		if (found.kind === "unknown") return false;
		const same =
			token === null
				? found.kind === "unwritten" && (await isAbandoned(path, now))
				: found.kind === "held" && found.holder.token === token;
		if (!same) return true;
		return unlink(path).then(
			() => true,
			(error: unknown) => errorCode(error) === "ENOENT",
		);
	});
	return turn.kind === "had" && turn.value;
}
