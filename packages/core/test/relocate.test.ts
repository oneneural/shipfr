import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
	RESEARCH_UID,
} from "./memory-ports.ts";

const ADDED = "2026-11-01T09:00:00Z";
const ATLAS = descriptorText(ATLAS_UID, "ATL", "Atlas");

/** Atlas registered at /dev/atlas, its folder now at `at` (or nowhere), research registered and present. */
function moved(at: string | null = "/work/atlas") {
	const content = new MemoryContent()
		.descriptor("/dev/research", descriptorText(RESEARCH_UID, "RES", "Research"))
		.folder("/dev")
		.folder("/empty");
	if (at !== null) content.descriptor(at, ATLAS).folder(`${at}/src`);
	const registry = new MemoryRegistry().with(
		{ uid: ATLAS_UID, path: "/dev/atlas", added_at: ADDED },
		{ uid: RESEARCH_UID, path: "/dev/research", added_at: ADDED },
	);
	return memoryPorts(content, registry);
}

describe("relocateProject", () => {
	it("points the registration at the moved folder, keeps the rest, and writes nothing in the project", async () => {
		const ports = moved();
		const result = await createShipfr(ports).relocateProject({ cwd: "/work/atlas/src" });
		expect(result).toMatchObject({
			ok: true,
			value: {
				outcome: "relocated",
				previous_path: "/dev/atlas",
				previous_state: "missing",
				project: { uid: ATLAS_UID, key: "ATL", path: "/work/atlas", state: "ok", added_at: ADDED },
			},
			warnings: [],
		});
		expect(ports.registry.entries).toStrictEqual([
			{ uid: ATLAS_UID, path: "/work/atlas", added_at: ADDED },
			{ uid: RESEARCH_UID, path: "/dev/research", added_at: ADDED },
		]);
		expect(ports.registry.movedWhileLocked).toStrictEqual([true]);
		expect(ports.locks.taken).toStrictEqual([ATLAS_UID]);
		expect(ports.content.writes).toBe(0);
	});

	it("takes a path relative to cwd", async () => {
		const ports = moved("/dev/atlas-renamed");
		const result = await createShipfr(ports).relocateProject({
			cwd: "/dev",
			path: "atlas-renamed",
		});
		expect(result.ok && result.value.project.path).toBe("/dev/atlas-renamed");
	});

	it("relocates twice, and back to the first path", async () => {
		const ports = moved();
		const api = createShipfr(ports);
		expect((await api.relocateProject({ cwd: "/work/atlas" })).ok).toBe(true);

		ports.content.descriptors.delete("/work/atlas");
		ports.content.descriptor("/home/atlas", ATLAS);
		const second = await api.relocateProject({ cwd: "/home/atlas" });
		expect(second.ok && second.value.previous_path).toBe("/work/atlas");

		ports.content.descriptors.delete("/home/atlas");
		ports.content.descriptor("/dev/atlas", ATLAS);
		const third = await api.relocateProject({ cwd: "/dev/atlas" });
		expect(third.ok && third.value.previous_path).toBe("/home/atlas");
		expect(ports.registry.entries[0]).toStrictEqual({
			uid: ATLAS_UID,
			path: "/dev/atlas",
			added_at: ADDED,
		});
		expect(ports.registry.writes).toBe(3);
	});

	it("is a no-op where the project is already registered", async () => {
		const ports = moved();
		const result = await createShipfr(ports).relocateProject({ cwd: "/dev/research" });
		expect(result).toMatchObject({
			ok: true,
			value: {
				outcome: "already_registered",
				previous_path: "/dev/research",
				previous_state: null,
			},
		});
		expect(ports.registry.writes).toBe(0);
	});

	it("relocates when the old path holds another project", async () => {
		const ports = moved();
		ports.content.descriptor("/dev/atlas", descriptorText(NEW_UID, "NEW", "New"));
		const result = await createShipfr(ports).relocateProject({ cwd: "/work/atlas" });
		expect(result.ok && result.value.previous_state).toBe("other_project");
	});

	it("relocates when the old path is now a symbolic link to the new folder", async () => {
		const ports = moved();
		ports.content.link("/dev/atlas", "/work/atlas");
		const result = await createShipfr(ports).relocateProject({ cwd: "/work/atlas" });
		expect(result).toMatchObject({
			ok: true,
			value: {
				outcome: "relocated",
				previous_state: "same_folder",
				project: { path: "/work/atlas" },
			},
		});
	});

	it("relocates after a case-only rename on a case-insensitive disk", async () => {
		const ports = moved("/dev/atlas");
		ports.registry.entries[0] = { uid: ATLAS_UID, path: "/dev/Atlas", added_at: ADDED };
		// The old spelling still opens the folder, as on APFS or NTFS.
		ports.content.link("/dev/Atlas", "/dev/atlas");
		const result = await createShipfr(ports).relocateProject({ cwd: "/dev/atlas" });
		expect(result.ok && result.value.previous_state).toBe("same_folder");
		expect(ports.registry.entries[0]?.path).toBe("/dev/atlas");
	});

	it("records the real path when run through a symbolic link", async () => {
		const ports = moved();
		ports.content.link("/links/atlas", "/work/atlas");
		const result = await createShipfr(ports).relocateProject({ cwd: "/links/atlas/src" });
		expect(result.ok && result.value.project.path).toBe("/work/atlas");
		expect(ports.registry.entries[0]?.path).toBe("/work/atlas");
	});

	it("relocates a newer-schema descriptor read-only, with its warning", async () => {
		const ports = moved(null);
		ports.content.descriptor(
			"/work/atlas",
			ATLAS.replace("schema_version: 1", "schema_version: 2"),
		);
		const result = await createShipfr(ports).relocateProject({ cwd: "/work/atlas" });
		expect(result).toMatchObject({
			ok: true,
			value: { outcome: "relocated", project: { state: "read_only" } },
			warnings: [expect.objectContaining({ code: "schema.unsupported" })],
		});
	});

	describe("refuses, writing nothing", () => {
		async function refused(ports: ReturnType<typeof moved>, cwd: string, code: string) {
			const result = await createShipfr(ports).relocateProject({ cwd });
			expect(result).toMatchObject({ ok: false, error: { code } });
			expect(ports.registry.writes).toBe(0);
			expect(ports.content.writes).toBe(0);
			return result.ok ? undefined : result.error;
		}

		it("when the old path still holds the same project (a copy)", async () => {
			const ports = moved();
			ports.content.descriptor("/dev/atlas", ATLAS);
			const error = await refused(ports, "/work/atlas", "conflict.project_present");
			expect(error?.message).toContain("is a copy, not a move");
			expect(error?.details).toStrictEqual({
				uid: ATLAS_UID,
				registered_path: "/dev/atlas",
				path: "/work/atlas",
			});
		});

		it("when the old descriptor can't be read", async () => {
			const ports = moved();
			ports.content.unreadableDescriptors.set("/dev/atlas", "permission denied");
			const error = await refused(ports, "/work/atlas", "conflict.project_present");
			expect(error?.message).toContain("can't tell whether /work/atlas is a move or a copy");
			expect(error?.details?.reason).toBe("permission denied");
		});

		it("when the old descriptor is malformed", async () => {
			const ports = moved();
			ports.content.descriptor("/dev/atlas", "---\nuid: [\n");
			await refused(ports, "/work/atlas", "conflict.project_present");
		});

		it("when the folder holds no descriptor", async () => {
			const error = await refused(moved(), "/empty", "project.not_initialized");
			expect(error?.hint).toContain("shipfr project relocate");
		});

		it("when the descriptor is invalid", async () => {
			const ports = moved(null);
			ports.content.descriptor("/work/atlas", descriptorText(ATLAS_UID, "atl", "Atlas"));
			const error = await refused(ports, "/work/atlas", "validation.failed");
			expect(error?.message).toContain("so it was not relocated");
			expect(error?.hint).toContain("`shipfr project relocate`");
		});

		it("when its UID is not registered", async () => {
			const ports = moved();
			ports.content.descriptor("/new", descriptorText(NEW_UID, "NEW", "New"));
			const error = await refused(ports, "/new", "project.not_registered");
			expect(error?.hint).toContain("shipfr project add");
		});

		it("when another project is registered at the folder", async () => {
			const ports = moved();
			ports.registry.entries.push({ uid: NEW_UID, path: "/work/atlas", added_at: ADDED });
			await refused(ports, "/work/atlas", "conflict.path_registered");
		});

		it("when the path is not a folder", async () => {
			await refused(moved(), "/nowhere", "invalid_input");
		});
	});
});

