import { statSync } from "node:fs";
import { expect } from "vitest";

// What "private" means in a test, per system (ADR 0033, ADR 0036): a POSIX mode on macOS and Linux (0600 for a file,
// 0700 for a folder); on Windows, where a mode means nothing (`chmod` only sets read-only, and every file reads back
// 0666), an access list that lets in only the user, SYSTEM and Administrators, set on the data folder when ShipFR makes
// it and inherited by everything inside.

/** Reads a path's access list on Windows: the store's `nodeFolderGuard.read`. */
export type AclReader = (path: string) => Promise<{ readonly kind: string } | null>;

/** Asserts `path` is private: its mode is `mode` on macOS and Linux, its access list private on Windows. */
export async function expectPrivate(path: string, mode: number, read: AclReader): Promise<void> {
	if (process.platform === "win32") {
		expect(await read(path), path).toMatchObject({ kind: "private" });
		return;
	}
	expect((statSync(path).mode & 0o777).toString(8), path).toBe(mode.toString(8));
}

/** Why a test that loosens a file's mode and expects it set back can't run here; undefined where it can. */
export const NO_MODE_TO_LOOSEN =
	process.platform === "win32"
		? "Windows has no mode to loosen: a file there is private by its folder's access list, which ShipFR sets when it makes the data folder (data-folder-acl.test.ts)"
		: undefined;
