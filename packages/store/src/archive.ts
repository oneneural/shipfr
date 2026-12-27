import {
	type BigIntStats,
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { copyFile, lstat, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { EXPORT_MAX_BYTES, EXPORT_MAX_ENTRIES, type ExportSkipReason } from "@shipfr/contracts";
import {
	type ArchiveEntry,
	type ArchiveOpen,
	type ArchiveSink,
	type ArchiveWriter,
	linkOutReason,
	PortFailure,
	type ShipfrEntry,
	type ShipfrFileRead,
	type ShipfrFilesReader,
	type ShipfrListing,
} from "@shipfr/core";
import { syncFolder, tempPath } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { linkOut } from "./project-links.ts";

// `shipfr export archive` (ADR 0025): reading every file under `.shipfr/`, and writing a zip archive with our own small
// writer on `node:zlib`. The writer holds what the archive needs and no more: deflate or stored entries, UTF-8 names,
// modification times, Unix modes; no ZIP64, encryption, data descriptors, comments or spanning.

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCK = constants.O_NONBLOCK ?? 0;
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);

export interface ShipfrFilesReaderOptions {
	/** Opens a file to read (`openSync`); tests pass one that follows a link, as Windows does, or that swaps the path. */
	readonly open?: (path: string, flags: number) => number;
	/** `LinkRules.places`, for a `.shipfr` that is a link. */
	readonly places?: readonly string[];
}

/** Reads `.shipfr/` for an archive. Reading never writes, creates or touches anything. */
export function createShipfrFilesReader({
	open: openFile = openSync,
	places = [],
}: ShipfrFilesReaderOptions = {}): ShipfrFilesReader {
	return {
		async listShipfrFiles(root): Promise<ShipfrListing> {
			const link = linkOut(root, join(root, ".shipfr"), { places });
			if (link !== null) return { kind: "unreadable", message: linkOutReason(link), link };
			const entries: ShipfrEntry[] = [];
			const walk = (folder: string, relative: string, top: boolean): string | null => {
				let names: string[];
				try {
					names = readdirSync(folder);
				} catch (error) {
					if (top && errorCode(error) === "ENOENT") return null;
					if (top) return reasonOf(error);
					entries.push({ path: relative, kind: "unreadable", size: 0, modifiedAt: EPOCH });
					return null;
				}
				for (const name of names.sort()) {
					// Editor lock files and ShipFR's own temporary files; a hidden folder is not entered.
					if (name.startsWith(".")) continue;
					const path = `${relative}/${name}`;
					let info: ReturnType<typeof lstatSync>;
					try {
						info = lstatSync(`${folder}${sep}${name}`);
					} catch (error) {
						if (NOT_THERE.has(errorCode(error) ?? "")) continue;
						entries.push({ path, kind: "unreadable", size: 0, modifiedAt: EPOCH });
						continue;
					}
					if (info.isDirectory()) {
						walk(`${folder}${sep}${name}`, path, false);
						continue;
					}
					entries.push({
						path,
						kind: info.isSymbolicLink() ? "symlink" : info.isFile() ? "file" : "other",
						size: info.size,
						modifiedAt: info.mtime.toISOString(),
					});
				}
				return null;
			};
			const failed = walk(join(root, ".shipfr"), ".shipfr", true);
			if (failed !== null) return { kind: "unreadable", message: failed };
			return { kind: "listed", entries: entries.sort((a, b) => compare(a.path, b.path)) };
		},

		async readShipfrFile(root, path, limit): Promise<ShipfrFileRead> {
			const segments = path.split("/");
			if (
				segments[0] !== ".shipfr" ||
				segments.length < 2 ||
				segments
					.slice(1)
					.some((segment) => segment === "" || segment.startsWith(".") || segment.includes("\\"))
			) {
				return { kind: "refused", reason: "missing" };
			}
			// No folder on the way, nor the file, may be a link. Windows has no O_NOFOLLOW, so each is checked before the
			// open, and again after it against what the open got: a link swapped in meanwhile is refused too.
			const paths = segments.map((_, index) => join(root, ...segments.slice(0, index + 1)));
			const before: BigIntStats[] = [];
			for (const [index, at] of paths.entries()) {
				const seen = lstatOf(at, index < paths.length - 1);
				if (seen.kind === "refused") return seen;
				before.push(seen.info);
			}
			let fd: number;
			try {
				fd = openFile(join(root, ...segments), constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
			} catch (error) {
				const code = errorCode(error);
				if (NOT_THERE.has(code ?? "")) return { kind: "refused", reason: "missing" };
				if (code === "ELOOP") return { kind: "refused", reason: "symlink" };
				return { kind: "refused", reason: "unreadable" };
			}
			try {
				const info = fstatSync(fd, { bigint: true });
				const changed = changedSince(before, paths, info);
				if (changed !== null) return { kind: "refused", reason: changed };
				if (!info.isFile()) return { kind: "refused", reason: "not_regular" };
				if (info.size > BigInt(limit)) return { kind: "refused", reason: "too_large" };
				const bytes = new Uint8Array(readFileSync(fd));
				if (bytes.length > limit) return { kind: "refused", reason: "too_large" };
				// A plain stat's time, as every other read gives it: Node rounds it to the millisecond, and cuts a bigint one,
				// which put a file changed in the last half millisecond of a second a second early in an archive.
				return { kind: "read", bytes, modifiedAt: fstatSync(fd).mtime.toISOString() };
			} catch {
				return { kind: "refused", reason: "unreadable" };
			} finally {
				closeSync(fd);
			}
		},
	};
}

/**
 * What `lstat` gives for one step of a `.shipfr/` path: a folder on the way, or the file at its end, or why it is
 * refused. A link is `symlink`, and is never opened.
 */
function lstatOf(
	path: string,
	folder: boolean,
):
	| { readonly kind: "seen"; readonly info: BigIntStats }
	| { readonly kind: "refused"; readonly reason: "missing" | ExportSkipReason } {
	let info: BigIntStats;
	try {
		info = lstatSync(path, { bigint: true });
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "refused", reason: "missing" };
		return { kind: "refused", reason: "unreadable" };
	}
	if (info.isSymbolicLink()) return { kind: "refused", reason: "symlink" };
	if (folder && !info.isDirectory()) return { kind: "refused", reason: "missing" };
	if (!folder && !info.isFile()) return { kind: "refused", reason: "not_regular" };
	return { kind: "seen", info };
}

/**
 * After the open: each step of the path again, and the open file, must be what `lstat` saw before it. A link there
 * now is `symlink`; anything else changed is `missing`, which the export reports as changed. Node has no `openat`, so
 * a folder can't be bound to the open itself: a folder swapped for a link and back around the open alone passes the
 * folders' check, and is refused because the open file is then not the one `lstat` saw.
 */
function changedSince(
	before: readonly BigIntStats[],
	paths: readonly string[],
	opened: BigIntStats,
): "missing" | "symlink" | null {
	for (const [index, at] of paths.entries()) {
		let now: BigIntStats;
		try {
			now = lstatSync(at, { bigint: true });
		} catch {
			return "missing";
		}
		if (now.isSymbolicLink()) return "symlink";
		const was = before[index];
		if (was === undefined || !sameFile(was, now)) return "missing";
	}
	const file = before[before.length - 1];
	return file !== undefined && sameFile(file, opened) ? null : "missing";
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
	return a.dev === b.dev && a.ino === b.ino;
}

/** The part of an open file the zip writer uses; tests pass one that fails (a full disk). */
export interface ZipHandle {
	write(bytes: Uint8Array): Promise<void>;
	sync(): Promise<void>;
	close(): Promise<void>;
}

export interface ZipWriterOptions {
	/** Creates the temporary file (`wx`) at `mode`; tests pass one whose writes fail. */
	readonly create?: (path: string, mode: number) => Promise<ZipHandle>;
	/** Puts the finished temporary file at the target without replacing one; tests pass one that fails. */
	readonly link?: (from: string, to: string) => Promise<void>;
	/** Opens a copied archive to flush it; tests pass one that refuses as Windows does. */
	readonly open?: (path: string, flags: string) => Promise<FlushHandle>;
}

/** The part of an open file the copy's flush uses. Node's `FileHandle` is one. */
interface FlushHandle {
	sync(): Promise<void>;
	close(): Promise<void>;
}

/**
 * Writes zip archives: entries go to a hidden temporary file beside the target as they come, and `commit` writes the
 * central directory, flushes the file and hard-links it to the target, which fails if a file is there, so a file is
 * never replaced. Where the volume has no hard links (FAT, exFAT, some network shares) the file is copied with
 * `COPYFILE_EXCL` instead. Any failure removes the temporary file.
 */
export function createZipWriter({
	create = nodeCreate,
	link = nodeFileOps.link,
	open: reopen = open,
}: ZipWriterOptions = {}): ArchiveWriter {
	return {
		async open(target, options = {}): Promise<ArchiveOpen> {
			if (await exists(target)) return { kind: "exists" };
			let real: string;
			try {
				real = join(await realpath(dirname(target)), basename(target));
			} catch (error) {
				throw ioFailure("write", target, error);
			}
			const temp = tempPath(target);
			let handle: ZipHandle;
			try {
				handle = await create(temp, options.private === true ? 0o600 : 0o644);
			} catch (error) {
				throw ioFailure("write", target, error);
			}
			return { kind: "opened", real, sink: zipSink(target, temp, handle, { link, reopen }) };
		},
	};
}

function zipSink(target: string, temp: string, handle: ZipHandle, place: Placing): ArchiveSink {
	const central: Uint8Array[] = [];
	let offset = 0;
	let entries = 0;
	let closed = false;

	const write = async (bytes: Uint8Array): Promise<void> => {
		if (offset + bytes.length > EXPORT_MAX_BYTES) throw tooLarge(target);
		try {
			await handle.write(bytes);
		} catch (error) {
			throw ioFailure("write", target, error);
		}
		offset += bytes.length;
	};
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		await handle.close().catch(() => undefined);
	};

	return {
		async add(entry: ArchiveEntry): Promise<void> {
			if (entries + 1 > EXPORT_MAX_ENTRIES) throw tooLarge(target);
			const encoded = encodeEntry(entry, offset);
			await write(encoded.local);
			if (encoded.data.length > 0) await write(encoded.data);
			central.push(encoded.central);
			entries += 1;
		},

		async commit() {
			const start = offset;
			for (const record of central) await write(record);
			await write(endRecord(entries, offset - start, start));
			try {
				await handle.sync();
			} catch (error) {
				await close();
				await unlink(temp).catch(() => undefined);
				throw ioFailure("write", target, error);
			}
			await close();
			try {
				await placeAt(temp, target, place);
			} catch (error) {
				await unlink(temp).catch(() => undefined);
				if (errorCode(error) === "EEXIST") return { kind: "exists" } as const;
				throw ioFailure("write", target, error);
			}
			await unlink(temp).catch(() => undefined);
			await syncFolder(dirname(target), nodeFileOps);
			return { kind: "written", bytes: offset } as const;
		},

		async abort(): Promise<void> {
			await close();
			await unlink(temp).catch(() => undefined);
		},
	};
}

