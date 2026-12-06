import { createHash } from "node:crypto";
import type { ArchiveExport, ExportManifest, Outcome } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { checkLimits } from "../src/export-archive.ts";
import {
	type ArchiveEntry,
	type ArchivePorts,
	type ArchiveSink,
	createShipfr,
	PortFailure,
	type ShipfrEntry,
	type ShipfrFileRead,
	type ShipfrFilesReader,
} from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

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

type Held = Uint8Array | "symlink" | "other" | "unreadable";

/** `.shipfr/` in memory: each path's bytes, or what else it is. `beforeRead` runs before each read. */
class MemoryShipfrFiles implements ShipfrFilesReader {
	readonly files = new Map<string, Held>();
	reads = 0;
	lists = 0;
	beforeRead: ((path: string, read: number) => void) | undefined;
	beforeList: ((list: number) => void) | undefined;

	set(path: string, held: string | Held): this {
		this.files.set(
			path,
			typeof held === "string" && !KINDS.has(held) ? encoder.encode(held) : (held as Held),
		);
		return this;
	}

	async listShipfrFiles(): Promise<{ kind: "listed"; entries: ShipfrEntry[] }> {
		this.lists += 1;
		this.beforeList?.(this.lists);
		const entries = [...this.files]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(
				([path, held]): ShipfrEntry => ({
					path,
					kind: held instanceof Uint8Array ? "file" : held,
					size: held instanceof Uint8Array ? held.length : 0,
					modifiedAt: "2026-12-01T10:00:00.000Z",
				}),
			);
		return { kind: "listed", entries };
	}

	async readShipfrFile(_root: string, path: string, limit: number): Promise<ShipfrFileRead> {
		this.reads += 1;
		this.beforeRead?.(path, this.reads);
		const held = this.files.get(path);
		if (held === undefined) return { kind: "refused", reason: "missing" };
		if (!(held instanceof Uint8Array)) return { kind: "refused", reason: "symlink" };
		if (held.length > limit) return { kind: "refused", reason: "too_large" };
		return { kind: "read", bytes: held, modifiedAt: "2026-12-01T10:00:00.000Z" };
	}
}

const KINDS = new Set(["symlink", "other", "unreadable"]);

/** An archive in memory: what was added, and whether it was committed or aborted. */
class MemoryArchives {
	readonly opened: string[] = [];
	entries: ArchiveEntry[] = [];
	committed = false;
	aborted = false;
	existing = new Set<string>();
	real: ((target: string) => string) | undefined;
	failAdd: ((entry: ArchiveEntry) => void) | undefined;

	writer() {
		return {
			open: async (target: string) => {
				this.opened.push(target);
				if (this.existing.has(target)) return { kind: "exists" as const };
				this.entries = [];
				const sink: ArchiveSink = {
					add: async (entry) => {
						this.failAdd?.(entry);
						this.entries.push(entry);
					},
					commit: async () => {
						if (this.existing.has(target)) return { kind: "exists" as const };
						this.committed = true;
						return { kind: "written" as const, bytes: 1234 };
					},
					abort: async () => {
						this.aborted = true;
					},
				};
				return { kind: "opened" as const, sink, real: this.real?.(target) ?? target };
			},
		};
	}
}

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, DESCRIPTOR)
		.issue(ROOT, "ATL-1-sign-in.md", issueText(1))
		.document(ROOT, "docs/guide.md", "# Guide\n\n![flow](flow.png)\n")
		.document(ROOT, "docs/flow.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
		.document(ROOT, "docs/notes.txt", "not a document")
		.document(ROOT, "docs/drafts/plan.md", "# Plan\n")
		.document(ROOT, "docs/link.md", "# Outside\n")
		.document(ROOT, "README.md", "# Atlas\n");
	content.outsideMount.add(`${ROOT}/docs/link.md`);
	content.folder(`${ROOT}/notes`);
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
		path: ROOT,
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

	it("skips a file over the limit and an image over 10 MiB", async () => {
		const { api, archives, files, content } = atlas();
		files.set(".shipfr/huge.md", new Uint8Array(64 * 1024 * 1024 + 1));
		content.document(ROOT, "docs/big.png", new Uint8Array(10 * 1024 * 1024 + 1));
		const result = ok(await run(api));
		expect(result.skipped).toContainEqual({ path: ".shipfr/huge.md", reason: "too_large" });
		expect(result.skipped).toContainEqual({ path: "docs/big.png", reason: "too_large" });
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
