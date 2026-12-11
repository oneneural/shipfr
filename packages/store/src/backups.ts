import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
	BACKUP_MANIFEST_MAX_BYTES,
	BACKUP_MANIFEST_NAME,
	BACKUP_PART,
	BACKUPS_FOLDER,
} from "@shipfr/contracts";
import {
	type BackupFileRead,
	type BackupFolder,
	type BackupKeyReader,
	PortFailure,
} from "@shipfr/core";
import { errorCode, ioFailure } from "./io-failure.ts";
import { REVIEW_KEY_FILE } from "./review-key.ts";
import { makeDataFolder } from "./windows-acl.ts";

// Backups (ADR 0032): the data folder's `backups/`, and the review key read for a backup. The key's bytes leave this
// module only to be written into a backup's `review.key` entry: no message, error or detail here holds them.

/** The key's length: 32 random bytes, as the file holds them. */
const KEY_BYTES = 32;

/** The most of a file's end read to find the zip's central directory: its end record and the longest comment. */
const TAIL_BYTES = 22 + 0xffff;

/**
 * `backups/` in the data folder: made at mode 0700 by the first backup (an existing one with a looser or other mode is
 * set back to 0700), and listed by `backup list`.
 */
export function createBackupFolder(dataFolder: string): BackupFolder {
	const path = join(dataFolder, BACKUPS_FOLDER);
	return {
		path,
		async ensure(): Promise<string> {
			try {
				await makeDataFolder(dataFolder);
				await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
					if (errorCode(error) !== "EEXIST") throw error;
				});
				const info = await lstat(path);
				if (!info.isDirectory()) {
					throw new PortFailure({
						code: "io.failure",
						message: `${path} is not a folder, so no backup was written.`,
						hint: "Move it aside, then make the backup again.",
						details: { path },
					});
				}
				// The umask can only narrow a new folder's mode, and an existing one may be looser: always exactly 0700.
				if ((info.mode & 0o7777) !== 0o700) await chmod(path, 0o700);
				return await realpath(path);
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", path, error);
			}
		},
		async list(): Promise<readonly BackupFileRead[]> {
			let names: string[];
			try {
				names = await readdir(path);
			} catch (error) {
				if (errorCode(error) === "ENOENT") return [];
				throw ioFailure("read", path, error);
			}
			const files: BackupFileRead[] = [];
			for (const name of names.sort()) {
				if (name.startsWith(".") || !name.toLowerCase().endsWith(".zip")) continue;
				const file = join(path, name);
				let size: number;
				try {
					const info = await lstat(file);
					if (!info.isFile()) continue;
					size = info.size;
				} catch {
					continue;
				}
				files.push({ name, path: file, size, manifest: await readManifest(file) });
			}
			return files;
		},
	};
}

/** The review key for a backup: the same file and checks as the seals' (ADR 0026), read only, never made. */
export function createBackupKeyReader(dataFolder: string): BackupKeyReader {
	const path = join(dataFolder, REVIEW_KEY_FILE);
	return {
		async readKey() {
			let info: Awaited<ReturnType<typeof lstat>>;
			try {
				info = await lstat(path);
			} catch (error) {
				if (errorCode(error) === "ENOENT") return { kind: "none" } as const;
				throw ioFailure("read", path, error);
			}
			if (!info.isFile()) throw refused(path, "is not a regular file");
			let bytes: Buffer;
			try {
				bytes = await readFile(path);
			} catch (error) {
				throw ioFailure("read", path, error);
			}
			if (bytes.length !== KEY_BYTES) throw refused(path, `doesn't hold a ${KEY_BYTES}-byte key`);
			const keyId = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
			return { kind: "read", bytes: new Uint8Array(bytes), keyId } as const;
		},
	};
}

function refused(path: string, what: string): PortFailure {
	return new PortFailure({
		code: "io.failure",
		message: `${path} ${what}, so it can't go in a backup. Nothing was written.`,
		hint: "Make the backup with --no-review-key, or move the file aside.",
		details: { path },
	});
}

