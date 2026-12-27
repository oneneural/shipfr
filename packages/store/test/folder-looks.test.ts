import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import type { ShipfrApi } from "@shipfr/contracts";
import { createShipfr } from "@shipfr/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createBacklogReader,
	createBundleReader,
	createFileActivityStore,
	createFileAgents,
	createFileContentStore,
	createFileLimits,
	createFileProjectLocks,
	createFileRegistry,
	createFileRetention,
	createFileRuntimeStore,
	createFileSearchIndex,
	createGitReader,
	createHomeFolders,
	createReviewSeals,
	createSettingsFile,
} from "../src/index.ts";
import { looksIn } from "./looks.ts";
import { tempFolder } from "./temp.ts";

vi.mock("node:fs", async (original) => (await import("./looks.ts")).noting(await original()));
vi.mock("node:fs/promises", async (original) =>
	(await import("./looks.ts")).noting(await original()),
);

// SHIP-709: a record folder is judged once for all the files one read takes from it, and again at that read's end.
// Judged for each file, `issue show` in a workspace of 10,000 issues took two thirds more CPU time and lists a fifth
// more. The next read judges it anew, since a pull can put a link in its place at any time.

const MARK = "PRIVATE";
const nameOf = (n: number): string => `ATL-${n}-one.md`;
const textOf = (title: string): string =>
	`---\nschema_version: 1\nid: "ATL-1"\ntitle: "${title}"\n---\n${title}\n`;

/** A folder of `files` record files in a project, and what a link in its place would lead to. */
function project(folder: string, files: number): { root: string; swap: () => string } {
	const root = join(tempFolder(), "work", "atlas");
	const outside = join(dirname(dirname(root)), "outside");
	for (const [at, title] of [
		[join(root, ".shipfr", folder), "own"],
		[outside, MARK],
	] as const) {
		mkdirSync(at, { recursive: true });
		for (let n = 1; n <= files; n++) writeFileSync(join(at, nameOf(n)), textOf(title));
	}
	const swap = (): string => {
		const at = join(root, ".shipfr", folder);
		renameSync(at, `${at}-was`);
		symlinkSync(relative(dirname(at), outside), at, "dir");
		return outside;
	};
	return { root, swap };
}

/** The looks in `root` since the last call at a folder on the way to a record, not at a record itself. */
const folderLooks = (root: string): string[] =>
	looksIn(root).filter((look) => /[\\/]\.shipfr(?:[\\/][a-z-]+)?$/.test(look));

const store = createFileContentStore();
const all = (files: number, read: (name: string) => Promise<unknown>): Promise<unknown[]> =>
	Promise.all(Array.from({ length: files }, (_, i) => read(nameOf(i + 1))));

/** Reads of a whole folder, as a list, a show and a search make them. */
const WHOLE = [
	{
		what: "every issue at once",
		folder: "issues",
		run: (root: string, files: number) => all(files, (name) => store.readIssueFile(root, name)),
	},
	{
		what: "every comment at once",
		folder: "comments",
		run: (root: string, files: number) => all(files, (name) => store.readCommentFile(root, name)),
	},
	{
		what: "findIssueFiles",
		folder: "issues",
		run: (root: string) => store.findIssueFiles(root, "title"),
	},
	{
		what: "readExecutionTexts",
		folder: "executions",
		run: (root: string) => store.readExecutionTexts(root),
	},
];

