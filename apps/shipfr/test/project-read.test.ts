import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectDetail, ProjectList, WorkspaceInfo } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success, VERSION } from "./harness.ts";
import { tilded } from "./tilde.ts";

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

/** Atlas and a new RES project registered with the CLI, then a registry that also lists broken projects. */
async function registered() {
	const m = machine();
	const atlas = m.project("atlas");
	const research = m.folder("dev/research");
	await m.run(["project", "add"], atlas);
	await m.run(["project", "add", "--init", "--key", "RES", "--name", "Research"], research);
	return { m, atlas, research };
}

/** Lists fixture projects in the registry directly, as if they broke after registration. */
function alsoRegister(m: ReturnType<typeof machine>, projects: Record<string, string>): void {
	const current = m.registry() as { projects: unknown[] };
	const extra = Object.entries(projects).map(([uid, path]) => ({
		uid,
		path,
		added_at: "2026-11-01T00:00:00Z",
	}));
	writeFileSync(
		m.registryPath,
		JSON.stringify({ schema_version: 1, projects: [...current.projects, ...extra] }),
	);
}

describe("shipfr project list", () => {
	it("prints every project with key, name and path", async () => {
		const { m } = await registered();
		const run = await m.run(["project", "list"]);
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				"KEY  NAME      ISSUES  IN      PATH",
				`ATL  Atlas     5       folder  ${tilded("dev", "atlas")}`,
				`RES  Research  0       folder  ${tilded("dev", "research")}`,
				"",
				`2 projects, 0 in the home (${tilded("ShipFR")})`,
				"",
			].join("\n"),
			stderr: "",
		});
	});

	it("prints the projects as JSON", async () => {
		const { m, atlas } = await registered();
		const json = success<ProjectList>(await m.run(["project", "list", "--json"]));
		expect(json).toMatchObject({
			schema_version: 1,
			ok: true,
			command: "project.list",
			meta: { warnings: [] },
		});
		expect(json.data.projects[0]).toStrictEqual({
			uid: ATLAS_UID,
			key: "ATL",
			name: "Atlas",
			path: atlas,
			added_at: "2026-11-29T12:00:00Z",
			archived_at: null,
			git: null,
			state: "ok",
			diagnostics: [],
			issue_count: 5,
			location: "folder",
		});
	});

	it("shows broken projects with their problems and still exits 0", async () => {
		const { m } = await registered();
		const invalid = m.project("invalid");
		const newer = m.project("newer");
		const gone = m.project("atlas", "gone");
		alsoRegister(m, {
			"019b3fa1-2ce8-7000-8000-000000000003": invalid,
			"019b3fa1-2ce8-7000-8000-000000000004": newer,
			"019b3fa1-2ce8-7000-8000-000000000009": gone,
		});
		rmSync(gone, { recursive: true });

		const run = await m.run(["project", "list"]);
		expect(run.code).toBe(0);
		expect(run.stdout).toBe(
			[
				"KEY  NAME      ISSUES  IN      PATH",
				`ATL  Atlas     5       folder  ${tilded("dev", "atlas")}`,
				`inv  -         0       folder  ${tilded("dev", "invalid")}   invalid`,
				`NEW  Newer     0       folder  ${tilded("dev", "newer")}     read-only`,
				`RES  Research  0       folder  ${tilded("dev", "research")}`,
				`-    -         -       folder  ${tilded("dev", "gone")}      unavailable`,
				"",
				`5 projects, 0 in the home (${tilded("ShipFR")}), 3 with problems`,
				"",
				`inv  ${tilded("dev", "invalid", ".shipfr", "project.md")}`,
				'  error   line 4   `key` must be 2 to 10 characters: an uppercase letter, then uppercase letters or digits (ATL); found "inv". (validation.bad_value)',
				'  error   line 5   `name` must be a non-empty string without line breaks; found "". (validation.bad_value)',
				'  error   line 6   `created_at` must be an RFC 3339 UTC timestamp such as "2026-11-29T10:05:00Z"; found "2026-02-30T10:00:00Z". (validation.bad_value)',
				"  error   line 8   `extensions` must be a mapping of namespaces such as acme or com.example.sync; the shipfr namespace is reserved; found a mapping. (validation.bad_value)",
				"  note    line 7   `owner` is not a ShipFR key; it is kept as written. Third-party data belongs under `extensions`. (metadata.unknown_key)",
				`NEW  ${tilded("dev", "newer")}`,
				"  warning line 2   The descriptor uses schema_version 2; this ShipFR supports 1. It is shown read-only and never written. (schema.unsupported)",
				tilded("dev", "gone"),
				`  error            There is no .shipfr/project.md at ${gone}. The folder was moved, deleted or is not mounted. If it moved, run \`shipfr project relocate\` in its new folder. (registry.project_missing)`,
				"",
			].join("\n"),
		);
	});

	it("says how to start when nothing is registered", async () => {
		const m = machine();
		expect(await m.run(["project", "list"])).toStrictEqual({
			code: 0,
			stdout:
				"No projects registered yet.\nRun `shipfr project create KEY` to make one in the home, or `shipfr project add` in a project folder to register it.\n",
			stderr: "",
		});
	});

	it("reports an unreadable registry as a store error", async () => {
		const m = machine();
		mkdirSync(m.data, { recursive: true });
		writeFileSync(m.registryPath, "{ not json");
		const run = await m.run(["project", "list", "--json"]);
		expect(run.code).toBe(6);
		expect(failed(run).error).toMatchObject({
			code: "store.registry_invalid",
			category: "store_unavailable",
		});
	});
});

