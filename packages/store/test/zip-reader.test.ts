import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { crc32, createDeflateRaw, inflateRawSync } from "node:zlib";
import { EXPORT_FILE_MAX_BYTES } from "@shipfr/contracts";
import type { ArchiveEntry } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import {
	createZipWriter,
	openZip,
	openZipFile,
	type ZipArchive,
	type ZipReaderOptions,
	type ZipSource,
} from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";
import { type CraftEntry, craftZip, extraField } from "./zip-craft.ts";

// SHIP-345.2, ADR 0032 (restoring, step 1): the safe zip reader. It reads back what ShipFR's writer, `zip` and Python's
// `zipfile` make, with the same names, bytes and times; it refuses every unsafe archive with its reason and writes
// nothing; and it holds one entry at a time, never inflating past an entry's declared size.

const encoder = new TextEncoder();

const has = (tool: string, flag = "--version"): boolean =>
	spawnSync(tool, [flag], { stdio: "ignore" }).error === undefined;
const PYTHON = has("python3");
const ZIP = has("zip", "-v");
const BSDTAR = has("bsdtar");
const CI = process.env.CI !== undefined;
const NO_ZIP = ZIP
	? undefined
	: process.platform === "win32"
		? "Windows has no Info-ZIP zip"
		: CI
			? undefined
			: "Info-ZIP's zip is not installed";

/** Every entry's path, kind, size, time and bytes. */
async function readBack(
	archive: ZipArchive,
): Promise<{ path: string; kind: string; modifiedAt: string; bytes: Uint8Array }[]> {
	const read = [];
	for (const entry of archive.entries) {
		read.push({
			path: entry.path,
			kind: entry.kind,
			modifiedAt: entry.modifiedAt,
			bytes: await archive.read(entry, EXPORT_FILE_MAX_BYTES),
		});
	}
	return read;
}

/** Writes the archive to a new folder, opens it and reads every entry; returns the refusal, with the folder unchanged. */
async function refusal(
	zip: Uint8Array,
	options: ZipReaderOptions = {},
	limit = EXPORT_FILE_MAX_BYTES,
): Promise<Readonly<Record<string, unknown>> & { message: string }> {
	const folder = tempFolder();
	const path = join(folder, "backup.zip");
	writeFileSync(path, zip);
	const before = snapshot(folder);
	let failure: unknown = null;
	try {
		const archive = await openZipFile(path, options);
		try {
			for (const entry of archive.entries) await archive.read(entry, limit);
		} finally {
			await archive.close();
		}
	} catch (error) {
		failure = error;
	}
	expect(snapshot(folder)).toEqual(before);
	if (!(failure instanceof PortFailure)) throw new Error(`Not refused: ${String(failure)}`);
	expect(failure.error.code).toBe("restore.invalid_backup");
	return { ...failure.error.details, message: failure.error.message };
}

const file = (
	name: string | Uint8Array,
	text = "x\n",
	more: Partial<CraftEntry> = {},
): CraftEntry => ({
	name,
	data: encoder.encode(text),
	mode: 0o100644,
	...more,
});
const folderEntry = (name: string): CraftEntry => ({ name, mode: 0o040755 });

