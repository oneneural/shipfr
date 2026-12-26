import {
	API_VERSION,
	type HealthCheck,
	type HealthCheckName,
	type HealthReport,
	type ServiceStatus,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { checkHealth, type HealthDeps } from "../src/health.ts";
import type { DiagnosticsPorts, HealthPorts, MachinePaths } from "../src/ports.ts";
import type { FixShell } from "../src/shell-words.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";
import { WINDOWS_PATHS } from "./windows-paths.ts";

// SHIP-364.14: each fix `shipfr doctor` prints is a command a person pastes as it is, so a machine path in it is joined
// with the system's separator and is one word of the shell the fixes are written for: sh on macOS and Linux,
// PowerShell on Windows (ADR 0036). Windows' own tests run each printed fix in PowerShell (apps/shipfr doctor.test.ts);
// these check the text on any system.

const DESCRIPTOR = descriptorText(ATLAS_UID, "ATL", "Atlas");
const CODE_GIT = "/code/web/.git";

interface Machine {
	readonly paths: MachinePaths | undefined;
	readonly data: string;
	/** A project folder whose path holds a space and a `$`, as a Windows user name may. */
	readonly odd: string;
	readonly plain: string;
	readonly gone: string;
}

const WINDOWS: Machine = {
	paths: WINDOWS_PATHS,
	data: "C:\\Users\\dana $x\\AppData\\Local\\shipfr",
	odd: "C:\\Users\\dana $x\\my dev\\atlas",
	plain: "C:\\Users\\dana\\dev\\atlas",
	gone: "C:\\Users\\dana\\copy\\atlas",
};

const POSIX: Machine = {
	paths: undefined,
	data: "/home/dana/.local/share/shipfr",
	odd: "/home/dana/my dev/atlas",
	plain: "/home/dana/dev/atlas",
	gone: "/home/dana/copy/atlas",
};

/** `checkHealth` over memory ports: `odd` and `plain` both register ATL, `plain` has a gone checkout and no issues folder it can list. */
async function report(
	at: Machine,
	shell: FixShell | undefined,
	status: Partial<ServiceStatus> | null = null,
	/** `plain` binds a repository whose disk says this of its folder. */
	bound?: "there" | "gone" | "silent",
): Promise<HealthReport> {
	const content = new MemoryContent()
		.descriptor(at.odd, DESCRIPTOR)
		.descriptor(
			at.plain,
			bound === undefined
				? DESCRIPTOR
				: descriptorText(ATLAS_UID, "ATL", "Atlas", ["repositories:", "  - key: code"]),
		);
	if (bound === "there") content.folder(CODE_GIT);
	if (bound === "silent") content.silent.add(CODE_GIT);
	if (at.paths !== undefined) Object.assign(content, { paths: at.paths });
	content.unlistable.set(at.plain, "operation not permitted");
	const registry = new MemoryRegistry().with(
		{
			uid: ATLAS_UID,
			path: at.plain,
			added_at: "2026-11-01T09:00:00Z",
			checkouts: [{ path: at.gone, added_at: "2026-11-02T09:00:00Z" }],
			...(bound === undefined
				? {}
				: { bindings: [{ key: "code", common_dir: CODE_GIT, path: "/code/web" }] }),
		},
		{ uid: ATLAS_UID, path: at.odd, added_at: "2026-11-01T09:00:00Z" },
	);
	const ports = memoryPorts(content, registry);
	const health: HealthPorts = {
		ranIn: "cli",
		...(shell === undefined ? {} : { shell }),
		inspectFolder: async () => ({ path: at.data, kind: "folder", mode: "0700", owned: null }),
		schemas: { runtime: 1, index: 1, activity: 1 },
		readJournal: async () => ({ kind: "read", entries: [] }),
		seals: ports.seals,
	};
	const diagnostics = {
		inspectDataFolder: async () => ({
			path: at.data,
			exists: true,
			files: [
				{
					name: "activity.sqlite",
					credential: false,
					kind: "file",
					size: 1,
					mode: "0600",
					owned: null,
				},
			],
			schemas: { runtime: null, index: null, activity: null },
		}),
		shipfr: { version: "0.13.0" },
		serviceStatus: async () => status,
	} as unknown as DiagnosticsPorts;
	const deps: HealthDeps = {
		health,
		diagnostics,
		content: ports.content,
		registry: ports.registry,
		git: ports.git,
		home: ports.home,
		index: ports.index,
		credentials: [],
	};
	const outcome = await checkHealth(deps, { scope: { cwd: at.plain }, all: true });
	if (!outcome.ok) throw new Error(outcome.error.message);
	return outcome.value;
}

function fixes(found: HealthReport, name: HealthCheckName): (string | null)[] {
	return found.checks.filter((c: HealthCheck) => c.name === name).map((c) => c.fix);
}

describe("doctor's fixes on Windows, written for PowerShell", () => {
	it("gives each path as one PowerShell word: bare when plain, else quoted", async () => {
		const found = await report(WINDOWS, "powershell");
		expect(fixes(found, "registry")).toEqual([
			"Unregister all but one: `shipfr project unregister 'C:\\Users\\dana $x\\my dev\\atlas'`.",
		]);
		expect(fixes(found, "checkouts")).toContain(
			"shipfr project detach C:\\Users\\dana\\copy\\atlas",
		);
	});

	it("gives back a folder that can't be listed with icacls /reset, joined with \\", async () => {
		const found = await report(WINDOWS, "powershell");
		const state = found.checks.find((c) => c.name === "state" && c.code === "io.failure");
		expect(state).toMatchObject({
			status: "fail",
			fix: "icacls C:\\Users\\dana\\dev\\atlas\\.shipfr\\issues /reset",
			details: { unreadable: [".shipfr/issues"] },
		});
	});

	it("names a store's file with the system's separator", async () => {
		const found = await report(WINDOWS, "powershell");
		const stores = found.checks.find((c) => c.name === "stores");
		expect(stores?.details).toMatchObject({ file: `${WINDOWS.data}\\activity.sqlite` });
	});
});

describe("doctor's fixes on macOS and Linux, written for sh", () => {
	it("single-quotes a path with a space, and gives a folder back with chmod", async () => {
		for (const shell of ["sh", undefined] as const) {
			const found = await report(POSIX, shell);
			expect(fixes(found, "registry")).toEqual([
				"Unregister all but one: `shipfr project unregister '/home/dana/my dev/atlas'`.",
			]);
			expect(fixes(found, "checkouts")).toContain("shipfr project detach /home/dana/copy/atlas");
			const state = found.checks.find((c) => c.name === "state" && c.code === "io.failure");
			expect(state?.fix).toBe("chmod u+rwx /home/dana/dev/atlas/.shipfr/issues");
			expect(found.checks.find((c) => c.name === "stores")?.details).toMatchObject({
				file: `${POSIX.data}/activity.sqlite`,
			});
		}
	});
});

describe("doctor's bindings check (SHIP-418)", () => {
	it("is ok for a repository that is there, warns of one that is gone, and is skipped, with why, when the disk doesn't say", async () => {
		const bindings = async (bound: "there" | "gone" | "silent") => {
			const found = await report(POSIX, "sh", null, bound);
			return found.checks.filter(({ name, details }) => {
				const project = details.project as { path?: string } | undefined;
				return name === "bindings" && project?.path === POSIX.plain;
			});
		};
		expect(await bindings("there")).toMatchObject([{ status: "ok" }]);
		expect(await bindings("gone")).toMatchObject([
			{ status: "warn", code: "project.binding_stale" },
		]);
		expect(await bindings("silent")).toMatchObject([
			{
				status: "skipped",
				code: null,
				message: expect.stringContaining(`${CODE_GIT} didn't answer`),
				details: { reason: "io.failure" },
			},
		]);
	});
});

describe("doctor's service check beside another version (SHIP-421)", () => {
	const beside = async (version: string, api_version: string | null) => {
		const status = { running: true, stale: false, version, api_version, address: "http://a" };
		const found = await report(POSIX, "sh", { ...status, owner_check: "enforced" });
		return found.checks.find(({ name }) => name === "service");
	};

	it("is ok for a newer one, and warns of an older one and of one it can't work with", async () => {
		expect(await beside("0.13.0", API_VERSION)).toMatchObject({
			status: "ok",
			message: "The service runs at http://a (version 0.13.0).",
		});
		expect(await beside("0.14.0", "1.9")).toMatchObject({
			status: "ok",
			message: "The service runs at http://a (version 0.14.0; this shipfr is 0.13.0).",
		});
		const fix = "Run `shipfr service stop`, then `shipfr open`.";
		expect(await beside("0.12.0", "1.0")).toMatchObject({
			status: "warn",
			code: "service.version_mismatch",
			message:
				"The running service is version 0.12.0, older than this shipfr (0.13.0): it serves what it has until it restarts.",
			fix,
		});
		expect(await beside("0.14.0", "2.0")).toMatchObject({
			status: "warn",
			message: expect.stringContaining("MCP calls are refused"),
			fix,
		});
	});
});
