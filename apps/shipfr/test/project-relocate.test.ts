import {
	chmodSync,
	cpSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import type { ProjectList, RelocateProjectResult } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { holdFile } from "../../../test/held-file.ts";
import { readOnlyFolder } from "../../../test/read-only-folder.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { tilded } from "./tilde.ts";

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ADDED = "2026-11-29T12:00:00Z";

/** A machine with Atlas registered at ~/dev/atlas. */
async function registered() {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

/** Moves a folder to `to`, making the parent folders it needs. */
function move(from: string, to: string): string {
	mkdirSync(dirname(to), { recursive: true });
	renameSync(from, to);
	return to;
}

/** The registry's bytes, to show a refused or read command wrote nothing. */
function registryBytes(m: ReturnType<typeof machine>): Buffer {
	return readFileSync(m.registryPath);
}

describe("shipfr project relocate", () => {
	it("follows a rename, keeping the UID, key and issues, and writes nothing in the project", async () => {
		const { m, atlas } = await registered();
		const renamed = move(atlas, join(m.home, "dev", "atlas-renamed"));
		const before = snapshot(renamed);

		const run = await m.run(["project", "relocate"], join(renamed, "src"));
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				"Relocated ATL  Atlas",
				`From  ${tilded("dev", "atlas")}`,
				`To    ${tilded("dev", "atlas-renamed")}`,
				`UID   ${ATLAS_UID}`,
				`The old folder ${tilded("dev", "atlas")} no longer holds this project.`,
				"",
			].join("\n"),
			stderr: "",
		});
		expect(snapshot(renamed)).toStrictEqual(before);
		expect(m.registry()).toStrictEqual({
			schema_version: 1,
			projects: [{ uid: ATLAS_UID, path: renamed, added_at: ADDED }],
		});

		const issues = await m.run(["issue", "list", "--json"], renamed);
		expect(issues.code).toBe(0);
		expect(success<{ project: { key: string } }>(issues).data.project.key).toBe("ATL");
		expect((await m.run(["issue", "show", "ATL-42"], renamed)).code).toBe(0);
	});

	it("follows a move to another parent, readable as --json, and edits work there", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));

		const run = await m.run(["project", "relocate", "--json"], work);
		expect(run.code).toBe(0);
		const { data } = success<RelocateProjectResult>(run);
		expect(data).toMatchObject({
			outcome: "relocated",
			previous_path: atlas,
			previous_state: "missing",
			project: {
				uid: ATLAS_UID,
				key: "ATL",
				name: "Atlas",
				path: work,
				state: "ok",
				issue_count: 5,
			},
		});

		const edit = await m.run(["issue", "edit", "ATL-42", "--status", "done"], work);
		expect(edit.code).toBe(0);
		expect(
			readFileSync(join(work, ".shipfr/issues/ATL-42-add-email-sign-in.md"), "utf8"),
		).toContain("status: done");
	});

	it("records the real path when run through a symbolic link", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));
		const link = join(m.folder("links"), "atlas");
		symlinkSync(work, link);

		const run = await m.run(["project", "relocate", "--json"], join(link, "src"));
		expect(run.code).toBe(0);
		expect(success<RelocateProjectResult>(run).data.project.path).toBe(work);
		expect(m.registry()).toMatchObject({ projects: [{ path: work }] });
		expect((await m.run(["issue", "list"], link)).code).toBe(0);
	});

	it("relocates when the old path became a symbolic link to the new folder, and says so", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));
		symlinkSync(work, atlas);

		// Reads through the link still find the project, but commands in the real folder point at relocate.
		const inside = await m.run(["issue", "list", "--json"], work);
		expect(inside.code).toBe(4);
		expect(failed(inside).error).toMatchObject({ code: "conflict.project_moved" });

		const run = await m.run(["project", "relocate"], work);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain(
			`The old path ${tilded("dev", "atlas")} now leads to this folder.\n`,
		);
		expect(m.registry()).toMatchObject({ projects: [{ path: work }] });
	});

	it("relocates twice, then reports the same folder as a no-op", async () => {
		const { m, atlas } = await registered();
		const first = move(atlas, join(m.home, "work", "atlas"));
		expect((await m.run(["project", "relocate"], first)).code).toBe(0);
		const second = move(first, join(m.home, "archive", "2026", "atlas"));
		const run = await m.run(["project", "relocate", "--json"], second);
		expect(success<RelocateProjectResult>(run).data).toMatchObject({
			previous_path: first,
			project: { path: second },
		});
		expect(m.registry()).toStrictEqual({
			schema_version: 1,
			projects: [{ uid: ATLAS_UID, path: second, added_at: ADDED }],
		});

		const registry = registryBytes(m);
		const again = await m.run(["project", "relocate"], second);
		expect(again).toStrictEqual({
			code: 0,
			stdout: `ATL  Atlas is already registered at ${tilded("archive", "2026", "atlas")}. Nothing changed.\n`,
			stderr: "",
		});
		expect(registryBytes(m)).toStrictEqual(registry);
	});

	it("relocates a newer-schema project read-only, with its warning", async () => {
		const m = machine();
		const newer = m.project("newer");
		await m.run(["project", "add"], newer);
		const work = move(newer, join(m.home, "work", "newer"));

		const run = await m.run(["project", "relocate"], work);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain(
			"State  read-only: a newer schema, never written by this ShipFR\n",
		);
		expect(run.stderr).toContain("(schema.unsupported)");
	});
});

