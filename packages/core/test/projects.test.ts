import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
	RESEARCH_UID,
} from "./memory-ports.ts";
import { WINDOWS_PATHS } from "./windows-paths.ts";

const ADDED = "2026-11-01T09:00:00Z";
const atlas = { uid: ATLAS_UID, path: "/dev/atlas", added_at: ADDED };
const research = { uid: RESEARCH_UID, path: "/dev/research", added_at: ADDED };

function twoProjects() {
	const content = new MemoryContent()
		.descriptor("/dev/atlas", descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.descriptor("/dev/research", descriptorText(RESEARCH_UID, "RES", "Research"))
		.folder("/dev/atlas/src/deep")
		.folder("/elsewhere");
	return memoryPorts(content, new MemoryRegistry().with(atlas, research));
}

describe("addProject without init", () => {
	it("registers the nearest project root at or above the path and writes nothing in it", async () => {
		const ports = memoryPorts(
			new MemoryContent()
				.descriptor("/dev/atlas", descriptorText(ATLAS_UID, "ATL", "Atlas"))
				.folder("/dev/atlas/src"),
		);
		const result = await createShipfr(ports).addProject({ cwd: "/dev/atlas/src" });
		expect(result).toMatchObject({
			ok: true,
			value: {
				outcome: "registered",
				project: { uid: ATLAS_UID, key: "ATL", name: "Atlas", path: "/dev/atlas", state: "ok" },
			},
			warnings: [],
		});
		expect(ports.registry.entries).toStrictEqual([
			{ uid: ATLAS_UID, path: "/dev/atlas", added_at: "2026-11-29T12:34:56Z" },
		]);
		expect(ports.content.writes).toBe(0);
	});

	it("takes a path relative to cwd", async () => {
		const ports = memoryPorts(
			new MemoryContent().descriptor("/dev/atlas", descriptorText(ATLAS_UID, "ATL", "Atlas")),
		);
		const result = await createShipfr(ports).addProject({ cwd: "/dev", path: "atlas" });
		expect(result.ok && result.value.project.path).toBe("/dev/atlas");
	});

	it("is a no-op for the same project at the same path", async () => {
		const ports = twoProjects();
		const result = await createShipfr(ports).addProject({ cwd: "/dev/atlas" });
		expect(result.ok && result.value.outcome).toBe("already_registered");
		expect(ports.registry.writes).toBe(0);
		expect(ports.registry.entries).toHaveLength(2);
	});

	it("asks about the same UID at another path that still holds it (ADR 0034)", async () => {
		const ports = twoProjects();
		ports.content.descriptor("/copy/atlas", descriptorText(ATLAS_UID, "ATL", "Atlas"));
		const result = await createShipfr(ports).addProject({ cwd: "/copy/atlas" });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "project.copy_found",
				details: { registered_path: "/dev/atlas", path: "/copy/atlas" },
			},
		});
		expect(ports.registry.writes).toBe(0);
	});

	it("refuses a path registered to another project", async () => {
		const ports = twoProjects();
		ports.content.descriptor("/dev/atlas", descriptorText(NEW_UID, "NEW", "New"));
		const result = await createShipfr(ports).addProject({ cwd: "/dev/atlas" });
		expect(result).toMatchObject({ ok: false, error: { code: "conflict.path_registered" } });
	});

	it("allows a key another project uses, with a warning", async () => {
		const ports = twoProjects();
		ports.content.descriptor("/dev/atlas2", descriptorText(NEW_UID, "ATL", "Atlas two"));
		const result = await createShipfr(ports).addProject({ cwd: "/dev/atlas2" });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.outcome).toBe("registered");
		expect(result.warnings).toStrictEqual([
			expect.objectContaining({ code: "registry.duplicate_key", severity: "warning" }),
		]);
		expect(result.warnings[0]?.message).toContain("/dev/atlas");
	});

	it("refuses an invalid descriptor with its diagnostics and registers nothing", async () => {
		const ports = memoryPorts(
			new MemoryContent().descriptor("/dev/bad", descriptorText(ATLAS_UID, "atl", "")),
		);
		const result = await createShipfr(ports).addProject({ cwd: "/dev/bad" });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe("validation.failed");
		expect(result.error.details?.diagnostics).toStrictEqual([
			expect.objectContaining({ code: "validation.bad_value", key: "key", line: 4 }),
			expect.objectContaining({ code: "validation.bad_value", key: "name", line: 5 }),
		]);
		expect(ports.registry.writes).toBe(0);
	});

	it("refuses a descriptor that does not parse", async () => {
		const ports = memoryPorts(new MemoryContent().descriptor("/dev/bad", "---\nkey: [\n"));
		const result = await createShipfr(ports).addProject({ cwd: "/dev/bad" });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "validation.failed",
				details: { diagnostics: [{ code: "malformed.unterminated_frontmatter" }] },
			},
		});
	});

	it("registers a newer schema read-only, with the schema.unsupported warning", async () => {
		const text = descriptorText(ATLAS_UID, "ATL", "Atlas").replace(
			"schema_version: 1",
			"schema_version: 2",
		);
		const ports = memoryPorts(new MemoryContent().descriptor("/dev/atlas", text));
		const result = await createShipfr(ports).addProject({ cwd: "/dev/atlas" });
		expect(result).toMatchObject({
			ok: true,
			value: { outcome: "registered", project: { uid: ATLAS_UID, key: "ATL", state: "read_only" } },
			warnings: [
				{ code: "schema.unsupported", severity: "warning", key: "schema_version", line: 2 },
			],
		});
		expect(ports.registry.entries.map((e) => e.uid)).toStrictEqual([ATLAS_UID]);
		expect(ports.content.writes).toBe(0);
	});

	it("still refuses a newer schema whose v1 keys break v1", async () => {
		const text = descriptorText(ATLAS_UID, "atl", "Atlas").replace(
			"schema_version: 1",
			"schema_version: 2",
		);
		const ports = memoryPorts(new MemoryContent().descriptor("/dev/atlas", text));
		const result = await createShipfr(ports).addProject({ cwd: "/dev/atlas" });
		expect(result).toMatchObject({ ok: false, error: { code: "validation.failed" } });
		expect(ports.registry.writes).toBe(0);
	});

	it("reports a folder without a project", async () => {
		const ports = memoryPorts(new MemoryContent().folder("/dev/empty"));
		const result = await createShipfr(ports).addProject({ cwd: "/dev/empty" });
		expect(result).toMatchObject({ ok: false, error: { code: "project.not_initialized" } });
		expect(result.ok ? "" : result.error.hint).toContain("--init --key");
	});

	it("reports a path that is not a folder", async () => {
		const result = await createShipfr(memoryPorts()).addProject({ cwd: "/", path: "nope" });
		expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});
});

