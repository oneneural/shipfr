import type { McpControl, Outcome, ServiceControl, ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/index.ts";

// SHIP-314.4, ADR 0024: a project write sends who made it (SHIPFR_ACTOR, else the user), so its change event and the
// activity log name them instead of "someone".

const CWD = "/home/dana/dev/atlas";
const REVISION = "sha256:0123456789ab";

const unused = async (): Promise<Outcome<never>> => ({
	ok: false,
	error: { code: "internal", message: "unused" },
});

/** Every call refused, recorded with its input: the input is what these tests check. */
function recording() {
	const calls: [string, Record<string, unknown>][] = [];
	const api = new Proxy({} as ShipfrApi, {
		get: (_target, name) => async (input: Record<string, unknown>) => {
			calls.push([String(name), input]);
			return { ok: false, error: { code: "internal", message: "recorded" } };
		},
	});
	return { api, calls };
}

async function sent(
	argv: string[],
	{ env = {}, user }: { env?: Record<string, string>; user?: string },
): Promise<[string, Record<string, unknown>] | undefined> {
	const { api, calls } = recording();
	await runCli({
		argv,
		cwd: CWD,
		env: { HOME: "/home/dana", TZ: "UTC", ...env },
		stdin: { isTTY: false, readAll: async () => new Uint8Array() },
		writeFile: async (path: string) => path,
		writeNewFile: async (path: string) => path,
		exportArchive: async () => ({
			ok: false,
			error: { code: "internal", message: "export archive is not used here." },
		}),
		exportSite: async () => ({
			ok: false,
			error: { code: "internal", message: "export site is not used here." },
		}),
		writeBackup: async () => ({
			ok: false,
			error: { code: "internal", message: "backup --output is not used here." },
		}),
		restoreBackupInto: async () => ({
			ok: false,
			error: { code: "internal", message: "restore is not used here." },
		}),
		trustBackupKey: async () => ({
			ok: false,
			error: { code: "internal", message: "trust is not used here." },
		}),
		checkProject: async () => ({
			ok: false,
			error: { code: "internal", message: "project check is not used here." },
		}),
		readFile: async () => new TextEncoder().encode("Body.\n"),
		stdout: { write: () => true, isTTY: false },
		stderr: { write: () => true, isTTY: false },
		api,
		service: {} as ServiceControl,
		mcp: { serve: unused, setup: unused, doctor: unused } satisfies McpControl,
		browser: { open: async () => true },
		holders: { tokenFor: unused, existingToken: unused },
		...(user === undefined ? {} : { user }),
		version: "1.2.3",
	});
	return calls[0];
}

/** Each project write, and the method it calls. */
const WRITES: readonly [readonly string[], string][] = [
	[["project", "add"], "addProject"],
	[["project", "add", "--init", "--key", "ATL"], "addProject"],
	[["project", "create", "ATL"], "createProject"],
	[["project", "relocate"], "relocateProject"],
	[["project", "archive", "ATL"], "archiveProject"],
	[["project", "unarchive", "ATL"], "unarchiveProject"],
	[["project", "unregister", "ATL"], "unregisterProject"],
	[["project", "bind"], "bindRepository"],
	[["project", "unbind", "app"], "unbindRepository"],
	[["doc", "mount", "docs"], "mountDocs"],
	[["doc", "unmount", "docs"], "unmountDocs"],
	[["milestone", "create", "--title", "Beta"], "createMilestone"],
	[
		["milestone", "edit", "m-1", "--status", "done", "--expected-revision", REVISION],
		"editMilestone",
	],
	[["milestone", "rank", "m-1", "--top"], "rankMilestone"],
	[["workflow", "use", "software"], "useWorkflow"],
	[["view", "save", "--name", "Todo work", "--status", "todo"], "saveView"],
	[["view", "remove", "view-1"], "removeView"],
	[["import", "backlog-md", "backlog", "--apply", "--source-revision", REVISION], "importBacklog"],
];

describe("project writes name who made them", () => {
	it("send SHIPFR_ACTOR as the actor", async () => {
		for (const [argv, method] of WRITES) {
			const call = await sent([...argv], { env: { SHIPFR_ACTOR: "ship-cl" }, user: "dana" });
			if (call?.[0] !== method || call[1].actor !== "ship-cl") {
				expect([argv.join(" "), call?.[0], call?.[1].actor]).toStrictEqual([
					argv.join(" "),
					method,
					"ship-cl",
				]);
			}
		}
	});

	it("send the user without SHIPFR_ACTOR, and no actor when neither is known", async () => {
		for (const [argv, method] of WRITES) {
			const user = await sent([...argv], { user: "dana" });
			const none = await sent([...argv], {});
			if (user?.[1].actor !== "dana" || none === undefined || "actor" in none[1]) {
				expect([argv.join(" "), method, user?.[1].actor, none?.[1].actor]).toStrictEqual([
					argv.join(" "),
					method,
					"dana",
					undefined,
				]);
			}
		}
	});

	it("leave a dry run and a check unattributed: they write nothing", async () => {
		for (const mode of ["--dry-run", "--verify"]) {
			const call = await sent(["import", "backlog-md", "backlog", mode], { user: "dana" });
			expect(call?.[0]).toBe("importBacklog");
			expect(call?.[1]).not.toHaveProperty("actor");
		}
	});
});