describe("before relocating, a moved project is pointed at everywhere", () => {
	it("shows the old entry missing in project list and show, with the relocate line", async () => {
		const { m, atlas } = await registered();
		move(atlas, join(m.home, "work", "atlas"));
		const registry = registryBytes(m);

		const list = await m.run(["project", "list"]);
		expect(list.code).toBe(0);
		expect(list.stdout).toContain(
			`  error            There is no .shipfr/project.md at ${atlas}. The folder was moved, deleted or is not mounted. If it moved, run \`shipfr project relocate\` in its new folder. (registry.project_missing)\n`,
		);
		const show = await m.run(["project", "show", ATLAS_UID]);
		expect(show.stdout).toContain("If it moved, run `shipfr project relocate` in its new folder.");
		expect(registryBytes(m)).toStrictEqual(registry);
	});

	it("fails commands inside the moved folder with conflict.project_moved and the relocate hint", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));
		const registry = registryBytes(m);

		const run = await m.run(["issue", "list"], join(work, "src"));
		expect(run).toStrictEqual({
			code: 4,
			stdout: "",
			stderr: [
				`error: ATL (uid ${ATLAS_UID}) is registered at ${atlas}, not at ${work}. (conflict.project_moved)`,
				"hint: If you moved it here, run `shipfr project relocate` in this folder.",
				"",
			].join("\n"),
		});
		const json = await m.run(["issue", "edit", "ATL-42", "--status", "done", "--json"], work);
		expect(json.code).toBe(4);
		expect(failed(json).error).toMatchObject({
			code: "conflict.project_moved",
			category: "recovery_required",
			details: { uid: ATLAS_UID, key: "ATL", registered_path: atlas, path: work },
		});
		expect((await m.run(["project", "show", "--project", work])).code).toBe(4);
		expect(registryBytes(m)).toStrictEqual(registry);
	});

	it("gives project add there conflict.project_moved with the relocate hint", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));
		const registry = registryBytes(m);

		const run = await m.run(["project", "add", "--json"], work);
		expect(run.code).toBe(4);
		expect(failed(run).error).toMatchObject({
			code: "conflict.project_moved",
			hint: "If you moved it here, run `shipfr project relocate` in this folder.",
			details: { registered_path: atlas, path: work },
		});
		expect(registryBytes(m)).toStrictEqual(registry);
	});

	it("doesn't act on an outer project when moved inside its folder", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const messy = m.project("messy");
		await m.run(["project", "add"], atlas);
		await m.run(["project", "add"], messy);
		const vendored = move(atlas, join(messy, "vendor", "atlas"));

		const run = await m.run(["issue", "list", "--json"], vendored);
		expect(run.code).toBe(4);
		expect(failed(run).error).toMatchObject({
			code: "conflict.project_moved",
			details: { path: vendored },
		});
		expect((await m.run(["project", "relocate"], vendored)).code).toBe(0);
		expect((await m.run(["issue", "show", "ATL-42"], vendored)).code).toBe(0);
		expect((await m.run(["issue", "show", "MSY-1"], messy)).code).toBe(0);
	});
});

