import { createHash } from "node:crypto";
import type { ArchiveExport, ExportManifest, Outcome } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { checkLimits } from "../src/export-archive.ts";
import { type ArchivePorts, createShipfr, type MachinePaths, PortFailure } from "../src/index.ts";
import { MemoryArchives, MemoryShipfrFiles } from "./archive-memory.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";
import { WINDOWS_PATHS } from "./windows-paths.ts";

// SHIP-315.2: `shipfr export archive` (ADR 0025). The project's files, byte for byte, with a manifest; a file changed
// while exporting, an existing target, a link, a file too large and a failing write each end with nothing left behind.

const ROOT = "/home/dana/ShipFR/atlas";
const OUT = "/home/dana/out/atlas.zip";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const DESCRIPTOR = descriptorText(ATLAS_UID, "ATL", "Atlas", [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"  - key: readme",
	"    path: README.md",
	"  - key: empty",
	"    path: notes",
]);

function atlas(place: { readonly root?: string; readonly paths?: MachinePaths } = {}) {
	const root = place.root ?? ROOT;
	const content = new MemoryContent()
		.descriptor(root, DESCRIPTOR)
		.issue(root, "ATL-1-sign-in.md", issueText(1))
		.document(root, "docs/guide.md", "# Guide\n\n![flow](flow.png)\n")
		.document(root, "docs/flow.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
		.document(root, "docs/notes.txt", "not a document")
		.document(root, "docs/drafts/plan.md", "# Plan\n")
		.document(root, "docs/link.md", "# Outside\n")
		.document(root, "README.md", "# Atlas\n");
	if (place.paths !== undefined) Object.assign(content, { paths: place.paths });
	content.outsideMount.add(`${root}/docs/link.md`);
	content.folder(`${root}/notes`);
	const files = new MemoryShipfrFiles()
		.set(".shipfr/project.md", DESCRIPTOR)
		.set(".shipfr/issues/ATL-1-sign-in.md", issueText(1))
		// Invalid (no title): archived as it is, since the archive holds bytes, not records.
		.set(".shipfr/issues/ATL-2-broken.md", issueText(2, { title: null }))
		.set(".shipfr/milestones/m-1-launch.md", "---\nschema_version: 1\n---\n")
		.set(".shipfr/comments/ATL-1-c1.md", "---\nschema_version: 1\n---\nHi.\n")
		.set(".shipfr/executions/ATL-1-e1.md", "---\nschema_version: 1\n---\n")
		.set(".shipfr/git-links/ATL-1-g1.md", "---\nschema_version: 1\nkind: branch\n---\n")
		.set(".shipfr/workflows/default.md", "---\nschema_version: 1\n---\n")
		.set(".shipfr/imports/linear.md", "---\nschema_version: 1\n---\n")
		.set(".shipfr/notes/todo.txt", "keep me")
		.set(".shipfr/issues/ATL-3-link.md", "symlink")
		.set(".shipfr/issues/fifo", "other");
	const archives = new MemoryArchives();
	const archive: ArchivePorts = { files, writer: archives.writer(), version: "0.11.0-test" };
	const registry = new MemoryRegistry().with({
		uid: ATLAS_UID,
		path: root,
		added_at: "2026-11-01T09:00:00Z",
	});
	const api = createShipfr({ ...memoryPorts(content, registry), archive });
	return { content, files, archives, api };
}

function manifestOf(archives: MemoryArchives): ExportManifest {
	const entry = archives.entries.find((e) => e.path === "atlas/shipfr-export.json");
	if (entry?.bytes == null) throw new Error("no manifest");
	return JSON.parse(decoder.decode(entry.bytes)) as ExportManifest;
}

const sha = (text: string | Uint8Array): string =>
	createHash("sha256")
		.update(typeof text === "string" ? encoder.encode(text) : text)
		.digest("hex");

function ok<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
	return outcome.value;
}

const run = (
	api: ReturnType<typeof atlas>["api"],
	output: string | null = OUT,
	project = "ATL",
): Promise<Outcome<ArchiveExport>> =>
	api.exportArchive({
		scope: { cwd: ROOT, project },
		...(output === null ? {} : { output }),
	});

