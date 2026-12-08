import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { crc32, inflateRawSync } from "node:zlib";
import {
	BACKUP_NAME_MAX_BYTES,
	BACKUP_NAME_MAX_DEPTH,
	BACKUP_SEGMENT_MAX_BYTES,
	EXPORT_FILE_MAX_BYTES,
	EXPORT_MAX_BYTES,
	LIMIT_SPECS,
} from "@shipfr/contracts";
import { PortFailure } from "@shipfr/core";
import { ioFailure } from "./io-failure.ts";

/**
 * The largest file an archive may hold: the highest `limits.asset_bytes` (ADR 0033), so a backup made with a raised
 * limit is read on any machine. What a caller reads of an entry is its own cap.
 */
const ARCHIVED_FILE_MAX_BYTES = LIMIT_SPECS.asset_bytes.max;

// The safe zip reader a restore reads a backup with (SHIP-345.2, ADR 0032 "Restoring", step 1). It takes the zip subset
// ShipFR's writer makes (ADR 0025) and what `zip` and Python's `zipfile` make of the same: stored or deflated entries,
// UTF-8 names, no ZIP64, encryption or data descriptors. Opening checks every header and name and holds no entry's data;
// `read` reads one entry and inflates it no further than its declared size. It never writes, creates or touches a file.

/** Where the reader reads from: positional reads of a file, or of bytes in a test. */
export interface ZipSource {
	/** The archive's name in messages: its path. */
	readonly name: string;
	/** Its size in bytes. */
	readonly size: number;
	/** Reads `length` bytes at `position`; fewer only past the end. */
	read(position: number, length: number): Promise<Uint8Array>;
	close(): Promise<void>;
}

/** One entry as the central directory gives it, checked against its local header. */
export interface ZipEntry {
	/** The name as stored, `/`-separated; a folder's ends in `/`. */
	readonly path: string;
	readonly kind: "file" | "folder";
	/** The size it declares, which `read` never inflates beyond. */
	readonly size: number;
	readonly compressedSize: number;
	readonly method: "stored" | "deflate";
	readonly crc32: number;
	/** The extended timestamp (0x5455) when present, else the DOS time read as UTC, as ShipFR writes it. */
	readonly modifiedAt: string;
}

/** Two names a case-insensitive or normalising volume can't tell apart. */
export interface ZipNameCollision {
	readonly paths: readonly [string, string];
	/** `normalization`: equal after NFC; `case`: equal after case folding too. */
	readonly kind: "normalization" | "case";
}

export interface ZipArchive {
	/** Every entry, in central directory order. */
	readonly entries: readonly ZipEntry[];
	/** The top folders, in the order they first appear. */
	readonly topFolders: readonly string[];
	/** Names that collide under NFC or case folding, when `collisions: "list"`; with `refuse` this is always empty. */
	readonly collisions: readonly ZipNameCollision[];
	/**
	 * One entry's bytes, checked against its size and CRC-32. `limit` is the caller's cap for it (a manifest's size,
	 * an image's, 32 for a key); never more than the highest `limits.asset_bytes` (ADR 0033) is read either way.
	 */
	read(entry: ZipEntry, limit: number): Promise<Uint8Array>;
	close(): Promise<void>;
}

export interface ZipReaderOptions {
	/** The only top folders entries may be in. */
	readonly topFolders?: readonly string[];
	/** The most top folders there may be. */
	readonly maxTopFolders?: number;
	/** `refuse` (the default): names that collide are `name_collision`; `list`: the caller judges them. */
	readonly collisions?: "refuse" | "list";
	/** Inflates raw deflate data, stopping past `maxOutputLength` bytes; tests pass one that records each call. */
	readonly inflate?: (data: Uint8Array, maxOutputLength: number) => Uint8Array;
}

/** Why an archive is refused, as `details.reason` of `restore.invalid_backup` (ADR 0032). */
export type ZipRefusal =
	| "not_zip"
	| "unsafe_entry"
	| "too_large"
	| "bad_checksum"
	| "name_collision";

