import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
} from "./memory-ports.ts";

// The ShipFR home's rules (ADR 0016) over ports in memory; apps/shipfr's home.test.ts runs them on real files.

describe("where the home is", () => {
	it("is SHIPFR_PROJECTS_HOME, else home set's, else the default", async () => {
		const ports = memoryPorts();
		const shipfr = createShipfr(ports);
		const workspace = async (): Promise<unknown> => {
			const result = await shipfr.workspace();
			return result.ok ? result.value.home : result.error.code;
		};
		expect(await workspace()).toStrictEqual({ path: "/home/dana/ShipFR", source: "default" });
		ports.registry.home = "/srv/projects";
		expect(await workspace()).toStrictEqual({ path: "/srv/projects", source: "config" });
		ports.home.override = "/tmp/home/";
		expect(await workspace()).toStrictEqual({ path: "/tmp/home", source: "env" });
		ports.home.override = "tmp/home";
		expect(await workspace()).toBe("invalid_input");
	});
});

describe("createProject", () => {
	it("writes the descriptor whole with its two mounts, then registers it", async () => {
		const ports = memoryPorts();
		const result = await createShipfr(ports).createProject({ key: "ATL", name: "Atlas" });
		expect(result).toMatchObject({
			ok: true,
			value: {
				change: "created",
				project: { uid: NEW_UID, key: "ATL", name: "Atlas", path: "/home/dana/ShipFR/atlas" },
				home: { path: "/home/dana/ShipFR", source: "default", git: { state: "none" } },
			},
		});
		expect(new TextDecoder().decode(ports.content.descriptors.get("/home/dana/ShipFR/atlas"))).toBe(
			`---\nschema_version: 1\nuid: "${NEW_UID}"\nkey: "ATL"\nname: "Atlas"\ncreated_at: "2026-11-29T12:34:56Z"\ndocumentation:\n  - key: docs\n    path: docs\n  - key: decisions\n    path: decisions\n---\n`,
		);
		expect(ports.registry.entries.map((e) => e.path)).toStrictEqual(["/home/dana/ShipFR/atlas"]);
		expect([...ports.home.folders].sort()).toStrictEqual([
			"/home/dana/ShipFR",
			"/home/dana/ShipFR/atlas",
			"/home/dana/ShipFR/atlas/.shipfr",
			"/home/dana/ShipFR/atlas/decisions",
			"/home/dana/ShipFR/atlas/docs",
		]);
	});

	it("refuses a key a registered project has, wherever it lives, before writing", async () => {
		const ports = memoryPorts(
			new MemoryContent().descriptor("/dev/atlas", descriptorText(ATLAS_UID, "ATL", "Atlas")),
			new MemoryRegistry().with({
				uid: ATLAS_UID,
				path: "/dev/atlas",
				added_at: "2026-11-01T09:00:00Z",
			}),
		);
		const result = await createShipfr(ports).createProject({ key: "ATL" });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "conflict.key_taken",
				details: { project: { uid: ATLAS_UID, path: "/dev/atlas" } },
			},
		});
		expect(ports.home.folders.size).toBe(0);
		expect(ports.registry.writes).toBe(0);
	});

	it.each([
		["con", "a name Windows keeps for a device"],
		["Nul.backup", "a name Windows keeps for a device"],
		["atlas.", "ends in a dot"],
		["atlas ", "ends in a space"],
		["at:las", "holds `:`"],
	])(
		"refuses the folder %j, which Windows can't hold, before writing (SHIP-364.3)",
		async (folder, why) => {
			const ports = memoryPorts();
			const result = await createShipfr(ports).createProject({ key: "ATL", name: "Atlas", folder });
			expect(result).toMatchObject({
				ok: false,
				error: { code: "invalid_input", details: { folder, reason: "windows_name" } },
			});
			expect(result.ok ? "" : result.error.message).toContain(why);
			expect(ports.home.folders.size).toBe(0);
			expect(ports.registry.writes).toBe(0);
		},
	);

	it("removes the empty folders it made when the descriptor can't be written", async () => {
		const ports = memoryPorts();
		ports.content.createDescriptor = () =>
			Promise.reject(new PortFailure({ code: "io.failure", message: "The disk is full." }));
		const result = await createShipfr(ports).createProject({ key: "ATL" });
		expect(result).toMatchObject({ ok: false, error: { code: "io.failure" } });
		expect([...ports.home.folders]).toStrictEqual(["/home/dana/ShipFR"]);
		expect(ports.registry.writes).toBe(0);
	});
});