/**
 * `shipfr-backup/backup.json` of a zip ShipFR wrote, found through the central directory and read alone: at most
 * `BACKUP_MANIFEST_MAX_BYTES`, stored or deflated. Anything else is `unreadable` with why; nothing else is unpacked.
 */
async function readManifest(file: string): Promise<BackupFileRead["manifest"]> {
	const unreadable = (why: string): BackupFileRead["manifest"] => ({ kind: "unreadable", why });
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(file, "r");
	} catch {
		return unreadable("it can't be opened");
	}
	try {
		const { size } = await handle.stat();
		const read = async (at: number, length: number): Promise<Uint8Array | null> => {
			if (at < 0 || length < 0 || at + length > size) return null;
			const bytes = new Uint8Array(length);
			const { bytesRead } = await handle.read(bytes, 0, length, at);
			return bytesRead === length ? bytes : null;
		};
		const tailLength = Math.min(size, TAIL_BYTES);
		const tail = await read(size - tailLength, tailLength);
		if (tail === null) return unreadable("it is not a zip file");
		let end = -1;
		for (let i = tail.length - 22; i >= 0; i--) {
			if (u32(tail, i) === 0x06054b50) {
				end = i;
				break;
			}
		}
		if (end < 0) return unreadable("it is not a zip file");
		const entries = u16(tail, end + 10);
		const centralSize = u32(tail, end + 12);
		const centralAt = u32(tail, end + 16);
		const central = await read(centralAt, centralSize);
		if (central === null) return unreadable("its zip directory is damaged");
		const wanted = `${BACKUP_PART}/${BACKUP_MANIFEST_NAME}`;
		const decoder = new TextDecoder("utf-8", { fatal: false });
		let at = 0;
		for (let i = 0; i < entries; i++) {
			if (at + 46 > central.length || u32(central, at) !== 0x02014b50) {
				return unreadable("its zip directory is damaged");
			}
			const method = u16(central, at + 10);
			const compressed = u32(central, at + 20);
			const uncompressed = u32(central, at + 24);
			const nameLength = u16(central, at + 28);
			const extraLength = u16(central, at + 30);
			const commentLength = u16(central, at + 32);
			const localAt = u32(central, at + 42);
			const name = decoder.decode(central.subarray(at + 46, at + 46 + nameLength));
			at += 46 + nameLength + extraLength + commentLength;
			if (name !== wanted) continue;
			if (uncompressed > BACKUP_MANIFEST_MAX_BYTES || compressed > BACKUP_MANIFEST_MAX_BYTES) {
				return unreadable(`its ${BACKUP_MANIFEST_NAME} is too large`);
			}
			const local = await read(localAt, 30);
			if (local === null || u32(local, 0) !== 0x04034b50) {
				return unreadable("its zip entries are damaged");
			}
			const dataAt = localAt + 30 + u16(local, 26) + u16(local, 28);
			const data = await read(dataAt, compressed);
			if (data === null) return unreadable("its zip entries are damaged");
			if (method === 0) return { kind: "read", bytes: data };
			if (method !== 8)
				return unreadable(`its ${BACKUP_MANIFEST_NAME} is compressed in a way ShipFR doesn't read`);
			try {
				const bytes = inflateRawSync(data, { maxOutputLength: BACKUP_MANIFEST_MAX_BYTES });
				return { kind: "read", bytes: new Uint8Array(bytes) };
			} catch {
				return unreadable(`its ${BACKUP_MANIFEST_NAME} can't be inflated`);
			}
		}
		return unreadable(`it has no ${wanted}`);
	} catch {
		return unreadable("it can't be read");
	} finally {
		await handle.close().catch(() => undefined);
	}
}

function u16(bytes: Uint8Array, at: number): number {
	return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function u32(bytes: Uint8Array, at: number): number {
	return (u16(bytes, at) | (u16(bytes, at + 2) << 16)) >>> 0;
}