describe("relocating is refused with nothing written", () => {
	async function refused(
		m: ReturnType<typeof machine>,
		cwd: string,
		code: string,
		exit: number,
		watched: readonly string[] = [],
	) {
		const before = snapshot(m.data);
		const registry = before["./config.json"];
		const folders = watched.map((folder) => snapshot(folder));
		const run = await m.run(["project", "relocate", "--json"], cwd);
		expect(run.code).toBe(exit);
		const { error } = failed(run);
		expect(error.code).toBe(code);
		// Only the registry and the project lock a relocation takes (released, so `locks/` is empty); the activity log
		// the earlier `project add` started is left as it was (ADR 0024).
		const after = snapshot(m.data);
		expect(after["./config.json"]).toBe(registry);
		const activity = (files: Record<string, string>) =>
			Object.entries(files).filter(([p]) => p.startsWith("./activity.sqlite"));
		expect(activity(after)).toStrictEqual(activity(before));
		expect(
			Object.keys(after).filter(
				(p) =>
					p !== "." &&
					p !== "./config.json" &&
					p !== "./locks" &&
					!p.startsWith("./activity.sqlite"),
			),
		).toStrictEqual([]);
		expect(watched.map((folder) => snapshot(folder))).toStrictEqual(folders);
		return error;
	}

	it("when the old path still holds the same project (a copy)", async () => {
		const { m, atlas } = await registered();
		const copy = m.project("atlas", "atlas-copy");
		const error = await refused(m, copy, "conflict.project_present", 4, [atlas, copy]);
		expect(error.message).toBe(
			`${atlas} still holds this project (uid ${ATLAS_UID}), so ${copy} is a copy, not a move. Nothing was changed.`,
		);
		expect(error.details).toStrictEqual({ uid: ATLAS_UID, registered_path: atlas, path: copy });
	});

	it("when the old descriptor can't be read", async () => {
		const { m, atlas } = await registered();
		const copy = m.project("atlas", "atlas-copy");
		const old = join(atlas, ".shipfr", "project.md");
		// On Windows `chmod` can't take reading away: another program holds the file open without sharing instead.
		const held = process.platform === "win32" ? await holdFile(old, "None") : undefined;
		if (held === undefined) chmodSync(old, 0o000);
		try {
			const error = await refused(m, copy, "conflict.project_present", 4, [copy]);
			expect(error.message).toContain("so ShipFR can't tell whether");
		} finally {
			if (held === undefined) chmodSync(old, 0o644);
			await held?.release();
		}
	});

	it("when the folder holds no descriptor", async () => {
		const { m } = await registered();
		const error = await refused(m, m.project("plain"), "project.not_initialized", 3);
		expect(error.hint).toBe("Run `shipfr project relocate` inside the moved project's folder.");
	});

	it("when the descriptor is invalid", async () => {
		const { m } = await registered();
		const invalid = m.project("invalid");
		const error = await refused(m, invalid, "validation.failed", 5, [invalid]);
		expect(error.message).toContain("so it was not relocated");
	});

	it("when its UID is not registered", async () => {
		const { m } = await registered();
		const other = m.project("atlas", "other");
		const descriptor = join(other, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace("000000000001", "0000000000b1"),
		);
		const error = await refused(m, other, "project.not_registered", 3, [other]);
		expect(error.hint).toBe("Run `shipfr project add` to register it.");
	});

	it("when another project is registered at the folder", async () => {
		const { m, atlas } = await registered();
		const other = m.folder("dev/other");
		await m.run(["project", "add", "--init", "--key", "OTH"], other);
		// The other project's folder goes, and Atlas moves into its place.
		rmSync(other, { recursive: true });
		move(atlas, other);
		await refused(m, other, "conflict.path_registered", 4, [other]);
	});

	it("when the data folder can't be written (exit 6), leaving the registry and no temporary file", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));
		const writable = readOnlyFolder(m.data);
		try {
			await refused(m, work, "io.failure", 6, [work]);
		} finally {
			writable();
		}
		expect(Object.keys(snapshot(m.data)).sort()).toStrictEqual([
			".",
			"./activity.sqlite",
			"./config.json",
		]);
	});
});

describe("one project lock, wherever the folder is", () => {
	it("blocks relocate and edits alike while another process holds it", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));
		const lock = join(m.data, "locks", `${ATLAS_UID}.lock`);
		mkdirSync(dirname(lock), { recursive: true });
		const held = JSON.stringify({
			pid: process.pid,
			host: hostname(),
			created_at: "2026-11-29T10:00:00Z",
			token: "theirs",
		});
		writeFileSync(lock, held);
		const registry = registryBytes(m);

		const blocked = await m.run(["project", "relocate", "--json"], work);
		expect(blocked.code).toBe(6);
		expect(failed(blocked).error.code).toBe("store.locked");
		expect(registryBytes(m)).toStrictEqual(registry);

		rmSync(lock);
		expect((await m.run(["project", "relocate"], work)).code).toBe(0);
		writeFileSync(lock, held);
		const edit = await m.run(["issue", "edit", "ATL-42", "--status", "done", "--json"], work);
		expect(edit.code).toBe(6);
		expect(failed(edit).error.code).toBe("store.locked");
		rmSync(lock);
	});
});

describe("a copy put back at the old path after relocating", () => {
	it("is never registered a second time: list shows one project, commands there say it's a copy", async () => {
		const { m, atlas } = await registered();
		const work = move(atlas, join(m.home, "work", "atlas"));
		expect((await m.run(["project", "relocate"], work)).code).toBe(0);
		cpSync(work, atlas, { recursive: true });
		const registry = registryBytes(m);

		const list = success<ProjectList>(await m.run(["project", "list", "--json"]));
		expect(list.data.projects).toMatchObject([{ uid: ATLAS_UID, path: work, state: "ok" }]);

		const copyHint = "Run `shipfr project add` here to attach this checkout or fork it.";
		const inside = await m.run(["issue", "list"], atlas);
		expect(inside).toStrictEqual({
			code: 4,
			stdout: "",
			stderr: [
				`error: ATL (uid ${ATLAS_UID}) is registered at ${work}, which still holds it, so ${atlas} is a copy. (conflict.project_moved)`,
				`hint: ${copyHint}`,
				"",
			].join("\n"),
		});
		const add = await m.run(["project", "add", "--json"], atlas);
		expect(add.code).toBe(4);
		expect(failed(add).error).toMatchObject({
			code: "project.copy_found",
			details: { path: atlas },
		});
		const back = await m.run(["project", "relocate", "--json"], atlas);
		expect(back.code).toBe(4);
		expect(failed(back).error.code).toBe("conflict.project_present");
		expect(registryBytes(m)).toStrictEqual(registry);
	});
});
