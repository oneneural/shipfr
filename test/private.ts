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

/**
 * The mode a file or folder given `mode` reads back: `mode` on macOS and Linux. Windows keeps only the read-only
 * attribute, so there it is 0666, or 0444 when `mode` takes the owner's write away. Who may read it is the access
 * list's to say (`expectPrivate`).
 */
export function keptMode(mode: number): number {
	if (process.platform !== "win32") return mode;
	return (mode & 0o200) === 0 ? 0o444 : 0o666;
}

/**
 * Asserts `path` has the mode `mode`, as far as this system keeps one (`keptMode`). For a file outside a data folder
 * ShipFR made, whose access list is its own folder's; inside one, `expectPrivate` says more.
 */
export function expectMode(path: string, mode: number): void {
	expect((statSync(path).mode & 0o777).toString(8), path).toBe(keptMode(mode).toString(8));
}

/**
 * A mode looser than 0600 that this system keeps, for a test that sees it left alone or set back: 0644, and on Windows
 * 0444, read-only, the one change of mode it keeps.
 */
export const LOOSER_MODE = process.platform === "win32" ? 0o444 : 0o644;

/** Why a test that loosens a file's mode and expects it set back can't run here; undefined where it can. */
export const NO_MODE_TO_LOOSEN =
	process.platform === "win32"
		? "Windows has no mode to loosen: a file there is private by its folder's access list, which ShipFR sets when it makes the data folder (data-folder-acl.test.ts)"
		: undefined;
