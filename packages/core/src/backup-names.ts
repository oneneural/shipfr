import {
	BACKUP_NAME_MAX_BYTES,
	BACKUP_NAME_MAX_DEPTH,
	BACKUP_SEGMENT_MAX_BYTES,
	type BackupNameProblem,
} from "@shipfr/contracts";

// The names a restore refuses (ADR 0032, SHIP-493), in one place: the zip reader and the backup's check ask it when a
// backup is read, and `backup create` when one is made, so no backup is made that its own restore refuses.

/** Why a name is refused: `problem` is the error's `details.problem`, `why` completes "which …". */
export interface NameProblem {
	readonly problem: BackupNameProblem;
	readonly why: string;
}

const encoder = new TextEncoder();
const bytesOf = (text: string): number => encoder.encode(text).length;

/** An entry's segments; a folder's name ends in `/`, which ends its last one. */
function segmentsOf(name: string): string[] {
	return (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
}

/** `name_too_long`: over the caps contracts gives. Apart, because the zip reader asks it before any other work. */
export function nameTooLong(name: string): NameProblem | null {
	const segments = segmentsOf(name);
	return bytesOf(name) > BACKUP_NAME_MAX_BYTES ||
		segments.length > BACKUP_NAME_MAX_DEPTH ||
		segments.some((segment) => bytesOf(segment) > BACKUP_SEGMENT_MAX_BYTES)
		? {
				problem: "name_too_long",
				why: `is longer than a name ShipFR restores (${BACKUP_NAME_MAX_BYTES} bytes, ${BACKUP_NAME_MAX_DEPTH} levels, ${BACKUP_SEGMENT_MAX_BYTES} bytes a level)`,
			}
		: null;
}

/** Why no zip entry may have this name, a folder's ending in `/`; null for one a restore reads. */
export function entryNameProblem(name: string): NameProblem | null {
	const long = nameTooLong(name);
	if (long !== null) return long;
	if (name.includes("\\")) return { problem: "backslash", why: "has a backslash" };
	if (name.startsWith("/") || /^[A-Za-z]:/.test(name))
		return { problem: "absolute", why: "is an absolute path" };
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
	if (/[\u0000-\u001f\u007f-\u009f]/.test(name))
		return { problem: "control_character", why: "has a control character" };
	if (name.includes("\ufeff"))
		return { problem: "byte_order_mark", why: "has a byte order mark (U+FEFF)" };
	const segments = segmentsOf(name);
	if (segments.some((segment) => segment === "." || segment === ".."))
		return { problem: "dot_segment", why: 'has a "." or ".." segment' };
	if (segments.some((segment) => segment === ""))
		return { problem: "empty_segment", why: "has an empty segment" };
	return null;
}

/**
 * A Git folder at any depth, as a volume may read a name: `.git` in any case, with an NTFS stream suffix
 * (`.git::$INDEX_ALLOCATION`) or the trailing dots or spaces Windows drops, or a short name `GIT~1`.
 */
export function hasGitSegment(path: string): boolean {
	return path.split("/").some((segment) => {
		const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toLowerCase();
		return name === ".git" || /^git~\d+$/.test(name);
	});
}

/** Why a restore refuses `path`, a file or folder of the project whose top folder in the zip is `root`; or null. */
export function backupNameProblem(root: string, path: string): NameProblem | null {
	return (
		entryNameProblem(`${root}/${path}`) ??
		(hasGitSegment(path)
			? { problem: "git_folder", why: "is in a Git folder, which a backup never holds" }
			: null)
	);
}

/** The way out for someone whose earlier backup has such a name: ShipFR made those until `backup create` asked this rule. */
export const UNRESTORABLE_BACKUP_HINT =
	"Nothing was written. If the project is still there, make a new backup of it with this version of ShipFR, which leaves such a file out and names it. If it isn't, and you made this backup yourself, unpack it with an unzip program and run `shipfr project add` in the project's folder: that brings back its files, but not its claims, agents or review key.";