describe("reading back archives", () => {
	const ENTRIES: ArchiveEntry[] = [
		{ path: "atlas/", bytes: null, modifiedAt: "2026-12-01T10:00:00.000Z" },
		{
			path: "atlas/shipfr-export.json",
			bytes: encoder.encode('{"a":1}\n'),
			modifiedAt: "2026-12-01T10:00:01.000Z",
		},
		{ path: "atlas/.shipfr/", bytes: null, modifiedAt: "2026-12-01T10:00:00.000Z" },
		{
			path: "atlas/.shipfr/project.md",
			bytes: encoder.encode(`---\nschema_version: 1\n---\n${"Atlas plans trips. ".repeat(500)}\n`),
			modifiedAt: "2026-11-29T10:05:03.000Z",
		},
		{
			path: "atlas/docs/Café ünïcode.md",
			bytes: encoder.encode("# Café\n"),
			modifiedAt: "2026-12-01T10:00:00.000Z",
		},
		{
			path: "atlas/docs/empty.md",
			bytes: new Uint8Array(0),
			modifiedAt: "2026-11-30T00:00:01.000Z",
		},
		{
			path: "atlas/docs/flow.png",
			bytes: new Uint8Array(randomBytes(3000)),
			modifiedAt: "2026-12-01T23:59:59.000Z",
		},
		{
			path: "shipfr-backup/review.key",
			bytes: new Uint8Array(randomBytes(32)),
			modifiedAt: "2026-12-08T06:00:00.000Z",
		},
	];

	it("reads every entry ShipFR's writer makes: folders, empty, stored and deflated files, UTF-8 names, times", async () => {
		const folder = tempFolder();
		const target = join(folder, "atlas.zip");
		const opened = await createZipWriter().open(target);
		if (opened.kind !== "opened") throw new Error("exists");
		for (const entry of ENTRIES) await opened.sink.add(entry);
		await opened.sink.commit();

		const archive = await openZipFile(target, { topFolders: ["atlas", "shipfr-backup"] });
		try {
			expect(archive.topFolders).toEqual(["atlas", "shipfr-backup"]);
			expect(archive.collisions).toEqual([]);
			expect(archive.entries.map((e) => e.method)).toContain("deflate");
			expect(archive.entries.map((e) => e.method)).toContain("stored");
			expect(await readBack(archive)).toEqual(
				ENTRIES.map((entry) => ({
					path: entry.path,
					kind: entry.bytes === null ? "folder" : "file",
					modifiedAt: entry.modifiedAt,
					bytes: entry.bytes ?? new Uint8Array(0),
				})),
			);
		} finally {
			await archive.close();
		}
	});

	it("reads an archive of 2,000 entries, each by its own range", async () => {
		const folder = tempFolder();
		const target = join(folder, "many.zip");
		const opened = await createZipWriter().open(target);
		if (opened.kind !== "opened") throw new Error("exists");
		const entries = Array.from({ length: 2000 }, (_, i) => ({
			path: `atlas/.shipfr/issues/ATL-${i}.md`,
			bytes: encoder.encode(`issue ${i}\n`.repeat(i % 7)),
			modifiedAt: "2026-12-01T10:00:00.000Z",
		}));
		for (const entry of entries) await opened.sink.add(entry);
		await opened.sink.commit();
		const archive = await openZipFile(target);
		try {
			const read = await readBack(archive);
			expect(read.map((e) => e.path)).toEqual(entries.map((e) => e.path));
			const differs = read.findIndex(
				(e, i) => !Buffer.from(e.bytes).equals(entries[i]?.bytes ?? new Uint8Array()),
			);
			expect(differs).toBe(-1);
		} finally {
			await archive.close();
		}
	});

	/** A small project on disk, its files' times set to even seconds (DOS time's step). */
	function project(
		folder: string,
	): { path: string; bytes: Uint8Array | null; modifiedAt: string }[] {
		const files: { path: string; bytes: Uint8Array | null; modifiedAt: string }[] = [
			{ path: "atlas/", bytes: null, modifiedAt: "2026-12-01T10:00:00.000Z" },
			{ path: "atlas/.shipfr/", bytes: null, modifiedAt: "2026-12-01T10:00:02.000Z" },
			{
				path: "atlas/.shipfr/project.md",
				bytes: encoder.encode(
					`---\nschema_version: 1\n---\n${"Atlas plans trips. ".repeat(300)}\n`,
				),
				modifiedAt: "2026-11-29T10:05:04.000Z",
			},
			{ path: "atlas/docs/", bytes: null, modifiedAt: "2026-12-01T10:00:04.000Z" },
			{
				path: "atlas/docs/Café ünïcode.md",
				bytes: encoder.encode("# Café\n"),
				modifiedAt: "2026-12-01T10:00:06.000Z",
			},
			{
				path: "atlas/docs/empty.md",
				bytes: new Uint8Array(0),
				modifiedAt: "2026-12-02T11:30:08.000Z",
			},
			{
				path: "atlas/docs/flow.png",
				bytes: new Uint8Array(randomBytes(2000)),
				modifiedAt: "2026-12-03T23:59:58.000Z",
			},
		];
		for (const entry of files) {
			const path = join(folder, entry.path);
			if (entry.bytes === null) mkdirSync(path, { recursive: true });
			else writeFileSync(path, entry.bytes);
		}
		// Folders last, deepest first, so writing a file doesn't move a folder's time again.
		for (const entry of [...files].reverse()) {
			const at = new Date(entry.modifiedAt);
			utimesSync(join(folder, entry.path), at, at);
		}
		return files;
	}

	it.skipIf(!PYTHON)(
		"reads archives Python's zipfile makes, stored and deflated, with the same names, bytes and times",
		async () => {
			const folder = tempFolder();
			const files = project(folder);
			const target = join(folder, "python.zip");
			// ZipFile.write takes each file's time in local time; with TZ=UTC that is the UTC time ShipFR reads.
			const script = [
				"import sys, zipfile",
				"out, root = sys.argv[1], sys.argv[2]",
				"names = sys.argv[3:]",
				"with zipfile.ZipFile(out, 'w') as z:",
				"    for i, name in enumerate(names):",
				"        method = zipfile.ZIP_DEFLATED if i % 2 else zipfile.ZIP_STORED",
				"        z.write(root + '/' + name, name, compress_type=method)",
				"    info = zipfile.ZipInfo('atlas/docs/written.md', date_time=(2026, 12, 5, 8, 9, 10))",
				"    z.writestr(info, b'written by writestr\\n', compress_type=zipfile.ZIP_DEFLATED)",
				"    z.writestr(zipfile.ZipInfo('atlas/docs/deflated-empty.md', date_time=(2026, 12, 5, 8, 9, 12)), b'', compress_type=zipfile.ZIP_DEFLATED)",
			].join("\n");
			execFileSync("python3", ["-I", "-c", script, target, folder, ...files.map((f) => f.path)], {
				env: { ...process.env, TZ: "UTC" },
			});
			const archive = await openZipFile(target, { topFolders: ["atlas"] });
			try {
				expect(await readBack(archive)).toEqual([
					...files.map((f) => ({
						path: f.path,
						kind: f.bytes === null ? "folder" : "file",
						modifiedAt: f.modifiedAt,
						bytes: f.bytes ?? new Uint8Array(0),
					})),
					{
						path: "atlas/docs/written.md",
						kind: "file",
						modifiedAt: "2026-12-05T08:09:10.000Z",
						bytes: encoder.encode("written by writestr\n"),
					},
					{
						path: "atlas/docs/deflated-empty.md",
						kind: "file",
						modifiedAt: "2026-12-05T08:09:12.000Z",
						bytes: new Uint8Array(0),
					},
				]);
				expect(new Set(archive.entries.map((e) => e.method))).toEqual(
					new Set(["stored", "deflate"]),
				);
			} finally {
				await archive.close();
			}
		},
	);

	// Info-ZIP's `zip` is on Ubuntu's runners; a machine without it skips this locally, and CI fails without it, except
	// on Windows, whose runners don't have it.
	it.skipIf(NO_ZIP !== undefined)(
		skipped("reads archives zip makes, with the same names, bytes and times", NO_ZIP),
		async () => {
			if (!ZIP) throw new Error("zip isn't installed (CI needs it for this test)");
			const folder = tempFolder();
			let files = project(folder);
			const target = join(folder, "zip.zip");
			const zip = (): void => {
				execFileSync("zip", ["-q", "-r", target, "atlas"], {
					cwd: folder,
					env: { ...process.env, LC_ALL: "C.UTF-8", TZ: "UTC" },
				});
			};
			zip();
			if (process.platform === "darwin") {
				// The Mac's zip doesn't mark a name as UTF-8, so the reader refuses one outside ASCII, as data-folder.md
				// says. The rest reads back.
				expect(await refusal(readFileSync(target))).toMatchObject({
					reason: "unsafe_entry",
					problem: "name_encoding",
				});
				const ascii = (path: string): boolean => /^[\x20-\x7e]+$/.test(path);
				for (const f of files) if (!ascii(f.path)) rmSync(join(folder, f.path));
				files = files.filter((f) => ascii(f.path));
				// Removing the file moved its folder's time.
				const docs = new Date(files.find((f) => f.path === "atlas/docs/")?.modifiedAt ?? "");
				utimesSync(join(folder, "atlas/docs"), docs, docs);
				rmSync(target);
				zip();
			}
			const archive = await openZipFile(target, { topFolders: ["atlas"] });
			try {
				const read = await readBack(archive);
				const byPath = (a: { path: string }, b: { path: string }): number =>
					a.path < b.path ? -1 : 1;
				expect(read.sort(byPath)).toEqual(
					files
						.map((f) => ({
							path: f.path,
							kind: f.bytes === null ? "folder" : "file",
							modifiedAt: f.modifiedAt,
							bytes: f.bytes ?? new Uint8Array(0),
						}))
						.sort(byPath),
				);
			} finally {
				await archive.close();
			}
		},
	);

	it("reads an archive with a comment, and gives a DOS time as UTC when there is no extended time", async () => {
		// 2026-12-08 13:45:30: the date is (46 << 9) | (12 << 5) | 8, the time (13 << 11) | (45 << 5) | 15.
		const zip = craftZip(
			[
				file("atlas/a.md", "a\n", {
					dosDate: (46 << 9) | (12 << 5) | 8,
					dosTime: (13 << 11) | (45 << 5) | 15,
				}),
			],
			{
				comment: encoder.encode("made by hand"),
			},
		);
		const archive = await openZip(memory(zip));
		expect(archive.entries[0]?.modifiedAt).toBe("2026-12-08T13:45:30.000Z");
		expect(await archive.read(archive.entries[0] ?? fail(), 10)).toEqual(encoder.encode("a\n"));
	});

	it("reads a name from the Unicode path field when the name isn't flagged UTF-8", async () => {
		const raw = new Uint8Array([...encoder.encode("atlas/caf"), 0x82, ...encoder.encode(".md")]);
		const unicode = encoder.encode("atlas/café.md");
		const field = new Uint8Array(5 + unicode.length);
		field[0] = 1;
		new DataView(field.buffer).setUint32(1, crc32(raw), true);
		field.set(unicode, 5);
		const archive = await openZip(
			memory(craftZip([file(raw, "x\n", { flags: 0, extra: extraField(0x7075, field) })])),
		);
		expect(archive.entries[0]?.path).toBe("atlas/café.md");
	});

	it("lists names that collide when asked to, and still reads them", async () => {
		const nfd = "atlas/Cafe\u0301.md";
		const archive = await openZip(
			memory(
				craftZip([file("atlas/Doc.md"), file("atlas/doc.md"), file("atlas/Café.md"), file(nfd)]),
			),
			{ collisions: "list" },
		);
		expect(archive.collisions).toEqual([
			{ paths: [nfd, "atlas/Café.md"], kind: "normalization" },
			{ paths: ["atlas/Doc.md", "atlas/doc.md"], kind: "case" },
		]);
		expect((await readBack(archive)).length).toBe(4);
	});
});

