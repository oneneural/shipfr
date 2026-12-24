import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	constants,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import type { ArchiveEntry, ArchiveSink } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createShipfrFilesReader, createZipWriter, type ZipHandle } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-315.2, ADR 0025: reading `.shipfr/` for an archive without following a link or writing anything, and our own zip
// writer: archives standard tools open, a target never replaced, and nothing left behind when a write fails.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function write(root: string, path: string, text: string | Uint8Array): void {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), text);
}

const has = (tool: string): boolean =>
	spawnSync(tool, ["--version"], { stdio: "ignore" }).error === undefined;
const UNZIP = spawnSync("unzip", ["-v"], { stdio: "ignore" }).error === undefined;
const BSDTAR = has("bsdtar");
const PYTHON = has("python3");

/** One entry as the central directory gives it, its data inflated and checked against its CRC. */
interface ReadEntry {
	readonly name: string;
	readonly bytes: Uint8Array;
	readonly method: number;
	readonly mode: number;
	readonly utf8: boolean;
	readonly unix: number | null;
}

/** A small zip reader, from the end of central directory record, checking each entry's local header and CRC. */
function readZip(zip: Uint8Array): ReadEntry[] {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	const end = zip.length - 22;
	expect(view.getUint32(end, true)).toBe(0x06054b50);
	const count = view.getUint16(end + 10, true);
	const size = view.getUint32(end + 12, true);
	let at = view.getUint32(end + 16, true);
	expect(at + size).toBe(end);
	const entries: ReadEntry[] = [];
	for (let i = 0; i < count; i++) {
		expect(view.getUint32(at, true)).toBe(0x02014b50);
		const flags = view.getUint16(at + 8, true);
		const method = view.getUint16(at + 10, true);
		const crc = view.getUint32(at + 16, true);
		const compressed = view.getUint32(at + 20, true);
		const plain = view.getUint32(at + 24, true);
		const nameLength = view.getUint16(at + 28, true);
		const extraLength = view.getUint16(at + 30, true);
		const mode = view.getUint32(at + 38, true) >>> 16;
		const offset = view.getUint32(at + 42, true);
		const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
		const extra = new DataView(zip.buffer, zip.byteOffset + at + 46 + nameLength, extraLength);
		const unix =
			extraLength >= 9 && extra.getUint16(0, true) === 0x5455 ? extra.getUint32(5, true) : null;
		expect(view.getUint32(offset, true)).toBe(0x04034b50);
		const localName = view.getUint16(offset + 26, true);
		const localExtra = view.getUint16(offset + 28, true);
		const start = offset + 30 + localName + localExtra;
		const data = zip.subarray(start, start + compressed);
		const bytes = method === 8 ? new Uint8Array(inflateRawSync(data)) : data;
		expect(bytes.length).toBe(plain);
		expect(crc32(bytes)).toBe(crc);
		entries.push({ name, bytes, method, mode, utf8: (flags & 0x0800) !== 0, unix });
		at += 46 + nameLength + extraLength + view.getUint16(at + 32, true);
	}
	return entries;
}

const ENTRIES: ArchiveEntry[] = [
	{
		path: "atlas/shipfr-export.json",
		bytes: encoder.encode('{"a":1}\n'),
		modifiedAt: "2026-12-01T10:00:00.000Z",
	},
	{ path: "atlas/.shipfr/", bytes: null, modifiedAt: "2026-12-01T10:00:00.000Z" },
	{
		path: "atlas/.shipfr/project.md",
		bytes: encoder.encode(`---\nschema_version: 1\n---\n${"Atlas plans trips. ".repeat(50)}\n`),
		modifiedAt: "2026-11-29T10:05:03.000Z",
	},
	{
		path: "atlas/docs/Café ünïcode.md",
		bytes: encoder.encode("# Café\n"),
		modifiedAt: "2026-12-01T10:00:00.000Z",
	},
	{ path: "atlas/docs/empty.md", bytes: new Uint8Array(0), modifiedAt: "2026-12-01T10:00:00.000Z" },
	// Incompressible bytes are stored, never made larger.
	{
		path: "atlas/docs/flow.png",
		bytes: new Uint8Array(randomBytes(300)),
		modifiedAt: "2026-12-01T10:00:00.000Z",
	},
];

