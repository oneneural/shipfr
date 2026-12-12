import { execFile, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
	CreateProjectResult,
	DocList,
	HomeInfo,
	IssueCreate,
	ProjectList,
	SetHomeResult,
	WorkspaceInfo,
} from "@shipfr/contracts";
import { createHomeFolders } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { refusedRealHome } from "../../../test/real-home-guard.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { tilded } from "./tilde.ts";

// SHIP-282.3: projects in the ShipFR home (ADR 0016). `shipfr project create` makes one, `shipfr home` shows the home,
// `home set` and SHIPFR_PROJECTS_HOME move it, and `project list` says where each project lives.

type M = ReturnType<typeof machine>;

const FIRST_UID = "019b3fa1-2ce8-7000-8000-aaaaaaaaaaa1";

/** The descriptor `project create ATL --name Atlas` writes with the harness's clock and UIDs. */
const ATLAS_DESCRIPTOR = `---
schema_version: 1
uid: "${FIRST_UID}"
key: "ATL"
name: "Atlas"
created_at: "2026-11-29T12:00:00Z"
documentation:
  - key: docs
    path: docs
  - key: decisions
    path: decisions
---
`;

/** Git in the machine's temporary HOME, with no system configuration. */
/**
 * A path as the hints show it, one POSIX shell word: as it is when plain, else single-quoted, as a Windows path (its
 * backslashes) is, which PowerShell and Git Bash read as it is.
 */
