import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { MountFilter } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { createFileContentStore } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// Windows has no named pipes in the file system, so there is nothing to wait on.
const NO_FIFO = process.platform === "win32" ? "Windows has no FIFOs (mkfifo)" : undefined;

// SHIP-13.2, ADR 0010: the store resolves mounts and documents on disk and never writes while reading; links are
// followed only while they stay inside their mount.

const DESCRIPTOR =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000000001"\nkey: "ATL"\nname: "Atlas"\n---\n\nOverview.\n';
const MARKDOWN = /\.(?:md|markdown)$/i;
const ALL: MountFilter = {
	excluded: (path) => path.split("/").some((s) => s.startsWith(".") || s === "node_modules"),
	wanted: (name) => MARKDOWN.test(name),
};

/** No exclusions: what `locateDocument` takes for a mount without any. */
const NONE = (_path: string): boolean => false;

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), DESCRIPTOR);
	mkdirSync(join(root, "docs", "api"), { recursive: true });
	writeFileSync(join(root, "docs", "guide.md"), "# Guide\n");
	writeFileSync(join(root, "docs", "api", "http.md"), "# HTTP\n");
	writeFileSync(join(root, "docs", "notes.txt"), "text\n");
	writeFileSync(join(root, "README.md"), "# Atlas\n");
	return root;
}

/** A store whose document opens are recorded. */
function recording() {
	const opened: string[] = [];
	const store = createFileContentStore({
		openDocument: (path, flags) => {
			opened.push(path);
			return openSync(path, flags);
		},
	});
	return { store, opened };
}

const paths = (
	listing: Awaited<ReturnType<ReturnType<typeof createFileContentStore>["listMount"]>>,
) =>
	listing.kind === "listed"
		? listing.entries.map((e) => (e.kind === "file" ? e.file.path : `${e.path} (outside)`))
		: listing.kind;

describe("inspectMount", () => {
	it("tells a folder, a file, a missing path and one that leaves the root", async () => {
		const root = project();
		const outside = tempFolder();
		symlinkSync(outside, join(root, "out"));
		const store = createFileContentStore();
		expect(await store.inspectMount(root, "docs")).toStrictEqual({ kind: "folder" });
		expect(await store.inspectMount(root, ".")).toStrictEqual({ kind: "folder" });
		expect(await store.inspectMount(root, "README.md")).toStrictEqual({ kind: "file" });
		expect(await store.inspectMount(root, "gone")).toStrictEqual({ kind: "missing" });
		expect(await store.inspectMount(root, "out")).toStrictEqual({ kind: "outside_root" });
	});
});