/** Opens a zip file read-only and checks it; the caller closes it. */
export async function openZipFile(
	path: string,
	options: ZipReaderOptions = {},
): Promise<ZipArchive> {
	const source = await fileSource(path);
	try {
		return await openZip(source, options);
	} catch (error) {
		await source.close().catch(() => undefined);
		throw error;
	}
}

/** Checks an archive's end record, central directory, local headers and names, holding no entry's data. */
export async function openZip(
	source: ZipSource,
	options: ZipReaderOptions = {},
): Promise<ZipArchive> {
	const refuse = refuser(source.name);
	if (source.size > EXPORT_MAX_BYTES) {
		throw refuse(
			"too_large",
			source.name,
			"archive_too_large",
			"is larger than a zip without ZIP64 holds",
		);
	}
	const end = await endRecord(source, refuse);
	// The directory is read whole, so it has a cap too: the largest file, as for a manifest.
	if (end.directorySize > EXPORT_FILE_MAX_BYTES) {
		throw refuse(
			"too_large",
			source.name,
			"directory_too_large",
			"has a central directory larger than ShipFR reads",
		);
	}
	const directory = await readAll(source, end.directoryAt, end.directorySize);
	if (directory.length < end.directorySize)
		throw refuse("not_zip", source.name, "truncated", "is cut short");

	const view = viewOf(directory);
	const parsed: Parsed[] = [];
	let at = 0;
	while (at < directory.length) {
		if (parsed.length === end.count) {
			throw refuse(
				"not_zip",
				source.name,
				"directory",
				"has a central directory that doesn't match its end record",
			);
		}
		const { record, next } = centralRecord(directory, view, at, source.name, refuse);
		parsed.push(record);
		at = next;
	}
	if (parsed.length !== end.count) {
		throw refuse(
			"not_zip",
			source.name,
			"directory",
			"has a central directory that doesn't match its end record",
		);
	}

	const collisions = checkNames(parsed, options, refuse);
	const inflate = options.inflate ?? inflateCapped;
	const first = collisions[0];
	if (first !== undefined && options.collisions !== "list") {
		throw refuse(
			"name_collision",
			first.paths[0],
			first.kind,
			`has the names ${quote(first.paths[0])} and ${quote(first.paths[1])}, which a ${first.kind === "case" ? "case-insensitive" : "normalising"} volume can't tell apart`,
			{ paths: first.paths },
		);
	}

	for (const record of parsed) await checkLocal(source, record, end.directoryAt, refuse);
	const ranges = [...parsed].sort((a, b) => a.offset - b.offset);
	for (let i = 1; i < ranges.length; i++) {
		const before = ranges[i - 1];
		const entry = ranges[i];
		if (before !== undefined && entry !== undefined && entry.offset < before.dataEnd) {
			throw refuse(
				"not_zip",
				entry.entry.path,
				"overlap",
				`has entries that overlap (${quote(entry.entry.path)})`,
			);
		}
	}

	const places = new Map<ZipEntry, Parsed>(parsed.map((record) => [record.entry, record]));
	const topFolders: string[] = [];
	for (const record of parsed) {
		const top = topOf(record.key);
		if (!topFolders.includes(top)) topFolders.push(top);
	}
	let closed = false;
	return {
		entries: parsed.map((record) => record.entry),
		topFolders,
		collisions,
		async read(entry, limit) {
			if (!Number.isSafeInteger(limit) || limit < 0) {
				throw new TypeError(
					`The limit for ${quote(entry.path)} must be a whole number of bytes, not ${String(limit)}.`,
				);
			}
			const record = places.get(entry);
			if (record === undefined)
				throw new Error(`The entry ${quote(entry.path)} isn't from this archive.`);
			if (closed) throw new Error(`The archive ${escapeText(source.name)} is closed.`);
			return readEntry(source, record, Math.min(limit, ARCHIVED_FILE_MAX_BYTES), refuse, inflate);
		},
		async close() {
			if (closed) return;
			closed = true;
			await source.close();
		},
	};
}