describe("shipfr project show", () => {
	it("shows the project you are in, from any folder inside it", async () => {
		const { m, atlas } = await registered();
		const run = await m.run(["project", "show"], join(atlas, "src"));
		expect(run.code).toBe(0);
		expect(run.stdout).toBe(
			[
				"ATL  Atlas",
				`Path         ${tilded("dev", "atlas")}`,
				`UID          ${ATLAS_UID}`,
				"State        ok",
				"Issues       5",
				"Added        2026-11-29T12:00:00Z",
				"Created      2026-11-29T10:00:00Z",
				"Description  A trip planner, used as the ShipFR example project.",
				`Descriptor   .shipfr/project.md  ${success<ProjectDetail>(await m.run(["project", "show", "--json"], atlas)).data.descriptor.revision?.slice(0, 19)}`,
				"",
				"Overview",
				"  Atlas plans trips for small groups. This overview is free Markdown: ShipFR shows it on the project page and never parses it.",
				"",
			].join("\n"),
		);
	});

	it.each([
		["a key, in any case", ["--project", "res"]],
		["a key as the argument", ["RES"]],
		["a UID", ["--project", "019b3fa1-2ce8-7000-8000-aaaaaaaaaaa1"]],
		["a path", ["--project", "dev/research"]],
	])("by %s", async (_by, args) => {
		const { m } = await registered();
		const json = success<ProjectDetail>(await m.run(["project", "show", ...args, "--json"]));
		expect(json.data).toMatchObject({ key: "RES", name: "Research", state: "ok" });
	});

	it("reports no project outside every project", async () => {
		const { m } = await registered();
		const run = await m.run(["project", "show"], m.folder("elsewhere"));
		expect(run.code).toBe(3);
		expect(run.stdout).toBe("");
		expect(run.stderr).toBe(
			`error: No registered project contains ${join(m.home, "elsewhere")}. (scope.no_project)\nhint: Run the command inside a project folder, pass --project, or register one with \`shipfr project add\`.\n`,
		);
	});

	it("points at an unregistered project", async () => {
		const { m } = await registered();
		const plain = m.project("atlas", "unregistered");
		// Its own UID: a copy of a registered project is reported as a copy (project-relocate.test.ts).
		const descriptor = join(plain, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace("000000000001", "0000000000c1"),
		);
		const run = await m.run(["project", "show", "--json"], plain);
		expect(run.code).toBe(3);
		expect(failed(run).error.hint).toBe(
			`${plain} holds a project that is not registered: run \`shipfr project add\` there.`,
		);
	});

	it("reports an unknown --project", async () => {
		const { m } = await registered();
		const run = await m.run(["project", "show", "--project", "NOPE", "--json"]);
		expect(run.code).toBe(3);
		expect(failed(run).error).toMatchObject({ code: "not_found.project", category: "not_found" });
	});

	it("reports a key two projects share, listing both", async () => {
		const { m, atlas } = await registered();
		const twin = m.project("atlas", "atlas-two");
		const descriptor = join(twin, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			(await import("node:fs"))
				.readFileSync(descriptor, "utf8")
				.replace("000000000001", "0000000000a2"),
		);
		await m.run(["project", "add"], twin);

		const run = await m.run(["project", "show", "--project", "ATL"]);
		expect(run.code).toBe(4);
		expect(run.stderr).toBe(
			[
				`error: 2 registered projects use the key ATL: ${atlas}, ${twin}. (scope.ambiguous)`,
				`  ATL  Atlas  ${tilded("dev", "atlas")}      ${ATLAS_UID}`,
				`  ATL  Atlas  ${tilded("dev", "atlas-two")}  019b3fa1-2ce8-7000-8000-0000000000a2`,
				"hint: Pass the project's path or UID to --project instead.",
				"",
			].join("\n"),
		);
		const json = failed(await m.run(["project", "show", "--project", "atl", "--json"]));
		expect(json.error).toMatchObject({
			code: "scope.ambiguous",
			category: "ambiguous_project",
			retryable: false,
		});
		expect((json.error.details.candidates as unknown[]).length).toBe(2);
	});

	it("shows an invalid project read-only with its diagnostics, exit 0", async () => {
		const { m } = await registered();
		const invalid = m.project("invalid");
		alsoRegister(m, { "019b3fa1-2ce8-7000-8000-000000000003": invalid });
		const run = await m.run(["project", "show", "--json"], invalid);
		expect(run.code).toBe(0);
		const { data } = success<ProjectDetail>(run);
		expect(data.state).toBe("invalid");
		expect(data.diagnostics.map((d) => [d.code, d.line])).toStrictEqual([
			["validation.bad_value", 4],
			["validation.bad_value", 5],
			["validation.bad_value", 6],
			["validation.bad_value", 8],
			["metadata.unknown_key", 7],
		]);
	});

	it("rejects naming the project twice", async () => {
		const { m } = await registered();
		const run = await m.run(["project", "show", "ATL", "--project", "RES"]);
		expect(run.code).toBe(2);
	});
});

