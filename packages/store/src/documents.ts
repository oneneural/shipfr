import {
	closeSync,
	constants,
	type Dirent,
	fstatSync,
	lstatSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	type Stats,
	statSync,
} from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import type {
	DocumentFile,
	DocumentLocation,
	DocumentRead,
	MountEntry,
	MountFilter,
	MountListing,
	MountRead,
} from "@shipfr/core";
import { errorCode, ioFailure } from "./io-failure.ts";
import { type LinkRules, linkOut } from "./project-links.ts";

// Reading a project's documents (ADR 0010): mechanics only. Which paths are allowed is core's rule; this resolves
// them on disk, follows symbolic links only while they stay inside their mount, and never writes, creates or touches
// anything (SHIP-45). `linkOut` judges a link by its text first, so nothing outside the project is even looked at.

/**
 * Opens a file for reading and returns its descriptor; tests pass a recording one to prove a refused file is never
 * opened.
 */
export type OpenForRead = (path: string, flags: number) => number;

/** A mount's path on disk: a folder or file inside the root (where it is, its real path, its stat), or neither. */
type ResolvedMount =
	| {
			readonly kind: "folder";
			readonly location: string;
			readonly real: string;
			readonly info: Stats;
	  }
	| {
			readonly kind: "file";
			readonly location: string;
			readonly real: string;
			readonly info: Stats;
	  }
	| { readonly kind: "missing" }
	| { readonly kind: "outside_root" };

const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);
// Windows has neither flag; the realpath checks around the open cover it there.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCK = constants.O_NONBLOCK ?? 0;

