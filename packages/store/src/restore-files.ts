import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
	type FileHandle,
	lstat,
	mkdir,
	open,
	opendir,
	readdir,
	readFile,
	rm,
	rmdir,
	utimes,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
	type BackupArchive,
	type BackupArchiveReader,
	PortFailure,
	type RestoreFolders,
	type RestoreStaging,
	type RestoreTargetState,
} from "@shipfr/core";
import { syncFolder } from "./atomic.ts";
import { type FileOps, nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { withLock } from "./lock.ts";
import { makeDataFolder } from "./windows-acl.ts";
import { openZipFile } from "./zip-reader.ts";

// A restore's files (ADR 0032, steps 1 and 4): the backup opened with the safe zip reader, and the target written
// through a hidden temporary folder beside it that one rename makes the target. Nothing here decides a rule.

/** Opens backups with the safe zip reader: two top folders at most, colliding names listed for the restore to judge. */
export function createBackupArchiveReader(): BackupArchiveReader {
	return {
		async open(base, given): Promise<BackupArchive> {
			const path = resolve(base, given);
			try {
				await lstat(path);
			} catch (error) {
				throw new PortFailure({
					code: errorCode(error) === "ENOENT" ? "invalid_input" : "io.failure",
					message:
						errorCode(error) === "ENOENT"
							? `There is no backup at ${path}. Nothing was written.`
							: `${path} can't be read (${errorCode(error) ?? "error"}). Nothing was written.`,
					details: { path, ...(errorCode(error) === undefined ? {} : { errno: errorCode(error) }) },
				});
			}
			const archive = await openZipFile(path, { maxTopFolders: 2, collisions: "list" });
			return {
				path,
				entries: archive.entries,
				topFolders: archive.topFolders,
				collisions: archive.collisions,
				read: (entry, limit) => archive.read(entry as (typeof archive.entries)[number], limit),
				close: () => archive.close(),
			};
		},
	};
}

/** The temporary folder's name: `.<name>.restore-<8 hex>`. */
function stagingName(target: string): string {
	return `.${basename(target)}.restore-${randomBytes(4).toString("hex")}`;
}

function isLeftover(target: string, name: string): boolean {
	const prefix = `.${basename(target)}.restore-`;
	return name.startsWith(prefix) && /^[0-9a-f]{8}$/.test(name.slice(prefix.length));
}

/**
 * Opens a regular file at `path` below `target` following no link at any segment: each folder on the way must be a
 * folder (`lstat`), and the file itself is opened with `O_NOFOLLOW`. Null when any of them isn't.
 */
async function openPlain(target: string, path: string): Promise<FileHandle | null> {
	const file = inside(target, path);
	const segments = path.split("/");
	let folder = target;
	for (const segment of segments.slice(0, -1)) {
		folder = join(folder, segment);
		if (!(await lstat(folder)).isDirectory()) return null;
	}
	// A pipe or a device is never opened: opening a pipe would wait for a writer.
	if (!(await lstat(file)).isFile()) return null;
	const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
	if (!(await handle.stat()).isFile()) {
		await handle.close().catch(() => undefined);
		return null;
	}
	return handle;
}

/** A path inside `root` from a `/`-separated relative one, refused if it would leave it. */
function inside(root: string, path: string): string {
	const segments = path.split("/");
	if (
		path === "" ||
		path.startsWith("/") ||
		segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
		path.includes("\\") ||
		path.includes("\0")
	) {
		throw new PortFailure({
			code: "internal",
			message: `The restore was asked to write ${JSON.stringify(path)}, which isn't a path inside its folder. Nothing more was written.`,
			details: { path },
		});
	}
	return join(root, ...segments);
}

/**
 * Whether the disk under `folder`, or under its nearest parent there, tells names apart by case: an entry in it is
 * looked up in the other case, which writes nothing. A folder with no entry that can tell is asked by its parents, as
 * long as they are on the same disk. Null when none can.
 */
async function tellsCase(folder: string): Promise<boolean | null> {
	try {
		for await (const { name } of await opendir(folder)) {
			const other = otherCase(name);
			if (other === name) continue;
			const [here, there] = await Promise.all([
				lstat(join(folder, name), { bigint: true }),
				lstat(join(folder, other), { bigint: true }).catch((error: unknown) => {
					if (errorCode(error) === "ENOENT") return null;
					throw error;
				}),
			]);
			return there === null || there.ino !== here.ino || there.dev !== here.dev;
		}
		const parent = dirname(folder);
		if (parent === folder) return null;
		const [own, above] = await Promise.all([lstat(folder), lstat(parent)]);
		return own.dev === above.dev ? tellsCase(parent) : null;
	} catch (error) {
		if (errorCode(error) === "ENOENT" && dirname(folder) !== folder)
			return tellsCase(dirname(folder));
		// Not allowed to look, or an entry gone meanwhile: the temporary folder tells.
		return null;
	}
}

/** `name` with each ASCII letter in the other case. */
function otherCase(name: string): string {
	return name.replace(/[A-Za-z]/g, (letter) =>
		letter < "a" ? letter.toLowerCase() : letter.toUpperCase(),
	);
}

/**
 * `dataFolder` holds the restore locks: `locks/restore-<16 hex>.lock`, named by the SHA-256 of the target's path. A
 * restore holds one from choosing its target to its last step, so two restores of one target never interleave.
 */
export function createRestoreFolders(
	dataFolder: string,
	/** The calls the commit's rename makes: with the held-file retry on Windows; tests pass their own. */
	{
		fileOps = nodeFileOps,
		platform,
	}: {
		readonly fileOps?: FileOps;
		/** The system whose rules for names hold; none: not Windows'. */
		readonly platform?: NodeJS.Platform;
	} = {},
): RestoreFolders {
	return {
		async names(target) {
			return {
				windows: platform === "win32",
				tellsApart: {
					case: await tellsCase(dirname(target)),
					// No disk of Windows or Linux normalises names, and the temporary folder asks the disk itself; macOS's
					// usually takes the two forms as one.
					normalization: platform === "darwin" ? null : true,
				},
			};
		},
		async withTargetLock(target, work) {
			const folder = join(dataFolder, "locks");
			try {
				await makeDataFolder(dataFolder);
				await mkdir(folder, { recursive: true, mode: 0o700 });
			} catch (error) {
				throw ioFailure("write", folder, error);
			}
			const name = createHash("sha256").update(resolve(target)).digest("hex").slice(0, 16);
			// A restore writes many files: another one of this target waits for it, longer than a write's lock.
			return withLock(join(folder, `restore-${name}.lock`), work, { timeoutMs: 30_000 });
		},
		async inspect(target): Promise<RestoreTargetState> {
			let info: Awaited<ReturnType<typeof lstat>>;
			try {
				info = await lstat(target);
			} catch (error) {
				if (errorCode(error) === "ENOENT") return { kind: "missing" };
				throw ioFailure("read", target, error);
			}
			if (!info.isDirectory()) return { kind: "other" };
			const entries: { path: string; kind: "file" | "other"; size: number }[] = [];
			const walk = async (folder: string, relative: string): Promise<void> => {
				let names: string[];
				try {
					names = await readdir(folder);
				} catch (error) {
					throw ioFailure("read", folder, error);
				}
				for (const name of names.sort()) {
					const path = join(folder, name);
					const rel = relative === "" ? name : `${relative}/${name}`;
					let each: Awaited<ReturnType<typeof lstat>>;
					try {
						each = await lstat(path);
					} catch (error) {
						throw ioFailure("read", path, error);
					}
					if (each.isDirectory()) await walk(path, rel);
					else entries.push({ path: rel, kind: each.isFile() ? "file" : "other", size: each.size });
				}
			};
			await walk(target, "");
			return { kind: "folder", entries };
		},
		async hash(target, path) {
			const file = inside(target, path);
			try {
				const handle = await openPlain(target, path);
				if (handle === null) return null;
				try {
					const hash = createHash("sha256");
					for await (const chunk of handle.createReadStream()) hash.update(chunk as Buffer);
					return hash.digest("hex");
				} finally {
					await handle.close().catch(() => undefined);
				}
			} catch (error) {
				const code = errorCode(error);
				if (code === "ENOENT" || code === "ELOOP" || code === "ENOTDIR") return null;
				throw ioFailure("read", file, error);
			}
		},
		async read(target, path, limit) {
			const file = inside(target, path);
			try {
				const handle = await openPlain(target, path);
				if (handle === null) return { kind: "missing" };
				try {
					const { size } = await handle.stat();
					if (size > limit) return { kind: "too_large", size };
					return { kind: "file", bytes: new Uint8Array(await handle.readFile()) };
				} finally {
					await handle.close().catch(() => undefined);
				}
			} catch (error) {
				const code = errorCode(error);
				if (code === "ENOENT" || code === "ELOOP" || code === "ENOTDIR") return { kind: "missing" };
				throw ioFailure("read", file, error);
			}
		},
		async clearLeftovers(target) {
			const parent = dirname(target);
			let names: string[];
			try {
				names = await readdir(parent);
			} catch (error) {
				if (errorCode(error) === "ENOENT") return 0;
				throw ioFailure("read", parent, error);
			}
			let removed = 0;
			for (const name of names) {
				if (!isLeftover(target, name)) continue;
				const path = join(parent, name);
				try {
					if (!(await lstat(path)).isDirectory()) continue;
					await rm(path, { recursive: true, force: true });
					removed += 1;
				} catch (error) {
					throw ioFailure("remove", path, error);
				}
			}
			return removed;
		},
		async stage(target): Promise<RestoreStaging> {
			const parent = dirname(target);
			try {
				await mkdir(parent, { recursive: true });
			} catch (error) {
				throw ioFailure("write", parent, error);
			}
			const root = join(parent, stagingName(target));
			try {
				await mkdir(root, { mode: 0o755 });
			} catch (error) {
				throw ioFailure("write", root, error);
			}
			return staging(root, target, fileOps);
		},
	};
}

function staging(root: string, target: string, ops: FileOps): RestoreStaging {
	const made = new Set<string>([root]);
	const ensureFolder = async (folder: string): Promise<void> => {
		if (made.has(folder)) return;
		await ensureFolder(dirname(folder));
		try {
			await mkdir(folder);
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw ioFailure("write", folder, error);
			if (!(await lstat(folder)).isDirectory()) throw ioFailure("write", folder, error);
		}
		made.add(folder);
	};
	return {
		path: root,
		async folder(path) {
			await ensureFolder(inside(root, path));
		},
		async file(path, bytes, modifiedAt) {
			const file = inside(root, path);
			await ensureFolder(dirname(file));
			try {
				const handle = await open(file, "wx", 0o666);
				try {
					await handle.writeFile(bytes);
					await handle.sync();
				} finally {
					await handle.close();
				}
				const at = new Date(modifiedAt);
				if (!Number.isNaN(at.getTime())) await utimes(file, at, at);
				return createHash("sha256")
					.update(await readFile(file))
					.digest("hex");
			} catch (error) {
				throw ioFailure("write", file, error);
			}
		},
		async tellsApart(kind) {
			// Two probe files whose names differ only in case, or only in normalisation: a volume that folds or
			// normalises names finds the second already there.
			const [a, b] = kind === "case" ? ["ShipFR-Probe", "shipfr-probe"] : ["probe-é", "probe-é"];
			const first = join(root, `.${a}`);
			const second = join(root, `.${b}`);
			try {
				const handle = await open(first, "wx", 0o600);
				await handle.close();
				try {
					const other = await open(second, "wx", 0o600);
					await other.close();
					return true;
				} catch (error) {
					if (errorCode(error) === "EEXIST") return false;
					throw error;
				}
			} catch (error) {
				throw ioFailure("write", root, error);
			} finally {
				await rm(first, { force: true }).catch(() => undefined);
				await rm(second, { force: true }).catch(() => undefined);
			}
		},
		async commit() {
			for (const folder of [...made].sort((x, y) => y.length - x.length)) {
				await syncFolder(folder, nodeFileOps);
			}
			// A rename replaces an empty folder: one made after the restore's check is refused here, at the last moment
			// (the target's restore lock keeps every other restore out; only another program could still race this).
			const there = await lstat(target).then(
				() => true,
				(error: unknown) => {
					if (errorCode(error) === "ENOENT") return false;
					throw ioFailure("read", target, error);
				},
			);
			if (there) {
				await rm(root, { recursive: true, force: true }).catch(() => undefined);
				return "exists";
			}
			try {
				// A rename never replaces a folder holding files (ENOTEMPTY or EEXIST), nor a file (ENOTDIR). On Windows it
				// is tried again while another program (a scanner) holds a file just written in the folder.
				await ops.rename(root, target);
			} catch (error) {
				const code = errorCode(error);
				if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOTDIR" || code === "EISDIR") {
					await rm(root, { recursive: true, force: true }).catch(() => undefined);
					return "exists";
				}
				throw ioFailure("write", target, error);
			}
			await syncFolder(dirname(target), nodeFileOps);
			return "committed";
		},
		async discard() {
			await rm(root, { recursive: true, force: true }).catch(async () => {
				await rmdir(root).catch(() => undefined);
			});
		},
	};
}