describe("addProject from this machine's share of the project's drive (SHIP-388)", () => {
	const registered = "C:\\Users\\dana\\dev\\atlas";

	/** Atlas registered at `C:\…`, its folder reached also as `share`, which Windows' realpath keeps as it is. */
	function sharedAtlas(share: string) {
		const content = new MemoryContent()
			.descriptor(registered, descriptorText(ATLAS_UID, "ATL", "Atlas"))
			.descriptor(share, descriptorText(ATLAS_UID, "ATL", "Atlas"));
		Object.assign(content, {
			paths: WINDOWS_PATHS,
			resolveDirectory: async (base: string, path: string) => WINDOWS_PATHS.resolve(base, path),
		});
		return memoryPorts(
			content,
			new MemoryRegistry().with({ uid: ATLAS_UID, path: registered, added_at: ADDED }),
		);
	}

	it("is the project registered at C:\\, a no-op, from \\\\localhost\\C$ or \\\\127.0.0.1\\c$", async () => {
		for (const share of [
			"\\\\localhost\\C$\\Users\\dana\\dev\\atlas",
			"\\\\127.0.0.1\\c$\\users\\dana\\dev\\atlas",
		]) {
			const ports = sharedAtlas(share);
			const result = await createShipfr(ports).addProject({ cwd: share });
			expect(result, share).toMatchObject({
				ok: true,
				value: { outcome: "already_registered", project: { path: registered } },
			});
			expect(ports.registry.writes).toBe(0);
		}
	});

	it("asks about another machine's share of the same project as a copy", async () => {
		const share = "\\\\server\\C$\\Users\\dana\\dev\\atlas";
		const ports = sharedAtlas(share);
		const result = await createShipfr(ports).addProject({ cwd: share });
		expect(result).toMatchObject({
			ok: false,
			error: { code: "project.copy_found", details: { registered_path: registered, path: share } },
		});
		expect(ports.registry.writes).toBe(0);
	});
});