describe("export archive", () => {
	it("archives every .shipfr file, the mounts' documents and their images, byte for byte, under one folder", async () => {
		const { api, archives } = atlas();
		const result: ArchiveExport = ok(await run(api));
		expect(archives.committed).toBe(true);
		expect(archives.entries.map((e) => e.path)).toEqual([
			"atlas/shipfr-export.json",
			"atlas/.shipfr/",
			"atlas/.shipfr/comments/",
			"atlas/.shipfr/comments/ATL-1-c1.md",
			"atlas/.shipfr/executions/",
			"atlas/.shipfr/executions/ATL-1-e1.md",
			"atlas/.shipfr/git-links/",
			"atlas/.shipfr/git-links/ATL-1-g1.md",
			"atlas/.shipfr/imports/",
			"atlas/.shipfr/imports/linear.md",
			"atlas/.shipfr/issues/",
			"atlas/.shipfr/issues/ATL-1-sign-in.md",
			"atlas/.shipfr/issues/ATL-2-broken.md",
			"atlas/.shipfr/milestones/",
			"atlas/.shipfr/milestones/m-1-launch.md",
			"atlas/.shipfr/notes/",
			"atlas/.shipfr/notes/todo.txt",
			"atlas/.shipfr/project.md",
			"atlas/.shipfr/workflows/",
			"atlas/.shipfr/workflows/default.md",
			"atlas/README.md",
			"atlas/docs/",
			"atlas/docs/drafts/",
			"atlas/docs/drafts/plan.md",
			"atlas/docs/flow.png",
			"atlas/docs/guide.md",
			// An empty folder mount is kept, so it isn't missing once unpacked.
			"atlas/notes/",
		]);
		const issue = archives.entries.find((e) => e.path === "atlas/.shipfr/issues/ATL-2-broken.md");
		expect(decoder.decode(issue?.bytes ?? new Uint8Array())).toBe(issueText(2, { title: null }));
		expect(result).toMatchObject({
			output: OUT,
			bytes: 1234,
			root: "atlas",
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas", path: ROOT },
		});
		expect(result.counts.filter((c) => c.files > 0)).toEqual([
			{ role: "descriptor", files: 1 },
			{ role: "issue", files: 2 },
			{ role: "milestone", files: 1 },
			{ role: "workflow", files: 1 },
			{ role: "comment", files: 1 },
			{ role: "git_link", files: 1 },
			{ role: "execution", files: 1 },
			{ role: "import", files: 1 },
			{ role: "document", files: 3 },
			{ role: "image", files: 1 },
			{ role: "other", files: 1 },
		]);
	});

	it("writes a manifest with the identity, each file's path, role, size and SHA-256, the skipped files and what is left out", async () => {
		const { api, archives } = atlas();
		const result = ok(await run(api));
		const manifest = manifestOf(archives);
		expect(Object.keys(manifest)).toEqual([
			"shipfr_export",
			"format",
			"shipfr_version",
			"project",
			"root",
			"revision",
			"files",
			"skipped",
			"left_out",
		]);
		expect(manifest).toMatchObject({
			shipfr_export: 1,
			format: "archive",
			shipfr_version: "0.11.0-test",
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas" },
			root: "atlas",
		});
		expect(manifest.files.find((f) => f.path === ".shipfr/project.md")).toEqual({
			path: ".shipfr/project.md",
			role: "descriptor",
			size: encoder.encode(DESCRIPTOR).length,
			sha256: sha(DESCRIPTOR),
		});
		expect(manifest.files.find((f) => f.path === "docs/guide.md")?.role).toBe("document");
		expect(manifest.files.find((f) => f.path === "docs/flow.png")?.role).toBe("image");
		const expected = manifest.files.map((f) => `${f.path}\n${f.sha256}\n`).join("");
		expect(manifest.revision).toBe(`sha256:${sha(expected)}`);
		expect(result.revision).toBe(manifest.revision);
		expect(manifest.skipped).toEqual([
			{ path: ".shipfr/issues/ATL-3-link.md", reason: "symlink" },
			{ path: ".shipfr/issues/fifo", reason: "not_regular" },
			{ path: "docs/link.md", reason: "symlink" },
		]);
		expect(manifest.left_out.map((l) => l.what)).toEqual([
			"claims",
			"search_index",
			"activity",
			"machine_paths",
			"locks_and_journal",
			"service",
			"git",
			"other_mount_files",
			"bound_repository_documents",
		]);
		expect(manifest.left_out.every((l) => l.why.length > 0)).toBe(true);
		// No machine path: the project's location is nowhere in the manifest.
		expect(JSON.stringify(manifest)).not.toContain(ROOT);
	});

	it("gives the same entries for the same files, with no clock", async () => {
		const first = atlas();
		ok(await run(first.api));
		const second = atlas();
		ok(await run(second.api));
		expect(second.archives.entries).toEqual(first.archives.entries);
		const manifest = first.archives.entries[0];
		expect(manifest?.modifiedAt).toBe("2026-12-01T10:00:00.000Z");
	});

	it("writes <folder>.zip in the current folder by default", async () => {
		const { api, archives } = atlas();
		const result = ok(await run(api, null));
		expect(archives.opened).toEqual([`${ROOT}/atlas.zip`]);
		expect(result.output).toBe(`${ROOT}/atlas.zip`);
	});

	it("joins the default target with the machine's separator: on Windows, with \\ (SHIP-364.17)", async () => {
		const root = "C:\\Users\\dana\\ShipFR\\atlas";
		const { api, archives } = atlas({ root, paths: WINDOWS_PATHS });
		const outcome = await api.exportArchive({ scope: { cwd: `${root}\\`, project: "ATL" } });
		expect(archives.opened).toEqual([`${root}\\atlas.zip`]);
		expect(ok(outcome).output).toBe(`${root}\\atlas.zip`);
	});

	it("skips a file over the limit and an image over 10 MiB", async () => {
		const { api, archives, files, content } = atlas();
		files.set(".shipfr/huge.md", new Uint8Array(64 * 1024 * 1024 + 1));
		content.document(ROOT, "docs/big.png", new Uint8Array(10 * 1024 * 1024 + 1));
		const result = ok(await run(api));
		expect(result.skipped).toContainEqual({
			path: ".shipfr/huge.md",
			reason: "too_large",
			limit: "asset_bytes",
			max: 64 * 1024 * 1024,
		});
		expect(result.skipped).toContainEqual({
			path: "docs/big.png",
			reason: "too_large",
			limit: "image_bytes",
			max: 10 * 1024 * 1024,
		});
		expect(archives.entries.some((e) => e.path.endsWith("big.png"))).toBe(false);
	});

	it("refuses an unavailable project without opening the target", async () => {
		const { api, archives, content } = atlas();
		content.descriptors.delete(ROOT);
		const outcome = await run(api, OUT, ATLAS_UID);
		expect(outcome.ok ? null : outcome.error.code).toBe("project.unavailable");
		expect(archives.opened).toEqual([]);
	});

	it("never replaces an existing file, and reads nothing first", async () => {
		const { api, archives, files } = atlas();
		archives.existing.add(OUT);
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "export.exists",
			details: { path: OUT },
		});
		expect(files.reads).toBe(0);
	});

	it("refuses a file that appears at the target while it writes", async () => {
		const { api, archives } = atlas();
		archives.failAdd = (entry) => {
			if (entry.path.endsWith("project.md")) archives.existing.add(OUT);
		};
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("export.exists");
		expect(archives.committed).toBe(false);
	});

	it("refuses a target inside the project's .shipfr folder", async () => {
		const { api, archives } = atlas();
		archives.real = () => `${ROOT}/.shipfr/atlas.zip`;
		const outcome = await run(api, "/home/dana/link-to-shipfr/atlas.zip");
		expect(outcome.ok ? null : outcome.error.code).toBe("invalid_input");
		expect(archives.aborted).toBe(true);
		expect(archives.committed).toBe(false);
	});

	it("fails with export.changed, writing nothing, when a file changes between the two passes", async () => {
		const { api, archives, files } = atlas();
		let pass = 0;
		files.beforeRead = (path) => {
			if (path !== ".shipfr/issues/ATL-1-sign-in.md") return;
			pass += 1;
			if (pass === 2) files.set(path, issueText(1, { status: "done" }));
		};
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "export.changed",
			details: { paths: [".shipfr/issues/ATL-1-sign-in.md"] },
		});
		expect(archives.aborted).toBe(true);
		expect(archives.committed).toBe(false);
	});

	it("carries the local images an issue body names, as images.ts resolves them (ADR 0032's amendment)", async () => {
		const { api, archives, files, content } = atlas();
		const body = [
			"![sketch](assets/sketch.png)",
			"![again](./assets/sketch.png)",
			"![flow](docs/flow.png)",
			"![up](../outside.png)",
			"![big](assets/big.png)",
			"![link](assets/link.png)",
			"![remote](https://example.com/a.png)",
			"![hidden](.cache/a.png)",
			"![gone](assets/missing.png)",
			"![svg](assets/logo.svg)",
		].join("\n");
		files.set(".shipfr/issues/ATL-1-sign-in.md", issueText(1).replace("Body of 1.", body));
		content
			.document(ROOT, "assets/sketch.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]))
			.document(ROOT, "assets/big.png", new Uint8Array(10 * 1024 * 1024 + 1))
			.document(ROOT, "assets/link.png", new Uint8Array([1]))
			.document(ROOT, ".cache/a.png", new Uint8Array([1]))
			.document(ROOT, "assets/logo.svg", "<svg/>");
		content.outsideMount.add(`${ROOT}/assets/link.png`);
		const result = ok(await run(api));
		const paths = archives.entries.map((e) => e.path);
		expect(paths).toContain("atlas/assets/");
		expect(paths).toContain("atlas/assets/sketch.png");
		// Once, though two addresses name it; the mount's image stays the mount's.
		expect(paths.filter((p) => p === "atlas/assets/sketch.png")).toHaveLength(1);
		expect(paths.filter((p) => p === "atlas/docs/flow.png")).toHaveLength(1);
		for (const left of ["big.png", "link.png", "outside.png", ".cache/a.png", "logo.svg"]) {
			expect(paths.some((p) => p.endsWith(left))).toBe(false);
		}
		expect(result.skipped).toContainEqual({
			path: "assets/big.png",
			reason: "too_large",
			limit: "image_bytes",
			max: 10 * 1024 * 1024,
		});
		expect(result.skipped).toContainEqual({ path: "assets/link.png", reason: "symlink" });
		expect(result.counts.find((c) => c.role === "image")).toEqual({ role: "image", files: 2 });
		const listed = manifestOf(archives).files.find((f) => f.path === "assets/sketch.png");
		expect(listed).toEqual({
			path: "assets/sketch.png",
			role: "image",
			size: 5,
			sha256: sha(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9])),
		});
		const otherFiles = manifestOf(archives).left_out.find((i) => i.what === "other_mount_files");
		expect(otherFiles?.why).not.toContain("issue body");
	});

	it("leaves out a picture its mounts exclude, naming it once, whichever records show it", async () => {
		const { api, archives, files, content } = atlas();
		content.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"documentation:",
				"  - key: docs",
				"    path: docs",
				"    exclude:",
				"      - private",
				"  - key: shown",
				"    path: docs/private/shown",
			]),
		);
		const shows = "![a](docs/private/pay.png) ![b](docs/private/shown/ok.png) ![c](assets/out.png)";
		files
			.set(".shipfr/issues/ATL-1-sign-in.md", issueText(1).replace("Body of 1.", shows))
			.set(".shipfr/issues/ATL-2-later.md", issueText(2).replace("Body of 2.", shows))
			.set(
				".shipfr/comments/ATL-1-c1.md",
				"---\nschema_version: 1\n---\n![a](docs/private/pay.png) ![d](docs/private/said.png) ![e](assets/said.png)\n",
			);
		content
			.document(ROOT, "docs/private/pay.png", new Uint8Array([1]))
			.document(ROOT, "docs/private/said.png", new Uint8Array([2]))
			.document(ROOT, "docs/private/shown/ok.png", new Uint8Array([3]))
			.document(ROOT, "assets/out.png", new Uint8Array([4]))
			.document(ROOT, "assets/said.png", new Uint8Array([5]));
		const result = ok(await run(api));
		expect(result.skipped.filter((file) => file.reason === "excluded")).toEqual([
			{ path: "docs/private/pay.png", reason: "excluded" },
			{ path: "docs/private/said.png", reason: "excluded" },
		]);
		const paths = archives.entries.map((entry) => entry.path);
		expect(paths).toContain("atlas/docs/private/shown/ok.png");
		expect(paths).toContain("atlas/assets/out.png");
		// A comment's picture was never carried, and one that isn't excluded isn't named either.
		for (const left of ["pay.png", "said.png"]) {
			expect(paths.some((path) => path.endsWith(left))).toBe(false);
		}
	});

	it("fails with export.changed when an image an issue body names changes between the two passes", async () => {
		const { api, archives, files, content } = atlas();
		files.set(
			".shipfr/issues/ATL-1-sign-in.md",
			issueText(1).replace("Body of 1.", "![sketch](assets/sketch.png)"),
		);
		content.document(ROOT, "assets/sketch.png", new Uint8Array([1, 2, 3]));
		const { readDocument } = content;
		let reads = 0;
		content.readDocument = async (...args) => {
			if (args[2].path === "assets/sketch.png") {
				reads += 1;
				if (reads === 2) content.document(ROOT, "assets/sketch.png", new Uint8Array([4]));
			}
			return readDocument.apply(content, args);
		};
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error.details).toEqual({ paths: ["assets/sketch.png"] });
		expect(archives.committed).toBe(false);
	});

	it("fails with export.changed when a document changes between the two passes", async () => {
		const { api, archives, content } = atlas();
		const { readDocument } = content;
		let reads = 0;
		content.readDocument = async (...args) => {
			if (args[2].path === "docs/guide.md") {
				reads += 1;
				if (reads === 2) content.document(ROOT, "docs/guide.md", "# Guide, changed\n");
			}
			return readDocument.apply(content, args);
		};
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("export.changed");
		expect(archives.committed).toBe(false);
	});

	it("fails with export.changed when a file is added while it writes", async () => {
		const { api, archives, files } = atlas();
		files.beforeList = (list) => {
			if (list === 2) files.set(".shipfr/issues/ATL-4-new.md", issueText(4));
		};
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "export.changed",
			details: { paths: [".shipfr/issues/ATL-4-new.md"] },
		});
		expect(archives.aborted).toBe(true);
	});

	it("fails with export.changed when a listed file is gone before it is read", async () => {
		const { api, archives, files } = atlas();
		files.beforeRead = (path, read) => {
			if (read === 1) files.files.delete(path);
		};
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "export.changed",
			details: { paths: [".shipfr/comments/ATL-1-c1.md"] },
		});
		expect(archives.aborted).toBe(true);
	});

	it("removes the partial archive when a write fails (no space left)", async () => {
		const { api, archives } = atlas();
		archives.failAdd = (entry) => {
			if (entry.path.endsWith("guide.md")) {
				throw new PortFailure({
					code: "io.failure",
					message: `Could not write ${OUT}: ENOSPC: no space left on device`,
					details: { path: OUT, errno: "ENOSPC" },
				});
			}
		};
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "io.failure",
			details: { errno: "ENOSPC" },
		});
		expect(archives.aborted).toBe(true);
		expect(archives.committed).toBe(false);
	});

	it("refuses an archive a zip without ZIP64 can't hold", () => {
		const file = (n: number, size: number) => ({
			path: `.shipfr/issues/ATL-${n}.md`,
			role: "issue" as const,
			size,
			sha256: "",
			modifiedAt: "",
			source: { kind: "shipfr" as const },
			bytes: null,
		});
		const many = Array.from({ length: 65_535 }, (_, n) => file(n, 1));
		expect(checkLimits("atlas", many, [], 100)?.ok).toBe(false);
		expect(checkLimits("atlas", many.slice(1), [], 100)).toBeNull();
		const big = checkLimits("atlas", [file(1, 2 ** 32 - 100)], [], 100);
		expect(big?.ok ? null : big?.error.code).toBe("export.too_large");
	});

	it("is unavailable where no archive writer was given, as in the service", async () => {
		const content = new MemoryContent().descriptor(ROOT, DESCRIPTOR);
		const registry = new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
		});
		const api = createShipfr(memoryPorts(content, registry));
		const outcome = await run(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("internal");
	});
});
