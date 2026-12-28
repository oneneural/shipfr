import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * A new empty folder in the system's temporary folder, as its real path: what ShipFR records for a folder in it. The
 * native real path, because on Windows the temporary folder can hold an 8.3 short name (`C:\Users\RUNNER~1\...`),
 * which only it expands, as ShipFR's own real path does (SHIP-364.12). The caller removes it with `removeFolder`.
 */
export function tempRoot(prefix: string): string {
	return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

/** What Windows says of a folder that a process still has open. */
const HELD: ReadonlySet<unknown> = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/** How long `removeFolder` waits for Windows to let go of a folder. */
const HELD_MS = 5_000;

/**
 * Removes a temporary folder a test made, when the test is done with it: the one way every clean-up does it. Windows
 * holds a folder for a moment after a program in it ended, or while a virus scanner reads it (SHIP-745), so there it is
 * tried again for up to `ms`; a folder still held then fails with Windows' own error. The wait leaves the thread free,
 * unlike `rmSync`'s own retries, so that work of this process which has a file open there can finish. Elsewhere nothing
 * holds a folder, and the first failure stands. `platform` and `remove` fake it.
 */
export async function removeFolder(
	folder: string,
	{
		ms = HELD_MS,
		platform = process.platform,
		remove = (path) => rmSync(path, { recursive: true, force: true }),
	}: {
		readonly ms?: number;
		readonly platform?: NodeJS.Platform;
		readonly remove?: (folder: string) => void;
	} = {},
): Promise<void> {
	const deadline = Date.now() + ms;
	for (;;) {
		try {
			remove(folder);
			return;
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			if (platform !== "win32" || !HELD.has(code) || Date.now() >= deadline) throw error;
		}
		await sleep(50);
	}
}

/** Removes each folder in `made` and empties the list: a test file's `afterEach`. */
export async function removeFolders(made: string[]): Promise<void> {
	for (const folder of made.splice(0)) await removeFolder(folder);
}