describe("a moved project elsewhere", () => {
	it("is missing in list and show, with the relocate line", async () => {
		const api = createShipfr(moved());
		const list = await api.listProjects();
		const atlas = list.ok ? list.value.projects.find((p) => p.uid === ATLAS_UID) : undefined;
		expect(atlas?.state).toBe("missing");
		expect(atlas?.diagnostics[0]?.message).toContain(
			"If it moved, run `shipfr project relocate` in its new folder.",
		);
		const shown = await api.showProject({ cwd: "/", project: ATLAS_UID });
		expect(shown.ok && shown.value.diagnostics[0]?.message).toContain("shipfr project relocate");
	});

	it("fails commands inside the moved folder with conflict.project_moved", async () => {
		const api = createShipfr(moved());
		const result = await api.listIssues({ scope: { cwd: "/work/atlas/src" } });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "conflict.project_moved",
				hint: "If you moved it here, run `shipfr project relocate` in this folder.",
				details: {
					uid: ATLAS_UID,
					key: "ATL",
					registered_path: "/dev/atlas",
					path: "/work/atlas",
				},
			},
		});
		const named = await api.showProject({ cwd: "/", project: "/work/atlas" });
		expect(named).toMatchObject({ ok: false, error: { code: "conflict.project_moved" } });
	});

	it("says a copy is a copy", async () => {
		const ports = moved();
		ports.content.descriptor("/dev/atlas", ATLAS);
		const result = await createShipfr(ports).showProject({ cwd: "/work/atlas" });
		expect(result).toMatchObject({ ok: false, error: { code: "conflict.project_moved" } });
		expect(!result.ok && result.error.message).toContain(
			"which still holds it, so /work/atlas is a copy",
		);
	});

	it("points issue commands naming the missing project at relocate", async () => {
		const result = await createShipfr(moved()).listIssues({
			scope: { cwd: "/", project: ATLAS_UID },
		});
		expect(result).toMatchObject({ ok: false, error: { code: "project.unavailable" } });
		expect(!result.ok && result.error.message).toContain("shipfr project relocate");
	});

	it("names relocate when project add runs in the moved folder", async () => {
		const ports = moved();
		const result = await createShipfr(ports).addProject({ cwd: "/work/atlas" });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "conflict.project_moved",
				hint: "If you moved it here, run `shipfr project relocate` in this folder.",
			},
		});
		expect(ports.registry.writes).toBe(0);
	});

	it("wins over an outer registered project when moved inside its folder", async () => {
		const ports = moved("/dev/research/vendor/atlas");
		const result = await createShipfr(ports).listIssues({
			scope: { cwd: "/dev/research/vendor/atlas/src" },
		});
		expect(result).toMatchObject({
			ok: false,
			error: { code: "conflict.project_moved", details: { path: "/dev/research/vendor/atlas" } },
		});
		const outer = await createShipfr(ports).showProject({ cwd: "/dev/research/vendor" });
		expect(outer.ok && outer.value.key).toBe("RES");
	});

	it("reports an unregistered project inside a registered one instead of using the outer one", async () => {
		const ports = moved();
		ports.content.descriptor("/dev/research/sub", descriptorText(NEW_UID, "SUB", "Sub"));
		const result = await createShipfr(ports).showProject({ cwd: "/dev/research/sub" });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "scope.no_project",
				hint: "Run `shipfr project add` in /dev/research/sub to register it.",
				details: { path: "/dev/research/sub" },
			},
		});
		expect(!result.ok && result.error.message).toContain("it is inside RES's folder");
	});

	it("never writes from a read command", async () => {
		const ports = moved();
		const api = createShipfr(ports);
		await api.listProjects();
		await api.showProject({ cwd: "/work/atlas" });
		await api.listIssues({ scope: { cwd: "/work/atlas" } });
		expect(ports.registry.writes).toBe(0);
		expect(ports.locks.taken).toStrictEqual([]);
	});
});