/** How a finished archive is put at its target. */
interface Placing {
	readonly link: (from: string, to: string) => Promise<void>;
	readonly reopen: (path: string, flags: string) => Promise<FlushHandle>;
}

/** Hard-links the temporary file to the target; where the volume can't, copies it, never over a file. */
async function placeAt(temp: string, target: string, { link, reopen }: Placing): Promise<void> {
	try {
		await link(temp, target);
		return;
	} catch (error) {
		if (!NO_HARD_LINKS.has(errorCode(error) ?? "")) throw error;
	}
	try {
		await copyFile(temp, target, constants.COPYFILE_EXCL);
		// Opened to write, never written: Windows flushes a file only through a handle that may write it.
		const copied = await reopen(target, "r+");
		try {
			await copied.sync();
		} finally {
			await copied.close();
		}
	} catch (error) {
		// A copy that failed part way is ours (the name was free): remove it, so nothing half written is left.
		if (errorCode(error) !== "EEXIST") await unlink(target).catch(() => undefined);
		throw error;
	}
}

const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EXDEV"]);

async function nodeCreate(path: string, mode: number): Promise<ZipHandle> {
	const handle = await open(path, "wx", mode);
	// The umask can only narrow the mode; a private file is set to exactly 0600.
	if (mode === 0o600) await handle.chmod(0o600);
	return {
		write: async (bytes) => {
			let written = 0;
			while (written < bytes.length) {
				const { bytesWritten } = await handle.write(bytes, written, bytes.length - written, null);
				written += bytesWritten;
			}
		},
		sync: () => handle.sync(),
		close: () => handle.close(),
	};
}

