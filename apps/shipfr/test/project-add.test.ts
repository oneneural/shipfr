import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddProjectResult, ProjectDetail } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, fixtureBytes, machine, snapshot, success } from "./harness.ts";
import { tilded } from "./tilde.ts";

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

describe("shipfr project add", () => {
	it("registers the project from a folder inside it, and writes nothing inside the project", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const before = snapshot(atlas);

		const run = await m.run(["project", "add"], join(atlas, "src"));

		expect(run).toStrictEqual({
			code: 0,
			stdout: `Registered ATL  Atlas\nPath  ${tilded("dev", "atlas")}\nUID   ${ATLAS_UID}\n`,
			stderr: "",
		});
		expect(snapshot(atlas)).toStrictEqual(before);
		expect(m.registry()).toStrictEqual({
			schema_version: 1,
			projects: [{ uid: ATLAS_UID, path: atlas, added_at: "2026-11-29T12:00:00Z" }],
		});
		expect(readFileSync(m.registryPath, "utf8")).toMatch(/\n$/);
	});

	it("takes a path, and reports the same project again as a no-op", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add", "dev/atlas"])).code).toBe(0);
		const registry = readFileSync(m.registryPath);

		const again = await m.run(["project", "add", "--json"], atlas);
		expect(again.code).toBe(0);
		expect(success<AddProjectResult>(again).data.outcome).toBe("already_registered");
		expect(readFileSync(m.registryPath)).toStrictEqual(registry);
		expect((await m.run(["project", "add"], atlas)).stdout).toBe(
			`ATL  Atlas is already registered at ${tilded("dev", "atlas")}. Nothing changed.\n`,
		);
	});

	it("asks about a copy of a registered project at another path, writing nothing (ADR 0034)", async () => {
		const m = machine();
		m.project("atlas");
		const copy = m.project("atlas", "atlas-copy");
		await m.run(["project", "add", "dev/atlas"]);
		const registry = readFileSync(m.registryPath);
		const before = snapshot(copy);

		const run = await m.run(["project", "add", "--json"], copy);
		expect(run.code).toBe(4);
		expect(failed(run).error).toMatchObject({
			code: "project.copy_found",
			category: "ambiguous_project",
			hint: "Run `shipfr project add --attach` to share ATL's issues, or `--fork` to make a new project.",
			details: {
				uid: ATLAS_UID,
				key: "ATL",
				registered_path: join(m.home, "dev", "atlas"),
				path: copy,
				revision: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
			},
		});
		expect(readFileSync(m.registryPath)).toStrictEqual(registry);
		expect(snapshot(copy)).toStrictEqual(before);
	});

	it("allows a second project with the same key, with a warning on stderr", async () => {
		const m = machine();
		m.project("atlas");
		const other = m.project("atlas", "atlas-two");
		const descriptor = join(other, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace("000000000001", "0000000000a2"),
		);
		await m.run(["project", "add", "dev/atlas"]);

		const run = await m.run(["project", "add"], other);
		expect(run.code).toBe(0);
		expect(run.stderr).toContain("warning: The key ATL is also used by");
		expect(run.stderr).toContain("(registry.duplicate_key)");
		const json = success<AddProjectResult>(await m.run(["project", "add", "--json"], other));
		expect(json.meta.warnings).toMatchObject([
			{ code: "registry.duplicate_key", severity: "warning" },
		]);
	});

	it("refuses an invalid descriptor with every diagnostic, and changes nothing", async () => {
		const m = machine();
		const invalid = m.project("invalid");
		const before = snapshot(invalid);

		const run = await m.run(["project", "add"], invalid);
		expect(run.code).toBe(5);
		expect(run.stdout).toBe("");
		expect(run.stderr).toBe(
			[
				`error: .shipfr/project.md at ${invalid} is not a valid v1 descriptor, so it was not registered. Nothing was changed. (validation.failed)`,
				'  error   line 4   `key` must be 2 to 10 characters: an uppercase letter, then uppercase letters or digits (ATL); found "inv". (validation.bad_value)',
				'  error   line 5   `name` must be a non-empty string without line breaks; found "". (validation.bad_value)',
				'  error   line 6   `created_at` must be an RFC 3339 UTC timestamp such as "2026-11-29T10:05:00Z"; found "2026-02-30T10:00:00Z". (validation.bad_value)',
				"  error   line 8   `extensions` must be a mapping of namespaces such as acme or com.example.sync; the shipfr namespace is reserved; found a mapping. (validation.bad_value)",
				"  note    line 7   `owner` is not a ShipFR key; it is kept as written. Third-party data belongs under `extensions`. (metadata.unknown_key)",
				"hint: Fix the problems listed, then run `shipfr project add` again.",
				"",
			].join("\n"),
		);
		expect(snapshot(invalid)).toStrictEqual(before);
		expect(snapshot(m.data)).toStrictEqual({});
	});

	it("refuses a malformed descriptor, naming the line", async () => {
		const m = machine();
		const run = await m.run(["project", "add", "--json"], m.project("malformed"));
		expect(run.code).toBe(5);
		expect(failed(run).error).toMatchObject({
			code: "validation.failed",
			details: { diagnostics: [{ code: "malformed.duplicate_key", line: 5, severity: "error" }] },
		});
	});

	it("registers a newer-schema descriptor read-only, with a warning, and writes nothing in it", async () => {
		const m = machine();
		const newer = m.project("newer");
		const before = snapshot(newer);

		const run = await m.run(["project", "add"], newer);
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				"Registered NEW  Newer",
				`Path   ${tilded("dev", "newer")}`,
				"UID    019b3fa1-2ce8-7000-8000-000000000004",
				"State  read-only: a newer schema, never written by this ShipFR",
				"",
			].join("\n"),
			stderr:
				"warning: The descriptor uses schema_version 2; this ShipFR supports 1. It is shown read-only and never written. (schema.unsupported)\n",
		});
		expect(snapshot(newer)).toStrictEqual(before);
		expect(m.registry()).toStrictEqual({
			schema_version: 1,
			projects: [
				{
					uid: "019b3fa1-2ce8-7000-8000-000000000004",
					path: newer,
					added_at: "2026-11-29T12:00:00Z",
				},
			],
		});

		const json = success<AddProjectResult>(await m.run(["project", "add", "--json"], newer));
		expect(json.data).toMatchObject({
			outcome: "already_registered",
			project: { state: "read_only" },
		});
		expect(json.meta.warnings).toMatchObject([{ code: "schema.unsupported", severity: "warning" }]);

		const list = await m.run(["project", "list"]);
		expect(list.stdout.split("\n")[1]).toBe(
			`NEW  Newer  0       folder  ${tilded("dev", "newer")}  read-only`,
		);
		const show = success<ProjectDetail>(await m.run(["project", "show", "--json"], newer));
		expect(show.data).toMatchObject({ key: "NEW", name: "Newer", state: "read_only" });
		expect(snapshot(newer)).toStrictEqual(before);
	});

	it("still refuses a newer-schema descriptor whose v1 keys break v1", async () => {
		const m = machine();
		const newer = m.project("newer");
		const descriptor = join(newer, ".shipfr", "project.md");
		writeFileSync(descriptor, readFileSync(descriptor, "utf8").replace('key: "NEW"', 'key: "new"'));
		const run = await m.run(["project", "add", "--json"], newer);
		expect(run.code).toBe(5);
		expect(failed(run).error).toMatchObject({ code: "validation.failed" });
		expect(m.registry()).toBeNull();
	});

	it("reports a folder without a project", async () => {
		const m = machine();
		const run = await m.run(["project", "add"], m.project("plain"));
		expect(run.code).toBe(3);
		expect(run.stderr).toContain("(project.not_initialized)");
		expect(run.stderr).toContain(
			"hint: To start a new project here, run `shipfr project add --init --key KEY`.",
		);
	});

	it("reports a missing folder", async () => {
		const m = machine();
		const run = await m.run(["project", "add", "nowhere", "--json"]);
		expect(run.code).toBe(2);
		expect(failed(run).error.code).toBe("invalid_input");
	});
});