export function createDocumentReader(
	openForRead: OpenForRead = openSync,
	rules: LinkRules = {},
): {
	inspectMount(root: string, path: string): Promise<MountRead>;
	listMount(root: string, mount: string, filter: MountFilter): Promise<MountListing>;
	locateDocument(
		root: string,
		mount: string,
		path: string,
		excluded: (path: string) => boolean,
	): Promise<DocumentLocation>;
	readDocument(
		root: string,
		mount: string,
		file: DocumentFile,
		limit: number,
	): Promise<DocumentRead>;
} {
	return {
		async inspectMount(root, path) {
			return { kind: resolveMount(root, path, rules).kind };
		},

		async listMount(root, mount, filter) {
			const scan = scanMount(root, mount, filter, rules);
			return scan.kind === "listed" ? { kind: "listed", entries: scan.entries } : scan;
		},

		async locateDocument(root, mount, path, excluded) {
			const resolved = resolveMount(root, mount, rules);
			if (resolved.kind === "outside_root") return { kind: "refused", reason: "outside_root" };
			if (resolved.kind === "missing") return { kind: "refused", reason: "missing" };
			if (resolved.kind === "file") {
				return path === mount
					? { kind: "found", file: fileOf(mount, resolved.location, resolved.info) }
					: { kind: "refused", reason: "missing" };
			}
			const rel = mount === "." ? path : path.slice(mount.length + 1);
			let location = resolved.location;
			const listed: string[] = [];
			const segments = rel.split("/");
			for (const [i, segment] of segments.entries()) {
				const found = await findEntry(location, segment);
				if (found.kind === "missing") {
					const near =
						found.near === undefined
							? undefined
							: joinRel(mount, [...listed, found.near, ...segments.slice(i + 1)].join("/"));
					return near === undefined || near === path
						? { kind: "refused", reason: "missing" }
						: { kind: "refused", reason: "missing", near };
				}
				const name = found.name.normalize("NFC");
				// As the walk: below a link, an entry is matched where it really is too.
				const folder = await realOrNull(location);
				if (folder !== null && inside(resolved.real, folder)) {
					const place = relativeIn(resolved.real, folder);
					if (place !== listed.join("/") && excluded(joinIn(place, name))) {
						return { kind: "refused", reason: "excluded" };
					}
				}
				listed.push(name);
				location = join(location, found.name);
				if (linkOut(root, location, rules) !== null) {
					return { kind: "refused", reason: "outside_mount" };
				}
			}
			const real = await realOrNull(location);
			if (real === null) return { kind: "refused", reason: "missing" };
			if (!inside(resolved.real, real)) return { kind: "refused", reason: "outside_mount" };
			if (real !== resolved.real && excluded(relativeIn(resolved.real, real))) {
				return { kind: "refused", reason: "excluded" };
			}
			const info = await statOrNull(real);
			if (!info?.isFile()) return { kind: "refused", reason: "missing" };
			return { kind: "found", file: fileOf(joinRel(mount, listed.join("/")), location, info) };
		},

		// Synchronous, like `scanMount`: a document is small and local, and `doc list` reads every one of them, where
		// the promise API's six calls a file cost about 16 times the CPU on Linux and 3 times on macOS (SHIP-279).
		async readDocument(root, mount, file, limit) {
			const mountReal = mountRealOf(root, mount, rules);
			if (mountReal === null) return { kind: "refused", reason: "missing" };
			const leadsOut = (): boolean => linkOut(root, file.location, rules) !== null;
			if (leadsOut()) return { kind: "refused", reason: "outside_mount" };
			const real = realOrNullSync(file.location);
			if (real === null) return { kind: "refused", reason: "missing" };
			if (!inside(mountReal, real)) return { kind: "refused", reason: "outside_mount" };
			let fd: number;
			try {
				// No following a link that appeared since the check, and no blocking on a pipe.
				fd = openForRead(real, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
			} catch (error) {
				const code = errorCode(error);
				if (code === "ELOOP") return { kind: "refused", reason: "outside_mount" };
				if (NOT_THERE.has(code ?? "")) return { kind: "refused", reason: "missing" };
				throw ioFailure("read", real, error);
			}
			try {
				const info = fstatSync(fd);
				if (!info.isFile()) return { kind: "refused", reason: "missing" };
				if (info.size > limit) return { kind: "refused", reason: "too_large" };
				const bytes = new Uint8Array(readFileSync(fd));
				if (bytes.length > limit) return { kind: "refused", reason: "too_large" };
				// A link along the way swapped while the file was opened: the bytes may not be this document's.
				if (leadsOut() || realOrNullSync(file.location) !== real)
					return { kind: "refused", reason: "outside_mount" };
				return { kind: "read", bytes, size: bytes.length, modifiedAt: info.mtime.toISOString() };
			} catch (error) {
				throw ioFailure("read", real, error);
			} finally {
				closeSync(fd);
			}
		},
	};
}

/** A mount's path on disk, resolved without blocking on anything but the stats themselves. */
function resolveMount(root: string, mount: string, rules: LinkRules): ResolvedMount {
	const location = locate(root, mount);
	if (linkOut(root, location, rules) !== null) return { kind: "outside_root" };
	const rootReal = realOrNullSync(root);
	const real = realOrNullSync(location);
	if (rootReal === null || real === null) return { kind: "missing" };
	if (!inside(rootReal, real)) return { kind: "outside_root" };
	const info = statOrNullSync(real);
	if (info?.isDirectory()) return { kind: "folder", location, real, info };
	if (info?.isFile()) return { kind: "file", location, real, info };
	return { kind: "missing" };
}

/**
 * A mount's real path when it is a folder or file inside the root, else null: what `resolveMount` checks, for reading
 * one document, without the stats `resolveMount` takes, which `doc list` paid once per document (SHIP-279).
 */
function mountRealOf(root: string, mount: string, rules: LinkRules): string | null {
	const location = locate(root, mount);
	if (linkOut(root, location, rules) !== null) return null;
	const rootReal = realOrNullSync(root);
	const real = realOrNullSync(location);
	if (rootReal === null || real === null || !inside(rootReal, real)) return null;
	const info = statOrNullSync(real);
	return info?.isDirectory() || info?.isFile() ? real : null;
}

/** A folder a walk entered: where it is, its real path, and its path relative to the mount ("" for the mount's own). */
interface WalkedFolder {
	readonly location: string;
	readonly real: string;
	readonly rel: string;
}

/**
 * What a mount holds now: its documents (and links leading out of it) as `listMount` lists them, and every folder the
 * walk entered, in walk order; or why it holds nothing. A file mount enters no folder.
 */
export type MountScan =
	| {
			readonly kind: "listed";
			readonly mount: "folder" | "file";
			readonly location: string;
			readonly entries: readonly MountEntry[];
			readonly folders: readonly WalkedFolder[];
	  }
	| { readonly kind: "missing" }
	| { readonly kind: "outside_root" };

/**
 * Walks a mount (ADR 0010), the one walk `doc list`, the search index and the service's watching of mount folders
 * share: entries in code-unit order, excluded paths never listed or entered, symbolic links followed only while their
 * real path stays inside the mount (each real folder once) and never into an excluded path, what lies below a
 * link matched by its real path too, regular files only, each stat taken with `lstat` (or `stat` of a link's target)
 * and no file opened. Synchronous: the service runs it every few seconds to compare stats, where the promise API costs
 * three times the CPU for the same wall time (SHIP-13.11).
 */
export function scanMount(
	root: string,
	mount: string,
	filter: MountFilter,
	rules: LinkRules = {},
): MountScan {
	const resolved = resolveMount(root, mount, rules);
	if (resolved.kind === "missing" || resolved.kind === "outside_root")
		return { kind: resolved.kind };
	if (resolved.kind === "file") {
		const name = basename(resolved.location).normalize("NFC");
		const entries: MountEntry[] = filter.wanted(name)
			? [{ kind: "file", file: fileOf(mount, resolved.location, resolved.info) }]
			: [];
		return { kind: "listed", mount: "file", location: resolved.location, entries, folders: [] };
	}
	const entries: MountEntry[] = [];
	const folders: WalkedFolder[] = [];
	const visited = new Set<string>([resolved.real]);
	const walk = (folder: string, real: string, rel: string): void => {
		let dirents: Dirent[];
		try {
			dirents = readdirSync(folder, { withFileTypes: true });
		} catch (error) {
			// A folder that vanished or can't be read lists nothing; the rest of the mount still does.
			if (NOT_THERE.has(errorCode(error) ?? "") || errorCode(error) === "EACCES") return;
			throw ioFailure("list", folder, error);
		}
		folders.push({ location: folder, real, rel });
		// Below a link, where the folder really is in the mount: a link to a folder above an excluded one is no way
		// around the exclusion.
		const place = relativeIn(resolved.real, real);
		const linked = place !== rel;
		dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const dirent of dirents) {
			const listed = dirent.name.normalize("NFC");
			const path = joinIn(rel, listed);
			if (filter.excluded(path)) continue;
			if (linked && filter.excluded(joinIn(place, listed))) continue;
			const location = join(folder, dirent.name);
			if (dirent.isDirectory()) {
				// A link in its place since the listing.
				if (linkOut(root, location, rules) !== null) continue;
				const target = realOrNullSync(location);
				if (target === null || visited.has(target)) continue;
				visited.add(target);
				walk(location, target, path);
			} else if (dirent.isFile()) {
				if (!filter.wanted(listed)) continue;
				const info = lstatOrNullSync(location);
				if (info?.isFile())
					entries.push({ kind: "file", file: fileOf(joinRel(mount, path), location, info) });
			} else if (dirent.isSymbolicLink()) {
				// Out of the project: told by its name alone, since what it leads to is never looked at.
				if (linkOut(root, location, rules) !== null) {
					if (filter.wanted(listed)) {
						entries.push({ kind: "outside_mount", path: joinRel(mount, path) });
					}
					continue;
				}
				const target = realOrNullSync(location);
				if (target === null) continue;
				const info = statOrNullSync(target);
				if (info === null) continue;
				// A link into an excluded folder (or to an excluded file) is not followed: its text stays out.
				if (inside(resolved.real, target) && filter.excluded(relativeIn(resolved.real, target))) {
					continue;
				}
				if (!inside(resolved.real, target)) {
					if (info.isFile() && filter.wanted(listed)) {
						entries.push({ kind: "outside_mount", path: joinRel(mount, path) });
					}
					continue;
				}
				if (info.isDirectory()) {
					if (visited.has(target)) continue;
					visited.add(target);
					walk(location, target, path);
				} else if (info.isFile() && filter.wanted(listed)) {
					entries.push({ kind: "file", file: fileOf(joinRel(mount, path), location, info) });
				}
			}
		}
	};
	walk(resolved.location, resolved.real, "");
	return { kind: "listed", mount: "folder", location: resolved.location, entries, folders };
}