/** One entry's local header and data, and its central directory record. */
function encodeEntry(
	entry: ArchiveEntry,
	offset: number,
): { local: Uint8Array; data: Uint8Array; central: Uint8Array } {
	const name = new TextEncoder().encode(entry.path);
	const folder = entry.bytes === null;
	const bytes = entry.bytes ?? new Uint8Array(0);
	const crc = folder ? 0 : crc32(bytes);
	const deflated = folder || bytes.length === 0 ? null : new Uint8Array(deflateRawSync(bytes));
	// Stored when deflate doesn't make it smaller, so an entry is never larger than its file.
	const method = deflated !== null && deflated.length < bytes.length ? 8 : 0;
	const data = method === 8 && deflated !== null ? deflated : bytes;
	const { time, date, unix } = timesOf(entry.modifiedAt);
	// The extended timestamp field (0x5455): the modification time in UTC seconds, which DOS time can't hold.
	const extra = new Uint8Array(9);
	const extraView = new DataView(extra.buffer);
	extraView.setUint16(0, 0x5455, true);
	extraView.setUint16(2, 5, true);
	extraView.setUint8(4, 1);
	extraView.setUint32(5, unix, true);
	const flags = 0x0800; // UTF-8 names

	const local = new Uint8Array(30 + name.length + extra.length);
	const l = new DataView(local.buffer);
	l.setUint32(0, 0x04034b50, true);
	l.setUint16(4, 20, true);
	l.setUint16(6, flags, true);
	l.setUint16(8, method, true);
	l.setUint16(10, time, true);
	l.setUint16(12, date, true);
	l.setUint32(14, crc, true);
	l.setUint32(18, data.length, true);
	l.setUint32(22, bytes.length, true);
	l.setUint16(26, name.length, true);
	l.setUint16(28, extra.length, true);
	local.set(name, 30);
	local.set(extra, 30 + name.length);

	const central = new Uint8Array(46 + name.length + extra.length);
	const c = new DataView(central.buffer);
	c.setUint32(0, 0x02014b50, true);
	c.setUint16(4, (3 << 8) | 20, true); // made by Unix, spec 2.0, so the modes below are read
	c.setUint16(6, 20, true);
	c.setUint16(8, flags, true);
	c.setUint16(10, method, true);
	c.setUint16(12, time, true);
	c.setUint16(14, date, true);
	c.setUint32(16, crc, true);
	c.setUint32(20, data.length, true);
	c.setUint32(24, bytes.length, true);
	c.setUint16(28, name.length, true);
	c.setUint16(30, extra.length, true);
	c.setUint16(32, 0, true);
	c.setUint16(34, 0, true);
	c.setUint16(36, 0, true);
	// A folder is mode 0755 with the MS-DOS folder bit; a file is 0644, or the entry's own mode (a backup's key, 0600).
	const fileMode = 0o100000 | ((entry.mode ?? 0o644) & 0o777);
	c.setUint32(38, folder ? ((0o040755 << 16) | 0x10) >>> 0 : (fileMode << 16) >>> 0, true);
	c.setUint32(42, offset, true);
	central.set(name, 46);
	central.set(extra, 46 + name.length);
	return { local, data, central };
}

