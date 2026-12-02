import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open, readdir, realpath, stat } from "node:fs/promises";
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

// Reading a project's documents (ADR 0010): mechanics only. Which paths are allowed is core's rule; this resolves
// them on disk, follows symbolic links only while they stay inside their mount, and never writes, creates or touches
// anything (SHIP-45).

/** Opens a file for reading; tests pass a recording one to prove a refused file is never opened. */
export type OpenForRead = (path: string, flags: number) => Promise<FileHandle>;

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

export function createDocumentReader(openForRead: OpenForRead = open): {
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
	/** The mount's location, real path and kind, or why it lists nothing. */
	const resolveMount = async (root: string, mount: string): Promise<ResolvedMount> => {
		const location = locate(root, mount);
		const rootReal = await realOrNull(root);
		const real = await realOrNull(location);
		if (rootReal === null || real === null) return { kind: "missing" };
		if (!inside(rootReal, real)) return { kind: "outside_root" };
		const info = await statOrNull(real);
		if (info?.isDirectory()) return { kind: "folder", location, real, info };
		if (info?.isFile()) return { kind: "file", location, real, info };
		return { kind: "missing" };
	};

	return {
		async inspectMount(root, path) {
			return { kind: (await resolveMount(root, path)).kind };
		},

		async listMount(root, mount, filter) {
			const resolved = await resolveMount(root, mount);
			if (resolved.kind === "missing" || resolved.kind === "outside_root")
				return { kind: resolved.kind };
			if (resolved.kind === "file") {
				const name = basename(resolved.location).normalize("NFC");
				if (!filter.wanted(name)) return { kind: "listed", entries: [] };
				return {
					kind: "listed",
					entries: [{ kind: "file", file: fileOf(mount, resolved.location, resolved.info) }],
				};
			}
			const entries: MountEntry[] = [];
			const visited = new Set<string>([resolved.real]);
			const walk = async (folder: string, rel: string): Promise<void> => {
				let dirents: Awaited<ReturnType<typeof readdirTyped>>;
				try {
					dirents = await readdirTyped(folder);
				} catch (error) {
					// A folder that vanished or can't be read lists nothing; the rest of the mount still does.
					if (NOT_THERE.has(errorCode(error) ?? "") || errorCode(error) === "EACCES") return;
					throw ioFailure("list", folder, error);
				}
				dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
				for (const dirent of dirents) {
					const listed = dirent.name.normalize("NFC");
					const path = rel === "" ? listed : `${rel}/${listed}`;
					if (filter.excluded(path)) continue;
					const location = join(folder, dirent.name);
					if (dirent.isDirectory()) {
						const real = await realOrNull(location);
						if (real === null || visited.has(real)) continue;
						visited.add(real);
						await walk(location, path);
					} else if (dirent.isFile()) {
						if (!filter.wanted(listed)) continue;
						const info = await lstatOrNull(location);
						if (info?.isFile())
							entries.push({ kind: "file", file: fileOf(joinRel(mount, path), location, info) });
					} else if (dirent.isSymbolicLink()) {
						const real = await realOrNull(location);
						if (real === null) continue;
						const info = await statOrNull(real);
						if (info === null) continue;
						// A link into an excluded folder (or to an excluded file) is not followed: its text stays out.
						if (inside(resolved.real, real) && filter.excluded(relativeIn(resolved.real, real))) {
							continue;
						}
						if (!inside(resolved.real, real)) {
							if (info.isFile() && filter.wanted(listed)) {
								entries.push({ kind: "outside_mount", path: joinRel(mount, path) });
							}
							continue;
						}
						if (info.isDirectory()) {
							if (visited.has(real)) continue;
							visited.add(real);
							await walk(location, path);
						} else if (info.isFile() && filter.wanted(listed)) {
							entries.push({ kind: "file", file: fileOf(joinRel(mount, path), location, info) });
						}
					}
				}
			};
			await walk(resolved.location, "");
			return { kind: "listed", entries };
		},

		async locateDocument(root, mount, path, excluded) {
			const resolved = await resolveMount(root, mount);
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
				listed.push(found.name.normalize("NFC"));
				location = join(location, found.name);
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

		async readDocument(root, mount, file, limit) {
			const resolved = await resolveMount(root, mount);
			if (resolved.kind !== "folder" && resolved.kind !== "file")
				return { kind: "refused", reason: "missing" };
			const real = await realOrNull(file.location);
			if (real === null) return { kind: "refused", reason: "missing" };
			if (!inside(resolved.real, real)) return { kind: "refused", reason: "outside_mount" };
			let handle: FileHandle;
			try {
				// No following a link that appeared since the check, and no blocking on a pipe.
				handle = await openForRead(real, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
			} catch (error) {
				const code = errorCode(error);
				if (code === "ELOOP") return { kind: "refused", reason: "outside_mount" };
				if (NOT_THERE.has(code ?? "")) return { kind: "refused", reason: "missing" };
				throw ioFailure("read", real, error);
			}
			try {
				const info = await handle.stat();
				if (!info.isFile()) return { kind: "refused", reason: "missing" };
				if (info.size > limit) return { kind: "refused", reason: "too_large" };
				const bytes = new Uint8Array(await handle.readFile());
				if (bytes.length > limit) return { kind: "refused", reason: "too_large" };
				// A link along the way swapped while the file was opened: the bytes may not be this document's.
				if ((await realOrNull(file.location)) !== real)
					return { kind: "refused", reason: "outside_mount" };
				return { kind: "read", bytes, size: bytes.length, modifiedAt: info.mtime.toISOString() };
			} catch (error) {
				throw ioFailure("read", real, error);
			} finally {
				await handle.close();
			}
		},
	};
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

function joinRel(mount: string, rel: string): string {
	return mount === "." ? rel : `${mount}/${rel}`;
}

function inside(folder: string, path: string): boolean {
	return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

function readdirTyped(folder: string) {
	return readdir(folder, { withFileTypes: true });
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
