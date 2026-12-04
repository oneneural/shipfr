import { createHash } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { BacklogFile, BacklogFolderRead, BacklogReader } from "@shipfr/core";
import { errorCode } from "./io-failure.ts";

/** The most ShipFR reads of one file, as for project files. */
const MAX_FILE_BYTES = 1024 * 1024;
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);
const CONFIG = "config.yml";
/** Backlog.md 1.57's config, beside the backlog folder; it wins over `config.yml` inside (SHIP-290). */
const ROOT_CONFIG = "backlog.config.yml";
/** The folders the import reads (ADR 0017); only `docs/` is read with its subfolders. */
const FOLDERS: readonly { readonly path: string; readonly deep: boolean }[] = [
	{ path: "tasks", deep: false },
	{ path: "archive/tasks", deep: false },
	{ path: "drafts", deep: false },
	{ path: "archive/drafts", deep: false },
	{ path: "milestones", deep: false },
	{ path: "archive/milestones", deep: false },
	{ path: "docs", deep: true },
	{ path: "decisions", deep: false },
];
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Reads Backlog.md folders for the import (ADR 0017): the config (`backlog.config.yml` beside the folder, or
 * `config.yml` inside) and the `.md` files of the folders the import maps, every file opened read-only without
 * following a symbolic link. Nothing is created, changed or locked, so a dry run leaves the source byte for byte as it
 * was.
 */
export function createBacklogReader(): BacklogReader {
	return {
		async readBacklogFolder(base, path): Promise<BacklogFolderRead> {
			const absolute = resolve(base, path);
			let folder: string;
			try {
				folder = await realpath(absolute);
				if (!(await stat(folder)).isDirectory()) return { kind: "missing" };
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reasonOf(error) };
			}
			const files: BacklogFile[] = [];
			const skipped: { path: string; reason: string }[] = [];
			// Backlog.md's own order: backlog.config.yml at the project's root when present, else config.yml inside.
			let name = `../${ROOT_CONFIG}`;
			let config = await readFile(dirname(folder), ROOT_CONFIG);
			if (config.kind === "missing") {
				name = CONFIG;
				config = await readFile(folder, CONFIG);
			}
			if (config.kind === "missing") {
				const root = await readFile(folder, ROOT_CONFIG);
				if (root.kind === "read") return { kind: "root", folder, config: root.file };
				return { kind: "not_backlog" };
			}
			if (config.kind === "skipped") skipped.push({ path: name, reason: config.reason });
			else files.push({ ...config.file, path: name });
			for (const { path: inside, deep } of FOLDERS) {
				await walk(folder, inside, deep, files, skipped);
			}
			files.sort((a, b) => compare(a.path, b.path));
			skipped.sort((a, b) => compare(a.path, b.path));
			return { kind: "read", folder, config: name, files, skipped, revision: revisionOf(files) };
		},
	};
}

/**
 * The source's revision (ADR 0017, Repeat rules): SHA-256 over, for each file sorted by path, its path, a line feed,
 * the hexadecimal SHA-256 of its bytes and a line feed.
 */
function revisionOf(files: readonly BacklogFile[]): string {
	const hash = createHash("sha256");
	for (const file of files) {
		hash.update(`${file.path}\n${createHash("sha256").update(file.bytes).digest("hex")}\n`);
	}
	return `sha256:${hash.digest("hex")}`;
}

/** The `.md` files of one folder of the source (and, `deep`, of its subfolders); a missing folder holds none. */
async function walk(
	root: string,
	inside: string,
	deep: boolean,
	files: BacklogFile[],
	skipped: { path: string; reason: string }[],
): Promise<void> {
	let entries: Dirent[];
	try {
		entries = await readdir(join(root, inside), { withFileTypes: true });
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return;
		skipped.push({ path: inside, reason: reasonOf(error) });
		return;
	}
	for (const entry of entries) {
		if (entry.name.startsWith(".")) continue;
		const path = `${inside}/${entry.name}`;
		if (entry.isSymbolicLink()) {
			skipped.push({ path, reason: "it is a symbolic link, which the import doesn't follow" });
		} else if (entry.isDirectory()) {
			if (deep) await walk(root, path, deep, files, skipped);
		} else if (entry.name.toLowerCase().endsWith(".md")) {
			const read = await readFile(root, path);
			if (read.kind === "read") files.push(read.file);
			else if (read.kind === "skipped") skipped.push({ path, reason: read.reason });
		}
	}
}

type FileRead =
	| { readonly kind: "read"; readonly file: BacklogFile }
	| { readonly kind: "missing" }
	| { readonly kind: "skipped"; readonly reason: string };

/** One regular file, read-only, never through a symbolic link, at most `MAX_FILE_BYTES`. */
async function readFile(root: string, path: string): Promise<FileRead> {
	const absolute = join(root, path);
	try {
		const info = await lstat(absolute);
		if (info.isSymbolicLink()) {
			return { kind: "skipped", reason: "it is a symbolic link, which the import doesn't follow" };
		}
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
		return { kind: "skipped", reason: reasonOf(error) };
	}
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(absolute, READ_FLAGS);
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
		return { kind: "skipped", reason: reasonOf(error) };
	}
	try {
		const info = await handle.stat();
		if (!info.isFile()) return { kind: "skipped", reason: "it is not a regular file" };
		if (info.size > MAX_FILE_BYTES) {
			return { kind: "skipped", reason: `it is larger than ${MAX_FILE_BYTES} bytes` };
		}
		const bytes = new Uint8Array(await handle.readFile());
		return { kind: "read", file: { path, bytes, modifiedAt: info.mtime.toISOString() } };
	} catch (error) {
		return { kind: "skipped", reason: reasonOf(error) };
	} finally {
		await handle.close();
	}
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