interface Parsed {
	readonly entry: ZipEntry;
	/** The path without a folder's trailing `/`. */
	readonly key: string;
	readonly rawName: Uint8Array;
	readonly flags: number;
	readonly methodCode: number;
	readonly offset: number;
	dataAt: number;
	dataEnd: number;
}

type Refuse = (
	reason: ZipRefusal,
	path: string,
	problem: string,
	what: string,
	extra?: Readonly<Record<string, unknown>>,
) => PortFailure;

function refuser(name: string): Refuse {
	return (reason, path, problem, what, extra) =>
		new PortFailure({
			code: "restore.invalid_backup",
			message: `The archive ${escapeText(name)} can't be read safely: it ${what}.`,
			hint: "Nothing was written. Check where the file came from, or make it again with ShipFR.",
			details: { reason, path, problem, ...extra },
		});
}

const END_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const MAX_COMMENT = 0xffff;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_UTF8 = 0x0800;
const FLAG_MASKED_HEADERS = 0x2000;
/** The flags a local header must share with its central record. */
const SHARED_FLAGS =
	FLAG_ENCRYPTED | FLAG_DATA_DESCRIPTOR | FLAG_STRONG_ENCRYPTION | FLAG_UTF8 | FLAG_MASKED_HEADERS;

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/** Finds the end of central directory record, whose comment must reach the end of the file exactly. */
async function endRecord(
	source: ZipSource,
	refuse: Refuse,
): Promise<{ count: number; directoryAt: number; directorySize: number }> {
	const tail = Math.min(source.size, END_SIZE + MAX_COMMENT);
	const start = source.size - tail;
	const bytes = await readAll(source, start, tail);
	const view = viewOf(bytes);
	for (let at = bytes.length - END_SIZE; at >= 0; at--) {
		if (view.getUint32(at, true) !== END_SIGNATURE) continue;
		if (at + END_SIZE + view.getUint16(at + 20, true) !== bytes.length) continue;
		const disk = view.getUint16(at + 4, true);
		const directoryDisk = view.getUint16(at + 6, true);
		const onDisk = view.getUint16(at + 8, true);
		const count = view.getUint16(at + 10, true);
		const directorySize = view.getUint32(at + 12, true);
		const directoryAt = view.getUint32(at + 16, true);
		if (
			(at >= 20 && view.getUint32(at - 20, true) === ZIP64_LOCATOR) ||
			directorySize === 0xffff_ffff
		) {
			throw refuse("unsafe_entry", source.name, "zip64", "uses ZIP64, which ShipFR doesn't read");
		}
		if (disk !== 0 || directoryDisk !== 0 || onDisk !== count) {
			throw refuse("not_zip", source.name, "multi_disk", "spans several disks");
		}
		if (directoryAt + directorySize !== start + at) {
			throw refuse(
				"not_zip",
				source.name,
				"directory",
				"has a central directory that isn't where its end record says",
			);
		}
		return { count, directoryAt, directorySize };
	}
	throw refuse("not_zip", source.name, "no_end_record", "isn't a zip archive");
}

