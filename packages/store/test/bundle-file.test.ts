import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUNDLE_MAX_BYTES, DEFAULT_LIMITS } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createBundleReader } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-293.2, ADR 0019: the import reads a bundle file read-only, and names its revision over the bundle and every file
// under files/ beside it, never through a symbolic link.

function write(root: string, path: string, text: string): void {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), text);
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const revision = (entries: [string, string][]): string =>
	`sha256:${createHash("sha256")
		.update(entries.map(([path, text]) => `${path}\n${sha(text)}\n`).join(""))
		.digest("hex")}`;

const BUNDLE = '{"shipfr_import":1,"source":{"name":"tickets"}}\n';

describe("createBundleReader", () => {
	it("reads a folder's bundle.jsonl and hashes files/ into the revision, writing nothing", async () => {
		const root = realpathSync(tempFolder());
		write(root, "export/bundle.jsonl", BUNDLE);
		write(root, "export/files/a.png", "A");
		write(root, "export/files/deep/b.pdf", "B");
		write(root, "export/notes.txt", "not part of the bundle");
		const before = snapshot(root);
		const read = await createBundleReader().readBundle(root, "export");
		expect(snapshot(root)).toStrictEqual(before);
		expect(read).toStrictEqual({
			kind: "read",
			path: join(root, "export", "bundle.jsonl"),
			bytes: new Uint8Array(Buffer.from(BUNDLE)),
			files: 2,
			skipped: [],
			revision: revision([
				["bundle.jsonl", BUNDLE],
				["files/a.png", "A"],
				["files/deep/b.pdf", "B"],
			]),
		});
	});

	it("reads one CSV or JSON file, its revision over that file alone; a folder or nothing there is refused (SHIP-293.4)", async () => {
		const root = realpathSync(tempFolder());
		write(root, "ops/export.csv", "Ticket,Summary\n");
		write(root, "ops/files/a.png", "A");
		const before = snapshot(root);
		const reader = createBundleReader();
		const read = await reader.readFile(root, "ops/export.csv");
		expect(snapshot(root)).toStrictEqual(before);
		expect(read).toStrictEqual({
			kind: "read",
			path: join(root, "ops", "export.csv"),
			bytes: new Uint8Array(Buffer.from("Ticket,Summary\n")),
			files: 0,
			skipped: [],
			revision: revision([["export.csv", "Ticket,Summary\n"]]),
		});
		expect(await reader.readFile(root, "ops")).toStrictEqual({
			kind: "unreadable",
			message: "it is a folder; give the file itself",
		});
		expect(await reader.readFile(root, "ops/none.csv")).toStrictEqual({ kind: "missing" });
	});

	it("reads a bundle file of any name; its revision names it as it is", async () => {
		const root = realpathSync(tempFolder());
		write(root, "acme.jsonl", BUNDLE);
		const read = await createBundleReader().readBundle(root, "acme.jsonl");
		if (read.kind !== "read") throw new Error(read.kind);
		expect([read.path, read.files, read.revision]).toStrictEqual([
			join(root, "acme.jsonl"),
			0,
			revision([["acme.jsonl", BUNDLE]]),
		]);
	});

	it("leaves symbolic links under files/ out of the revision, listing them", async () => {
		const root = realpathSync(tempFolder());
		write(root, "b/bundle.jsonl", BUNDLE);
		write(root, "b/files/a.png", "A");
		write(root, "secret.txt", "S");
		symlinkSync(join(root, "secret.txt"), join(root, "b/files/link.txt"));
		const read = await createBundleReader().readBundle(root, "b");
		if (read.kind !== "read") throw new Error(read.kind);
		expect(read.files).toBe(1);
		expect(read.skipped).toStrictEqual([
			{ path: "files/link.txt", reason: "it is a symbolic link, which the import doesn't follow" },
		]);
		expect(read.revision).toBe(
			revision([
				["bundle.jsonl", BUNDLE],
				["files/a.png", "A"],
			]),
		);
	});

	it("refuses a bundle.jsonl in a folder that is a symbolic link", async () => {
		const root = realpathSync(tempFolder());
		write(root, "elsewhere.jsonl", BUNDLE);
		mkdirSync(join(root, "b"));
		symlinkSync(join(root, "elsewhere.jsonl"), join(root, "b/bundle.jsonl"));
		const read = await createBundleReader().readBundle(root, "b");
		expect(read.kind).toBe("unreadable");
	});

	it("says what is missing: no path, or a folder without bundle.jsonl", async () => {
		const root = realpathSync(tempFolder());
		mkdirSync(join(root, "empty"));
		const reader = createBundleReader();
		expect(await reader.readBundle(root, "nope.jsonl")).toStrictEqual({ kind: "missing" });
		expect(await reader.readBundle(root, "empty")).toStrictEqual({
			kind: "no_bundle",
			folder: join(root, "empty"),
		});
	});

	it("refuses a bundle larger than limits.import_bytes without reading it", async () => {
		const root = realpathSync(tempFolder());
		write(root, "big.jsonl", "");
		truncateSync(join(root, "big.jsonl"), BUNDLE_MAX_BYTES + 1);
		expect(await createBundleReader().readBundle(root, "big.jsonl")).toStrictEqual({
			kind: "too_large",
			path: join(root, "big.jsonl"),
			size: BUNDLE_MAX_BYTES + 1,
			max: BUNDLE_MAX_BYTES,
		});
		// Set lower (ADR 0033), the limit is read at each call.
		let importBytes = 65_536;
		const limits = { current: () => ({ ...DEFAULT_LIMITS, import_bytes: importBytes }) };
		write(root, "small.jsonl", "x".repeat(65_537));
		const reader = createBundleReader({ limits });
		expect(await reader.readFile(root, "small.jsonl")).toMatchObject({
			kind: "too_large",
			size: 65_537,
			max: 65_536,
		});
		importBytes = 65_537;
		expect(await reader.readFile(root, "small.jsonl")).toMatchObject({ kind: "read" });
	});
});