/** The entry of `folder` that `segment` names: exactly (in NFC), else the one the volume itself opens for it. */
async function findEntry(
	folder: string,
	segment: string,
): Promise<
	| { readonly kind: "found"; readonly name: string }
	| { readonly kind: "missing"; readonly near?: string }
> {
	let names: string[];
	try {
		names = await readdir(folder);
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
		throw ioFailure("list", folder, error);
	}
	const exact = names.find((name) => name.normalize("NFC") === segment);
	if (exact !== undefined) return { kind: "found", name: exact };
	const folded = segment.toLowerCase();
	const similar = names.filter((name) => name.normalize("NFC").toLowerCase() === folded);
	const asked = await lstatOrNull(join(folder, segment));
	if (asked !== null) {
		for (const name of similar) {
			const info = await lstatOrNull(join(folder, name));
			if (info !== null && info.ino === asked.ino && info.dev === asked.dev)
				return { kind: "found", name };
		}
	}
	const near = similar[0]?.normalize("NFC");
	return near === undefined ? { kind: "missing" } : { kind: "missing", near };
}

function fileOf(path: string, location: string, info: Stats): DocumentFile {
	return {
		path,
		location,
		size: info.size,
		modifiedAt: info.mtime.toISOString(),
		stamp: stampOf(info),
	};
}