describe("addProject with init", () => {
	it("writes a v1 descriptor at exactly the path, then registers it", async () => {
		const ports = memoryPorts(
			new MemoryContent()
				.descriptor("/dev", descriptorText(RESEARCH_UID, "DEV", "Dev"))
				.folder("/dev/atlas"),
		);
		const result = await createShipfr(ports).addProject({
			cwd: "/dev/atlas",
			init: { key: "ATL" },
		});
		expect(result).toMatchObject({
			ok: true,
			value: {
				outcome: "initialized",
				project: {
					uid: NEW_UID,
					key: "ATL",
					name: "atlas",
					path: "/dev/atlas",
					state: "ok",
					diagnostics: [],
				},
			},
		});
		const written = new TextDecoder().decode(ports.content.descriptors.get("/dev/atlas"));
		expect(written).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'key: "ATL"',
				'name: "atlas"',
				'created_at: "2026-11-29T12:34:56Z"',
				"---",
				"",
			].join("\n"),
		);
		expect(parseSource(new TextEncoder().encode(written)).ok).toBe(true);
	});

	it("uses the given name", async () => {
		const ports = memoryPorts(new MemoryContent().folder("/dev/atlas"));
		const result = await createShipfr(ports).addProject({
			cwd: "/dev/atlas",
			init: { key: "ATL", name: "Atlas: trips" },
		});
		expect(result.ok && result.value.project.name).toBe("Atlas: trips");
	});

	it("refuses where a descriptor exists and writes nothing", async () => {
		const ports = twoProjects();
		const result = await createShipfr(ports).addProject({
			cwd: "/dev/atlas",
			init: { key: "NEW" },
		});
		expect(result).toMatchObject({ ok: false, error: { code: "project.already_initialized" } });
		expect(ports.content.writes).toBe(0);
	});

	it("refuses a descriptor that appears before the write", async () => {
		const content = new MemoryContent().folder("/dev/atlas");
		const ports = memoryPorts(content);
		const read = content.readDescriptor.bind(content);
		content.readDescriptor = async (root) => {
			const before = await read(root);
			content.descriptors.set(root, new TextEncoder().encode("someone else's\n"));
			return before;
		};
		const result = await createShipfr(ports).addProject({
			cwd: "/dev/atlas",
			init: { key: "ATL" },
		});
		expect(result).toMatchObject({ ok: false, error: { code: "project.already_initialized" } });
		expect(ports.registry.writes).toBe(0);
	});

	it.each(["atl", "A", "ATL-1", "1AB", "ABCDEFGHIJK"])("refuses the key %s", async (key) => {
		const ports = memoryPorts(new MemoryContent().folder("/dev/atlas"));
		const result = await createShipfr(ports).addProject({ cwd: "/dev/atlas", init: { key } });
		expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		expect(ports.content.writes).toBe(0);
	});

	it.each(["", "  ", "two\nlines"])("refuses the name %j", async (name) => {
		const ports = memoryPorts(new MemoryContent().folder("/dev/atlas"));
		const result = await createShipfr(ports).addProject({
			cwd: "/dev/atlas",
			init: { key: "ATL", name },
		});
		expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});

	it("needs a name at the filesystem root", async () => {
		const result = await createShipfr(memoryPorts()).addProject({ cwd: "/", init: { key: "ATL" } });
		expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		expect(result.ok ? "" : result.error.message).toContain("--name");
	});
});