/** One central directory record: its fields, name, extra fields and the checks that need no other record. */
function centralRecord(
	directory: Uint8Array,
	view: DataView,
	at: number,
	archive: string,
	refuse: Refuse,
): { record: Parsed; next: number } {
	if (at + 46 > directory.length || view.getUint32(at, true) !== CENTRAL_SIGNATURE) {
		throw refuse("not_zip", archive, "directory", "has a damaged central directory");
	}
	const flags = view.getUint16(at + 8, true);
	const methodCode = view.getUint16(at + 10, true);
	const dosTime = view.getUint16(at + 12, true);
	const dosDate = view.getUint16(at + 14, true);
	const crc = view.getUint32(at + 16, true);
	const compressedSize = view.getUint32(at + 20, true);
	const size = view.getUint32(at + 24, true);
	const nameLength = view.getUint16(at + 28, true);
	const extraLength = view.getUint16(at + 30, true);
	const commentLength = view.getUint16(at + 32, true);
	const diskStart = view.getUint16(at + 34, true);
	const external = view.getUint32(at + 38, true);
	const offset = view.getUint32(at + 42, true);
	const next = at + 46 + nameLength + extraLength + commentLength;
	if (next > directory.length)
		throw refuse("not_zip", archive, "directory", "has a damaged central directory");
	const rawName = directory.slice(at + 46, at + 46 + nameLength);
	const extras = extraFields(
		directory.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength),
	);
	if (extras === null) throw refuse("not_zip", archive, "extra_field", "has a damaged extra field");

	const path = decodeName(rawName, flags, extras);
	// Before the name is judged, so a message never quotes an undecodable name.
	if (path === null) {
		throw refuse("unsafe_entry", archive, "name_encoding", "has an entry name that isn't UTF-8");
	}
	const fail = (reason: ZipRefusal, problem: string, what: string): PortFailure =>
		refuse(reason, path, problem, `has the entry ${quote(path)}, which ${what}`);
	// Before any work on the name's folders, so that work stays linear in the directory's size. The caps are contracts',
	// which a backup applies when it is made (ADR 0032), so a backup ShipFR makes never fails here.
	const segments = (path.endsWith("/") ? path.slice(0, -1) : path).split("/");
	if (
		Buffer.byteLength(path) > BACKUP_NAME_MAX_BYTES ||
		segments.length > BACKUP_NAME_MAX_DEPTH ||
		segments.some((segment) => Buffer.byteLength(segment) > BACKUP_SEGMENT_MAX_BYTES)
	) {
		throw fail(
			"unsafe_entry",
			"name_too_long",
			`is longer than a name ShipFR restores (${BACKUP_NAME_MAX_BYTES} bytes, ${BACKUP_NAME_MAX_DEPTH} levels, ${BACKUP_SEGMENT_MAX_BYTES} bytes a level)`,
		);
	}

	if (
		compressedSize === 0xffff_ffff ||
		size === 0xffff_ffff ||
		offset === 0xffff_ffff ||
		diskStart === 0xffff ||
		extras.has(0x0001)
	) {
		throw fail("unsafe_entry", "zip64", "uses ZIP64, which ShipFR doesn't read");
	}
	if (diskStart !== 0) throw refuse("not_zip", path, "multi_disk", "spans several disks");
	if (
		(flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADERS)) !== 0 ||
		methodCode === 99
	) {
		throw fail("unsafe_entry", "encrypted", "is encrypted");
	}
	if ((flags & FLAG_DATA_DESCRIPTOR) !== 0) {
		throw fail(
			"unsafe_entry",
			"data_descriptor",
			"gives its sizes after its data (a data descriptor)",
		);
	}
	if (methodCode !== 0 && methodCode !== 8) {
		throw fail(
			"unsafe_entry",
			"method",
			`is compressed with method ${methodCode}; ShipFR reads stored and deflate`,
		);
	}

	const folder = path.endsWith("/");
	// The file type in the Unix mode, whichever system made the entry: a link or a device is never read.
	const type = (external >>> 16) & S_IFMT;
	if (type === S_IFLNK) throw fail("unsafe_entry", "symlink", "is a symbolic link");
	if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) {
		throw fail("unsafe_entry", "special_file", "is a special file");
	}
	if ((type === S_IFDIR && !folder) || (type === S_IFREG && folder)) {
		throw fail(
			"unsafe_entry",
			"kind_mismatch",
			"is named as one kind of entry and marked as another",
		);
	}
	if (folder && (size !== 0 || compressedSize !== 0)) {
		throw fail("unsafe_entry", "folder_data", "is a folder with data");
	}
	if (size > ARCHIVED_FILE_MAX_BYTES) {
		throw fail("too_large", "over_cap", `declares ${size} bytes, more than a file ShipFR archives`);
	}
	if (methodCode === 0 && compressedSize !== size) {
		throw fail("unsafe_entry", "header_mismatch", "is stored with two different sizes");
	}
	if (methodCode === 8 && compressedSize > deflateBound(size)) {
		throw fail(
			"too_large",
			"compressed_too_large",
			"holds more compressed data than its size can need",
		);
	}

	const record: Parsed = {
		entry: {
			path,
			kind: folder ? "folder" : "file",
			size,
			compressedSize,
			method: methodCode === 8 ? "deflate" : "stored",
			crc32: crc,
			modifiedAt: timeOf(extras.get(0x5455), dosTime, dosDate),
		},
		key: folder ? path.slice(0, -1) : path,
		rawName,
		flags,
		methodCode,
		offset,
		dataAt: 0,
		dataEnd: 0,
	};
	return { record, next };
}

