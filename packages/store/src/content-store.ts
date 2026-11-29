import { mkdir, open, realpath, rmdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { ContentStore, DescriptorField, DescriptorRead } from "@shipfr/core";
import { formatNewFile, parseSource } from "@shipfr/markdown";
import { createFile } from "./atomic.ts";
import { errorCode, ioFailure } from "./io-failure.ts";

/** A descriptor larger than this is not read: it is not a hand-written project file. */
const MAX_DESCRIPTOR_BYTES = 1024 * 1024;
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

		async readDescriptor(root): Promise<DescriptorRead> {
			const path = descriptorPath(root);
			let handle: Awaited<ReturnType<typeof open>>;
			try {
				handle = await open(path, "r");
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reason(error) };
			}
			try {
				const info = await handle.stat();
				if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
				if (info.size > MAX_DESCRIPTOR_BYTES) {
					return { kind: "unreadable", message: `it is larger than ${MAX_DESCRIPTOR_BYTES} bytes` };
				}
				return { kind: "read", source: parseSource(new Uint8Array(await handle.readFile())) };
			} catch (error) {
				return { kind: "unreadable", message: reason(error) };
			} finally {
				await handle.close();
			}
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

function descriptorPath(root: string): string {
	return join(root, ".shipfr", "project.md");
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
