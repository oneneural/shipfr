import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rmdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { ContentStore, DescriptorField, IssueFolderRead, SourceRead } from "@shipfr/core";
import { formatNewFile, parseSource } from "@shipfr/markdown";
import { createFile } from "./atomic.ts";
import { errorCode, ioFailure } from "./io-failure.ts";

/** A file larger than this is not read: it is not a hand-written project file. */
const MAX_FILE_BYTES = 1024 * 1024;
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);

/** Project files on disk. Reading never writes, creates or touches anything (SHIP-45). */
export function createFileContentStore(): ContentStore {
	return {
		async resolveDirectory(base, path) {
			const absolute = resolve(base, path);
			try {
				const real = await realpath(absolute);
				return (await stat(real)).isDirectory() ? real : null;
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return null;
				throw ioFailure("open the folder", absolute, error);
			}
		},

		async findProjectRoot(start) {
			for (let folder = start; ; folder = dirname(folder)) {
				if (await isFile(descriptorPath(folder))) return folder;
				if (dirname(folder) === folder) return null;
			}
		},

		readDescriptor(root): Promise<SourceRead> {
			return readSource(descriptorPath(root), constants.O_RDONLY);
		},

		async listIssueFiles(root): Promise<IssueFolderRead> {
			let names: string[];
			try {
				names = await readdir(issuesPath(root));
			} catch (error) {
				const code = errorCode(error);
				if (code === "ENOENT") return { kind: "read", names: [] };
				return {
					kind: "unreadable",
					message: code === "ENOTDIR" ? "it is not a folder" : reason(error),
				};
			}
			// Names starting with `.` are editor lock and temporary files; subfolders and other files are reserved.
			const issues = names.filter((name) => !name.startsWith(".") && name.endsWith(".md"));
			return { kind: "read", names: issues.sort() };
		},

		async readIssueFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".")) {
				return { kind: "unreadable", message: "it is not an issue file name" };
			}
			const path = join(issuesPath(root), name);
			try {
				const info = await lstat(path);
				if (info.isSymbolicLink()) {
					return {
						kind: "unreadable",
						message: "it is a symbolic link, which ShipFR doesn't follow here",
					};
				}
				if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reason(error) };
			}
			// No following a link that appeared since the check, and no blocking on a pipe.
			return readSource(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
		},

		async createDescriptor(root, fields: readonly DescriptorField[]) {
			const folder = join(root, ".shipfr");
			const bytes = formatNewFile(fields);
			let madeFolder = false;
			try {
				madeFolder = (await mkdir(folder)) === undefined;
			} catch (error) {
				if (errorCode(error) !== "EEXIST") throw ioFailure("create", folder, error);
			}
			try {
				return (await createFile(descriptorPath(root), bytes)) ? "created" : "exists";
			} catch (error) {
				if (madeFolder) await rmdir(folder).catch(() => undefined);
				throw ioFailure("write", descriptorPath(root), error);
			}
		},
	};
}

// Windows has neither flag; the lstat check before opening covers it there.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCK = constants.O_NONBLOCK ?? 0;

/** Reads and parses one regular file of at most `MAX_FILE_BYTES`, never writing or creating anything. */
async function readSource(path: string, flags: number): Promise<SourceRead> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(path, flags);
	} catch (error) {
		const code = errorCode(error);
		if (NOT_THERE.has(code ?? "")) return { kind: "missing" };
		if (code === "ELOOP") {
			return {
				kind: "unreadable",
				message: "it is a symbolic link, which ShipFR doesn't follow here",
			};
		}
		return { kind: "unreadable", message: reason(error) };
	}
	try {
		const info = await handle.stat();
		if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
		if (info.size > MAX_FILE_BYTES) {
			return { kind: "unreadable", message: `it is larger than ${MAX_FILE_BYTES} bytes` };
		}
		return { kind: "read", source: parseSource(new Uint8Array(await handle.readFile())) };
	} catch (error) {
		return { kind: "unreadable", message: reason(error) };
	} finally {
		await handle.close();
	}
}

function descriptorPath(root: string): string {
	return join(root, ".shipfr", "project.md");
}

function issuesPath(root: string): string {
	return join(root, ".shipfr", "issues");
}

async function isFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

function reason(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