/** The largest deflate stream `size` bytes can need: zlib's bound with room for any writer's stored blocks. */
function deflateBound(size: number): number {
	return size + (size >>> 3) + 1024;
}

/** An entry's extra fields by ID; null when they don't parse. */
function extraFields(bytes: Uint8Array): Map<number, Uint8Array> | null {
	const fields = new Map<number, Uint8Array>();
	const view = viewOf(bytes);
	let at = 0;
	while (at < bytes.length) {
		if (at + 4 > bytes.length) return null;
		const id = view.getUint16(at, true);
		const length = view.getUint16(at + 2, true);
		if (at + 4 + length > bytes.length) return null;
		if (!fields.has(id)) fields.set(id, bytes.subarray(at + 4, at + 4 + length));
		at += 4 + length;
	}
	return fields;
}

// `ignoreBOM` keeps a leading U+FEFF in the name, where the name checks refuse it, instead of dropping it unseen.
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The name as UTF-8: by flag bit 11, as ASCII, or from the Info-ZIP Unicode path field (0x7075) when it matches the
 * stored name's CRC. Anything else (a name in an old code page) is null.
 */
function decodeName(
	raw: Uint8Array,
	flags: number,
	extras: Map<number, Uint8Array>,
): string | null {
	try {
		if ((flags & FLAG_UTF8) !== 0 || raw.every((byte) => byte < 0x80)) return UTF8.decode(raw);
		const unicode = extras.get(0x7075);
		if (unicode !== undefined && unicode.length >= 5 && unicode[0] === 1) {
			if (viewOf(unicode).getUint32(1, true) === crc32(raw))
				return UTF8.decode(unicode.subarray(5));
		}
	} catch {
		return null;
	}
	return null;
}

/** The modification time: the extended timestamp's when it has one, else the DOS time as UTC. */
function timeOf(extended: Uint8Array | undefined, time: number, date: number): string {
	if (extended !== undefined && extended.length >= 5 && (extended[0] ?? 0) & 1) {
		return new Date(viewOf(extended).getUint32(1, true) * 1000).toISOString();
	}
	const month = (date >>> 5) & 15;
	const day = date & 31;
	const hours = time >>> 11;
	const minutes = (time >>> 5) & 63;
	const seconds = (time & 31) * 2;
	if (month < 1 || month > 12 || day < 1 || hours > 23 || minutes > 59 || seconds > 59) {
		return new Date(Date.UTC(1980, 0, 1)).toISOString();
	}
	return new Date(
		Date.UTC((date >>> 9) + 1980, month - 1, day, hours, minutes, seconds),
	).toISOString();
}

