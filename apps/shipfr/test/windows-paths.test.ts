import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type {
	BackupCreated,
	BackupRestored,
	IssueCreate,
	IssueShow,
	ProjectDetail,
	ProjectList,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { skipped } from "../../../test/skips.ts";
import { failed, machine, type Run, snapshot, success } from "./harness.ts";

// Paths on Windows (SHIP-364.3, ADR 0036): one registered project from every spelling of its path, an issue whose
// path passes 260 characters, and the names Windows can't hold refused on every system. The first runs only on
// Windows; the other two on every system, where Linux and macOS prove the same flow without the limit.

type M = ReturnType<typeof machine>;

const notWindows =
	process.platform === "win32"
		? undefined
		: "drive letters, subst drives and junctions are Windows' own";

/** The data of a successful `--json` run, failing with its output otherwise. */
function data<T>(run: Run): T {
	expect(run.code, `${run.stdout}${run.stderr}`).toBe(0);
	return success<T>(run).data;
}

/** The project's registered paths. */
function registered(m: M): string[] {
	const registry = m.registry() as { projects: { path: string }[] } | null;
	return (registry?.projects ?? []).map((project) => project.path);
}

describe("one registered project from any spelling of its path (AC-1)", () => {
	it.skipIf(notWindows !== undefined)(
		skipped(
			"finds it from C:\\, c:\\, a subst drive and a junction, and the registry keeps one native path",
			notWindows,
		),
		async () => {
			const m = machine();
			const atlas = m.project("atlas");
			const real = realpathSync.native(atlas);
			data<ProjectDetail>(await m.run(["project", "add", "--json"], atlas));
			// The native form: what the system's own realpath gives, the drive letter upper-cased (call 7).
			expect(registered(m)).toStrictEqual([real]);
			expect(real).toMatch(/^[A-Z]:\\/);

			const lower = `${real[0]?.toLowerCase()}${real.slice(1)}`;
			const junction = join(m.root, "via-junction");
			symlinkSync(real, junction, "junction");
			const drive = freeDrive();
			execFileSync("subst", [drive, dirname(real)], { windowsHide: true });
			try {
				const spellings = [real, lower, junction, `${drive}\\${basename(real)}`];
				for (const cwd of spellings) {
					// From a folder in each spelling, and naming the project by that path.
					const here = data<ProjectDetail>(await m.run(["project", "show", "--json"], cwd));
					expect(here.path, cwd).toBe(real);
					const named = data<ProjectDetail>(
						await m.run(["project", "show", "--project", cwd, "--json"], m.home),
					);
					expect(named.path, cwd).toBe(real);
					const issues = await m.run(["issue", "list", "--json"], join(cwd, "src"));
					expect(issues.code, `${cwd}: ${issues.stdout}${issues.stderr}`).toBe(0);
				}
				// Adding it again from another spelling is the same project: nothing new registered.
				for (const cwd of [lower, junction, `${drive}\\${basename(real)}`]) {
					expect((await m.run(["project", "add"], cwd)).code, cwd).toBe(0);
				}
				expect(registered(m)).toStrictEqual([real]);
				const list = data<ProjectList>(await m.run(["project", "list", "--json"]));
				expect(list.projects.map((p) => p.path)).toStrictEqual([real]);
			} finally {
				execFileSync("subst", [drive, "/D"], { windowsHide: true });
			}
		},
	);
});

/** A drive letter no volume or subst drive uses, from Z down. */
function freeDrive(): string {
	for (const letter of "ZYXWVUTSRQPONMLKJIHG") {
		if (!existsSync(`${letter}:\\`)) return `${letter}:`;
	}
	throw new Error("no free drive letter for subst");
}

describe("an issue whose path passes 260 characters (AC-2)", () => {
	it("is created, edited, claimed, backed up, restored and exported", async () => {
		const m = machine();
		// Folders deep enough that the project folder's own path passes 260 characters wherever the temporary folder
		// is: too long for a process to start in, or for Git to enter, on Windows (ADR 0036).
		const deep = ["a", "b", "c", "d"].map((letter) => letter.repeat(60)).join("/");
		const atlas = m.project("atlas", `${deep}/atlas`);
		expect(atlas.length).toBeGreaterThan(260);
		// Git for Windows can't make or enter a folder this long, so the repository is made in a short folder and its
		// .git moved in by Node, which reaches long paths on every system.
		const short = m.folder("repo");
		execFileSync("git", ["init", "-q"], {
			cwd: short,
			env: childEnv({ PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" }),
			windowsHide: true,
		});
		renameSync(join(short, ".git"), join(atlas, ".git"));
		data<ProjectDetail>(await m.run(["project", "add", "--json"], atlas));
		const entry = (m.registry() as { projects: { git?: { common_dir: string } }[] }).projects[0];
		expect(entry).toBeDefined();
		if (process.platform === "win32") {
			// Git for Windows can't enter a folder this long (-C is applied before core.longpaths is read), so ShipFR
			// refuses the call before Git runs and records no repository (ADR 0036, long paths); the rest works. The
			// registry's `git` is optional: an entry with no repository has no `git` key (data-folder.md).
			expect(entry).not.toHaveProperty("git");
		} else {
			// Git answered for the folder: the registry records its repository.
			expect(entry?.git?.common_dir).toBe(join(realpathSync.native(atlas), ".git"));
		}

		const title = "Write the long path guide for every system ShipFR runs on, Windows too";
		const created = data<IssueCreate>(
			await m.run(["issue", "create", "--title", title, "--json"], atlas),
		);
		const id = created.issue.id ?? "";
		const file = join(atlas, created.issue.file);
		expect(file.length).toBeGreaterThan(260);
		expect(existsSync(file)).toBe(true);

		const edited = data<Pick<IssueShow, "issue">>(
			await m.run(["issue", "edit", id, "--priority", "high", "--json"], atlas),
		);
		expect(edited.issue.priority).toBe("high");
		expect((await m.run(["issue", "claim", id, "--actor", "dana", "--json"], atlas)).code).toBe(0);
		expect((await m.run(["issue", "release", id, "--actor", "dana", "--json"], atlas)).code).toBe(
			0,
		);

		const zip = join(m.root, "atlas-backup.zip");
		data<BackupCreated>(await m.run(["backup", "create", "--output", zip, "--json"], atlas));
		const bundle = join(m.root, "atlas.jsonl");
		expect((await m.run(["export", "bundle", "--output", bundle], atlas)).code).toBe(0);
		expect(existsSync(bundle)).toBe(true);
		const archive = join(m.root, "atlas.zip");
		expect((await m.run(["export", "archive", "--output", archive], atlas)).code).toBe(0);
		expect(existsSync(archive)).toBe(true);

		// Restored on another machine into a folder as deep, the issue's path passes 260 characters there too.
		const b = machine();
		const parent = b.folder(deep);
		const into = join(parent, "atlas");
		data<BackupRestored>(await b.run(["backup", "restore", zip, "--into", into, "--json"]));
		const restored = join(into, created.issue.file);
		expect(restored.length).toBeGreaterThan(260);
		const shown = data<IssueShow>(await b.run(["issue", "show", id, "--json"], into));
		expect(shown.issue).toMatchObject({ id, title, priority: "high" });
	});
});

describe("names Windows can't hold (AC-3)", () => {
	it("refuses to make a document or folder named con, nul.md or ending in a dot, writing nothing", async () => {
		const m = machine();
		expect((await m.run(["project", "create", "NOTE", "--name", "Notes"])).code).toBe(0);
		const root = join(m.home, "ShipFR", "notes");
		const before = snapshot(root);
		for (const [path, why] of [
			["docs/con.md", "`con.md` is a name Windows keeps for a device"],
			["docs/nul.md", "`nul.md` is a name Windows keeps for a device"],
			["docs/CON/guide.md", "`CON` is a name Windows keeps for a device"],
			["docs/guides./setup.md", "`guides.` ends in a dot"],
			["docs/what?.md", "`what?.md` holds `?`"],
		] as const) {
			const run = await m.run(["doc", "create", path, "--json"], root);
			expect(run.code, path).toBe(2);
			expect(failed(run).error).toMatchObject({
				code: "invalid_input",
				details: { reason: "windows_name", path },
			});
			const human = await m.run(["doc", "create", path], root);
			expect(human.stderr, path).toContain(`error: ${path} can't be created: ${why}`);
			expect(human.stderr, path).toContain("hint: Choose another name");
		}
		expect(snapshot(root)).toStrictEqual(before);

		const folder = await m.run(["project", "create", "CON", "--name", "Con", "--json"]);
		expect(folder.code).toBe(2);
		expect(failed(folder).error).toMatchObject({
			code: "invalid_input",
			details: { folder: "con", reason: "windows_name" },
		});
		const dotted = await m.run(["project", "create", "DOT", "--folder", "dots.", "--json"]);
		expect(failed(dotted).error.details).toMatchObject({ reason: "windows_name" });
		expect(readdirSync(join(m.home, "ShipFR"))).toStrictEqual(["notes"]);
	});

	const windows =
		process.platform === "win32" ? "Windows can't hold a folder named `Notes: inbox`" : undefined;
	it.skipIf(windows !== undefined)(
		skipped(
			"puts a document in a folder already there, whatever its name, and refuses only what it makes",
			windows,
		),
		async () => {
			const m = machine();
			expect((await m.run(["project", "create", "NOTE", "--name", "Notes"])).code).toBe(0);
			const root = join(m.home, "ShipFR", "notes");
			// A mount made before the rule, on Linux or macOS: its folder and its subfolder are the person's.
			mkdirSync(join(root, "Notes: inbox", "later?"), { recursive: true });
			writeFileSync(join(root, "Notes: inbox", "old.md"), "# Old\n");
			expect((await m.run(["doc", "mount", "Notes: inbox"], root)).code).toBe(0);
			for (const path of ["Notes: inbox/a.md", "Notes: inbox/later?/b.md"]) {
				const run = await m.run(["doc", "create", path, "--json"], root);
				expect(run.code, `${path}: ${run.stdout}${run.stderr}`).toBe(0);
				expect(existsSync(join(root, ...path.split("/")))).toBe(true);
			}
			const made = await m.run(["doc", "create", "Notes: inbox/new: one/c.md", "--json"], root);
			expect(failed(made).error).toMatchObject({
				code: "invalid_input",
				details: { reason: "windows_name", path: "Notes: inbox/new: one/c.md" },
			});
			expect(existsSync(join(root, "Notes: inbox", "new: one"))).toBe(false);
		},
	);
});