function endRecord(entries: number, size: number, start: number): Uint8Array {
	const end = new Uint8Array(22);
	const view = new DataView(end.buffer);
	view.setUint32(0, 0x06054b50, true);
	view.setUint16(8, entries, true);
	view.setUint16(10, entries, true);
	view.setUint32(12, size, true);
	view.setUint32(16, start, true);
	return end;
}

/**
 * DOS time and date for an ISO time, in UTC (DOS time has no zone, and UTC gives the same bytes on every machine;
 * the extended field gives readers the exact time), and its Unix seconds. Before 1980 is 1980-01-01.
 */
function timesOf(iso: string): { time: number; date: number; unix: number } {
	const parsed = Date.parse(iso);
	const at = new Date(Number.isNaN(parsed) || parsed < DOS_EPOCH ? DOS_EPOCH : parsed);
	const year = Math.min(at.getUTCFullYear(), 2107);
	return {
		time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
		date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
		unix: Math.min(Math.floor(at.getTime() / 1000), 0xffff_ffff),
	};
}

const DOS_EPOCH = Date.UTC(1980, 0, 1);
const EPOCH = new Date(0).toISOString();

function tooLarge(target: string): PortFailure {
	return new PortFailure({
		code: "export.too_large",
		message: `The archive ${target} would hold more than a zip without ZIP64 can (65,535 entries or 4 GiB).`,
		hint: "Nothing was written. Copy the project folder with your own tools, or move large files out of its mounts.",
		details: { path: target },
	});
}

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return false;
		throw ioFailure("write", path, error);
	}
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