/** Every name check that looks at one name, then the top folders, then the tree of names. */
function checkNames(
	parsed: readonly Parsed[],
	options: ZipReaderOptions,
	refuse: Refuse,
): ZipNameCollision[] {
	const tops: string[] = [];
	for (const { entry, key } of parsed) {
		const path = entry.path;
		const segments = key.split("/");
		const fail = (problem: string, what: string): PortFailure =>
			refuse("unsafe_entry", path, problem, `has the entry ${quote(path)}, which ${what}`);
		if (path.includes("\\")) throw fail("backslash", "has a backslash");
		if (path.startsWith("/") || /^[A-Za-z]:/.test(path))
			throw fail("absolute", "is an absolute path");
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
		if (/[\u0000-\u001f\u007f-\u009f]/.test(path))
			throw fail("control_character", "has a control character");
		if (path.includes("\ufeff")) throw fail("byte_order_mark", "has a byte order mark (U+FEFF)");
		if (segments.some((segment) => segment === "." || segment === "..")) {
			throw fail("dot_segment", 'has a "." or ".." segment');
		}
		if (segments.some((segment) => segment === ""))
			throw fail("empty_segment", "has an empty segment");
		const top = topOf(key);
		if (entry.kind === "file" && segments.length === 1)
			throw fail("outside_top", "is outside every top folder");
		if (options.topFolders !== undefined && !options.topFolders.includes(top)) {
			throw fail("outside_top", "is outside the archive's top folders");
		}
		if (!tops.includes(top)) {
			tops.push(top);
			if (options.maxTopFolders !== undefined && tops.length > options.maxTopFolders) {
				throw fail(
					"outside_top",
					`is in a top folder beyond the ${options.maxTopFolders} it may have`,
				);
			}
		}
	}
	return checkOrder(parsed, refuse);
}

/** A path's first segment. */
function topOf(key: string): string {
	const slash = key.indexOf("/");
	return slash === -1 ? key : key.slice(0, slash);
}

/**
 * Duplicates, an entry inside a file and colliding names, found between neighbours once the names are sorted, so no
 * folder's path is ever built: memory is two keys per entry, and time is a sort. In each key `/` is NUL, which sorts
 * first (names never hold one), so a name is followed by every name inside it.
 */
function checkOrder(parsed: readonly Parsed[], refuse: Refuse): ZipNameCollision[] {
	const exact = parsed.map((record) => record.key.replaceAll("/", "\0"));
	const order = parsed.map((_, index) => index);
	order.sort((a, b) => compare(exact[a] ?? "", exact[b] ?? ""));
	for (let i = 1; i < order.length; i++) {
		const before = order[i - 1] ?? 0;
		const index = order[i] ?? 0;
		const entry = parsed[index]?.entry;
		const previous = parsed[before]?.entry;
		if (entry === undefined || previous === undefined) continue;
		const fail = (problem: string, what: string): PortFailure =>
			refuse(
				"unsafe_entry",
				entry.path,
				problem,
				`has the entry ${quote(entry.path)}, which ${what}`,
			);
		const key = exact[index] ?? "";
		const prior = exact[before] ?? "";
		if (key === prior) throw fail("duplicate", "is in the archive twice");
		if (previous.kind === "file" && key.startsWith(`${prior}\0`)) {
			throw fail("file_as_folder", `is inside ${quote(previous.path)}, which is a file`);
		}
	}

	// Folded the same way, two neighbours whose folded names share whole segments that differ as written collide there.
	const folded = parsed.map((record) => foldName(record.key).replaceAll("/", "\0"));
	order.sort(
		(a, b) => compare(folded[a] ?? "", folded[b] ?? "") || compare(exact[a] ?? "", exact[b] ?? ""),
	);
	const seen = new Set<string>();
	const collisions: ZipNameCollision[] = [];
	for (let i = 1; i < order.length; i++) {
		const a = order[i - 1] ?? 0;
		const b = order[i] ?? 0;
		const pair = collisionOf(
			exact[a] ?? "",
			exact[b] ?? "",
			sharedLevels(folded[a] ?? "", folded[b] ?? ""),
		);
		if (pair === null) continue;
		const paths = pair.map((key) => key.replaceAll("\0", "/")).sort(compare) as [string, string];
		const id = paths.join("\0");
		if (seen.has(id)) continue;
		seen.add(id);
		collisions.push({
			paths,
			kind: paths[0].normalize("NFC") === paths[1].normalize("NFC") ? "normalization" : "case",
		});
	}
	return collisions.sort(
		(x, y) => compare(x.paths[0], y.paths[0]) || compare(x.paths[1], y.paths[1]),
	);
}

