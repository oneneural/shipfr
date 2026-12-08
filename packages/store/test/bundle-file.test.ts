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