describe("listProjects", () => {
	it("lists every project with key, name and path, sorted by key", async () => {
		const result = await createShipfr(twoProjects()).listProjects();
		expect(result).toStrictEqual({
			ok: true,
			warnings: [],
			value: {
				projects: [
					{
						uid: ATLAS_UID,
						key: "ATL",
						name: "Atlas",
						path: "/dev/atlas",
						added_at: ADDED,
						git: null,
						archived_at: null,
						state: "ok",
						diagnostics: [],
						issue_count: 0,
						location: "folder",
					},
					{
						uid: RESEARCH_UID,
						key: "RES",
						name: "Research",
						path: "/dev/research",
						added_at: ADDED,
						git: null,
						archived_at: null,
						state: "ok",
						diagnostics: [],
						issue_count: 0,
						location: "folder",
					},
				],
				home: { path: "/home/dana/ShipFR", source: "default" },
			},
		});
	});

	it("is empty without a registry", async () => {
		expect(await createShipfr(memoryPorts()).listProjects()).toMatchObject({
			ok: true,
			value: { projects: [] },
		});
	});

	it("shows broken projects with their state and diagnostics, after the others", async () => {
		const ports = twoProjects();
		ports.content.descriptors.delete("/dev/research");
		ports.content.descriptor(
			"/dev/atlas",
			descriptorText(ATLAS_UID, "ATL", "Atlas").replace("schema_version: 1", "schema_version: 9"),
		);
		ports.content.descriptor("/dev/bad", "---\n: :\n---\n");
		ports.content.descriptor("/dev/mixed", descriptorText(NEW_UID, "ABC", "Mixed"));
		ports.registry.with(
			{ uid: "019b3fa1-2ce8-7000-8000-000000000003", path: "/dev/bad", added_at: ADDED },
			{ uid: "019b3fa1-2ce8-7000-8000-000000000004", path: "/dev/mixed", added_at: ADDED },
		);
		const result = await createShipfr(ports).listProjects();
		if (!result.ok) throw new Error(result.error.message);
		expect(
			result.value.projects.map((p) => [p.key, p.path, p.state, p.diagnostics.map((d) => d.code)]),
		).toStrictEqual([
			["ATL", "/dev/atlas", "read_only", ["schema.unsupported"]],
			[null, "/dev/bad", "invalid", ["malformed.yaml"]],
			[null, "/dev/mixed", "missing", ["registry.uid_mismatch"]],
			[null, "/dev/research", "missing", ["registry.project_missing"]],
		]);
	});

	it("warns on projects sharing a key", async () => {
		const ports = twoProjects();
		ports.content.descriptor("/dev/research", descriptorText(RESEARCH_UID, "ATL", "Research"));
		const result = await createShipfr(ports).listProjects();
		if (!result.ok) throw new Error(result.error.message);
		expect(result.value.projects.map((p) => p.diagnostics.map((d) => d.code))).toStrictEqual([
			["registry.duplicate_key"],
			["registry.duplicate_key"],
		]);
	});

	it("never writes", async () => {
		const ports = twoProjects();
		await createShipfr(ports).listProjects();
		expect([ports.content.writes, ports.registry.writes]).toStrictEqual([0, 0]);
	});
});