/** How many whole segments two NUL-separated keys share from the start. */
function sharedLevels(a: string, b: string): number {
	let levels = 0;
	const length = Math.min(a.length, b.length);
	let i = 0;
	for (; i < length && a.charCodeAt(i) === b.charCodeAt(i); i++)
		if (a.charCodeAt(i) === 0) levels++;
	// Equal up to where one ends: that segment is shared too when the other ends or goes on into a folder there.
	if (
		i === length &&
		(i === a.length || a.charCodeAt(i) === 0) &&
		(i === b.length || b.charCodeAt(i) === 0)
	) {
		levels++;
	}
	return levels;
}

/** The first of the first `levels` segments where two keys differ as written: their paths to it, or null. */
function collisionOf(a: string, b: string, levels: number): [string, string] | null {
	let startA = 0;
	let startB = 0;
	for (let level = 0; level < levels; level++) {
		const endA = segmentEnd(a, startA);
		const endB = segmentEnd(b, startB);
		if (endA - startA !== endB - startB || !a.startsWith(b.slice(startB, endB), startA)) {
			return [a.slice(0, endA), b.slice(0, endB)];
		}
		startA = endA + 1;
		startB = endB + 1;
	}
	return null;
}

function segmentEnd(key: string, start: number): number {
	const end = key.indexOf("\0", start);
	return end === -1 ? key.length : end;
}

/**
 * A name as a case-insensitive, normalising volume may see it: NFC, then upper and lower case, which folds final
 * sigma and the like. It may count two names as one where a volume wouldn't (`ß` and `ss`), never the other way.
 */
function foldName(name: string): string {
	return name.normalize("NFC").toUpperCase().toLowerCase();
}

/** A name for a message: in JSON quotes, cut at 200 characters, with no control, bidi or invisible character raw. */
function quote(name: string): string {
	return escapeText(JSON.stringify(name.length > 200 ? `${name.slice(0, 200)}…` : name));
}

/**
 * Escapes, as `\uXXXX`, every character a terminal could act on or a reader couldn't see: C0 and C1 controls, DEL,
 * bidi marks and invisible ones. Used on names (after JSON.stringify) and on the archive's own path.
 */
function escapeText(text: string): string {
	let escaped = "";
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		escaped += hidden(code) ? `\\u${code.toString(16).padStart(4, "0")}` : character;
	}
	return escaped;
}

function hidden(code: number): boolean {
	return (
		code < 0x20 ||
		(code >= 0x7f && code <= 0x9f) ||
		code === 0xad ||
		code === 0x061c ||
		(code >= 0x200b && code <= 0x200f) ||
		(code >= 0x2028 && code <= 0x202e) ||
		(code >= 0x2060 && code <= 0x2069) ||
		code === 0xfeff
	);
}

/** Reads an entry's local header: it must agree with the central record, and its data must end before the directory. */
async function checkLocal(
	source: ZipSource,
	record: Parsed,
	directoryAt: number,
	refuse: Refuse,
): Promise<void> {
	const { entry } = record;
	const header = await readAll(source, record.offset, 30);
	const view = viewOf(header);
	if (header.length < 30 || view.getUint32(0, true) !== LOCAL_SIGNATURE) {
		throw refuse(
			"not_zip",
			entry.path,
			"local_header",
			`has no local header for ${quote(entry.path)}`,
		);
	}
	const nameLength = view.getUint16(26, true);
	const extraLength = view.getUint16(28, true);
	const name = await readAll(source, record.offset + 30, nameLength);
	const mismatch =
		(view.getUint16(6, true) & SHARED_FLAGS) !== (record.flags & SHARED_FLAGS) ||
		view.getUint16(8, true) !== record.methodCode ||
		view.getUint32(14, true) !== entry.crc32 ||
		view.getUint32(18, true) !== entry.compressedSize ||
		view.getUint32(22, true) !== entry.size ||
		!sameBytes(name, record.rawName);
	if (mismatch) {
		throw refuse(
			"unsafe_entry",
			entry.path,
			"header_mismatch",
			`has the entry ${quote(entry.path)}, whose local header differs from its central record`,
		);
	}
	record.dataAt = record.offset + 30 + nameLength + extraLength;
	record.dataEnd = record.dataAt + entry.compressedSize;
	if (record.dataEnd > directoryAt) {
		throw refuse(
			"not_zip",
			entry.path,
			"overlap",
			`has the entry ${quote(entry.path)} running into the central directory`,
		);
	}
}

