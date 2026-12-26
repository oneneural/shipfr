import { createHash } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { createBacklogReader } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-282.9, ADR 0017: the import reads a Backlog.md folder read-only, never through a symbolic link, and names the
// source's revision.

function write(root: string, path: string, text: string): void {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), text);
}

function source(): string {
	const root = join(tempFolder(), "backlog");
	write(root, "config.yml", 'project_name: "Atlas"\n');
	write(root, "tasks/atl-1 - One.md", "---\nid: ATL-1\n---\n");
	write(root, "tasks/notes.txt", "not Markdown\n");
	write(root, "tasks/deeper/atl-9 - Nine.md", "---\nid: ATL-9\n---\n");
	write(root, "archive/tasks/atl-2 - Two.md", "---\nid: ATL-2\n---\n");
	write(root, "docs/doc-1 - Guide.md", "---\nid: doc-1\n---\n");
	write(root, "docs/guides/doc-2 - Deep.md", "---\nid: doc-2\n---\n");
	write(root, "decisions/decision-1 - D.md", "---\nid: decision-1\n---\n");
	write(root, "completed/atl-3 - Done.md", "---\nid: ATL-3\n---\n");
	write(root, "tasks/.hidden.md", "hidden\n");
	return root;
}

describe("createBacklogReader", () => {
	it("reads config.yml and the .md files of the import's folders, docs/ with its subfolders, writing nothing", async () => {
		const root = source();
		const before = snapshot(root);
		const read = await createBacklogReader().readBacklogFolder(join(root, ".."), "backlog");
		expect(snapshot(root)).toStrictEqual(before);
		if (read.kind !== "read") throw new Error(read.kind);
		expect(read.files.map((f) => f.path)).toStrictEqual([
			"archive/tasks/atl-2 - Two.md",
			"completed/atl-3 - Done.md",
			"config.yml",
			"decisions/decision-1 - D.md",
			"docs/doc-1 - Guide.md",
			"docs/guides/doc-2 - Deep.md",
			"tasks/atl-1 - One.md",
		]);
		expect(new TextDecoder().decode(read.files[6]?.bytes)).toBe("---\nid: ATL-1\n---\n");
		expect(read.skipped).toStrictEqual([]);
		// SHA-256 over each file's path and the SHA-256 of its bytes, sorted by path.
		const expected = createHash("sha256");
		for (const file of read.files) {
			expected.update(`${file.path}\n${createHash("sha256").update(file.bytes).digest("hex")}\n`);
		}
		expect(read.revision).toBe(`sha256:${expected.digest("hex")}`);
	});

	it("gives a new revision when a byte changes, and the same one when nothing did", async () => {
		const root = source();
		const reader = createBacklogReader();
		const first = await reader.readBacklogFolder(root, ".");
		const again = await reader.readBacklogFolder(root, ".");
		write(root, "tasks/atl-1 - One.md", "---\nid: ATL-1\n---\n\n");
		const changed = await reader.readBacklogFolder(root, ".");
		if (first.kind !== "read" || again.kind !== "read" || changed.kind !== "read")
			throw new Error();
		expect(again.revision).toBe(first.revision);
		expect(changed.revision).not.toBe(first.revision);
	});

	it("skips symbolic links, naming them, and never reads through one", async () => {
		const root = source();
		const outside = join(root, "..", "outside.md");
		writeFileSync(outside, "secret\n");
		symlinkSync(outside, join(root, "tasks", "atl-4 - Link.md"));
		symlinkSync(join(root, "..", "elsewhere"), join(root, "docs", "linked"));
		const read = await createBacklogReader().readBacklogFolder(root, ".");
		if (read.kind !== "read") throw new Error(read.kind);
		expect(read.files.map((f) => f.path)).not.toContain("tasks/atl-4 - Link.md");
		expect(read.skipped.map((s) => s.path)).toStrictEqual(["docs/linked", "tasks/atl-4 - Link.md"]);
		expect(read.skipped[0]?.reason).toContain("symbolic link");
	});

	it("says when the folder is missing or holds no config.yml", async () => {
		const root = source();
		const reader = createBacklogReader();
		expect(await reader.readBacklogFolder(root, "nowhere")).toStrictEqual({ kind: "missing" });
		expect(await reader.readBacklogFolder(root, "tasks")).toStrictEqual({ kind: "not_backlog" });
		expect(await reader.readBacklogFolder(root, "config.yml")).toStrictEqual({ kind: "missing" });
	});

	it("names config.yml as the config of a folder that holds it", async () => {
		const read = await createBacklogReader().readBacklogFolder(source(), ".");
		if (read.kind !== "read") throw new Error(read.kind);
		expect(read.config).toBe("config.yml");
	});
});