async function writeArchive(target: string, entries = ENTRIES): Promise<void> {
	const opened = await createZipWriter().open(target);
	if (opened.kind !== "opened") throw new Error("exists");
	for (const entry of entries) await opened.sink.add(entry);
	expect(await opened.sink.commit()).toEqual({
		kind: "written",
		bytes: readFileSync(target).length,
	});
}

describe("createZipWriter", () => {
	it("writes entries a zip reader takes back: UTF-8 names, CRCs, deflate or stored, modes and times", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		await writeArchive(target);
		const read = readZip(new Uint8Array(readFileSync(target)));
		expect(read.map((e) => e.name)).toEqual(ENTRIES.map((e) => e.path));
		read.forEach((entry, i) => {
			expect(entry.bytes).toEqual(ENTRIES[i]?.bytes ?? new Uint8Array(0));
			expect(entry.utf8).toBe(true);
			expect(entry.unix).toBe(Math.floor(Date.parse(ENTRIES[i]?.modifiedAt ?? "") / 1000));
		});
		expect(read[1]?.mode).toBe(0o040755);
		expect(read[2]?.mode).toBe(0o100644);
		expect(read[2]?.method).toBe(8);
		expect(read[5]?.method).toBe(0);
		// Nothing else is left in the folder: the temporary file is gone.
		expect(readdirSync(folder)).toEqual(["atlas.zip"]);
	});

	it("gives the same bytes for the same entries", async () => {
		const folder = realpathSync(tempFolder());
		await writeArchive(join(folder, "a.zip"));
		await writeArchive(join(folder, "b.zip"));
		expect(readFileSync(join(folder, "a.zip"))).toEqual(readFileSync(join(folder, "b.zip")));
	});

	it.skipIf(!UNZIP)("is accepted by unzip -t, with the names and times it shows", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		await writeArchive(target);
		expect(execFileSync("unzip", ["-tq", target], { encoding: "utf8" })).toContain(
			"No errors detected",
		);
		const out = join(folder, "out");
		execFileSync("unzip", ["-q", target, "-d", out]);
		expect(readFileSync(join(out, "atlas/docs/Café ünïcode.md"), "utf8")).toBe("# Café\n");
		expect(readFileSync(join(out, "atlas/.shipfr/project.md"))).toEqual(
			Buffer.from(ENTRIES[2]?.bytes ?? []),
		);
	});

	it.skipIf(!BSDTAR)("is listed and unpacked by bsdtar (tar on macOS and Windows)", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		await writeArchive(target);
		const listed = execFileSync("bsdtar", ["-tf", target], { encoding: "utf8" });
		// The Mac's bsdtar prints names decomposed (NFD), whatever the archive holds; the first test checks its own names.
		expect(listed.normalize("NFC").trim().split("\n")).toEqual(ENTRIES.map((e) => e.path));
		const out = join(folder, "out");
		mkdirSync(out);
		execFileSync("bsdtar", ["-xf", target, "-C", out]);
		expect(readFileSync(join(out, "atlas/docs/flow.png"))).toEqual(
			Buffer.from(ENTRIES[5]?.bytes ?? []),
		);
	});

	it.skipIf(!PYTHON)("passes Python's zipfile test", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		await writeArchive(target);
		const result = spawnSync("python3", ["-I", "-m", "zipfile", "-t", target], {
			encoding: "utf8",
		});
		expect(result.status).toBe(0);
		// As JSON, which is ASCII: on Windows Python prints CRLF, and other characters in the system's code page.
		const names = spawnSync(
			"python3",
			[
				"-I",
				"-c",
				"import json, sys, zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))",
				target,
			],
			{ encoding: "utf8" },
		);
		expect(JSON.parse(names.stdout)).toEqual(ENTRIES.map((e) => e.path));
	});

	it("never replaces a file at the target", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		writeFileSync(target, "mine");
		expect(await createZipWriter().open(target)).toEqual({ kind: "exists" });
		expect(readFileSync(target, "utf8")).toBe("mine");
		expect(readdirSync(folder)).toEqual(["atlas.zip"]);
	});

	it("leaves a file that appeared at the target while it wrote, and removes its own", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		const opened = await createZipWriter().open(target);
		if (opened.kind !== "opened") throw new Error("exists");
		await opened.sink.add(ENTRIES[0] as ArchiveEntry);
		writeFileSync(target, "someone else's");
		expect(await opened.sink.commit()).toEqual({ kind: "exists" });
		expect(readFileSync(target, "utf8")).toBe("someone else's");
		expect(readdirSync(folder)).toEqual(["atlas.zip"]);
	});

	it("removes the temporary file when the disk is full, leaving no archive", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		let writes = 0;
		const writer = createZipWriter({
			create: async (path): Promise<ZipHandle> => {
				writeFileSync(path, "", { flag: "wx" });
				return {
					write: async (bytes) => {
						writes += 1;
						if (writes > 2) {
							throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
								code: "ENOSPC",
							});
						}
						writeFileSync(path, bytes, { flag: "a" });
					},
					sync: async () => undefined,
					close: async () => undefined,
				};
			},
		});
		const opened = await writer.open(target);
		if (opened.kind !== "opened") throw new Error("exists");
		const sink: ArchiveSink = opened.sink;
		let failure: unknown;
		try {
			for (const entry of ENTRIES) await sink.add(entry);
		} catch (error) {
			failure = error;
		}
		expect(failure).toBeInstanceOf(PortFailure);
		expect((failure as PortFailure).error).toMatchObject({
			code: "io.failure",
			details: { errno: "ENOSPC" },
		});
		await sink.abort();
		expect(readdirSync(folder)).toEqual([]);
	});

	it("copies the archive into place where the volume has no hard links, flushing the copy as Windows allows", async () => {
		const folder = realpathSync(tempFolder());
		const target = join(folder, "atlas.zip");
		const flushed: string[] = [];
		const writer = createZipWriter({
			link: async () => {
				throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
			},
			// Windows flushes a file only through a handle that may write it: a read-only one fails with EPERM.
			open: async (path, flags) => {
				const handle = await open(path, flags);
				return {
					sync: async () => {
						if (!/[+wa]/.test(flags)) {
							throw Object.assign(new Error("EPERM: operation not permitted, fsync"), {
								code: "EPERM",
							});
						}
						await handle.sync();
						flushed.push(path);
					},
					close: () => handle.close(),
				};
			},
		});
		const opened = await writer.open(target);
		if (opened.kind !== "opened") throw new Error("exists");
		for (const entry of ENTRIES) await opened.sink.add(entry);
		expect((await opened.sink.commit()).kind).toBe("written");
		expect(readZip(new Uint8Array(readFileSync(target))).length).toBe(ENTRIES.length);
		expect(readdirSync(folder)).toEqual(["atlas.zip"]);
		expect(flushed).toEqual([target]);
	});

	it("names the folder's real path, and fails with io.failure for a folder that isn't there", async () => {
		const folder = realpathSync(tempFolder());
		mkdirSync(join(folder, "real"));
		symlinkSync(join(folder, "real"), join(folder, "link"));
		const opened = await createZipWriter().open(join(folder, "link", "atlas.zip"));
		expect(opened.kind === "opened" ? opened.real : null).toBe(join(folder, "real", "atlas.zip"));
		if (opened.kind === "opened") await opened.sink.abort();
		expect(readdirSync(join(folder, "real"))).toEqual([]);
		await expect(
			createZipWriter().open(join(folder, "missing", "atlas.zip")),
		).rejects.toMatchObject({
			error: { code: "io.failure" },
		});
	});
});