describe("refusing unsafe archives", () => {
	const cases: {
		title: string;
		zip: () => Uint8Array;
		options?: ZipReaderOptions;
		reason: string;
		problem: string;
	}[] = [
		{
			title: "a file outside every top folder",
			zip: () => craftZip([file("x.md")]),
			reason: "unsafe_entry",
			problem: "outside_top",
		},
		{
			title: "an entry outside the named top folders",
			zip: () => craftZip([file("atlas/a.md"), file("other/x.md")]),
			options: { topFolders: ["atlas", "shipfr-backup"] },
			reason: "unsafe_entry",
			problem: "outside_top",
		},
		{
			title: "more top folders than allowed",
			zip: () => craftZip([file("atlas/a.md"), file("shipfr-backup/b.json"), file("third/c.md")]),
			options: { maxTopFolders: 2 },
			reason: "unsafe_entry",
			problem: "outside_top",
		},
		{
			title: "an absolute name",
			zip: () => craftZip([file("/etc/passwd")]),
			reason: "unsafe_entry",
			problem: "absolute",
		},
		{
			title: "a drive letter",
			zip: () => craftZip([file("C:/atlas/a.md")]),
			reason: "unsafe_entry",
			problem: "absolute",
		},
		{
			title: "a .. segment",
			zip: () => craftZip([file("atlas/../../x.md")]),
			reason: "unsafe_entry",
			problem: "dot_segment",
		},
		{
			title: "a . segment",
			zip: () => craftZip([file("atlas/./x.md")]),
			reason: "unsafe_entry",
			problem: "dot_segment",
		},
		{
			title: "a backslash",
			zip: () => craftZip([file("atlas\\..\\x.md")]),
			reason: "unsafe_entry",
			problem: "backslash",
		},
		{
			title: "an empty segment",
			zip: () => craftZip([file("atlas//x.md")]),
			reason: "unsafe_entry",
			problem: "empty_segment",
		},
		{
			title: "an empty name",
			zip: () => craftZip([file("")]),
			reason: "unsafe_entry",
			problem: "empty_segment",
		},
		{
			title: "a control character",
			zip: () => craftZip([file("atlas/a\u0000.md")]),
			reason: "unsafe_entry",
			problem: "control_character",
		},
		{
			title: "a symbolic link",
			zip: () => craftZip([file("atlas/link", "/etc/passwd", { mode: 0o120777 })]),
			reason: "unsafe_entry",
			problem: "symlink",
		},
		{
			title: "a symbolic link marked by another system",
			zip: () =>
				craftZip([file("atlas/link", "/etc/passwd", { mode: 0o120777, versionMadeBy: 20 })]),
			reason: "unsafe_entry",
			problem: "symlink",
		},
		{
			title: "a special file (a pipe)",
			zip: () => craftZip([file("atlas/fifo", "", { mode: 0o010644 })]),
			reason: "unsafe_entry",
			problem: "special_file",
		},
		{
			title: "a file marked as a folder",
			zip: () => craftZip([file("atlas/a.md", "x", { mode: 0o040755 })]),
			reason: "unsafe_entry",
			problem: "kind_mismatch",
		},
		{
			title: "a folder with data",
			zip: () => craftZip([{ name: "atlas/d/", data: encoder.encode("x") }]),
			reason: "unsafe_entry",
			problem: "folder_data",
		},
		{
			title: "a duplicate name",
			zip: () => craftZip([file("atlas/a.md", "one"), file("atlas/a.md", "two")]),
			reason: "unsafe_entry",
			problem: "duplicate",
		},
		{
			title: "a file and a folder of one name",
			zip: () => craftZip([file("atlas/a"), folderEntry("atlas/a/")]),
			reason: "unsafe_entry",
			problem: "duplicate",
		},
		{
			title: "an entry inside a file",
			zip: () => craftZip([file("atlas/a"), file("atlas/a/b.md")]),
			reason: "unsafe_entry",
			problem: "file_as_folder",
		},
		{
			title: "names that differ only in case",
			zip: () => craftZip([file("atlas/Doc.md"), file("atlas/doc.md")]),
			reason: "name_collision",
			problem: "case",
		},
		{
			title: "folders that differ only in case",
			zip: () => craftZip([file("atlas/Docs/a.md"), file("atlas/docs/b.md")]),
			reason: "name_collision",
			problem: "case",
		},
		{
			title: "names equal after NFC",
			zip: () => craftZip([file("atlas/Café.md"), file("atlas/Cafe\u0301.md")]),
			reason: "name_collision",
			problem: "normalization",
		},
		{
			title: "a name that isn't UTF-8",
			zip: () =>
				craftZip([file(new Uint8Array([...encoder.encode("atlas/caf"), 0x82]), "x", { flags: 0 })]),
			reason: "unsafe_entry",
			problem: "name_encoding",
		},
		{
			title: "a name flagged UTF-8 that isn't",
			zip: () => craftZip([file(new Uint8Array([...encoder.encode("atlas/"), 0xff, 0xfe]))]),
			reason: "unsafe_entry",
			problem: "name_encoding",
		},
		{
			title: "encryption",
			zip: () => craftZip([file("atlas/a.md", "x", { flags: 0x0801 })]),
			reason: "unsafe_entry",
			problem: "encrypted",
		},
		{
			title: "strong encryption",
			zip: () => craftZip([file("atlas/a.md", "x", { flags: 0x0840 })]),
			reason: "unsafe_entry",
			problem: "encrypted",
		},
		{
			title: "AES encryption (method 99)",
			zip: () => craftZip([file("atlas/a.md", "x", { method: 99 })]),
			reason: "unsafe_entry",
			problem: "encrypted",
		},
		{
			title: "an unsupported method (bzip2)",
			zip: () => craftZip([file("atlas/a.md", "x", { method: 12 })]),
			reason: "unsafe_entry",
			problem: "method",
		},
		{
			title: "a data descriptor",
			zip: () => craftZip([file("atlas/a.md", "x", { flags: 0x0808 })]),
			reason: "unsafe_entry",
			problem: "data_descriptor",
		},
		{
			title: "a ZIP64 extra field",
			zip: () =>
				craftZip([file("atlas/a.md", "x", { extra: extraField(0x0001, new Uint8Array(16)) })]),
			reason: "unsafe_entry",
			problem: "zip64",
		},
		{
			title: "a ZIP64 end locator",
			zip: () => craftZip([file("atlas/a.md")], { zip64Locator: true }),
			reason: "unsafe_entry",
			problem: "zip64",
		},
		{
			title: "a local header naming another file",
			zip: () => craftZip([file("atlas/a.md", "x", { local: { name: "atlas/../evil" } })]),
			reason: "unsafe_entry",
			problem: "header_mismatch",
		},
		{
			title: "a local header with another size",
			zip: () => craftZip([file("atlas/a.md", "x", { local: { size: 5 } })]),
			reason: "unsafe_entry",
			problem: "header_mismatch",
		},
		{
			title: "a local header with other flags",
			zip: () => craftZip([file("atlas/a.md", "x", { local: { flags: 0x0809 } })]),
			reason: "unsafe_entry",
			problem: "header_mismatch",
		},
		{
			title: "a stored entry with two sizes",
			zip: () => craftZip([file("atlas/a.md", "abc", { declaredSize: 2 })]),
			reason: "unsafe_entry",
			problem: "header_mismatch",
		},
		{
			title: "an entry declaring more than the largest file",
			zip: () =>
				craftZip([
					file("atlas/big.md", "x", { method: 8, declaredSize: EXPORT_FILE_MAX_BYTES + 1 }),
				]),
			reason: "too_large",
			problem: "over_cap",
		},
		{
			title: "more compressed data than its size can need",
			zip: () =>
				craftZip([file("atlas/a.md", "x", { method: 8, compressed: new Uint8Array(2000) })]),
			reason: "too_large",
			problem: "compressed_too_large",
		},
		{
			title: "data that inflates past its declared size",
			zip: () => craftZip([file("atlas/a.md", "x".repeat(5000), { method: 8, declaredSize: 100 })]),
			reason: "too_large",
			problem: "inflates_past_size",
		},
		{
			title: "a wrong CRC-32",
			zip: () => craftZip([file("atlas/a.md", "x", { declaredCrc: 1 })]),
			reason: "bad_checksum",
			problem: "crc",
		},
		{
			title: "damaged compressed data",
			zip: () =>
				craftZip([
					file("atlas/a.md", "x", {
						method: 8,
						declaredSize: 10,
						compressed: new Uint8Array([0xff, 0xff, 0xff]),
					}),
				]),
			reason: "bad_checksum",
			problem: "damaged_data",
		},
		{
			title: "less data than declared",
			zip: () => craftZip([file("atlas/a.md", "abc", { method: 8, declaredSize: 10 })]),
			reason: "bad_checksum",
			problem: "short_data",
		},
		{
			title: "bytes that aren't a zip",
			zip: () => new Uint8Array(randomBytes(500)),
			reason: "not_zip",
			problem: "no_end_record",
		},
		{
			title: "an empty file",
			zip: () => new Uint8Array(0),
			reason: "not_zip",
			problem: "no_end_record",
		},
		{
			title: "a cut-off archive",
			zip: () => craftZip([file("atlas/a.md")]).subarray(0, 40),
			reason: "not_zip",
			problem: "no_end_record",
		},
		{
			title: "data before the archive (a self-extractor)",
			zip: () =>
				new Uint8Array([
					...encoder.encode("#!/bin/sh\nexit 0\n"),
					...craftZip([file("atlas/a.md")]),
				]),
			reason: "not_zip",
			problem: "directory",
		},
		{
			title: "an end record counting other entries",
			zip: () => craftZip([file("atlas/a.md"), file("atlas/b.md")], { count: 1 }),
			reason: "not_zip",
			problem: "directory",
		},
		{
			title: "several disks",
			zip: () => craftZip([file("atlas/a.md")], { disk: 1 }),
			reason: "not_zip",
			problem: "multi_disk",
		},
		{
			title: "an entry whose local header isn't there",
			zip: () => craftZip([file("atlas/a.md"), file("atlas/b.md", "x", { at: 3 })]),
			reason: "not_zip",
			problem: "local_header",
		},
		{
			title: "overlapping entries (an entry inside another's data)",
			zip: () => {
				const inner = craftZip([file("atlas/inner.md", "hidden\n")]);
				const local = inner.subarray(0, 30 + "atlas/inner.md".length + "hidden\n".length);
				return craftZip([
					{ name: "atlas/outer.md", data: local, mode: 0o100644 },
					file("atlas/inner.md", "hidden\n", { at: 30 + "atlas/outer.md".length }),
				]);
			},
			reason: "not_zip",
			problem: "overlap",
		},
		{
			title: "a name 32,000 levels deep (r1's hostile name)",
			zip: () => craftZip([file(`atlas/${"a/".repeat(32_000)}f`)]),
			reason: "unsafe_entry",
			problem: "name_too_long",
		},
		{
			title: "a name of 65 levels",
			zip: () => craftZip([file(`atlas/${"a/".repeat(63)}f`)]),
			reason: "unsafe_entry",
			problem: "name_too_long",
		},
		{
			title: "a name over 1,024 bytes",
			zip: () => craftZip([file(`atlas/${"abcdefgh/".repeat(113)}f.md`)]),
			reason: "unsafe_entry",
			problem: "name_too_long",
		},
		{
			title: "a segment over 255 bytes",
			zip: () => craftZip([file(`atlas/${"é".repeat(128)}.md`)]),
			reason: "unsafe_entry",
			problem: "name_too_long",
		},
		{
			title: "a leading byte order mark",
			zip: () =>
				craftZip([file(new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("atlas/x.md")]))]),
			reason: "unsafe_entry",
			problem: "byte_order_mark",
		},
		{
			title: "a byte order mark inside a name",
			zip: () => craftZip([file("atlas/\ufeffx.md")]),
			reason: "unsafe_entry",
			problem: "byte_order_mark",
		},
		{
			title: "a C1 control character",
			zip: () => craftZip([file("atlas/a\u0085.md")]),
			reason: "unsafe_entry",
			problem: "control_character",
		},
		{
			title: "names that differ only in a final sigma",
			zip: () => craftZip([file("atlas/σασ.md"), file("atlas/σας.md")]),
			reason: "name_collision",
			problem: "case",
		},
	];

	for (const { title, zip, options, reason, problem } of cases) {
		it(`refuses ${title} (${reason}, ${problem}) and writes nothing`, async () => {
			const refused = await refusal(zip(), options);
			expect({ reason: refused.reason, problem: refused.problem }).toEqual({ reason, problem });
			expect(typeof refused.path).toBe("string");
		});
	}

	it("names the entry and the colliding pair", async () => {
		const refused = await refusal(craftZip([file("atlas/Doc.md"), file("atlas/doc.md")]));
		expect(refused).toMatchObject({
			path: "atlas/Doc.md",
			paths: ["atlas/Doc.md", "atlas/doc.md"],
		});
		expect(refused.message).toContain('"atlas/Doc.md" and "atlas/doc.md"');
	});

	it("never puts a control, bidi or invisible character from a name into a message", async () => {
		// The characters a message must never hold raw: C0 and C1 controls, bidi and invisible marks.
		const raw = {
			test: (text: string): boolean =>
				[...text].some((character) => {
					const code = character.codePointAt(0) ?? 0;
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
				}),
		};
		for (const name of [
			"atlas/\u202eevil.md",
			"atlas/\u2066x\u2069.md",
			"atlas/x\u200b.md",
			"atlas/del\u007f.md",
			"atlas/soft\u00adhyphen.md",
			"atlas/word\u2060joiner\u2064.md",
		]) {
			const refused = await refusal(craftZip([file(name), file(name)]));
			// A DEL is refused as a control character, the rest as duplicates: either way the message is clean.
			expect(refused).toMatchObject({ path: name });
			expect(["duplicate", "control_character"]).toContain(refused.problem);
			expect(raw.test(refused.message)).toBe(false);
		}
		const control = await refusal(craftZip([file("atlas/bell\u0007\u001b[31m.md")]));
		expect(control.problem).toBe("control_character");
		expect(raw.test(control.message)).toBe(false);
		expect(control.message).toContain("\\u0007\\u001b[31m");
		// The archive's own path is escaped too, C0 included; a Windows file name can hold no C0, so there it is a C1.
		const folder = tempFolder();
		const [name, escaped] =
			process.platform === "win32"
				? ["evil\u009b31m\u202e.zip", "evil\\u009b31m\\u202e.zip"]
				: ["evil\u001b[31m\u202e.zip", "evil\\u001b[31m\\u202e.zip"];
		const path = join(folder, name);
		writeFileSync(path, new Uint8Array(10));
		const failure = await openZipFile(path).catch((error: unknown) => error);
		expect((failure as PortFailure).error.details).toMatchObject({
			problem: "no_end_record",
			path,
		});
		expect(raw.test((failure as PortFailure).error.message)).toBe(false);
		expect((failure as PortFailure).error.message).toContain(escaped);
	});

	it("refuses a read whose limit isn't a whole number of bytes", async () => {
		const archive = await openZip(memory(craftZip([file("atlas/a.md")])));
		const entry = archive.entries[0] ?? fail();
		for (const limit of [Number.NaN, undefined, -1, 1.5, Number.POSITIVE_INFINITY]) {
			await expect(archive.read(entry, limit as number)).rejects.toThrow(TypeError);
		}
		expect(await archive.read(entry, 2)).toEqual(encoder.encode("x\n"));
	});

	it("refuses an entry over the caller's cap with the cap, before reading its data", async () => {
		const zip = craftZip([file("shipfr-backup/review.key", "k".repeat(33))]);
		const refused = await refusal(zip, {}, 32);
		expect(refused).toMatchObject({
			reason: "too_large",
			problem: "over_cap",
			path: "shipfr-backup/review.key",
			limit: 32,
		});
	});

	it.skipIf(!BSDTAR)(
		"refuses an archive bsdtar makes: its entries use data descriptors",
		async () => {
			const folder = tempFolder();
			mkdirSync(join(folder, "atlas"));
			writeFileSync(join(folder, "atlas", "a.md"), "a\n");
			const target = join(folder, "bsdtar.zip");
			execFileSync("bsdtar", ["-a", "-cf", target, "atlas"], { cwd: folder });
			expect(await refusal(new Uint8Array(readFileSync(target)))).toMatchObject({
				reason: "unsafe_entry",
				problem: "data_descriptor",
			});
		},
	);

	it.skipIf(process.platform === "win32")(
		"refuses a path that isn't a regular file, without blocking on a pipe",
		async () => {
			const folder = tempFolder();
			const pipe = join(folder, "pipe.zip");
			execFileSync("mkfifo", [pipe]);
			const failure = await openZipFile(pipe).catch((error: unknown) => error);
			expect(failure).toBeInstanceOf(PortFailure);
			expect((failure as PortFailure).error.details).toMatchObject({
				reason: "not_zip",
				problem: "not_a_file",
			});
		},
	);

	it("is io.failure for a file that isn't there", async () => {
		const failure = await openZipFile(join(tempFolder(), "gone.zip")).catch(
			(error: unknown) => error,
		);
		expect((failure as PortFailure).error.code).toBe("io.failure");
	});
});

