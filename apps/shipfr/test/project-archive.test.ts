import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type {
	ProjectArchiveResult,
	ProjectList,
	ProjectUnregisterResult,
	ReadyList,
	SearchResult,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shellPath, tilded, tildedPattern } from "./tilde.ts";

// SHIP-300.7: archive, unarchive and unregister a project from the CLI, run in a project folder, and an unavailable
// project shown as unavailable (ADR 0013). Only the registry changes; every project file stays byte for byte.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
/** The harness's clock, to the second. */
const NOW = "2026-11-29T12:00:00Z";

/** Atlas (the fixture, five issues) and Research (a new empty project), both registered. */
async function twoProjects() {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	const research = m.folder("dev/research");
	const added = await m.run(["project", "add", "--init", "--key", "RES"], research);
	expect(added.code).toBe(0);
	return { m, atlas, research };
}

describe("shipfr project archive, unarchive and unregister", () => {
	it("archive and unarchive change only the registry, and each says how to undo it", async () => {
		const { m, atlas } = await twoProjects();
		const files = snapshot(atlas);

		const archived = await m.run(["project", "archive", "ATL"], atlas);
		expect(archived).toStrictEqual({
			code: 0,
			stdout: [
				`Archived ATL  ${tilded("dev", "atlas")}. Its issues stay readable; writes and claims are refused until it is unarchived.`,
				"No project file was written: only this machine's registry.",
				"Undo: shipfr project unarchive ATL",
				"",
			].join("\n"),
			stderr: "",
		});
		expect(snapshot(atlas)).toStrictEqual(files);
		const registry = m.registry() as { projects: Record<string, unknown>[] };
		expect(registry.projects[0]).toMatchObject({ uid: ATLAS_UID, archived_at: NOW });

		const list = success<ProjectList>(await m.run(["project", "list", "--json"]));
		expect(list.data.projects.map((p) => [p.key, p.archived_at])).toStrictEqual([
			["ATL", NOW],
			["RES", null],
		]);
		expect((await m.run(["project", "list"])).stdout).toContain(
			`${tilded("dev", "atlas")}     archived`,
		);

		const back = success<ProjectArchiveResult>(
			await m.run(["project", "unarchive", "ATL", "--json"], atlas),
		);
		expect(back.data).toMatchObject({
			changed: true,
			project: { archived_at: null },
			undo: "shipfr project archive ATL",
		});
		expect(
			(m.registry() as { projects: Record<string, unknown>[] }).projects[0],
		).not.toHaveProperty("archived_at");
		expect(snapshot(atlas)).toStrictEqual(files);
	});

	it("an archived project is read, never written or claimed, and offers no ready work", async () => {
		const { m, atlas } = await twoProjects();
		expect((await m.run(["project", "archive", "ATL"])).code).toBe(0);
		const files = snapshot(atlas);

		expect((await m.run(["issue", "list"], atlas)).code).toBe(0);
		expect((await m.run(["issue", "show", "ATL-42"], atlas)).code).toBe(0);

		const edit = await m.run(["issue", "edit", "ATL-42", "--title", "Renamed", "--json"], atlas);
		expect(edit.code).toBe(4);
		expect(failed(edit).error).toMatchObject({
			code: "project.archived",
			category: "conflict",
			hint: "Run `shipfr project unarchive ATL` to work in it again.",
		});
		const claim = await m.run(["issue", "claim", "ATL-42", "--actor", "ship-cl"], atlas);
		expect(claim.code).toBe(4);
		expect(claim.stderr).toContain("(project.archived)");

		const ready = await m.run(["issue", "ready", "--json"], atlas);
		expect(ready.code).toBe(0);
		const page = success<ReadyList>(ready);
		expect(page.data.issues).toStrictEqual([]);
		expect(page.meta.warnings.map((w) => w.code)).toStrictEqual(["project.archived"]);
		expect(failed(await m.run(["next", "--json"], atlas)).error.code).toBe("project.archived");
		expect(snapshot(atlas)).toStrictEqual(files);
	});

	it("workspace search leaves an archived project out unless --archived", async () => {
		const { m } = await twoProjects();
		expect((await m.run(["project", "archive", "ATL"])).code).toBe(0);
		const plain = await m.run(["search", "email", "--all", "--json"]);
		expect(success<SearchResult>(plain).data).toMatchObject({ total: 0, archived_left_out: 1 });
		expect((await m.run(["search", "email", "--all"])).stdout).toContain(
			"1 archived project left out (--archived to search it).",
		);
		const all = success<SearchResult>(
			await m.run(["search", "email", "--all", "--archived", "--json"]),
		);
		expect(all.data.total).toBeGreaterThan(0);
	});

	it("archive is refused while a claim is live, writing nothing", async () => {
		const { m, atlas } = await twoProjects();
		expect((await m.run(["issue", "claim", "ATL-42", "--actor", "ship-cl"], atlas)).code).toBe(0);
		const before = readFileSync(m.registryPath);
		const refused = await m.run(["project", "archive", "ATL", "--json"], atlas);
		expect(refused.code).toBe(4);
		expect(failed(refused).error).toMatchObject({ code: "conflict.claim_held" });
		expect(readFileSync(m.registryPath).equals(before)).toBe(true);
	});

	it("unregister forgets the project without touching a file, and project add brings it back with its UID", async () => {
		const { m, atlas } = await twoProjects();
		const files = snapshot(atlas);
		const run = await m.run(["project", "unregister", "ATL"], atlas);
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				`Unregistered ATL  ${tilded("dev", "atlas")}. Its files are untouched; ShipFR no longer lists or searches it on this machine.`,
				`Undo: shipfr project add ${shellPath(atlas)}`,
				"",
			].join("\n"),
			stderr: "",
		});
		expect(snapshot(atlas)).toStrictEqual(files);
		const list = success<ProjectList>(await m.run(["project", "list", "--json"]));
		expect(list.data.projects.map((p) => p.key)).toStrictEqual(["RES"]);

		expect((await m.run(["project", "add", atlas])).code).toBe(0);
		const again = success<ProjectList>(await m.run(["project", "list", "--json"]));
		expect(again.data.projects.find((p) => p.key === "ATL")?.uid).toBe(ATLAS_UID);
		expect(snapshot(atlas)).toStrictEqual(files);
	});

	it("needs the project named", async () => {
		const { m, atlas } = await twoProjects();
		const run = await m.run(["project", "unregister"], atlas);
		expect(run.code).toBe(2);
		expect(run.stderr).toContain("project unregister needs the project");
	});
});

