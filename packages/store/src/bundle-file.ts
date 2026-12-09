import { createHash } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DEFAULT_LIMITS } from "@shipfr/contracts";
import {
	type BundleRead,
	type BundleReader,
	type LimitsSource,
	MARKDOWN_MAX_FILES,
	type MarkdownRead,
} from "@shipfr/core";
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
		/** The most Markdown files a folder gives (tests lower it); none: `MARKDOWN_MAX_FILES`. */
		readonly markdownFiles?: number;
	} = {},
): BundleReader {
	const max = (): number => (options.limits?.current() ?? DEFAULT_LIMITS).import_bytes;
	const maxFiles = options.markdownFiles ?? MARKDOWN_MAX_FILES;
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
		async readMarkdown(base, path): Promise<MarkdownRead> {
			let root: string;
			let folder: boolean;
			try {
				root = await realpath(resolve(base, path));
				folder = (await stat(root)).isDirectory();
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable", message: reasonOf(error) };
			}
			const limit = max();
			// Listed first, by size, so a folder too large or too full is refused before any file is read.
			const listed: { path: string; size: number }[] = [];
			const skipped: { path: string; reason: string }[] = [];
			if (folder) {
				try {
					const counted = await listMarkdown(root, "", maxFiles, listed, skipped);
					if (!counted) {
						return { kind: "too_many_files", path: root, files: listed.length, max: maxFiles };
					}
				} catch (error) {
					return { kind: "unreadable", message: reasonOf(error) };
				}
			} else {
				if (!isMarkdownName(root)) {
					return {
						kind: "unreadable",
						message: "it is not a Markdown file (.md or .markdown) or a folder",
					};
				}
				try {
					const info = await stat(root);
					if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
					listed.push({ path: basename(root), size: info.size });
				} catch (error) {
					return { kind: "unreadable", message: reasonOf(error) };
				}
			}
			const size = listed.reduce((sum, file) => sum + file.size, 0);
			if (size > limit) return { kind: "too_large", path: root, size, max: limit };
			listed.sort((a, b) => compare(a.path, b.path));
			const files: { path: string; bytes: Uint8Array }[] = [];
			const revision = createHash("sha256");
			let total = 0;
			for (const entry of listed) {
				const file = folder ? join(root, entry.path) : root;
				let bytes: Uint8Array;
				try {
					const handle = await open(file, READ_FLAGS);
					try {
						if (!(await handle.stat()).isFile()) {
							skipped.push({ path: entry.path, reason: "it is not a regular file" });
							continue;
						}
						bytes = new Uint8Array(await handle.readFile());
					} finally {
						await handle.close();
					}
				} catch (error) {
					if (errorCode(error) === "ELOOP") {
						skipped.push({ path: entry.path, reason: LINK });
						continue;
					}
					return { kind: "unreadable", message: `${entry.path}: ${reasonOf(error)}` };
				}
				// A file that grew after the listing still keeps the whole source under the limit.
				total += bytes.length;
				if (total > limit) return { kind: "too_large", path: root, size: total, max: limit };
				files.push({ path: entry.path, bytes });
				revision.update(`${entry.path}\n${createHash("sha256").update(bytes).digest("hex")}\n`);
			}
			skipped.sort((a, b) => compare(a.path, b.path));
			return {
				kind: "read",
				path: root,
				folder,
				files,
				skipped,
				revision: `sha256:${revision.digest("hex")}`,
			};
		},
	};
}

/** A Markdown file's name: it ends in `.md` or `.markdown`, in any case (`NOTES.MD`). */
function isMarkdownName(name: string): boolean {
	return /\.(?:md|markdown)$/i.test(name);
}

/**
 * Every Markdown file (`isMarkdownName`) under `root/inside` with its size, by path relative to `root`; names starting
 * with `.` are left out, and every symbolic link (to a file or a folder, of any name) and every entry that is neither
 * a file nor a folder goes in `skipped`, never followed. False as soon as more than `most` are found.
 */
async function listMarkdown(
	root: string,
	inside: string,
	most: number,
	listed: { path: string; size: number }[],
	skipped: { path: string; reason: string }[],
): Promise<boolean> {
	const entries = await readdir(inside === "" ? root : join(root, inside), {
		withFileTypes: true,
	});
	entries.sort((a, b) => compare(a.name, b.name));
	for (const entry of entries) {
		if (entry.name.startsWith(".")) continue;
		const path = inside === "" ? entry.name : `${inside}/${entry.name}`;
		// Every link is named, whatever it points to (a file, a folder) and whatever its name: never followed, never silent.
		if (entry.isSymbolicLink()) {
			skipped.push({ path, reason: LINK });
		} else if (entry.isDirectory()) {
			if (!(await listMarkdown(root, path, most, listed, skipped))) return false;
		} else if (entry.isFile()) {
			if (!isMarkdownName(entry.name)) continue;
			listed.push({ path, size: (await lstat(join(root, path))).size });
			if (listed.length > most) return false;
		} else {
			skipped.push({ path, reason: "it is not a regular file or a folder" });
		}
	}
	return true;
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