describe("listMount", () => {
	it("walks a folder in name order, with sizes, skipping what the filter leaves out, opening nothing", async () => {
		const root = project();
		mkdirSync(join(root, "docs", "node_modules"));
		writeFileSync(join(root, "docs", "node_modules", "x.md"), "x");
		mkdirSync(join(root, "docs", ".hidden"));
		writeFileSync(join(root, "docs", ".hidden", "y.md"), "y");
		const { store, opened } = recording();
		const before = snapshot(root);
		const listing = await store.listMount(root, "docs", ALL);
		expect(paths(listing)).toStrictEqual(["docs/api/http.md", "docs/guide.md"]);
		if (listing.kind === "listed") {
			expect(listing.entries[1]).toMatchObject({
				kind: "file",
				file: { path: "docs/guide.md", location: join(root, "docs", "guide.md"), size: 8 },
			});
		}
		expect(opened).toStrictEqual([]);
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("walks the root mount, and a file mount lists its one file", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(paths(await store.listMount(root, ".", ALL))).toStrictEqual([
			"README.md",
			"docs/api/http.md",
			"docs/guide.md",
		]);
		expect(paths(await store.listMount(root, "README.md", ALL))).toStrictEqual(["README.md"]);
	});

	it("follows links inside the mount, reports file links out of it, and stops on a cycle", async () => {
		const root = project();
		const outside = tempFolder();
		writeFileSync(join(outside, "secret.md"), "secret");
		symlinkSync(join(outside, "secret.md"), join(root, "docs", "secret.md"));
		symlinkSync(outside, join(root, "docs", "away"));
		symlinkSync(join(root, "docs", "api"), join(root, "docs", "api-link"));
		symlinkSync(join(root, "docs"), join(root, "docs", "api", "loop"));
		symlinkSync(join(root, "docs", "guide.md"), join(root, "docs", "alias.md"));
		symlinkSync(join(root, "missing.md"), join(root, "docs", "dangling.md"));
		const listing = await createFileContentStore().listMount(root, "docs", ALL);
		expect(paths(listing)).toStrictEqual([
			"docs/alias.md",
			"docs/api/http.md",
			"docs/guide.md",
			"docs/secret.md (outside)",
		]);
	});

	it("lists names in NFC", async () => {
		const root = project();
		writeFileSync(join(root, "docs", "u\u0308ber.md"), "x");
		const listing = await createFileContentStore().listMount(root, "docs", ALL);
		expect(paths(listing)).toContain("docs/\u00fcber.md");
	});

	it("lists nothing for a missing mount or one that leaves the root", async () => {
		const root = project();
		symlinkSync(tempFolder(), join(root, "out"));
		const store = createFileContentStore();
		expect(await store.listMount(root, "gone", ALL)).toStrictEqual({ kind: "missing" });
		expect(await store.listMount(root, "out", ALL)).toStrictEqual({ kind: "outside_root" });
	});
});

describe("locateDocument", () => {
	it("finds a document by its path, in its listed spelling", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.locateDocument(root, "docs", "docs/guide.md", NONE)).toMatchObject({
			kind: "found",
			file: { path: "docs/guide.md", size: 8 },
		});
		expect(await store.locateDocument(root, "README.md", "README.md", NONE)).toMatchObject({
			kind: "found",
		});
		expect(await store.locateDocument(root, ".", "docs/api/http.md", NONE)).toMatchObject({
			kind: "found",
		});
	});

	it("matches an NFD name on disk to an NFC path", async () => {
		const root = project();
		writeFileSync(join(root, "docs", "u\u0308ber.md"), "x");
		expect(
			await createFileContentStore().locateDocument(root, "docs", "docs/\u00fcber.md", NONE),
		).toMatchObject({
			kind: "found",
			file: { path: "docs/\u00fcber.md" },
		});
	});

	it("names the listed path for one that differs only in case", async () => {
		const root = project();
		const located = await createFileContentStore().locateDocument(
			root,
			"docs",
			"docs/Guide.md",
			NONE,
		);
		// A case-insensitive volume opens it as the same file and answers in the listed spelling; a case-sensitive one
		// refuses it, naming the listed path.
		if (located.kind === "found") expect(located.file.path).toBe("docs/guide.md");
		else
			expect(located).toStrictEqual({ kind: "refused", reason: "missing", near: "docs/guide.md" });
	});

	it("refuses a missing file, a folder, and a link out of the mount or the root", async () => {
		const root = project();
		const outside = tempFolder();
		writeFileSync(join(outside, "secret.md"), "secret");
		symlinkSync(join(outside, "secret.md"), join(root, "docs", "secret.md"));
		symlinkSync(join(root, "README.md"), join(root, "docs", "readme.md"));
		symlinkSync(outside, join(root, "out"));
		const store = createFileContentStore();
		expect(await store.locateDocument(root, "docs", "docs/nope.md", NONE)).toStrictEqual({
			kind: "refused",
			reason: "missing",
		});
		expect(await store.locateDocument(root, "docs", "docs/api", NONE)).toMatchObject({
			reason: "missing",
		});
		expect(await store.locateDocument(root, "docs", "docs/secret.md", NONE)).toMatchObject({
			reason: "outside_mount",
		});
		// Inside the root but outside the mount is still outside the mount.
		expect(await store.locateDocument(root, "docs", "docs/readme.md", NONE)).toMatchObject({
			reason: "outside_mount",
		});
		expect(await store.locateDocument(root, "out", "out/secret.md", NONE)).toMatchObject({
			reason: "outside_root",
		});
	});
});

describe("links to excluded files (SHIP-13.3)", () => {
	const DRAFTS: MountFilter = {
		excluded: (path) => ALL.excluded(path) || path === "drafts" || path.startsWith("drafts/"),
		wanted: ALL.wanted,
	};

	it("neither lists nor finds a link inside the mount to a file its exclusions leave out", async () => {
		const root = project();
		mkdirSync(join(root, "docs", "drafts"));
		writeFileSync(join(root, "docs", "drafts", "secret.md"), "zebra\n");
		symlinkSync(join("drafts", "secret.md"), join(root, "docs", "link.md"));
		symlinkSync("drafts", join(root, "docs", "linked"));
		const store = createFileContentStore();
		const listed = paths(await store.listMount(root, "docs", DRAFTS));
		expect(listed).not.toContain("docs/link.md");
		expect(listed).not.toContain("docs/linked/secret.md");
		expect(listed).toContain("docs/guide.md");
		const excluded = (path: string): boolean => DRAFTS.excluded(path);
		expect(await store.locateDocument(root, "docs", "docs/link.md", excluded)).toStrictEqual({
			kind: "refused",
			reason: "excluded",
		});
		expect(
			await store.locateDocument(root, "docs", "docs/linked/secret.md", excluded),
		).toMatchObject({ kind: "refused" });
		// Without the exclusion the same link is an ordinary document.
		expect(await store.locateDocument(root, "docs", "docs/link.md", NONE)).toMatchObject({
			kind: "found",
		});
	});

	it("stamps a listed file from its inode, size and times, without opening it", async () => {
		const root = project();
		const { store, opened } = recording();
		const before = await store.locateDocument(root, "docs", "docs/guide.md", NONE);
		writeFileSync(join(root, "docs", "guide.md"), "# Guide, longer\n");
		const after = await store.locateDocument(root, "docs", "docs/guide.md", NONE);
		if (before.kind !== "found" || after.kind !== "found") throw new Error("expected the file");
		expect(before.file.stamp).toMatch(/^\d+:\d+:[\d.]+:[\d.]+$/);
		expect(after.file.stamp).not.toBe(before.file.stamp);
		expect(opened).toStrictEqual([]);
	});
});

