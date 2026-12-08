import { createHash } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DEFAULT_LIMITS } from "@shipfr/contracts";
import type { BundleRead, BundleReader, LimitsSource } from "@shipfr/core";
import { errorCode } from "./io-failure.ts";

const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);
const BUNDLE_FILE = "bundle.jsonl";
const FILES_FOLDER = "files";
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const LINK = "it is a symbolic link, which the import doesn't follow";

/**
 * Reads import bundles (ADR 0019): a `.jsonl` file, or a folder holding `bundle.jsonl`, and names the bundle's revision
 * over it and every file under `files/` beside it. Every file is opened read-only, and nothing under `files/` is read
 * through a symbolic link; nothing is created, changed or locked.
 */
export function createBundleReader(
	options: {
		/** `limits.import_bytes` (ADR 0033); none: its default. */
		readonly limits?: LimitsSource;
	} = {},
): BundleReader {
	const max = (): number => (options.limits?.current() ?? DEFAULT_LIMITS).import_bytes;
	return {
		async readBundle(base, path): Promise<BundleRead> {
			let file: string;
			try {
				file = await realpath(resolve(base, path));
				if ((await stat(file)).isDirectory()) {
					const folder = file;
					try {
						const inside = await lstat(join(folder, BUNDLE_FILE));
						if (inside.isSymbolicLink())
							return { kind: "unreadable", message: `${BUNDLE_FILE} ${LINK}` };
					} catch (error) {
						if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "no_bundle", folder };
						throw error;
					}
					file = join(folder, BUNDLE_FILE);
				}
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reasonOf(error) };
			}
			let bytes: Uint8Array;
			try {
				const handle = await open(file, READ_FLAGS);
				try {
					const info = await handle.stat();
					if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
					const limit = max();
					if (info.size > limit)
						return { kind: "too_large", path: file, size: info.size, max: limit };
					bytes = new Uint8Array(await handle.readFile());
				} finally {
					await handle.close();
				}
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reasonOf(error) };
			}
			const hashes: { path: string; sha256: string }[] = [
				{ path: basename(file), sha256: createHash("sha256").update(bytes).digest("hex") },
			];
			const skipped: { path: string; reason: string }[] = [];
			await walk(dirname(file), FILES_FOLDER, hashes, skipped);
			hashes.sort((a, b) => compare(a.path, b.path));
			skipped.sort((a, b) => compare(a.path, b.path));
			const revision = createHash("sha256");
			for (const entry of hashes) revision.update(`${entry.path}\n${entry.sha256}\n`);
			return {
				kind: "read",
				path: file,
				bytes,
				files: hashes.length - 1,
				skipped,
				revision: `sha256:${revision.digest("hex")}`,
			};
		},
		async readFile(base, path): Promise<BundleRead> {
			let file: string;
			try {
				file = await realpath(resolve(base, path));
				if ((await stat(file)).isDirectory()) {
					return { kind: "unreadable", message: "it is a folder; give the file itself" };
				}
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reasonOf(error) };
			}
			let bytes: Uint8Array;
			try {
				const handle = await open(file, READ_FLAGS);
				try {
					const info = await handle.stat();
					if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
					const limit = max();
					if (info.size > limit)
						return { kind: "too_large", path: file, size: info.size, max: limit };
					bytes = new Uint8Array(await handle.readFile());
				} finally {
					await handle.close();
				}
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reasonOf(error) };
			}
			// The bundle's form: the file's name, a line feed, its SHA-256 and a line feed.
			const sha256 = createHash("sha256").update(bytes).digest("hex");
			const revision = createHash("sha256").update(`${basename(file)}\n${sha256}\n`);
			return {
				kind: "read",
				path: file,
				bytes,
				files: 0,
				skipped: [],
				revision: `sha256:${revision.digest("hex")}`,
			};
		},
	};
}

/** Every regular file under `inside` (relative to `root`), hashed as a stream; a missing folder holds none. */
async function walk(
	root: string,
	inside: string,
	hashes: { path: string; sha256: string }[],
	skipped: { path: string; reason: string }[],
): Promise<void> {
	let entries: Dirent[];
	try {
		const info = await lstat(join(root, inside));
		if (info.isSymbolicLink()) {
			skipped.push({ path: inside, reason: LINK });
			return;
		}
		entries = await readdir(join(root, inside), { withFileTypes: true });
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return;
		skipped.push({ path: inside, reason: reasonOf(error) });
		return;
	}
	for (const entry of entries) {
		const path = `${inside}/${entry.name}`;
		if (entry.isSymbolicLink()) skipped.push({ path, reason: LINK });
		else if (entry.isDirectory()) await walk(root, path, hashes, skipped);
		else if (entry.isFile()) {
			try {
				hashes.push({ path, sha256: await hashOf(join(root, path)) });
			} catch (error) {
				skipped.push({ path, reason: reasonOf(error) });
			}
		} else skipped.push({ path, reason: "it is not a regular file or folder" });
	}
}

/** A file's SHA-256, read as a stream without following a symbolic link. */
async function hashOf(path: string): Promise<string> {
	const handle = await open(path, READ_FLAGS);
	try {
		const hash = createHash("sha256");
		for await (const chunk of handle.createReadStream({ autoClose: false })) {
			hash.update(chunk as Buffer);
		}
		return hash.digest("hex");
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