// SHIP-290: Backlog.md 1.57 keeps its settings in backlog.config.yml beside the backlog folder, and that file wins over
// config.yml inside, as Backlog.md reads it.
describe("createBacklogReader with backlog.config.yml (Backlog.md 1.57)", () => {
	function project(): string {
		const root = join(tempFolder(), "project");
		write(root, "backlog.config.yml", 'project_name: "Atlas"\nbacklog_directory: "backlog"\n');
		write(root, "backlog/tasks/atl-1 - One.md", "---\nid: ATL-1\n---\n");
		write(root, "backlog/docs/doc-1 - Guide.md", "---\nid: doc-1\n---\n");
		return root;
	}

	it("reads backlog.config.yml beside the folder, writing nothing", async () => {
		const root = project();
		const before = snapshot(root);
		const read = await createBacklogReader().readBacklogFolder(root, "backlog");
		expect(snapshot(root)).toStrictEqual(before);
		if (read.kind !== "read") throw new Error(read.kind);
		expect(read.folder.endsWith(join(sep, "project", "backlog"))).toBe(true);
		expect(read.config).toBe("../backlog.config.yml");
		expect(read.files.map((f) => f.path)).toStrictEqual([
			"../backlog.config.yml",
			"docs/doc-1 - Guide.md",
			"tasks/atl-1 - One.md",
		]);
		expect(new TextDecoder().decode(read.files[0]?.bytes)).toContain("Atlas");
	});

	it("takes backlog.config.yml over a config.yml inside, as Backlog.md does", async () => {
		const root = project();
		write(root, "backlog/config.yml", 'project_name: "Old"\n');
		const read = await createBacklogReader().readBacklogFolder(root, "backlog");
		if (read.kind !== "read") throw new Error(read.kind);
		expect(read.config).toBe("../backlog.config.yml");
		expect(read.files.map((f) => f.path)).not.toContain("config.yml");
	});

	it("gives the project's root, with its config, when given the folder holding backlog.config.yml", async () => {
		const root = project();
		const read = await createBacklogReader().readBacklogFolder(root, ".");
		if (read.kind !== "root") throw new Error(read.kind);
		expect(read.folder.endsWith(join(sep, "project"))).toBe(true);
		expect(read.config.path).toBe("backlog.config.yml");
		expect(new TextDecoder().decode(read.config.bytes)).toContain("backlog_directory");
	});

	it("never reads backlog.config.yml through a symbolic link", async () => {
		const root = project();
		const real = join(root, "..", "real.yml");
		writeFileSync(real, 'project_name: "Elsewhere"\n');
		rmSync(join(root, "backlog.config.yml"));
		symlinkSync(real, join(root, "backlog.config.yml"));
		const read = await createBacklogReader().readBacklogFolder(root, "backlog");
		if (read.kind !== "read") throw new Error(read.kind);
		expect(read.config).toBe("../backlog.config.yml");
		expect(read.files.map((f) => f.path)).not.toContain("../backlog.config.yml");
		expect(read.skipped.map((s) => s.path)).toStrictEqual(["../backlog.config.yml"]);
	});
});