describe("a folder many records are read from", () => {
	it.each(WHOLE)("is looked at as often for 40 files as for 2: $what", async ({ folder, run }) => {
		const looks: number[] = [];
		for (const files of [2, 40]) {
			const { root } = project(folder, files);
			looksIn(root);
			const answer = await run(root, files);
			expect(JSON.stringify(answer)).toContain(nameOf(files).slice(0, 3));
			looks.push(folderLooks(root).length);
		}
		expect(looks[1]).toBe(looks[0]);
		// Two names on the way (`.shipfr` and the folder), before and after; a listing asks once more, and lists.
		expect(looks[0]).toBeLessThanOrEqual(7);
	});

	it.each(WHOLE)("is judged anew by the next read: $what", async ({ folder, run }) => {
		const { root, swap } = project(folder, 3);
		await run(root, 3);
		const outside = swap();
		looksIn(outside);
		const answer = await run(root, 3);
		expect(looksIn(outside)).toStrictEqual([]);
		expect(JSON.stringify(answer)).not.toContain(MARK);
		expect(JSON.stringify(answer)).toContain("leads out of the project");
	});

	it("gives nothing when it became a link in the middle of the read", async () => {
		const { root, swap } = project("issues", 2);
		const first = store.readIssueFile(root, nameOf(1));
		swap();
		const second = store.readIssueFile(root, nameOf(2));
		for (const read of await Promise.all([first, second])) {
			expect(read).toMatchObject({
				kind: "unreadable",
				message: expect.stringContaining("leads out of the project"),
				link: { path: ".shipfr/issues" },
			});
		}
	});
});

describe("the looks of whole commands", () => {
	const opened: { close(): void }[] = [];
	afterEach(() => {
		for (const each of opened.splice(0)) each.close();
	});

	/** The API over real files, as the app wires it, with two projects of `issues` issues each. */
	async function workspace(issues: number): Promise<{ api: ShipfrApi; root: string }> {
		const [data, home] = [tempFolder(), tempFolder()];
		const limits = createFileLimits(data);
		const runtime = createFileRuntimeStore(data);
		const index = createFileSearchIndex(data);
		const activity = createFileActivityStore(data);
		opened.push(runtime, index, activity);
		const api = createShipfr({
			backlog: createBacklogReader(),
			bundle: createBundleReader(),
			runtime,
			credentials: { live: () => [] },
			limits,
			index,
			activity,
			content: createFileContentStore({ limits }),
			retention: createFileRetention(data),
			settings: createSettingsFile(data),
			seals: createReviewSeals(data),
			registry: createFileRegistry(data),
			agents: createFileAgents(data),
			git: createGitReader({ env: { PATH: process.env.PATH }, platform: process.platform }),
			home: createHomeFolders({ env: {}, home, platform: process.platform }),
			locks: createFileProjectLocks(data),
			clock: { now: () => new Date("2026-12-26T10:00:00.000Z") },
			ids: { uuid: () => randomUUID() },
		});
		const root = tempFolder();
		for (const key of ["ATL", "BOR"]) {
			const cwd = join(root, key);
			mkdirSync(join(cwd, ".shipfr", "issues"), { recursive: true });
			const added = await api.addProject({ cwd, init: { key, name: key } });
			if (!added.ok) throw new Error(added.error.message);
			for (let n = 1; n <= issues; n++) {
				const uid = `019b3fa1-2ce8-7000-8000-${key === "ATL" ? "a" : "b"}${String(n).padStart(11, "0")}`;
				writeFileSync(
					join(cwd, ".shipfr", "issues", `${key}-${n}-one.md`),
					`---\nschema_version: 1\nuid: "${uid}"\nid: "${key}-${n}"\nproject_uid: "${added.value.project.uid}"\ntitle: "Harbour ${n}"\nstatus: todo\n---\n\nText.\n`,
				);
			}
		}
		return { api, root };
	}

	it.each([
		["issue list", (api: ShipfrApi, cwd: string) => api.listIssues({ scope: { cwd } })],
		[
			"issue show",
			(api: ShipfrApi, cwd: string) => api.showIssue({ scope: { cwd }, ref: "ATL-1" }),
		],
		["search", (api: ShipfrApi, cwd: string) => api.search({ scope: { cwd }, query: "harbour" })],
	] as const)("%s looks at folders as often for 40 issues as for 3", async (_what, run) => {
		const looks: number[] = [];
		for (const issues of [3, 40]) {
			const { api, root } = await workspace(issues);
			const cwd = join(root, "ATL");
			// The first read also fills caches and the index.
			expect(await run(api, cwd)).toMatchObject({ ok: true });
			looksIn(root);
			expect(await run(api, cwd)).toMatchObject({ ok: true });
			looks.push(folderLooks(root).length);
		}
		expect(looks[0]).toBeGreaterThan(0);
		expect(looks[1]).toBe(looks[0]);
	});
});