describe("shipfr project add --init", () => {
	it("writes a valid v1 descriptor and registers it", async () => {
		const m = machine();
		const folder = m.folder("dev/research");

		const run = await m.run(
			["project", "add", "--init", "--key", "RES", "--name", "Research notes"],
			folder,
		);

		expect(run).toStrictEqual({
			code: 0,
			stdout: `Created ${tilded("dev", "research", ".shipfr", "project.md")} and registered RES  Research notes\nUID  019b3fa1-2ce8-7000-8000-aaaaaaaaaaa1\n`,
			stderr: "",
		});
		expect(readFileSync(join(folder, ".shipfr", "project.md"), "utf8")).toBe(
			[
				"---",
				"schema_version: 1",
				'uid: "019b3fa1-2ce8-7000-8000-aaaaaaaaaaa1"',
				'key: "RES"',
				'name: "Research notes"',
				'created_at: "2026-11-29T12:00:00Z"',
				"---",
				"",
			].join("\n"),
		);
		expect(Object.keys(snapshot(folder))).toStrictEqual([".", "./.shipfr", "./.shipfr/project.md"]);
		const show = success<{ state: string }>(await m.run(["project", "show", "--json"], folder));
		expect(show.data.state).toBe("ok");
	});

	it("names the project after its folder by default", async () => {
		const m = machine();
		const run = await m.run(
			["project", "add", "--init", "--key", "WEB", "--json"],
			m.folder("dev/website"),
		);
		expect(success<AddProjectResult>(run).data).toMatchObject({
			outcome: "initialized",
			project: { key: "WEB", name: "website", diagnostics: [] },
		});
	});

	it("never writes where a descriptor exists", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const run = await m.run(["project", "add", "--init", "--key", "NEW"], atlas);
		expect(run.code).toBe(2);
		expect(run.stderr).toContain("(project.already_initialized)");
		expect(readFileSync(join(atlas, ".shipfr", "project.md"))).toStrictEqual(
			fixtureBytes("atlas/.shipfr/project.md"),
		);
		expect(m.registry()).toBeNull();
	});

	it.each([
		[["--init"], "--init needs --key KEY, such as --key ATL."],
		[["--key", "ATL"], "--key goes with --init."],
		[["--name", "X"], "--name goes with --init or --fork."],
		[["--attach", "--fork"], "Give one of --attach"],
		[["--init", "--key", "atl"], 'The key "atl" must be 2 to 10 characters'],
		[["--project", "ATL"], "project add takes a path, not --project."],
	])("rejects %j as invalid input", async (args, message) => {
		const m = machine();
		const folder = m.folder("dev/x");
		const run = await m.run(["project", "add", ...args, "--json"], folder);
		expect(run.code).toBe(2);
		expect(failed(run).error.message).toContain(message);
		expect(snapshot(folder)).toStrictEqual({ ".": expect.any(String) });
	});
});