// ADR 0034: the `markdown` reader's source, a folder of `*.md` files or one, read only.
describe("readMarkdown", () => {
	it("reads every .md and .markdown, in any case, under a folder by path, skipping dot names and links, writing nothing", async () => {
		const root = realpathSync(tempFolder());
		write(root, "notes/b.md", "# B\n");
		write(root, "notes/a.md", "# A\n");
		write(root, "notes/deep/c.md", "# C\n");
		write(root, "notes/E.MD", "# E\n");
		write(root, "notes/f.markdown", "# F\n");
		write(root, "notes/readme.txt", "not Markdown");
		write(root, "notes/.hidden.md", "hidden");
		write(root, "notes/.drafts/d.md", "under a dot folder");
		write(root, "outside.md", "# Outside\n");
		write(root, "team-notes/t.md", "# Through a linked folder\n");
		symlinkSync(join(root, "outside.md"), join(root, "notes", "link.md"));
		// A linked folder and a link of any name are named too, as is an entry neither a file nor a folder.
		symlinkSync(join(root, "team-notes"), join(root, "notes", "shared"));
		symlinkSync(join(root, "outside.md"), join(root, "notes", "deep", "plain"));
		// Windows has no FIFOs, so there the folder holds none.
		const fifo = process.platform !== "win32";
		if (fifo) execFileSync("mkfifo", [join(root, "notes", "pipe.md")]);
		const before = snapshot(root);
		const read = await createBundleReader().readMarkdown(root, "notes");
		expect(snapshot(root)).toStrictEqual(before);
		const files: [string, string][] = [
			["E.MD", "# E\n"],
			["a.md", "# A\n"],
			["b.md", "# B\n"],
			["deep/c.md", "# C\n"],
			["f.markdown", "# F\n"],
		];
		expect(read).toStrictEqual({
			kind: "read",
			path: join(root, "notes"),
			folder: true,
			files: files.map(([path, text]) => ({ path, bytes: new Uint8Array(Buffer.from(text)) })),
			skipped: [
				{ path: "deep/plain", reason: expect.stringContaining("symbolic link") },
				{ path: "link.md", reason: expect.stringContaining("symbolic link") },
				...(fifo ? [{ path: "pipe.md", reason: "it is not a regular file or a folder" }] : []),
				{ path: "shared", reason: expect.stringContaining("symbolic link") },
			],
			revision: revision(files),
		});
	});

	it("reads one .md or .markdown file, its revision over its name; refuses another kind of file", async () => {
		const root = realpathSync(tempFolder());
		write(root, "TODO.md", "- [ ] One\n");
		write(root, "PLAN.Markdown", "## One\n");
		write(root, "todo.txt", "- [ ] One\n");
		const reader = createBundleReader();
		expect(await reader.readMarkdown(root, "TODO.md")).toMatchObject({
			kind: "read",
			path: join(root, "TODO.md"),
			folder: false,
			files: [{ path: "TODO.md" }],
			revision: revision([["TODO.md", "- [ ] One\n"]]),
		});
		expect(await reader.readMarkdown(root, "PLAN.Markdown")).toMatchObject({
			kind: "read",
			files: [{ path: "PLAN.Markdown" }],
		});
		expect(await reader.readMarkdown(root, "todo.txt")).toStrictEqual({
			kind: "unreadable",
			message: "it is not a Markdown file (.md or .markdown) or a folder",
		});
		expect(await reader.readMarkdown(root, "none")).toStrictEqual({ kind: "missing" });
	});

	it("refuses too many files, or more than limits.import_bytes together, before reading any", async () => {
		const root = realpathSync(tempFolder());
		for (const name of ["a", "b", "c"]) write(root, `notes/${name}.md`, "12345");
		expect(
			await createBundleReader({ markdownFiles: 2 }).readMarkdown(root, "notes"),
		).toStrictEqual({ kind: "too_many_files", path: join(root, "notes"), files: 3, max: 2 });
		const limits = { current: () => ({ ...DEFAULT_LIMITS, import_bytes: 14 }) };
		expect(await createBundleReader({ limits }).readMarkdown(root, "notes")).toStrictEqual({
			kind: "too_large",
			path: join(root, "notes"),
			size: 15,
			max: 14,
		});
		expect(
			await createBundleReader({ markdownFiles: 3 }).readMarkdown(root, "notes"),
		).toMatchObject({ kind: "read" });
	});
});