/** One entry's bytes: read by its range, inflated to at most its declared size, and checked. */
async function readEntry(
	source: ZipSource,
	record: Parsed,
	cap: number,
	refuse: Refuse,
	inflate: (data: Uint8Array, maxOutputLength: number) => Uint8Array,
): Promise<Uint8Array> {
	const { entry } = record;
	const fail = (
		reason: ZipRefusal,
		problem: string,
		what: string,
		extra?: Record<string, unknown>,
	): PortFailure =>
		refuse(reason, entry.path, problem, `has the entry ${quote(entry.path)}, which ${what}`, extra);
	if (entry.kind === "folder") return new Uint8Array(0);
	if (entry.size > cap) {
		throw fail(
			"too_large",
			"over_cap",
			`declares ${entry.size} bytes, more than the ${cap} it may have`,
			{
				limit: cap,
			},
		);
	}
	const data = await readAll(source, record.dataAt, entry.compressedSize);
	if (data.length < entry.compressedSize)
		throw refuse("not_zip", source.name, "truncated", "is cut short");
	let bytes: Uint8Array;
	if (record.methodCode === 0) bytes = data;
	else {
		try {
			// Inflating stops as soon as the output passes the declared size: a bomb is never expanded.
			bytes = inflate(data, Math.max(entry.size, 1));
		} catch (error) {
			if (
				error instanceof RangeError &&
				(error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE"
			) {
				throw fail(
					"too_large",
					"inflates_past_size",
					`inflates past the ${entry.size} bytes it declares`,
				);
			}
			throw fail("bad_checksum", "damaged_data", "has damaged compressed data");
		}
	}
	if (bytes.length > entry.size) {
		throw fail(
			"too_large",
			"inflates_past_size",
			`inflates past the ${entry.size} bytes it declares`,
		);
	}
	if (bytes.length < entry.size)
		throw fail("bad_checksum", "short_data", "is shorter than it declares");
	if (crc32(bytes) !== entry.crc32) throw fail("bad_checksum", "crc", "doesn't match its CRC-32");
	return bytes;
}

/** `inflateRawSync`, which stops as soon as its output passes `maxOutputLength` (`ERR_BUFFER_TOO_LARGE`). */
function inflateCapped(data: Uint8Array, maxOutputLength: number): Uint8Array {
	return new Uint8Array(inflateRawSync(data, { maxOutputLength }));
}

/** A file opened read-only, never following it if it is a pipe or device: only a regular file is read. */
async function fileSource(path: string): Promise<ZipSource> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
	} catch (error) {
		throw ioFailure("read", path, error);
	}
	try {
		const info = await handle.stat();
		if (!info.isFile()) {
			throw refuser(path)("not_zip", path, "not_a_file", "isn't a regular file");
		}
		return {
			name: path,
			size: info.size,
			async read(position, length) {
				const buffer = new Uint8Array(length);
				let filled = 0;
				while (filled < length) {
					const { bytesRead } = await handle.read(
						buffer,
						filled,
						length - filled,
						position + filled,
					);
					if (bytesRead === 0) break;
					filled += bytesRead;
				}
				return filled === length ? buffer : buffer.subarray(0, filled);
			},
			close: () => handle.close(),
		};
	} catch (error) {
		await handle.close().catch(() => undefined);
		if (error instanceof PortFailure) throw error;
		throw ioFailure("read", path, error);
	}
}

async function readAll(source: ZipSource, position: number, length: number): Promise<Uint8Array> {
	if (length === 0) return new Uint8Array(0);
	if (position >= source.size) return new Uint8Array(0);
	return source.read(position, Math.min(length, source.size - position));
}

function viewOf(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