/** A source over bytes in memory that records each read. */
function memory(zip: Uint8Array, reads: { position: number; length: number }[] = []): ZipSource {
	return {
		name: "memory.zip",
		size: zip.length,
		async read(position, length) {
			reads.push({ position, length });
			return zip.slice(position, position + length);
		},
		async close() {},
	};
}

function fail(): never {
	throw new Error("missing");
}

/** `size` zero bytes deflated, a megabyte at a time, so the test never holds them. */
async function deflatedZeros(size: number): Promise<Uint8Array> {
	const stream = createDeflateRaw();
	const chunks: Buffer[] = [];
	stream.on("data", (chunk: Buffer) => chunks.push(chunk));
	const done = new Promise<void>((resolve, reject) => {
		stream.on("end", resolve);
		stream.on("error", reject);
	});
	const zero = Buffer.alloc(1 << 20);
	for (let left = size; left > 0; left -= zero.length)
		stream.write(zero.subarray(0, Math.min(left, zero.length)));
	stream.end();
	await done;
	return new Uint8Array(Buffer.concat(chunks));
}

describe("hostile directories", () => {
	// Opening is linear in the directory's size whatever the names' depth: two keys per entry, then a sort. Before r1
	// it built every folder of every name, so 8,000 names 64 levels deep made about 475 MB of strings.
	const ENTRIES = 8000;
	const levels = Array.from({ length: 61 }, (_, l) => `level-${String(l).padStart(8, "0")}`).join(
		"/",
	);
	const deep = (i: number): string => `atlas/e${i}/${levels}/f.md`;
	// A collection forced before and after, so the numbers hold on a loaded machine: what opening keeps is the
	// entries and nothing per folder.
	setFlagsFromString("--expose-gc");
	const gc = runInNewContext("gc") as () => void;

	it("opens 8,000 names 64 levels deep keeping under 64 MiB of heap", async () => {
		const zip = craftZip(
			Array.from({ length: ENTRIES }, (_, i) => ({ name: deep(i), mode: 0o100644 })),
		);
		gc();
		const before = process.memoryUsage().heapUsed;
		const archive = await openZip(memory(zip));
		gc();
		const kept = process.memoryUsage().heapUsed - before;
		expect(archive.entries.length).toBe(ENTRIES);
		expect(archive.entries.every((entry, i) => entry.path === deep(i))).toBe(true);
		// The names alone are about 7.5 MB; each folder's path, which r1 built, would be about 240 MB more.
		expect(kept).toBeLessThan(64 * 1024 * 1024);
	}, 30_000);

	it("refuses r1's hostile archive (one name 32,000 levels deep) before splitting it into folders", async () => {
		const zip = craftZip([file(`atlas/${"a/".repeat(32_000)}f`)]);
		expect(zip.length).toBeLessThan(160 * 1024);
		const failure = await openZip(memory(zip)).catch((error: unknown) => error);
		expect((failure as PortFailure).error.details).toMatchObject({ problem: "name_too_long" });
		// The message quotes at most 200 characters of the name.
		expect((failure as PortFailure).error.message.length).toBeLessThan(400);
	});
});

