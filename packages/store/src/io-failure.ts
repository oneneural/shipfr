import { PortFailure } from "@shipfr/core";

/**
 * A rename, link or unlink still refused when the held-file bound ran out (ADR 0036, call 8): the last error's code
 * and message, and how long the call kept trying. Windows refuses them while another program has the file open.
 */
export class HeldFileError extends Error {
	readonly code: string;
	readonly waitedMs: number;

	constructor(cause: unknown, waitedMs: number) {
		const reason = cause instanceof Error ? cause.message : String(cause);
		super(`${reason} (still refused after ${waitedMs} ms)`, { cause });
		this.name = "HeldFileError";
		this.code = errorCode(cause) ?? "EPERM";
		this.waitedMs = waitedMs;
	}
}

/**
 * The hint of a write still refused after the held-file retry. Windows gives the same errors for a file another
 * program holds open as for a read-only file or a missing permission, so the hint names both.
 */
const HELD_FILE_HINT =
	"Another program may have the file open (an editor, a sync tool or a virus scanner), or the file is read-only or this user may not change it. Close it in that program, or check its permissions, then try again.";

/**
 * The hint of a hard link the file system refused: FAT32 and exFAT have none (Windows says EISDIR or ENOTSUP, Linux
 * EPERM), and a new file is claimed by a link.
 */
const LINK_HINT =
	"This file system may not support hard links (FAT32 and exFAT don't). Keep the folder on one that does, such as NTFS, APFS or ext4.";
const LINK_REFUSED: ReadonlySet<string> = new Set([
	"EISDIR",
	"ENOTSUP",
	"EOPNOTSUPP",
	"ENOSYS",
	"EPERM",
]);

/** The hint for an error, when one helps: a file another program holds, or a hard link the file system refused. */
function hintFor(error: unknown): string | undefined {
	if (error instanceof HeldFileError) return HELD_FILE_HINT;
	const syscall =
		typeof error === "object" && error !== null && "syscall" in error ? error.syscall : undefined;
	if (syscall === "link" && LINK_REFUSED.has(errorCode(error) ?? "")) return LINK_HINT;
	return undefined;
}

/** Wraps a filesystem error as `io.failure`, naming what ShipFR was doing. One ShipFR made itself is given as it is. */
export function ioFailure(doing: string, path: string, error: unknown): PortFailure {
	if (error instanceof PortFailure) return error;
	const reason = error instanceof Error ? error.message : String(error);
	const hint = hintFor(error);
	return new PortFailure({
		code: "io.failure",
		message: `Could not ${doing} ${path}: ${reason}`,
		...(hint === undefined ? {} : { hint }),
		details: { path, ...(errorCode(error) === undefined ? {} : { errno: errorCode(error) }) },
	});
}

export function errorCode(error: unknown): string | undefined {
	return typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof error.code === "string"
		? error.code
		: undefined;
}
