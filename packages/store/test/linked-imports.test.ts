import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { DEFAULT_LIMITS } from "@shipfr/contracts";
import type { LimitsSource } from "@shipfr/core";
import { describe, expect, it, vi } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { createBacklogReader } from "../src/index.ts";
import { looksIn } from "./looks.ts";
import { tempFolder } from "./temp.ts";

vi.mock("node:fs", async (original) => (await import("./looks.ts")).noting(await original()));
vi.mock("node:fs/promises", async (original) =>
	(await import("./looks.ts")).noting(await original()),
);

// SHIP-511: a cloned repository can hold a Backlog.md folder whose `docs`, `tasks` or `archive` is a symbolic link. The
// import reads one only while it stays in the folder; one that leads out is named, and nothing there is looked at.

function write(root: string, path: string, text = "---\nid: X-1\n---\n"): void {
	mkdirSync(join(root, dirname(path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

/** `repo/backlog`, and `outside` beside `repo`, which holds a file in each folder the import reads. */
function source() {
	const top = realpathSync.native(tempFolder());
	const repo = join(top, "repo");
	const backlog = join(repo, "backlog");
	const outside = join(top, "outside");
	write(backlog, "config.yml", 'project_name: "Atlas"\n');
	write(backlog, "tasks/atl-1 - One.md");
	for (const folder of FOLDERS) write(outside, `${folder}/private-1 - Mine.md`);
	return { top, repo, backlog, outside };
}

const FOLDERS = [
	"tasks",
	"completed",
	"archive/tasks",
	"drafts",
	"archive/drafts",
	"milestones",
	"archive/milestones",
	"docs",
	"decisions",
];

/** Puts a link at `at` that leads to `to`, moving what is there out of the way. */
function link(at: string, to: string, absolute = false): string {
	mkdirSync(dirname(at), { recursive: true });
	try {
		renameSync(at, `${at}-was`);
	} catch {
		// Nothing was there.
	}
	const text = absolute ? to : relative(dirname(at), to);
	symlinkSync(text, at, "dir");
	return text;
}

async function read(backlog: string, limits?: LimitsSource) {
	const reader = createBacklogReader(limits === undefined ? {} : { limits });
	const result = await reader.readBacklogFolder(dirname(backlog), "backlog");
	if (result.kind !== "read") throw new Error(result.kind);
	return result;
}

describe("a Backlog.md folder with a link in place of a folder of records", () => {
	it.each(FOLDERS.flatMap((folder) => [false, true].map((absolute) => ({ folder, absolute }))))(
		"names $folder, a link out of it (absolute: $absolute), and looks at nothing there",
		async ({ folder, absolute }) => {
			const { backlog, outside } = source();
			const text = link(join(backlog, folder), join(outside, folder), absolute);
			looksIn(outside);
			const { files, skipped, unread } = await read(backlog);
			expect(looksIn(outside)).toStrictEqual([]);
			expect(files.map((f) => f.path).filter((path) => path.includes("private"))).toStrictEqual([]);
			expect(skipped).toStrictEqual([
				{
					path: folder,
					reason: `${folder} is a symbolic link that leads out of the Backlog.md folder, to "${text}", so the import reads nothing through it. Put the folder itself in the link's place, then import again`,
				},
			]);
			expect(unread.filter(({ path }) => path === folder)).toStrictEqual([]);
		},
	);

	it("names a linked archive once, for the three folders below it", async () => {
		const { backlog, outside } = source();
		link(join(backlog, "archive"), join(outside, "archive"));
		looksIn(outside);
		const { files, skipped } = await read(backlog);
		expect(looksIn(outside)).toStrictEqual([]);
		expect(files.map((f) => f.path)).toStrictEqual(["config.yml", "tasks/atl-1 - One.md"]);
		expect(skipped).toMatchObject([
			{ path: "archive/tasks", reason: expect.stringMatching(/^archive is a symbolic link/) },
		]);
	});

	it("judges where a chain ends, and names each folder that leads through it", async () => {
		const { backlog, outside } = source();
		link(join(backlog, "docs"), join(backlog, "hop"));
		link(join(backlog, "drafts"), join(backlog, "hop"));
		link(join(backlog, "hop"), join(outside, "docs"));
		looksIn(outside);
		const { files, skipped } = await read(backlog);
		expect(looksIn(outside)).toStrictEqual([]);
		expect(files.some((f) => f.path.includes("private"))).toBe(false);
		expect(skipped.map((s) => s.path)).toStrictEqual(["docs", "drafts"]);
		for (const { reason } of skipped) expect(reason).toMatch(/^hop is a symbolic link/);
	});

	it("leaves the Backlog.md folder with ../docs, which is beside it, and says what to do", async () => {
		const { repo, backlog } = source();
		write(repo, "docs/doc-1 - Guide.md");
		link(join(backlog, "docs"), join(repo, "docs"));
		const { files, skipped } = await read(backlog);
		expect(files.some((f) => f.path.startsWith("docs/"))).toBe(false);
		expect(skipped[0]?.reason).toContain(
			"Put the folder itself in the link's place, then import again",
		);
	});

	it.each([false, true])(
		"reads one that stays inside (absolute: %s), by a detour too",
		async (absolute) => {
			const { backlog } = source();
			write(backlog, "handbook/doc-1 - Guide.md");
			write(backlog, "handbook/deep/doc-2 - More.md");
			link(join(backlog, "docs"), join(backlog, "handbook"), absolute);
			link(join(backlog, "drafts"), join(backlog, "docs"));
			const { files, skipped } = await read(backlog);
			expect(skipped).toStrictEqual([]);
			expect(files.map((f) => f.path)).toStrictEqual([
				"config.yml",
				"docs/deep/doc-2 - More.md",
				"docs/doc-1 - Guide.md",
				"drafts/doc-1 - Guide.md",
				"tasks/atl-1 - One.md",
			]);
		},
	);

	it("reads a Backlog.md folder that is itself reached through a link, as the person names it", async () => {
		const { top, backlog } = source();
		mkdirSync(join(top, "mine"));
		symlinkSync(backlog, join(top, "mine", "backlog"), "dir");
		const { files, folder } = await read(join(top, "mine", "backlog"));
		expect(folder).toBe(backlog);
		expect(files.map((f) => f.path)).toContain("tasks/atl-1 - One.md");
	});

	it("uses nothing of a folder that becomes a link while its files are read", async () => {
		const { backlog, outside } = source();
		write(backlog, "tasks/private-1 - Mine.md", "ours\n");
		// Asked for each file before it is read: the two places of the config, then the first task, once tasks/ is listed.
		let asked = 0;
		const limits: LimitsSource = {
			current: () => {
				asked += 1;
				if (asked === 3) link(join(backlog, "tasks"), join(outside, "tasks"));
				return DEFAULT_LIMITS;
			},
		};
		const { files, skipped } = await read(backlog, limits);
		expect(asked).toBeGreaterThan(3);
		expect(files.map((f) => f.path)).toStrictEqual(["config.yml"]);
		expect(skipped).toMatchObject([{ path: "tasks" }]);
	});

	it("looks at no link it only names, when that leads out", async () => {
		const { backlog, outside } = source();
		for (const [at, to] of [
			["shared", "docs"],
			["tasks/deep.d", "tasks"],
			["notes.md", "docs/private-1 - Mine.md"],
			["templates/linked", "docs"],
			["Docs", "docs"],
		] as const) {
			link(join(backlog, at), join(outside, to));
		}
		looksIn(outside);
		const { unread } = await read(backlog);
		expect(looksIn(outside)).toStrictEqual([]);
		const held = new Map(unread.map((entry) => [entry.path, entry.markdown]));
		expect(held.get("shared")).toBeNull();
		expect(held.get("notes.md")).toBe(1);
		expect(held.get("templates/")).toBeNull();
	});
});

describe("a backlog folder that a project's own settings name", () => {
	const within = (repo: string, path: string) =>
		createBacklogReader().readBacklogFolder(repo, path, { within: true });

	it("is read when it is in the project, through a link that stays there too", async () => {
		const { repo, backlog } = source();
		write(repo, "backlog.config.yml", 'project_name: "Atlas"\n');
		symlinkSync("backlog", join(repo, "plans"), "dir");
		for (const path of ["backlog", "./backlog", "plans", backlog]) {
			expect(await within(repo, path), path).toMatchObject({ kind: "read", folder: backlog });
		}
	});

	it("is not looked at when it is a link out, or a path out", async () => {
		const { repo, outside } = source();
		write(outside, "config.yml", 'project_name: "Private"\n');
		link(join(repo, "backlog"), outside);
		looksIn(outside);
		expect(await within(repo, "backlog")).toStrictEqual({
			kind: "unreadable",
			message: `backlog is a symbolic link that leads out of the project, to "${join("..", "outside")}", so ShipFR reads nothing through it`,
		});
		for (const path of ["../outside", outside]) {
			expect(await within(repo, path), path).toStrictEqual({ kind: "missing" });
		}
		expect(looksIn(outside)).toStrictEqual([]);
	});
});

/** macOS and Windows take no such name. */
const NO_BYTES = process.platform === "linux" ? undefined : "needs file names that are any bytes";

describe("a file whose name isn't valid UTF-8", () => {
	it.skipIf(NO_BYTES !== undefined)(
		skipped("is named, never left out in silence, as a folder of documents is", NO_BYTES),
		async () => {
			const { backlog } = source();
			const bytes = (path: string): Buffer =>
				Buffer.concat([Buffer.from(join(backlog, path)), Buffer.from([0xe9])]);
			mkdirSync(join(backlog, "docs"));
			mkdirSync(bytes("docs/caf"));
			writeFileSync(Buffer.concat([bytes("tasks/atl-2 - Caf"), Buffer.from(".md")]), "x\n");
			const { files, skipped } = await read(backlog);
			expect(files.map((f) => f.path)).toStrictEqual(["config.yml", "tasks/atl-1 - One.md"]);
			expect(skipped.map((s) => s.path)).toStrictEqual([
				"docs/caf\ufffd",
				"tasks/atl-2 - Caf\ufffd.md",
			]);
			for (const { reason } of skipped) expect(reason).toContain("may not be valid UTF-8");
		},
	);
});