// SHIP-582: `completed/` holds finished tasks, and what the reader leaves out is named, never dropped in silence.
describe("createBacklogReader: completed/ and what it doesn't read", () => {
	const read = async (root: string) => {
		const result = await createBacklogReader().readBacklogFolder(root, ".");
		if (result.kind !== "read") throw new Error(result.kind);
		return result;
	};

	it("gives the revision without completed/ too, and none when completed/ is missing or empty", async () => {
		const root = source();
		const withCompleted = await read(root);
		rmSync(join(root, "completed", "atl-3 - Done.md"));
		const empty = await read(root);
		expect(empty.revisionWithoutCompleted).toBeNull();
		expect(withCompleted.revisionWithoutCompleted).toBe(empty.revision);
		expect(withCompleted.revision).not.toBe(empty.revision);
		rmSync(join(root, "completed"), { recursive: true });
		const missing = await read(root);
		expect(missing.revision).toBe(empty.revision);
		expect(missing.revisionWithoutCompleted).toBeNull();
	});

	it("names every folder and file it leaves out, with how many files and Markdown files each holds", async () => {
		const root = source();
		write(root, "archive/docs/guides/doc-9 - Old.md", "old\n");
		write(root, "archive/docs/old.png", "png\n");
		write(root, "archive/list.txt", "a list\n");
		write(root, "templates/deep/er/task.MARKDOWN", "template\n");
		write(root, "docs/images/plan.png", "png\n");
		write(root, "README.md", "readme\n");
		write(root, ".locks/one.lock", "1\n");
		write(root, "Completed files/atl-8 - Other.md", "other\n");
		// Nothing to lose: an empty folder, and an empty hidden file that keeps one in Git.
		mkdirSync(join(root, "assets", "empty"), { recursive: true });
		write(root, "drafts/.gitkeep", "");
		const { unread, skipped } = await read(root);
		expect(skipped).toStrictEqual([]);
		expect(unread.map((e) => [e.path, e.files, e.markdown])).toStrictEqual([
			[".locks/", 1, 0],
			["Completed files/", 1, 1],
			["README.md", 1, 1],
			["archive/docs/", 2, 1],
			["archive/list.txt", 1, 0],
			["docs/images/plan.png", 1, 0],
			["tasks/.hidden.md", 1, 1],
			["tasks/deeper/", 1, 1],
			["tasks/notes.txt", 1, 0],
			["templates/", 1, 1],
		]);
		for (const entry of unread) expect(entry.reason).not.toBe("");
	});

	it("names a config.yml that backlog.config.yml overrides", async () => {
		const root = source();
		write(root, "../backlog.config.yml", 'project_name: "Atlas"\n');
		const { unread } = await read(root);
		expect(unread.find((e) => e.path === "config.yml")).toMatchObject({ files: 1, markdown: 0 });
	});

	it("names a link among what it doesn't read without following it, and says it can't tell what a linked folder holds", async () => {
		const root = source();
		const outside = join(root, "..", "outside");
		write(outside, "secret.md", "secret\n");
		symlinkSync(outside, join(root, "shared"));
		symlinkSync(join(outside, "secret.md"), join(root, "linked.md"));
		const { unread } = await read(root);
		expect(unread.find((e) => e.path === "shared")).toMatchObject({ markdown: null });
		expect(unread.find((e) => e.path === "linked.md")).toMatchObject({ markdown: 1 });
		expect(unread.find((e) => e.path === "shared")?.reason).toContain("symbolic link");
	});

	it("reads a record whose name ends in .MD, and a completed/ that Git ignores", async () => {
		const root = source();
		write(root, ".gitignore", "completed/\n");
		write(root, "completed/ATL-7 - Zoë’s Überprüfung.MD", "---\nid: ATL-7\n---\n");
		const { files } = await read(root);
		expect(files.map((f) => f.path)).toContain("completed/ATL-7 - Zoë’s Überprüfung.MD");
	});
});