describe("readDocument", () => {
	it("reads a document's bytes, opening only it, writing nothing", async () => {
		const root = project();
		const { store, opened } = recording();
		const before = snapshot(root);
		const located = await store.locateDocument(root, "docs", "docs/guide.md", NONE);
		if (located.kind !== "found") throw new Error("expected the file");
		const read = await store.readDocument(root, "docs", located.file, 1024);
		expect(read).toMatchObject({ kind: "read", size: 8 });
		if (read.kind === "read") expect(new TextDecoder().decode(read.bytes)).toBe("# Guide\n");
		expect(opened).toStrictEqual([join(root, "docs", "guide.md")]);
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("refuses one over the limit after reading only its size", async () => {
		const root = project();
		const located = await createFileContentStore().locateDocument(
			root,
			"docs",
			"docs/guide.md",
			NONE,
		);
		if (located.kind !== "found") throw new Error("expected the file");
		expect(
			await createFileContentStore().readDocument(root, "docs", located.file, 4),
		).toStrictEqual({
			kind: "refused",
			reason: "too_large",
		});
	});

	it("never opens a file whose link now leads out of the mount", async () => {
		const root = project();
		const outside = tempFolder();
		writeFileSync(join(outside, "secret.md"), "secret");
		const { store, opened } = recording();
		const file = {
			path: "docs/swap.md",
			location: join(root, "docs", "swap.md"),
			size: 6,
			modifiedAt: "",
			stamp: "",
		};
		symlinkSync(join(outside, "secret.md"), file.location);
		expect(await store.readDocument(root, "docs", file, 1024)).toStrictEqual({
			kind: "refused",
			reason: "outside_mount",
		});
		expect(opened).toStrictEqual([]);
	});

	it.skipIf(NO_FIFO !== undefined)(
		skipped("doesn't block on a pipe named like a document", NO_FIFO),
		async () => {
			const root = project();
			const fifo = join(root, "docs", "pipe.md");
			execFileSync("mkfifo", [fifo]);
			const store = createFileContentStore();
			expect(paths(await store.listMount(root, "docs", ALL))).not.toContain("docs/pipe.md");
			const read = await store.readDocument(
				root,
				"docs",
				{ path: "docs/pipe.md", location: fifo, size: 0, modifiedAt: "", stamp: "" },
				1024,
			);
			expect(read).toStrictEqual({ kind: "refused", reason: "missing" });
		},
	);
});

describe("editDescriptorList", () => {
	it("appends a mount in one atomic replace, leaving no temporary file", async () => {
		const root = project();
		const path = join(root, ".shipfr", "project.md");
		const store = createFileContentStore();
		const written = await store.editDescriptorList(root, {
			key: "documentation",
			append: { key: "docs", path: "docs" },
			expectedRevision: revisionOf(new TextEncoder().encode(DESCRIPTOR)),
		});
		const after = readFileSync(path, "utf8");
		expect(after).toBe(
			DESCRIPTOR.replace("\n---\n", "\ndocumentation:\n  - key: docs\n    path: docs\n---\n"),
		);
		expect(written).toStrictEqual({
			kind: "written",
			revision: revisionOf(new TextEncoder().encode(after)),
		});
		expect(readdirSync(join(root, ".shipfr"))).toStrictEqual(["project.md"]);
	});

	it("is stale, writing nothing, when the descriptor changed", async () => {
		const root = project();
		const before = snapshot(root);
		const store = createFileContentStore();
		expect(
			await store.editDescriptorList(root, {
				key: "documentation",
				append: { key: "docs", path: "docs" },
				expectedRevision: "sha256:0000",
			}),
		).toMatchObject({ kind: "stale" });
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("refuses a list it can't change item by item, and reports a missing descriptor", async () => {
		const root = project();
		const path = join(root, ".shipfr", "project.md");
		const flow = DESCRIPTOR.replace("\n---\n", "\ndocumentation: [{key: a, path: a}]\n---\n");
		writeFileSync(path, flow);
		const store = createFileContentStore();
		expect(
			await store.editDescriptorList(root, {
				key: "documentation",
				append: { key: "docs", path: "docs" },
				expectedRevision: revisionOf(new TextEncoder().encode(flow)),
			}),
		).toMatchObject({ kind: "refused" });
		expect(readFileSync(path, "utf8")).toBe(flow);
		expect(
			await store.editDescriptorList(tempFolder(), {
				key: "documentation",
				removeAt: 0,
				expectedRevision: "x",
			}),
		).toStrictEqual({ kind: "missing" });
	});

	it("settles a stopped write by removing only its own temporary files", async () => {
		const root = project();
		const folder = join(root, ".shipfr");
		writeFileSync(join(folder, ".project.md.123.0000000a.tmp"), "half");
		writeFileSync(join(folder, "other.tmp"), "keep");
		await createFileContentStore().settleDescriptorWrite(root, [
			".project.md.123.0000000a.tmp",
			"other.tmp",
		]);
		expect(readdirSync(folder).sort()).toStrictEqual(["other.tmp", "project.md"]);
	});
});