describe("one entry at a time, never past its size", () => {
	it("refuses a central directory larger than the largest file before reading it", async () => {
		// An end record at the end of a 70 MiB source, giving a 65 MiB directory just before it.
		const size = 70 * 1024 * 1024;
		const directorySize = 65 * 1024 * 1024;
		const end = new Uint8Array(22);
		const view = new DataView(end.buffer);
		view.setUint32(0, 0x06054b50, true);
		view.setUint16(8, 1, true);
		view.setUint16(10, 1, true);
		view.setUint32(12, directorySize, true);
		view.setUint32(16, size - 22 - directorySize, true);
		const reads: number[] = [];
		const source: ZipSource = {
			name: "large.zip",
			size,
			async read(position, length) {
				reads.push(length);
				const bytes = new Uint8Array(length);
				if (position + length === size) bytes.set(end, length - 22);
				return bytes;
			},
			async close() {},
		};
		const failure = await openZip(source).catch((error: unknown) => error);
		expect((failure as PortFailure).error.details).toMatchObject({
			reason: "too_large",
			problem: "directory_too_large",
		});
		expect(reads).toEqual([22 + 0xffff]);
	});

	it("opens by reading only headers, and reads each entry by its own range, again on each read", async () => {
		const entries = Array.from({ length: 8 }, (_, i) => ({
			name: `atlas/blob-${i}.bin`,
			data: new Uint8Array(randomBytes(256 * 1024)),
			mode: 0o100644,
		}));
		const zip = craftZip(entries);
		const reads: { position: number; length: number }[] = [];
		const archive = await openZip(memory(zip, reads));
		const opening = reads.reduce((sum, read) => sum + read.length, 0);
		// The end record's search window, the directory and each local header: less than one entry's data.
		expect(opening).toBeLessThan(256 * 1024);

		for (const [i, entry] of archive.entries.entries()) {
			reads.length = 0;
			expect(await archive.read(entry, EXPORT_FILE_MAX_BYTES)).toEqual(entries[i]?.data);
			expect(reads).toEqual([{ position: expect.any(Number), length: 256 * 1024 }]);
		}
		// Nothing is kept: reading an entry again reads it again.
		reads.length = 0;
		await archive.read(archive.entries[0] ?? fail(), EXPORT_FILE_MAX_BYTES);
		expect(reads.length).toBe(1);
	});

	it("stops a bomb at its declared size: 64 MiB of zeros declared as 128 KiB is refused without inflating them", async () => {
		// Its compressed size (about 64 KiB) is one 128 KiB could need, so only inflating can tell.
		const bomb = await deflatedZeros(64 * 1024 * 1024);
		const zip = craftZip([
			file("atlas/bomb.md", "", { method: 8, compressed: bomb, declaredSize: 128 * 1024 }),
		]);
		// The reader's inflate, recorded: the cap it asks for, and how it ended.
		const calls: { input: number; maxOutputLength: number; ended: string }[] = [];
		const archive = await openZip(memory(zip), {
			inflate: (data, maxOutputLength) => {
				const call = { input: data.length, maxOutputLength, ended: "returned" };
				calls.push(call);
				try {
					return new Uint8Array(inflateRawSync(data, { maxOutputLength }));
				} catch (error) {
					call.ended = (error as { code?: string }).code ?? "threw";
					throw error;
				}
			},
		});
		const failure = await archive
			.read(archive.entries[0] ?? fail(), EXPORT_FILE_MAX_BYTES)
			.catch((error: unknown) => error);
		expect((failure as PortFailure).error.details).toMatchObject({
			reason: "too_large",
			problem: "inflates_past_size",
		});
		// One inflate of the whole compressed entry, capped at the declared size, stopped by zlib past it: no more
		// than 128 KiB and one 16 KiB output chunk was ever inflated, of the 64 MiB the data holds.
		expect(calls).toEqual([
			{ input: bomb.length, maxOutputLength: 128 * 1024, ended: "ERR_BUFFER_TOO_LARGE" },
		]);
	});

	it("refuses an entry declaring more than the largest file before reading any of its data", async () => {
		const bomb = await deflatedZeros(4 * 1024 * 1024);
		const zip = craftZip([
			file("atlas/a.md", "a\n"),
			file("atlas/huge.md", "", { method: 8, compressed: bomb, declaredSize: 0xffff_fffe }),
		]);
		const reads: { position: number; length: number }[] = [];
		const failure = await openZip(memory(zip, reads)).catch((error: unknown) => error);
		expect((failure as PortFailure).error.details).toMatchObject({
			reason: "too_large",
			problem: "over_cap",
			path: "atlas/huge.md",
		});
		// The end record's search window and the central directory: no local header, no data.
		expect(reads.length).toBe(2);
	});
});
