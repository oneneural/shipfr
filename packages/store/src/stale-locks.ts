import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

// Removing a lock whose process is gone (SHIP-494). A lock file is read, then unlinked by name, and nothing ties the
// two: between them another process may have removed the same dead lock and made its own, which the unlink would delete.
// So whoever removes a lock that isn't its own does both in a turn, one process at a time.
//
// The turn is a SQLite transaction on an empty file beside the lock. The system drops it when its process ends, however
// it ends, so a turn is never left behind, as a second lock file would be. Nothing is written: the file stays at 0 bytes
// and holds no state. Only a turn opens it, so a write that finds its lock free never does.

/** The empty file turns are taken on, in the folder of the locks it is for. Made by the first turn, and kept. */
export const STALE_LOCKS_FILE = "stale-locks.sqlite";

/** How long a lock that can't be read may exist before it counts as left by a crash or a full disk. */
const UNREADABLE_LOCK_MS = 5000;

/** The longest a create may take and still be sure that its lock wasn't taken for one left unwritten. */
const PROMPT_CREATE_MS = 1000;

/** `had` with what the work gave; `busy` when another has the turn; `refused` when the system gives none here. */
export type Turn<T> =
	| { readonly kind: "had"; readonly value: T }
	| { readonly kind: "busy" }
	| { readonly kind: "refused" };

/** SQLite's result code for a lock another connection holds, of this process or another. */
const SQLITE_BUSY = 5;

/** Runs `work` in the turn of `folder`'s locks, if it is free now. It never waits. */
export async function inTurn<T>(folder: string, work: () => Promise<T>): Promise<Turn<T>> {
	const sqlite = process.getBuiltinModule("node:sqlite");
	let db: DatabaseSync | undefined;
	try {
		db = new sqlite.DatabaseSync(join(folder, STALE_LOCKS_FILE), { timeout: 0 });
		// In memory, so a kill leaves no journal file either.
		db.exec("PRAGMA journal_mode = MEMORY; BEGIN IMMEDIATE");
	} catch (error) {
		db?.close();
		const code = (error as { errcode?: unknown }).errcode;
		return { kind: code === SQLITE_BUSY ? "busy" : "refused" };
	}
	try {
		return { kind: "had", value: await work() };
	} finally {
		// Closing ends the transaction, with nothing written.
		db.close();
	}
}

/**
 * Whether the lock at `path`, which can't be read as one, is old enough to be left by a crash or a full disk: its
 * process made it and never finished writing it. A time ahead of the clock by as much counts too, since the clock was
 * set back.
 */
export async function isAbandoned(path: string, now: () => number = Date.now): Promise<boolean> {
	try {
		return Math.abs(now() - (await stat(path)).mtimeMs) > UNREADABLE_LOCK_MS;
	} catch {
		return false;
	}
}

/**
 * Whether a lock made and written between `began` and `ended` can't have been taken for an abandoned one meanwhile. Both
 * are wall clock times, as the file's is: that clock runs on while the computer sleeps, which a monotonic one doesn't
 * everywhere.
 */
export function isPrompt(began: number, ended: number): boolean {
	return ended >= began && ended - began <= PROMPT_CREATE_MS;
}

/**
 * For a create that wasn't prompt (its process was stopped, or the computer slept): whether the lock at `path` is still
 * its own, by `isOwn`, read in a turn so that nobody is removing it meanwhile. Null when no turn came until `until`.
 */
export async function isStillOwn(
	folder: string,
	isOwn: () => Promise<boolean>,
	{ until, now = Date.now }: { readonly until: number; readonly now?: () => number },
): Promise<boolean | null> {
	for (;;) {
		const turn = await inTurn(folder, isOwn);
		if (turn.kind === "had") return turn.value;
		if (now() >= until) return null;
		await sleep(10);
	}
}