describe("createShipfrFilesReader", () => {
	function project(): string {
		const root = realpathSync(tempFolder());
		write(root, ".shipfr/project.md", "---\nschema_version: 1\n---\n");
		write(root, ".shipfr/issues/ATL-1-a.md", "one");
		write(root, ".shipfr/issues/.ATL-1-a.md.123.abcd1234.tmp", "temporary");
		write(root, ".shipfr/issues/.#lock", "editor");
		write(root, ".shipfr/comments/ATL-1-c1.md", "comment");
		write(root, ".shipfr/.hidden/secret.md", "hidden folder");
		write(root, ".shipfr/notes/deep/todo.txt", "deep");
		write(root, "outside/secret.md", "outside the project");
		symlinkSync(join(root, "outside/secret.md"), join(root, ".shipfr/issues/ATL-2-link.md"));
		symlinkSync(join(root, "outside"), join(root, ".shipfr/linked"));
		return root;
	}

	it("lists every file under .shipfr/, a link listed and never followed, hidden names left out", async () => {
		const root = project();
		const before = snapshot(root);
		const listed = await createShipfrFilesReader().listShipfrFiles(root);
		expect(snapshot(root)).toStrictEqual(before);
		expect(listed.kind === "listed" ? listed.entries.map((e) => [e.path, e.kind]) : listed).toEqual(
			[
				[".shipfr/comments/ATL-1-c1.md", "file"],
				[".shipfr/issues/ATL-1-a.md", "file"],
				[".shipfr/issues/ATL-2-link.md", "symlink"],
				[".shipfr/linked", "symlink"],
				[".shipfr/notes/deep/todo.txt", "file"],
				[".shipfr/project.md", "file"],
			],
		);
	});

	it.skipIf(process.platform === "win32")("lists a pipe as other, and never opens it", async () => {
		const root = project();
		execFileSync("mkfifo", [join(root, ".shipfr/issues/pipe")]);
		const reader = createShipfrFilesReader();
		const listed = await reader.listShipfrFiles(root);
		expect(
			listed.kind === "listed" ? listed.entries.find((e) => e.path.endsWith("pipe"))?.kind : null,
		).toBe("other");
		expect(await reader.readShipfrFile(root, ".shipfr/issues/pipe", 100)).toEqual({
			kind: "refused",
			reason: "not_regular",
		});
	});

	it("reads a regular file's bytes, and refuses links, a path through a link, large files and odd paths", async () => {
		const root = project();
		const reader = createShipfrFilesReader();
		const before = snapshot(root);
		expect(await reader.readShipfrFile(root, ".shipfr/issues/ATL-1-a.md", 100)).toMatchObject({
			kind: "read",
			bytes: new Uint8Array(Buffer.from("one")),
		});
		expect(await reader.readShipfrFile(root, ".shipfr/issues/ATL-2-link.md", 100)).toEqual({
			kind: "refused",
			reason: "symlink",
		});
		expect(await reader.readShipfrFile(root, ".shipfr/linked/secret.md", 100)).toEqual({
			kind: "refused",
			reason: "symlink",
		});
		expect(await reader.readShipfrFile(root, ".shipfr/notes/deep/todo.txt", 3)).toEqual({
			kind: "refused",
			reason: "too_large",
		});
		for (const path of [
			".shipfr/issues/gone.md",
			"outside/secret.md",
			".shipfr/../outside/secret.md",
			".shipfr/.hidden/secret.md",
		]) {
			expect(await reader.readShipfrFile(root, path, 100)).toEqual({
				kind: "refused",
				reason: "missing",
			});
		}
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("gives a file's time rounded to the millisecond, as the listing and every other read do", async () => {
		const root = tempFolder();
		const path = ".shipfr/issues/ATL-1-a.md";
		write(root, path, "one");
		// The last half millisecond of a second: cut instead of rounded, it is a second early in an archive (SHIP-398).
		const at = Date.UTC(2026, 11, 12, 17, 1, 56) / 1000 + 0.9996;
		utimesSync(join(root, path), at, at);
		const reader = createShipfrFilesReader();
		const modifiedAt = "2026-12-12T17:01:57.000Z";
		expect(await reader.readShipfrFile(root, path, 100)).toMatchObject({
			kind: "read",
			modifiedAt,
		});
		expect(await reader.listShipfrFiles(root)).toMatchObject({ entries: [{ path, modifiedAt }] });
	});

	// Windows has no O_NOFOLLOW: an open there follows a link. These opens drop it, so the cases run on every system.
	const following = (path: string, flags: number): number =>
		openSync(path, flags & ~(constants.O_NOFOLLOW ?? 0));

	it("refuses a link and a path through one where the open follows links, as on Windows", async () => {
		const root = project();
		const reader = createShipfrFilesReader({ open: following });
		const before = snapshot(root);
		expect(await reader.readShipfrFile(root, ".shipfr/issues/ATL-2-link.md", 100)).toEqual({
			kind: "refused",
			reason: "symlink",
		});
		expect(await reader.readShipfrFile(root, ".shipfr/linked/secret.md", 100)).toEqual({
			kind: "refused",
			reason: "symlink",
		});
		expect(await reader.readShipfrFile(root, ".shipfr/issues/ATL-1-a.md", 100)).toMatchObject({
			kind: "read",
			bytes: new Uint8Array(Buffer.from("one")),
		});
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("refuses a file swapped for a link just before it is opened", async () => {
		const root = project();
		const file = join(root, ".shipfr/issues/ATL-1-a.md");
		const reader = createShipfrFilesReader({
			open: (path, flags) => {
				rmSync(file);
				symlinkSync(join(root, "outside/secret.md"), file);
				return following(path, flags);
			},
		});
		expect(await reader.readShipfrFile(root, ".shipfr/issues/ATL-1-a.md", 100)).toEqual({
			kind: "refused",
			reason: "symlink",
		});
	});

	it("refuses a path whose folder is swapped for a link just before the file is opened", async () => {
		const root = project();
		write(root, "outside/notes/deep/todo.txt", "outside the project");
		const folder = join(root, ".shipfr/notes");
		const reader = createShipfrFilesReader({
			open: (path, flags) => {
				renameSync(folder, join(root, "moved"));
				symlinkSync(join(root, "outside/notes"), folder);
				return following(path, flags);
			},
		});
		expect(await reader.readShipfrFile(root, ".shipfr/notes/deep/todo.txt", 100)).toEqual({
			kind: "refused",
			reason: "symlink",
		});
	});

	it("refuses a file replaced by another just before it is opened, as changed", async () => {
		const root = project();
		const file = join(root, ".shipfr/issues/ATL-1-a.md");
		const reader = createShipfrFilesReader({
			open: (path, flags) => {
				write(root, ".shipfr/issues/.next", "two");
				renameSync(join(root, ".shipfr/issues/.next"), file);
				return openSync(path, flags);
			},
		});
		expect(await reader.readShipfrFile(root, ".shipfr/issues/ATL-1-a.md", 100)).toEqual({
			kind: "refused",
			reason: "missing",
		});
	});

	it("lists a missing .shipfr/ as empty", async () => {
		const root = realpathSync(tempFolder());
		expect(await createShipfrFilesReader().listShipfrFiles(root)).toEqual({
			kind: "listed",
			entries: [],
		});
		expect(existsSync(join(root, ".shipfr"))).toBe(false);
	});
});