describe("an unavailable project (SHIP-108)", () => {
	it("is listed as unavailable, refused with project.unavailable (exit 6) by UID or path, and can be unregistered", async () => {
		const { m, atlas } = await twoProjects();
		const away = join(m.home, "atlas-away");
		renameSync(atlas, away);

		const list = await m.run(["project", "list"]);
		expect(list.stdout).toMatch(new RegExp(`${tildedPattern("dev", "atlas")}\\s+unavailable`));
		expect(success<ProjectList>(await m.run(["project", "list", "--json"])).data.projects).toEqual(
			expect.arrayContaining([expect.objectContaining({ uid: ATLAS_UID, state: "missing" })]),
		);

		for (const ref of [ATLAS_UID, atlas]) {
			const issues = await m.run(["issue", "list", "--project", ref, "--json"]);
			expect(issues.code).toBe(6);
			expect(failed(issues).error).toMatchObject({
				code: "project.unavailable",
				category: "store_unavailable",
				details: { uid: ATLAS_UID, path: atlas },
			});
			const create = await m.run(["issue", "create", "--project", ref, "--title", "New", "--json"]);
			expect(failed(create).error.code).toBe("project.unavailable");
		}

		const byKey = failed(await m.run(["issue", "list", "--project", "ATL", "--json"]));
		expect(byKey.error).toMatchObject({
			code: "not_found.project",
			details: { unavailable: [{ uid: ATLAS_UID, path: atlas }] },
		});

		const search = await m.run(["search", "email", "--all", "--json"]);
		expect(success<SearchResult>(search).data.unavailable).toStrictEqual([
			{ uid: ATLAS_UID, path: atlas },
		]);

		const forgotten = success<ProjectUnregisterResult>(
			await m.run(["project", "unregister", atlas, "--json"]),
		);
		expect(forgotten.data.undo).toBe(`shipfr project add ${shellPath(atlas)}`);
		renameSync(away, atlas);
		expect((await m.run(["project", "add", atlas])).code).toBe(0);
	});
});