describe("showProject resolves the project", () => {
	const show = (scope: { cwd: string; project?: string }, ports = twoProjects()) =>
		createShipfr(ports).showProject(scope);

	it("from the current directory, deep inside the project", async () => {
		expect(await show({ cwd: "/dev/atlas/src/deep" })).toMatchObject({
			ok: true,
			value: {
				key: "ATL",
				overview: "\nAtlas overview.\n",
				descriptor: { file: ".shipfr/project.md" },
			},
		});
	});

	it("picks the deepest of nested projects", async () => {
		const ports = twoProjects();
		ports.content.descriptor("/dev/atlas/src", descriptorText(NEW_UID, "SRC", "Inner"));
		ports.registry.with({ uid: NEW_UID, path: "/dev/atlas/src", added_at: ADDED });
		expect(await show({ cwd: "/dev/atlas/src/deep" }, ports)).toMatchObject({
			ok: true,
			value: { key: "SRC" },
		});
		expect(await show({ cwd: "/dev/atlas" }, ports)).toMatchObject({
			ok: true,
			value: { key: "ATL" },
		});
	});

	it("does not treat a sibling with a common prefix as inside", async () => {
		const ports = twoProjects();
		ports.content.folder("/dev/atlas-old");
		expect(await show({ cwd: "/dev/atlas-old" }, ports)).toMatchObject({
			ok: false,
			error: { code: "scope.no_project" },
		});
	});

	it("by key, in any case", async () => {
		expect(await show({ cwd: "/elsewhere", project: "res" })).toMatchObject({
			ok: true,
			value: { key: "RES" },
		});
	});

	it("by UID, in any case", async () => {
		expect(await show({ cwd: "/elsewhere", project: RESEARCH_UID.toUpperCase() })).toMatchObject({
			ok: true,
			value: { key: "RES" },
		});
	});

	it("by path, absolute or relative", async () => {
		expect(await show({ cwd: "/elsewhere", project: "/dev/research" })).toMatchObject({
			ok: true,
			value: { key: "RES" },
		});
		expect(await show({ cwd: "/dev", project: "./atlas/src" })).toMatchObject({
			ok: true,
			value: { key: "ATL" },
		});
	});

	it("by a folder name that looks like a key but matches none", async () => {
		expect(await show({ cwd: "/dev", project: "atlas" })).toMatchObject({
			ok: true,
			value: { key: "ATL" },
		});
	});

	it("reports no project outside every project, with a hint", async () => {
		const result = await show({ cwd: "/elsewhere" });
		expect(result).toMatchObject({
			ok: false,
			error: { code: "scope.no_project", details: { cwd: "/elsewhere" } },
		});
		expect(result.ok ? "" : result.error.hint).toContain("--project");
	});

	it("hints at registering an unregistered project", async () => {
		const ports = twoProjects();
		ports.content.descriptor("/dev/new", descriptorText(NEW_UID, "NEW", "New"));
		const result = await show({ cwd: "/dev/new" }, ports);
		expect(result.ok ? "" : result.error.hint).toBe(
			"/dev/new holds a project that is not registered: run `shipfr project add` there.",
		);
	});

	it("reports an unknown --project", async () => {
		for (const project of ["NOPE", "019b3fa1-2ce8-7000-8000-0000000000ff", "/nowhere"]) {
			expect(await show({ cwd: "/dev/atlas", project })).toMatchObject({
				ok: false,
				error: { code: "not_found.project" },
			});
		}
	});

	it("reports a key several projects share, listing each", async () => {
		const ports = twoProjects();
		ports.content.descriptor("/dev/research", descriptorText(RESEARCH_UID, "ATL", "Research"));
		const result = await show({ cwd: "/elsewhere", project: "atl" }, ports);
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "scope.ambiguous",
				details: {
					candidates: [
						{ uid: ATLAS_UID, key: "ATL", name: "Atlas", path: "/dev/atlas" },
						{ uid: RESEARCH_UID, key: "ATL", name: "Research", path: "/dev/research" },
					],
				},
			},
		});
	});
});

describe("workspace", () => {
	it("shows the data folder, registry path and project count", async () => {
		expect(await createShipfr(twoProjects()).workspace()).toStrictEqual({
			ok: true,
			warnings: [],
			value: {
				data_folder: "/data",
				registry_path: "/data/config.json",
				registry_exists: true,
				project_count: 2,
				home: { path: "/home/dana/ShipFR", source: "default" },
			},
		});
	});

	it("before the first project add", async () => {
		expect(await createShipfr(memoryPorts()).workspace()).toMatchObject({
			ok: true,
			value: { registry_exists: false, project_count: 0 },
		});
	});
});

describe("failures inside ports", () => {
	it("return the port's error", async () => {
		const ports = twoProjects();
		ports.registry.read = async () => {
			throw new PortFailure({ code: "store.registry_invalid", message: "bad registry" });
		};
		expect(await createShipfr(ports).listProjects()).toStrictEqual({
			ok: false,
			error: { code: "store.registry_invalid", message: "bad registry" },
		});
	});

	it("turn anything unexpected into internal", async () => {
		const ports = twoProjects();
		ports.content.readDescriptor = async () => {
			throw new TypeError("boom");
		};
		expect(await createShipfr(ports).listProjects()).toMatchObject({
			ok: false,
			error: { code: "internal", message: "Unexpected error: boom. This is a bug in ShipFR." },
		});
	});
});