function word(path: string): string {
	return /^[\w@%+=:,./~-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

function git(m: M, cwd: string, ...args: string[]): string {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: childEnv({ PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" }),
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
	return run.stdout.trim();
}

describe("shipfr project create", () => {
	it("makes a working project in the home, with docs and decisions mounts, registered", async () => {
		const m = machine();
		const home = join(m.home, "ShipFR");
		const atlas = join(home, "atlas");

		const run = await m.run(["project", "create", "ATL", "--name", "Atlas"]);
		expect(run).toStrictEqual({
			code: 0,
			stdout: `Created ATL  Atlas in ${tilded("ShipFR", "atlas")}\nUID     ${FIRST_UID}\nMounts  docs, decisions\nHome    ${tilded("ShipFR")}, not a Git repository\n`,
			stderr: "",
		});
		expect(readFileSync(join(atlas, ".shipfr", "project.md"), "utf8")).toBe(ATLAS_DESCRIPTOR);
		expect(readdirSync(home)).toStrictEqual(["atlas"]);
		expect(readdirSync(atlas).sort()).toStrictEqual([".shipfr", "decisions", "docs"]);
		expect(readdirSync(join(atlas, "docs"))).toStrictEqual([]);
		expect(readdirSync(join(atlas, "decisions"))).toStrictEqual([]);
		expect(m.registry()).toStrictEqual({
			schema_version: 1,
			projects: [{ uid: FIRST_UID, path: atlas, added_at: "2026-11-29T12:00:00Z" }],
		});

		// Issues and documents work there at once, without a warning about the empty mounts.
		const created = await m.run(
			["issue", "create", "--title", "First", "--json"],
			join(atlas, "docs"),
		);
		expect(created.code).toBe(0);
		expect(success<IssueCreate>(created).data.issue.id).toBe("ATL-1");
		writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n");
		const docs = await m.run(["doc", "list", "--json"], atlas);
		const listed = success<DocList>(docs);
		expect(listed.meta.warnings).toStrictEqual([]);
		expect(listed.data.documents.map((d) => d.path)).toStrictEqual(["docs/guide.md"]);
	});

	it("answers in JSON with the project, the home and its Git state, and records the home repository", async () => {
		const m = machine();
		const home = m.folder("ShipFR");
		git(m, home, "init", "-q", "-b", "main");

		const run = await m.run([
			"project",
			"create",
			"SHIP",
			"--name",
			"ShipFR",
			"--description",
			"The product.",
			"--json",
		]);
		const { data, command } = success<CreateProjectResult>(run);
		expect(command).toBe("project.create");
		expect(data.change).toBe("created");
		expect(data.project).toMatchObject({ key: "SHIP", name: "ShipFR", path: join(home, "shipfr") });
		expect(data.project.description).toBe("The product.");
		expect(data.project.documentation.map((mount) => mount.key)).toStrictEqual([
			"docs",
			"decisions",
		]);
		// The new folder holds empty folders only, which Git doesn't list; the descriptor is one path.
		expect(data.home).toStrictEqual({
			path: home,
			source: "default",
			git: { state: "repository", branch: "refs/heads/main", uncommitted: 1 },
		});
		expect(m.registry()).toMatchObject({
			projects: [
				{
					path: join(home, "shipfr"),
					git: { common_dir: join(home, ".git"), branch: "refs/heads/main" },
				},
			],
		});
		expect((await m.run(["project", "create", "ATL"])).stdout).toContain(
			`Home    ${tilded("ShipFR")}, branch main, 2 uncommitted paths: commit them in ${tilded("ShipFR")} when ready (ShipFR doesn't)\n`,
		);
	});

	it("names the folder from --folder, else the name's slug, else the key", async () => {
		const m = machine();
		const path = async (args: string[]): Promise<string> =>
			success<CreateProjectResult>(await m.run(["project", "create", ...args, "--json"])).data
				.project.path;
		expect(await path(["ATL", "--name", "Atlas Web App"])).toBe(
			join(m.home, "ShipFR", "atlas-web-app"),
		);
		expect(await path(["OPS"])).toBe(join(m.home, "ShipFR", "ops"));
		expect(await path(["DOC", "--name", "Docs", "--folder", "Team Docs"])).toBe(
			join(m.home, "ShipFR", "Team Docs"),
		);
		expect(await path(["NUM", "--name", "!!!"])).toBe(join(m.home, "ShipFR", "num"));
	});

	it("refuses a key already registered and a folder that exists, writing nothing", async () => {
		const m = machine();
		const home = join(m.home, "ShipFR");
		expect((await m.run(["project", "create", "ATL", "--name", "Atlas"])).code).toBe(0);
		// A folder project with the key BET, registered with project add.
		const beta = m.folder("dev/beta");
		expect((await m.run(["project", "add", "--init", "--key", "BET"], beta)).code).toBe(0);
		mkdirSync(join(home, "notes"));
		const before = { home: snapshot(home), registry: readFileSync(m.registryPath) };

		const taken = await m.run(["project", "create", "ATL", "--folder", "other", "--json"]);
		expect(taken.code).toBe(4);
		expect(failed(taken).error).toMatchObject({
			code: "conflict.key_taken",
			details: { project: { uid: FIRST_UID, key: "ATL", path: join(home, "atlas") } },
		});
		const folderKey = await m.run(["project", "create", "BET", "--json"]);
		expect(failed(folderKey).error.code).toBe("conflict.key_taken");

		for (const folder of ["atlas", "notes"]) {
			const exists = await m.run(["project", "create", "NEW", "--folder", folder, "--json"]);
			expect(exists.code).toBe(4);
			expect(failed(exists).error).toMatchObject({
				code: "conflict.folder_exists",
				details: { path: join(home, folder) },
			});
		}
		const human = await m.run(["project", "create", "NEW", "--folder", "notes"]);
		expect(human.stderr).toContain("already exists in the home. (conflict.folder_exists)");

		for (const args of [
			["atl"],
			["NEW", "--folder", ".hidden"],
			["NEW", "--folder", "a/b"],
			["NEW", "--name", "two\nlines"],
		]) {
			const bad = await m.run(["project", "create", ...args, "--json"]);
			expect(bad.code).toBe(2);
			expect(failed(bad).error.code).toBe("invalid_input");
		}
		expect(snapshot(home)).toStrictEqual(before.home);
		expect(readFileSync(m.registryPath)).toStrictEqual(before.registry);
	});

	it("refuses a home that is a file, before writing anything", async () => {
		const m = machine();
		writeFileSync(join(m.home, "ShipFR"), "not a folder\n");
		const run = await m.run(["project", "create", "ATL", "--json"]);
		expect(run.code).toBe(2);
		expect(failed(run).error).toMatchObject({
			code: "invalid_input",
			details: { reason: "not_a_folder" },
		});
		expect(m.registry()).toBeNull();
	});
});

describe("shipfr home", () => {
	it("is ~/ShipFR by default, and reads never create it", async () => {
		const m = machine();
		const home = join(m.home, "ShipFR");
		const shown = await m.run(["home"]);
		expect(shown).toStrictEqual({
			code: 0,
			stdout: `Home  ${tilded("ShipFR")} (the default; not created yet: \`shipfr project create\` creates it)\nGit   not a Git repository\n\nNo projects in the home yet: \`shipfr project create KEY --name NAME\` makes one.\n`,
			stderr: "",
		});
		const json = success<HomeInfo>(await m.run(["home", "--json"]));
		expect(json.command).toBe("home.show");
		expect(json.data).toStrictEqual({
			path: home,
			source: "default",
			exists: false,
			git: { state: "none", branch: null, uncommitted: null },
			projects: [],
		});
		for (const args of [["project", "list"], ["workspace"], ["project", "list", "--json"]]) {
			expect((await m.run(args)).code).toBe(0);
		}
		expect(existsSync(home)).toBe(false);
		expect(existsSync(m.data)).toBe(false);
	});

	it("lists the home's projects: registered, not registered, registered elsewhere and missing", async () => {
		const m = machine();
		const home = join(m.home, "ShipFR");
		for (const key of ["ATL", "BET", "GAM"]) {
			expect((await m.run(["project", "create", key])).code).toBe(0);
		}
		// A copy of Atlas (the same UID), a project nobody registered, a folder of notes, and Gamma's folder gone.
		cpSync(join(home, "atl"), join(home, "atl-copy"), { recursive: true });
		const fresh = join(home, "fresh");
		mkdirSync(join(fresh, ".shipfr"), { recursive: true });
		writeFileSync(
			join(fresh, ".shipfr", "project.md"),
			'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000f00d"\nkey: "NEW"\nname: "Fresh"\n---\n',
		);
		mkdirSync(join(home, "notes"));
		mkdirSync(join(home, ".hidden", ".shipfr"), { recursive: true });
		renameSync(join(home, "gam"), join(m.home, "gamma-elsewhere"));
		git(m, home, "init", "-q", "-b", "main");
		writeFileSync(join(home, "README.md"), "# Home\n");

		const before = snapshot(home);
		const json = success<HomeInfo>(await m.run(["home", "--json"]));
		expect(json.data.exists).toBe(true);
		expect(json.data.git).toStrictEqual({
			state: "repository",
			branch: "refs/heads/main",
			uncommitted: 5,
		});
		expect(json.data.projects).toStrictEqual([
			{
				folder: "atl",
				path: join(home, "atl"),
				uid: FIRST_UID,
				key: "ATL",
				name: "ATL",
				state: "registered",
				hint: null,
			},
			{
				folder: "atl-copy",
				path: join(home, "atl-copy"),
				uid: FIRST_UID,
				key: "ATL",
				name: "ATL",
				state: "registered_elsewhere",
				hint: `Registered at ${join(home, "atl")}. If you moved it here, run \`shipfr project relocate\` in ${word(join(home, "atl-copy"))}; if it is a copy, run \`shipfr project add\` there to attach it as another checkout or fork it.`,
			},
			{
				folder: "bet",
				path: join(home, "bet"),
				uid: "019b3fa1-2ce8-7000-8000-aaaaaaaaaaa2",
				key: "BET",
				name: "BET",
				state: "registered",
				hint: null,
			},
			{
				folder: "fresh",
				path: fresh,
				uid: "019b3fa1-2ce8-7000-8000-00000000f00d",
				key: "NEW",
				name: "Fresh",
				state: "unregistered",
				hint: `shipfr project add ${word(fresh)}`,
			},
			{
				folder: "gam",
				path: join(home, "gam"),
				uid: "019b3fa1-2ce8-7000-8000-aaaaaaaaaaa3",
				key: null,
				name: null,
				state: "missing",
				hint: null,
			},
		]);
		expect(snapshot(home)).toStrictEqual(before);

		const human = await m.run(["home"]);
		expect(human.stdout).toBe(
			[
				`Home  ${tilded("ShipFR")} (the default)`,
				`Git   branch main, 5 uncommitted paths: commit them in ${tilded("ShipFR")} when ready (ShipFR doesn't)`,
				"",
				"FOLDER    KEY  NAME",
				"atl       ATL  ATL    registered",
				"atl-copy  ATL  ATL    registered elsewhere",
				"bet       BET  BET    registered",
				"fresh     NEW  Fresh  not registered",
				"gam       -    -      missing",
				"",
				"5 projects",
				"",
				`atl-copy: Registered at ${join(home, "atl")}. If you moved it here, run \`shipfr project relocate\` in ${word(join(home, "atl-copy"))}; if it is a copy, run \`shipfr project add\` there to attach it as another checkout or fork it.`,
				`fresh: shipfr project add ${word(fresh)}`,
				"",
			].join("\n"),
		);

		// The hint's command registers it.
		expect((await m.run(["project", "add", fresh])).code).toBe(0);
		const after = success<HomeInfo>(await m.run(["home", "--json"]));
		expect(after.data.projects.find((p) => p.folder === "fresh")?.state).toBe("registered");
	});

	it("moves with home set, keeping projects registered where they are", async () => {
		const m = machine();
		expect((await m.run(["project", "create", "ATL"])).code).toBe(0);
		const work = m.folder("work");

		const set = await m.run(["home", "set", "projects", "--json"], work);
		const { data, command } = success<SetHomeResult>(set);
		expect(command).toBe("home.set");
		expect(data).toStrictEqual({ previous: join(m.home, "ShipFR"), path: join(work, "projects") });
		expect(existsSync(join(work, "projects"))).toBe(false);
		expect(m.registry()).toMatchObject({ schema_version: 1, home: join(work, "projects") });

		const home = success<HomeInfo>(await m.run(["home", "--json"]));
		expect(home.data).toMatchObject({
			path: join(work, "projects"),
			source: "config",
			exists: false,
			projects: [],
		});
		expect((await m.run(["project", "create", "BET", "--json"])).code).toBe(0);
		expect(existsSync(join(work, "projects", "bet", ".shipfr", "project.md"))).toBe(true);

		// Atlas stays registered in the old home and keeps working; it now lives in a folder of its own.
		const list = success<ProjectList>(await m.run(["project", "list", "--json"]));
		expect(list.data.projects.map((p) => [p.key, p.location])).toStrictEqual([
			["ATL", "folder"],
			["BET", "home"],
		]);
		expect((await m.run(["issue", "list"], join(m.home, "ShipFR", "atl"))).code).toBe(0);

		const human = await m.run(["home", "set", join(m.home, "ShipFR")]);
		expect(human.stdout).toBe(
			`Set the home\nHome  ${tilded("ShipFR")}\nWas   ${tilded("work", "projects")}\nProjects already registered stay where they are; \`shipfr project create\` makes new ones here.\n`,
		);
	});

	it("refuses a home inside the data folder or onto a file", async () => {
		const m = machine();
		expect((await m.run(["project", "create", "ATL"])).code).toBe(0);
		const registry = readFileSync(m.registryPath);
		const inside = await m.run(["home", "set", join(m.data, "projects"), "--json"]);
		expect(inside.code).toBe(2);
		expect(failed(inside).error).toMatchObject({
			code: "invalid_input",
			details: { reason: "inside_data_folder" },
		});
		writeFileSync(join(m.home, "file"), "x\n");
		const file = await m.run(["home", "set", "file", "--json"]);
		expect(failed(file).error).toMatchObject({
			code: "invalid_input",
			details: { reason: "not_a_folder" },
		});
		expect(readFileSync(m.registryPath)).toStrictEqual(registry);
	});

	it("is overridden by SHIPFR_PROJECTS_HOME, which must be absolute", async () => {
		const m = machine();
		const elsewhere = join(m.home, "elsewhere");
		expect((await m.run(["home", "set", "configured"])).code).toBe(0);
		const env = { SHIPFR_PROJECTS_HOME: elsewhere };

		const home = success<HomeInfo>(await m.runWith(env, ["home", "--json"]));
		expect(home.data).toMatchObject({ path: elsewhere, source: "env" });
		const created = success<CreateProjectResult>(
			await m.runWith(env, ["project", "create", "ATL", "--json"]),
		);
		expect(created.data.project.path).toBe(join(elsewhere, "atl"));
		expect(
			success<WorkspaceInfo>(await m.runWith(env, ["workspace", "--json"])).data.home,
		).toStrictEqual({
			path: elsewhere,
			source: "env",
		});
		expect((await m.runWith(env, ["workspace"])).stdout).toContain(
			`Home         ${tilded("elsewhere")} (SHIPFR_PROJECTS_HOME)\n`,
		);

		const set = success<SetHomeResult>(await m.runWith(env, ["home", "set", "next", "--json"]));
		expect(set.data.path).toBe(join(m.home, "next"));
		expect(set.meta.warnings.map((w) => w.code)).toStrictEqual(["home.overridden"]);
		expect(m.registry()).toMatchObject({ home: join(m.home, "next") });

		for (const args of [
			["home"],
			["project", "create", "BET"],
			["project", "list"],
			["workspace"],
		]) {
			const relative = await m.runWith({ SHIPFR_PROJECTS_HOME: "relative/home" }, [
				...args,
				"--json",
			]);
			expect(relative.code).toBe(2);
			expect(failed(relative).error).toMatchObject({
				code: "invalid_input",
				details: { variable: "SHIPFR_PROJECTS_HOME", value: "relative/home" },
			});
		}
		// Empty is unset.
		expect(
			success<HomeInfo>(await m.runWith({ SHIPFR_PROJECTS_HOME: "" }, ["home", "--json"])).data
				.source,
		).toBe("config");
	});

	it("reports a registry whose home is not an absolute path, and never overwrites it", async () => {
		const m = machine();
		mkdirSync(m.data, { recursive: true });
		writeFileSync(m.registryPath, '{ "schema_version": 1, "home": "relative", "projects": [] }\n');
		const run = await m.run(["home", "--json"]);
		expect(run.code).toBe(6);
		expect(failed(run).error.code).toBe("store.registry_invalid");
		expect((await m.run(["home", "set", "x"])).code).toBe(6);
		expect(readFileSync(m.registryPath, "utf8")).toBe(
			'{ "schema_version": 1, "home": "relative", "projects": [] }\n',
		);
	});
});

describe("shipfr project list", () => {
	it("shows home projects and folder projects together, with where each lives", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		expect((await m.run(["project", "create", "SHIP", "--name", "ShipFR"])).code).toBe(0);

		const json = success<ProjectList>(await m.run(["project", "list", "--json"]));
		expect(json.data.home).toStrictEqual({ path: join(m.home, "ShipFR"), source: "default" });
		expect(json.data.projects.map((p) => [p.key, p.location, p.path])).toStrictEqual([
			["ATL", "folder", atlas],
			["SHIP", "home", join(m.home, "ShipFR", "shipfr")],
		]);
		expect((await m.run(["project", "list"])).stdout).toBe(
			[
				"KEY   NAME    ISSUES  IN      PATH",
				`ATL   Atlas   5       folder  ${tilded("dev", "atlas")}`,
				`SHIP  ShipFR  0       home    ${tilded("ShipFR", "shipfr")}`,
				"",
				`2 projects, 1 in the home (${tilded("ShipFR")})`,
				"",
			].join("\n"),
		);
	});
});

describe("the home through the service", () => {
	it("creates and lists through a running service, and SHIPFR_PROJECTS_HOME stays the command's own", async () => {
		const m = machine();
		const service = await startService(m);
		const created = shipfr(["project", "create", "ATL", "--json"], m.home, m);
		expect(
			success<CreateProjectResult>({ ...created, code: created.code ?? -1 }).data.project.path,
		).toBe(join(m.home, "ShipFR", "atl"));
		const status = JSON.parse(shipfr(["service", "status", "--json"], m.home, m).stdout);
		expect(status.data).toMatchObject({ pid: service.pid, requests: expect.any(Number) });
		expect(status.data.requests).toBeGreaterThan(0);

		const elsewhere = join(m.home, "elsewhere");
		const env = { SHIPFR_PROJECTS_HOME: elsewhere };
		const shown = shipfr(["home", "--json"], m.home, m, env);
		expect(JSON.parse(shown.stdout).data).toMatchObject({ path: elsewhere, source: "env" });
		const other = shipfr(["project", "create", "BET", "--json"], m.home, m, env);
		expect(JSON.parse(other.stdout).data.project.path).toBe(join(elsewhere, "bet"));
		const list = JSON.parse(shipfr(["project", "list", "--json"], m.home, m).stdout) as {
			data: ProjectList;
		};
		expect(list.data.projects.map((p) => [p.key, p.location])).toStrictEqual([
			["ATL", "home"],
			["BET", "folder"],
		]);
	});
});

describe("the real ShipFR home", () => {
	it("is never what a test resolves: the harness's home is inside its temporary HOME", async () => {
		const m = machine();
		const { data } = success<HomeInfo>(await m.run(["home", "--json"]));
		expect(data.path).toBe(join(m.home, "ShipFR"));
		expect(data.path.startsWith(m.root)).toBe(true);
		expect(data.path).not.toBe(join(homedir(), "ShipFR"));
	});

	it("is refused by the run's guard, which fails the run when a test reaches it", async () => {
		const real = createHomeFolders({ env: {}, home: homedir() });
		expect(await refusedRealHome(() => real.list(real.fallback))).toBe(true);
		expect(await refusedRealHome(() => real.locate("/", join(real.fallback, "x")))).toBe(true);
	});

	// SHIP-364.20: on Windows a process takes its home from USERPROFILE, so a test's node process with an environment
	// built by hand (HOME, no USERPROFILE) found the runner's own profile. The guard refuses one on every system.
	it("is out of reach of node started by a test: an environment of its own comes from childEnv", async () => {
		const own = { PATH: process.env.PATH, HOME: machine().home };
		const quiet = { env: own, stdio: "ignore" } as const;
		expect(await refusedRealHome(async () => spawnSync(process.execPath, ["-e", ""], quiet))).toBe(
			true,
		);
		expect(
			await refusedRealHome(() => promisify(execFile)(process.execPath, ["-e", ""], quiet)),
		).toBe(true);
		const kept = spawnSync(process.execPath, ["-e", ""], { ...quiet, env: childEnv(own) });
		expect(kept.status).toBe(0);
	});
});