/**
 * A file's version as its stats tell it, without opening it: inode, size, modification and change time. The change
 * time is in it because no tool can set it, so an edit that keeps the size and the modification time still differs.
 */
export function stampOf(info: Stats): string {
	return `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
}

/** A real path inside `folder`, relative to it with `/` separators, in NFC: as exclusions are matched. */
function relativeIn(folder: string, path: string): string {
	return relative(folder, path).split(sep).join("/").normalize("NFC");
}

/** Where a path relative to the project root is on disk. */
function locate(root: string, path: string): string {
	return path === "." ? root : join(root, ...path.split("/"));
}

/** The path of `name` in a folder given relative to its mount ("" for the mount itself). */
function joinIn(folder: string, name: string): string {
	return folder === "" ? name : `${folder}/${name}`;
}

function joinRel(mount: string, rel: string): string {
	return mount === "." ? rel : `${mount}/${rel}`;
}

function inside(folder: string, path: string): boolean {
	return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/**
 * A path's real path, from the system's own realpath, as `fs/promises`' `realpath` gives it too: every real path in
 * this file comes from it, so both sides of each `inside` check agree. On Windows the JavaScript one keeps a short 8.3
 * name (`RUNNER~1`) and the case it was given, so a mount and its own documents differed (SHIP-364.3); on a
 * case-insensitive macOS volume it kept the case it was given.
 */
function realOrNullSync(path: string): string | null {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
}

function statOrNullSync(path: string): Stats | null {
	try {
		return statSync(path);
	} catch {
		return null;
	}
}

function lstatOrNullSync(path: string): Stats | null {
	try {
		return lstatSync(path);
	} catch {
		return null;
	}
}

async function realOrNull(path: string): Promise<string | null> {
	try {
		return await realpath(path);
	} catch {
		return null;
	}
}

async function statOrNull(path: string): Promise<Stats | null> {
	try {
		return await stat(path);
	} catch {
		return null;
	}
}

async function lstatOrNull(path: string): Promise<Stats | null> {
	try {
		return await lstat(path);
	} catch {
		return null;
	}
}