describe("shipfr workspace", () => {
	it("shows the data folder, registry and project count before anything is registered", async () => {
		const m = machine();
		expect(await m.run(["workspace"])).toStrictEqual({
			code: 0,
			stdout: [
				`Data folder  ${tilded("shipfr-data")}`,
				`Registry     ${tilded("shipfr-data", "config.json")} (not created yet: the first \`shipfr project add\` creates it)`,
				"Projects     0",
				`Home         ${tilded("ShipFR")} (the default)`,
				"",
			].join("\n"),
			stderr: "",
		});
	});

	it("as JSON after registering", async () => {
		const { m } = await registered();
		const json = success<WorkspaceInfo>(await m.run(["workspace", "--json"]));
		expect(json).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "workspace",
			data: {
				data_folder: m.data,
				registry_path: m.registryPath,
				registry_exists: true,
				project_count: 2,
				home: { path: join(m.home, "ShipFR"), source: "default" },
			},
			meta: { warnings: [] },
		});
	});
});

describe("usage errors", () => {
	it.each([
		[["bogus"], "shipfr"],
		[["project", "list", "--bogus"], "project.list"],
		[["--project", "ATL", "project", "show", "a", "b"], "project.show"],
	])("%j exits 2 with an invalid_input envelope", async (args, command) => {
		const m = machine();
		const run = await m.run([...args, "--json"]);
		expect(run.code).toBe(2);
		expect(run.stderr).toBe("");
		expect(failed(run)).toMatchObject({
			command,
			error: { code: "invalid_input", category: "invalid_argument" },
		});
	});

	it("prints help and the version with exit 0", async () => {
		const m = machine();
		const help = await m.run(["--help"]);
		expect(help.code).toBe(0);
		expect(help.stdout).toContain("shipfr project add --init --key ATL");
		expect(help.stdout).toContain("--json | jq -r .data.path");
		expect(await m.run(["--version"])).toStrictEqual({
			code: 0,
			stdout: `${VERSION}\n`,
			stderr: "",
		});
	});

	it("suggests the command a typo meant, in one sentence", async () => {
		const run = await machine().run(["project", "lst", "--json"]);
		expect(run.code).toBe(2);
		expect(failed(run).error.message).toBe("Unknown command 'lst' for project. Did you mean list?");
		expect(failed(run).error.hint).toBe("Run `shipfr project --help`.");
	});

	it("treats a bare group as a usage error", async () => {
		expect((await machine().run(["project"])).code).toBe(2);
	});
});
