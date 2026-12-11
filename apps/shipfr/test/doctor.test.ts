import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type {
	Envelope,
	HealthCheck,
	HealthCheckName,
	HealthReport,
	Outcome,
} from "@shipfr/contracts";
import { nodeFolderGuard, protectArguments } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { main } from "../src/compose.ts";
import { machine, type Run, revisionIn, snapshot } from "./harness.ts";
import { alive, shipfr, startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-357.5, ADR 0034: `shipfr doctor` says what is wrong and how to fix it. Each row of the doctor table is planted
// in a temporary HOME, found with its code and fix, and ok once the fix is run. Doctor changes no byte in the data
// folder or the project and starts no service; the same checks come through the CLI, HTTP and MCP; a fail exits 5
// with every check in details.

type M = ReturnType<typeof machine>;

const crashEntry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));

/** Folders a test made unreadable or open, given back so the machine can be removed. */
const restore: (() => void)[] = [];
afterEach(() => {
	for (const undo of restore.splice(0)) undo();
});

/** Git, which the project checks run, as on a person's PATH. */
const gitPath = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();

/** A folder holding an executable `shipfr`, so `install/path` finds one, as on a person's machine. */
function binFolder(m: M): string {
	const folder = join(m.root, "bin");
	if (!existsSync(folder)) {
		mkdirSync(folder);
		writeFileSync(join(folder, "shipfr"), "#!/bin/sh\nexit 0\n");
		chmodSync(join(folder, "shipfr"), 0o755);
	}
	return folder;
}

/** `shipfr doctor --json` in-process, with a `shipfr` on PATH; the report, from data or from the error's details. */
async function doctor(
	m: M,
	cwd: string,
	args: readonly string[] = [],
	env: Record<string, string> = {},
): Promise<{ run: Run; report: HealthReport }> {
	const run = await m.runWith(
		{ PATH: `${binFolder(m)}${delimiter}${dirname(gitPath)}`, ...env },
		["doctor", "--json", ...args],
		cwd,
	);
	const envelope = JSON.parse(run.stdout) as Envelope<HealthReport>;
	const report = envelope.ok
		? envelope.data
		: (envelope.error.details as { report?: HealthReport }).report;
	if (report === undefined) throw new Error(run.stdout);
	return { run, report };
}

/** Every path under `root` and its permission bits, so a test sees a mode change as well as a byte's. */
function modes(root: string): Record<string, number> {
	const found: Record<string, number> = { ".": lstatSync(root).mode & 0o7777 };
	for (const path of readdirSync(root, { recursive: true }) as string[]) {
		found[path] = lstatSync(join(root, path)).mode & 0o7777;
	}
	return found;
}

/** Makes `path`'s mode `mode` until the test ends. */
function chmodUntilEnd(path: string, mode: number): void {
	const was = lstatSync(path).mode & 0o7777;
	chmodSync(path, mode);
	restore.push(() => chmodSync(path, was));
}

/**
 * Lets other users read `folder` until `close`: its mode (`mode`) on macOS and Linux; on Windows, where the mode is not
 * what keeps them out, Users in its access list (ADR 0036). `fix` is the command `doctor` should give.
 */
async function letOthersRead(
	folder: string,
	mode: number,
): Promise<{ fix: string; close: () => void }> {
	if (process.platform !== "win32") {
		chmodSync(folder, mode);
		return { fix: `chmod 700 ${folder}`, close: () => chmodSync(folder, 0o700) };
	}
	execFileSync("icacls", [folder, "/grant", "*S-1-5-32-545:(OI)(CI)RX"]);
	const read = await nodeFolderGuard.read(folder);
	if (read === null || read.kind === "unreadable") throw new Error(`no access list: ${folder}`);
	const fix = protectArguments(folder, read.user, read.kind === "open" ? read.others : []);
	return {
		fix: `icacls "${folder}" ${fix
			.slice(1)
			.map((arg) => (arg.startsWith("*") ? `"${arg}"` : arg))
			.join(" ")}`,
		close: () => execFileSync("icacls", fix),
	};
}

/** Windows has no write bit on a folder: its read-only attribute doesn't stop a write in it (ADR 0036). */
const NO_FOLDER_WRITE_BIT =
	process.platform === "win32"
		? "Windows ignores a folder's read-only attribute, so chmod 0500 takes no write away"
		: undefined;

/** The checks of one name, in order. */
function named(report: HealthReport, name: HealthCheckName): HealthCheck[] {
	return report.checks.filter((c) => c.name === name);
}

function one(report: HealthReport, name: HealthCheckName): HealthCheck {
	const found = named(report, name);
	if (found.length !== 1)
		throw new Error(`${found.length} ${name} checks: ${JSON.stringify(found)}`);
	return found[0] as HealthCheck;
}

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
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
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
	return run.stdout;
}

/** Runs the crash entry until it kills itself at `step`, leaving what a killed process leaves. */
function crashAt(m: M, cwd: string, step: string, args: readonly string[]): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [crashEntry, ...args], {
			cwd,
			env: {
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_TEST_CRASH: step,
			},
			stdio: "ignore",
		});
		child.once("error", reject);
		child.once("exit", (_code, signal) =>
			signal === "SIGKILL" ? resolve() : reject(new Error(`exited without the crash (${signal})`)),
		);
	});
}

/** `shipfr <args>` in-process at a terminal, on the real clock, `typed` on standard input, as dana. */
async function inTerminal(
	m: M,
	args: readonly string[],
	cwd: string,
	typed: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: "dana" },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				yield typed;
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
	});
	return { code, stdout, stderr };
}

describe("shipfr doctor: each finding, planted, then fixed", () => {
	it("install/node: a Node older than 24.16.0 fails with doctor.node_old", async () => {
		const { m, atlas } = await registered();
		const run = async (node: string): Promise<HealthCheck> => {
			let stdout = "";
			await main({
				argv: ["doctor", "--json"],
				cwd: atlas,
				env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", PATH: binFolder(m) },
				platform: process.platform,
				node,
				home: m.home,
				stdout: { write: (text: string) => (stdout += text) },
				stderr: { write: () => true },
			});
			const envelope = JSON.parse(stdout) as Envelope<HealthReport>;
			const report = envelope.ok
				? envelope.data
				: (envelope.error.details as { report: HealthReport }).report;
			return one(report, "node");
		};
		expect(await run("v24.15.9")).toMatchObject({
			group: "install",
			status: "fail",
			code: "doctor.node_old",
			fix: "Install Node 24.16.0 or later.",
		});
		expect(await run("v24.16.0")).toMatchObject({ status: "ok", code: null, fix: null });
	});

	it("install/path: no shipfr on PATH fails, another one first warns, this one is ok", async () => {
		const { m, atlas } = await registered();
		const empty = m.folder("empty-bin");
		const missing = one((await doctor(m, atlas, [], { PATH: empty })).report, "path");
		expect(missing).toMatchObject({ status: "fail", code: "mcp.not_on_path" });
		expect(missing.fix).toContain("PATH");
		// This ShipFR's script, and another `shipfr` first on PATH: clients start that one.
		const entry = join(m.root, "this-shipfr.js");
		writeFileSync(entry, "");
		const report = async (): Promise<HealthCheck> => {
			let stdout = "";
			await main({
				argv: ["doctor", "--json"],
				cwd: atlas,
				env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", PATH: binFolder(m) },
				platform: process.platform,
				node: process.version,
				entry,
				home: m.home,
				stdout: { write: (text: string) => (stdout += text) },
				stderr: { write: () => true },
			});
			const envelope = JSON.parse(stdout) as Envelope<HealthReport>;
			return one(
				envelope.ok ? envelope.data : (envelope.error.details as { report: HealthReport }).report,
				"path",
			);
		};
		expect(await report()).toMatchObject({ status: "warn", code: "mcp.path_mismatch" });
		// The fix: the one on PATH is a wrapper that runs this one, as a package manager's shim does.
		writeFileSync(join(binFolder(m), "shipfr"), `#!/bin/sh\nexec node "${entry}" "$@"\n`);
		expect(await report()).toMatchObject({ status: "ok", code: null });
		expect(one((await doctor(m, atlas)).report, "path").status).toBe("ok");
	});

	it("install/mcp: no client entry warns with the setup command; after setup it is ok, naming mcp doctor", async () => {
		const { m, atlas } = await registered();
		const before = one((await doctor(m, atlas)).report, "mcp");
		expect(before).toMatchObject({ status: "warn", code: "mcp.client_not_configured" });
		expect(before.fix).toContain("shipfr mcp setup claude-code --write");
		expect(before.fix).toContain("shipfr mcp doctor");
		expect((await m.run(["mcp", "setup", "claude-code", "--write"], atlas)).code).toBe(0);
		const after = one((await doctor(m, atlas)).report, "mcp");
		expect(after).toMatchObject({ status: "ok", code: null });
		expect(after.message).toContain("shipfr mcp doctor");
	});

	it("install/mcp: an entry named shipfr that runs something else warns with --replace; replacing it is ok", async () => {
		const { m, atlas } = await registered();
		writeFileSync(
			join(atlas, ".mcp.json"),
			`${JSON.stringify({ mcpServers: { shipfr: { command: "npx", args: ["other-server"] } } })}\n`,
		);
		const differs = one((await doctor(m, atlas)).report, "mcp");
		expect(differs).toMatchObject({
			status: "warn",
			code: "mcp.client_entry_differs",
		});
		expect(differs.fix).toContain("`shipfr mcp setup claude-code --write --replace --name shipfr`");
		expect(
			(
				await m.run(
					["mcp", "setup", "claude-code", "--write", "--replace", "--name", "shipfr"],
					atlas,
				)
			).code,
		).toBe(0);
		expect(one((await doctor(m, atlas)).report, "mcp").status).toBe("ok");
	});

	it("data/folder: a fresh machine is not set up yet, a warning; doctor exits 0 and makes no folder", async () => {
		const m = machine();
		rmSync(m.data, { recursive: true, force: true });
		const { run, report } = await doctor(m, m.home);
		expect(run.code, run.stdout).toBe(0);
		expect(one(report, "folder")).toMatchObject({
			status: "warn",
			code: "doctor.data_folder",
			details: { problem: "not_set_up" },
		});
		expect(one(report, "folder").fix).toContain("shipfr project add");
		expect(one(report, "index")).toMatchObject({ status: "ok", details: { state: "missing" } });
		expect(existsSync(m.data)).toBe(false);
		// The first project sets it up.
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		expect(one((await doctor(m, atlas)).report, "folder").status).toBe("ok");
	});

	it.skipIf(NO_FOLDER_WRITE_BIT !== undefined)(
		skipped(
			"data/folder: a data folder you can't write fails with chmod 700, not as open to others",
			NO_FOLDER_WRITE_BIT,
		),
		async () => {
			const { m, atlas } = await registered();
			chmodUntilEnd(m.data, 0o500);
			const found = one((await doctor(m, atlas)).report, "folder");
			expect(found).toMatchObject({
				status: "fail",
				code: "doctor.data_folder",
				fix: `chmod 700 ${m.data}`,
			});
			expect(found.message).toContain("can't write");
			expect(found.message).not.toContain("other users");
		},
	);

	it("data/folder: a data folder others can read fails with chmod 700 (on Windows, icacls)", async () => {
		const { m, atlas } = await registered();
		const open = await letOthersRead(m.data, 0o755);
		const found = one((await doctor(m, atlas)).report, "folder");
		expect(found).toMatchObject({
			group: "data",
			status: "fail",
			code: "doctor.data_folder",
			fix: open.fix,
		});
		open.close();
		expect(one((await doctor(m, atlas)).report, "folder").status).toBe("ok");
	});

	it("data/registry: a project registered twice fails with doctor.duplicate_uid; an invalid file with its code", async () => {
		const { m, atlas } = await registered();
		const copy = join(m.home, "dev", "atlas-2");
		cpSync(atlas, copy, { recursive: true });
		const config = JSON.parse(readFileSync(m.registryPath, "utf8")) as {
			projects: { path: string }[];
		};
		const first = config.projects[0];
		if (first === undefined) throw new Error("no entry");
		const twice = { ...config, projects: [first, { ...first, path: copy }] };
		const good = readFileSync(m.registryPath);
		writeFileSync(m.registryPath, `${JSON.stringify(twice, null, 2)}\n`);
		const duplicate = one((await doctor(m, atlas)).report, "registry");
		expect(duplicate).toMatchObject({ status: "fail", code: "doctor.duplicate_uid" });
		expect(duplicate.fix).toBe(`Unregister all but one: \`shipfr project unregister ${copy}\`.`);
		const fixed = await m.run(["project", "unregister", copy], atlas);
		expect(fixed.code, fixed.stdout + fixed.stderr).toBe(0);
		expect(one((await doctor(m, atlas)).report, "registry").status).toBe("ok");

		writeFileSync(m.registryPath, "{ not json");
		const invalid = one((await doctor(m, atlas)).report, "registry");
		expect(invalid).toMatchObject({ status: "fail", code: "store.registry_invalid" });
		expect(invalid.fix).toContain(m.registryPath);
		writeFileSync(m.registryPath, good);
		expect(one((await doctor(m, atlas)).report, "registry").status).toBe("ok");
	});

	it("data/stores: a newer runtime store fails, a damaged activity log warns, a credential others can read warns", async () => {
		const { m, atlas } = await registered();
		for (const args of [["issue", "claim", "ATL-42", "--actor", "agent-1"], ["activity"]]) {
			expect((await m.run(args, atlas)).code).toBe(0);
		}
		const runtime = join(m.data, "runtime.sqlite");
		const version = (set?: number): number => {
			const db = new DatabaseSync(runtime);
			try {
				if (set !== undefined) db.exec(`PRAGMA user_version = ${set}`);
				return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
			} finally {
				db.close();
			}
		};
		const was = version();
		version(was + 50);
		const newer = one((await doctor(m, atlas)).report, "stores");
		expect(newer).toMatchObject({ status: "fail", code: "doctor.store" });
		expect(newer.details).toMatchObject({ file: runtime, problem: "newer" });
		version(was);
		expect(one((await doctor(m, atlas)).report, "stores").status).toBe("ok");

		const activity = join(m.data, "activity.sqlite");
		const log = readFileSync(activity);
		writeFileSync(
			activity,
			"not a database, but long enough to have a header of a hundred bytes ".repeat(3),
		);
		const damaged = one((await doctor(m, atlas)).report, "stores");
		expect(damaged).toMatchObject({ status: "warn", code: "doctor.store" });
		expect(damaged.details).toMatchObject({ file: activity, problem: "damaged" });
		writeFileSync(activity, log);

		const holders = join(m.data, "holders");
		chmodSync(holders, 0o755);
		restore.push(() => chmodSync(holders, 0o700));
		const open = one((await doctor(m, atlas)).report, "stores");
		expect(open).toMatchObject({
			status: "warn",
			code: "doctor.store",
			fix: `chmod 700 ${holders}`,
		});
		chmodSync(holders, 0o700);
		expect(one((await doctor(m, atlas)).report, "stores").status).toBe("ok");
	});

	it("service/service: a killed service's files warn, and `shipfr service stop` clears them", async () => {
		const { m, atlas } = await registered();
		const service = await startService(m);
		process.kill(service.pid, "SIGKILL");
		while (alive(service.pid)) await new Promise((resolve) => setImmediate(resolve));
		const stale = one((await doctor(m, atlas)).report, "service");
		expect(stale).toMatchObject({
			status: "warn",
			code: "service.unavailable",
			fix: "Run `shipfr service stop` to remove them, then `shipfr open` to start it again.",
		});
		expect(shipfr(["service", "stop"], atlas, m).code).toBe(0);
		expect(one((await doctor(m, atlas)).report, "service")).toMatchObject({
			status: "ok",
			details: { running: false },
		});
	});

	it("project/state: a project whose folder went fails, its other checks skipped; relocating fixes it", async () => {
		const { m, atlas } = await registered();
		const moved = join(m.home, "dev", "atlas-moved");
		cpSync(atlas, moved, { recursive: true });
		rmSync(atlas, { recursive: true });
		const { report } = await doctor(m, m.home);
		expect(one(report, "state")).toMatchObject({
			status: "fail",
			code: "registry.project_missing",
		});
		expect(one(report, "state").fix).toContain("shipfr project relocate");
		for (const name of [
			"format",
			"git",
			"copies",
			"checkouts",
			"journal",
			"bindings",
			"reviews",
			"fork",
			"documents",
		] as const) {
			expect(one(report, name)).toMatchObject({
				status: "skipped",
				details: { reason: "missing" },
			});
		}
		expect((await m.run(["project", "relocate"], moved)).code).toBe(0);
		expect(one((await doctor(m, moved)).report, "state").status).toBe("ok");
	});

	it("project/state: a record folder that can't be listed fails with chmod; the report still comes", async () => {
		const { m, atlas } = await registered();
		const issues = join(atlas, ".shipfr", "issues");
		chmodUntilEnd(issues, 0o000);
		const { run, report } = await doctor(m, atlas);
		expect(run.code).toBe(5);
		expect(one(report, "state")).toMatchObject({
			status: "fail",
			code: "io.failure",
			fix: `chmod u+rwx ${issues}`,
			details: { unreadable: [".shipfr/issues"] },
		});
		chmodSync(issues, 0o755);
		expect(one((await doctor(m, atlas)).report, "state").status).toBe("ok");
	});

	it("project/git: without git on PATH, a project on a branch fails with project.git_unavailable", async () => {
		const { m, atlas } = await registered();
		git(m, atlas, "init", "-q", "-b", "main");
		git(m, atlas, "add", "-A");
		git(m, atlas, "commit", "-q", "-m", "atlas");
		expect((await m.run(["issue", "edit", "ATL-42", "--priority", "high"], atlas)).code).toBe(0);
		const run = await m.runWith({ PATH: binFolder(m) }, ["doctor", "--json"], atlas);
		const envelope = JSON.parse(run.stdout) as Envelope<HealthReport>;
		const report = envelope.ok
			? envelope.data
			: (envelope.error.details as { report: HealthReport }).report;
		expect(one(report, "git")).toMatchObject({ status: "fail", code: "project.git_unavailable" });
		expect(one((await doctor(m, atlas)).report, "git").status).toBe("ok");
	});

	it("project/format: an upgrade that applies warns with the dry run; applying it is ok", async () => {
		const { m, atlas } = await registered();
		const run = await m.runUpgrading(["doctor", "--json"], atlas);
		const envelope = JSON.parse(run.stdout) as Envelope<HealthReport>;
		const report = envelope.ok
			? envelope.data
			: (envelope.error.details as { report: HealthReport }).report;
		expect(one(report, "format")).toMatchObject({
			status: "warn",
			code: "schema.upgrade_available",
			fix: "shipfr project upgrade --dry-run --project ATL",
		});
		const plan = JSON.parse(
			(await m.runUpgrading(["project", "upgrade", "--dry-run", "--json"], atlas)).stdout,
		) as { data: { plan_revision: string } };
		const applied = await m.runUpgrading(
			["project", "upgrade", "--apply", "--plan-revision", plan.data.plan_revision],
			atlas,
		);
		expect(applied.code, applied.stdout + applied.stderr).toBe(0);
		const after = JSON.parse(
			(await m.runUpgrading(["doctor", "--json"], atlas)).stdout,
		) as Envelope<HealthReport>;
		const fixed = after.ok ? after.data : (after.error.details as { report: HealthReport }).report;
		expect(one(fixed, "format").status).toBe("ok");
	});

	it("project/git: a checkout on another branch fails with the switch command; switching back is ok", async () => {
		const { m, atlas } = await registered();
		git(m, atlas, "init", "-q", "-b", "main");
		git(m, atlas, "add", "-A");
		git(m, atlas, "commit", "-q", "-m", "atlas");
		// The first write records main as the home branch (ADR 0008).
		expect((await m.run(["issue", "edit", "ATL-42", "--priority", "high"], atlas)).code).toBe(0);
		git(m, atlas, "switch", "-q", "-c", "feature");
		const paused = one((await doctor(m, atlas)).report, "git");
		expect(paused).toMatchObject({
			status: "fail",
			code: "project.branch_switched",
			fix: `git -C ${atlas} switch main`,
		});
		git(m, atlas, "switch", "-q", "main");
		expect(one((await doctor(m, atlas)).report, "git").status).toBe("ok");
	});

	it("project/copies: a copy in the home warns with attach or fork, run in the copy", async () => {
		const { m, atlas } = await registered();
		const copy = join(m.home, "ShipFR", "atlas-copy");
		mkdirSync(join(m.home, "ShipFR"));
		cpSync(atlas, copy, { recursive: true });
		const found = one((await doctor(m, atlas)).report, "copies");
		expect(found).toMatchObject({
			status: "warn",
			code: "project.copy_found",
			details: { copies: [copy] },
		});
		expect(found.fix).toContain("shipfr project add --attach");
		expect(found.fix).toContain("shipfr project add --fork");
		expect((await m.run(["project", "add", "--attach"], copy)).code).toBe(0);
		const attached = (await doctor(m, atlas)).report;
		expect(one(attached, "copies").status).toBe("ok");
		expect(one(attached, "checkouts")).toMatchObject({ status: "ok", details: { checkouts: 1 } });
	});

	it("project/checkouts: an attached checkout gone warns with detach; detaching it is ok", async () => {
		const { m, atlas } = await registered();
		const copy = join(m.home, "copy", "atlas");
		mkdirSync(join(m.home, "copy"));
		cpSync(atlas, copy, { recursive: true });
		expect((await m.run(["project", "add", "--attach"], copy)).code).toBe(0);
		rmSync(copy, { recursive: true });
		expect(one((await doctor(m, atlas)).report, "checkouts")).toMatchObject({
			status: "warn",
			code: "doctor.checkout_gone",
			fix: `shipfr project detach ${copy}`,
			details: { gone: [copy] },
		});
		expect((await m.run(["project", "detach", copy], atlas)).code).toBe(0);
		expect(one((await doctor(m, atlas)).report, "checkouts")).toMatchObject({
			status: "ok",
			details: { checkouts: 0 },
		});
	});

	it("project/fork: a record the original made after the fork warns; removing it from the fork is ok", async () => {
		const { m, atlas } = await registered();
		const fork = join(m.home, "copy", "atlas");
		mkdirSync(join(m.home, "copy"));
		cpSync(atlas, fork, { recursive: true });
		expect((await m.run(["project", "add", "--fork"], fork)).code).toBe(0);
		expect(one((await doctor(m, fork)).report, "fork").status).toBe("ok");
		// The original makes an issue after the fork (the fixed clock is earlier than the real one), and a copy brings it.
		const issues = join(atlas, ".shipfr", "issues");
		const before = new Set(readdirSync(issues));
		expect((await m.runNow(["issue", "create", "--title", "After the fork"], atlas)).code).toBe(0);
		const name = readdirSync(issues).find((file) => !before.has(file)) as string;
		cpSync(join(issues, name), join(fork, ".shipfr", "issues", name));
		const after = one((await doctor(m, fork)).report, "fork");
		expect(after).toMatchObject({
			status: "warn",
			code: "doctor.fork_after",
			fix: "This came from the original after the fork; remove it or recreate it in the fork.",
			details: { file: `.shipfr/issues/${name}` },
		});
		expect(one((await doctor(m, atlas)).report, "fork").status).toBe("ok");
		rmSync(join(fork, ".shipfr", "issues", name));
		expect(one((await doctor(m, fork)).report, "fork").status).toBe("ok");
	});

	it("project/reviews: a fork's review verified only by a restored key warns; approving again is ok", async () => {
		const { m: a, atlas } = await registered();
		const plan = ["issue", "note", "ATL-42", "--section", "plan", "--set", "--body-file", "-"];
		const read = await revisionIn(a, "issue", "ATL-42", atlas);
		const noted = await a.run(
			[...plan, "--expected-revision", read],
			atlas,
			undefined,
			"1. Send a code.\n",
		);
		expect(noted.code, noted.stdout + noted.stderr).toBe(0);
		const approved = await inTerminal(a, ["issue", "approve", "ATL-42"], atlas, "yes\n");
		expect(approved.code, approved.stdout + approved.stderr).toBe(0);
		const backup = JSON.parse((await a.run(["backup", "create", "--json"], atlas)).stdout) as {
			data: { path: string };
		};

		// On another machine the backup is restored, its key trusted for the approval, and the project forked.
		const b = machine();
		const restored = join(b.home, "restored");
		const answer = await inTerminal(
			b,
			["backup", "restore", backup.data.path, "--into", restored],
			b.home,
			"yes\n",
		);
		expect(answer.code, answer.stdout + answer.stderr).toBe(0);
		expect(one((await doctor(b, restored)).report, "reviews").status).toBe("ok");
		const fork = join(b.home, "copy", "atlas");
		mkdirSync(join(b.home, "copy"));
		cpSync(restored, fork, { recursive: true });
		expect((await b.run(["project", "add", "--fork"], fork)).code).toBe(0);
		expect(one((await doctor(b, fork)).report, "reviews")).toMatchObject({
			status: "warn",
			code: "doctor.fork_reviews",
			details: { reviews: [".shipfr/reviews/ATL-42-r1.md"] },
		});
		expect((await inTerminal(b, ["issue", "approve", "ATL-42"], fork, "yes\n")).code).toBe(0);
		expect(one((await doctor(b, fork)).report, "reviews").status).toBe("ok");

		// AC-2 with a sealed review to check: a looser review.key keeps its mode, and no byte changes.
		chmodUntilEnd(join(b.data, "review.key"), 0o644);
		const before = [snapshot(b.data), modes(b.data), snapshot(fork), modes(fork)];
		expect(one((await doctor(b, fork)).report, "reviews").status).toBe("ok");
		expect([snapshot(b.data), modes(b.data), snapshot(fork), modes(fork)]).toStrictEqual(before);
	});

	it("project/journal: a write killed after its journal entry warns; the next write settles it", async () => {
		const { m, atlas } = await registered();
		expect((await m.run(["issue", "edit", "ATL-42", "--priority", "low"], atlas)).code).toBe(0);
		await crashAt(m, atlas, "journaled", ["issue", "edit", "ATL-42", "--priority", "high"]);
		// The killed process left the store's write-ahead log: doctor reads it without touching it.
		expect(existsSync(join(m.data, "runtime.sqlite-wal"))).toBe(true);
		const data = snapshot(m.data);
		const project = snapshot(atlas);
		const found = one((await doctor(m, atlas)).report, "journal");
		expect(snapshot(m.data)).toStrictEqual(data);
		expect(snapshot(atlas)).toStrictEqual(project);
		expect(found).toMatchObject({
			status: "warn",
			code: "conflict.write_interrupted",
			details: { writes: 1, files: ["ATL-42-add-email-sign-in.md"] },
		});
		expect(found.fix).toContain("Run any write in ATL");
		expect((await m.run(["issue", "edit", "ATL-42", "--priority", "high"], atlas)).code).toBe(0);
		expect(one((await doctor(m, atlas)).report, "journal").status).toBe("ok");
	});

	it.each(["journaled", "renamed"])(
		"project/journal: a fork killed at %s names the folder and project add; running it settles it",
		async (step) => {
			const { m, atlas } = await registered();
			const copy = join(m.home, "copy", "atlas");
			mkdirSync(join(m.home, "copy"));
			cpSync(atlas, copy, { recursive: true });
			await crashAt(m, copy, step, ["project", "add", "--fork", "--json"]);
			const found = one((await doctor(m, atlas)).report, "journal");
			expect(found).toMatchObject({
				status: "warn",
				code: "conflict.write_interrupted",
				details: { forks: [copy], writes: 0 },
			});
			expect(found.fix).toContain("shipfr project add");
			// Before the descriptor, the folder is still a copy and is asked again; after it, it registers.
			const added = await m.run(["project", "add", "--json"], copy);
			expect(added.code, added.stdout).toBe(step === "journaled" ? 4 : 0);
			expect(one((await doctor(m, atlas)).report, "journal").status).toBe("ok");
		},
	);

	it("project/bindings: a bound repository gone from this machine warns with unbind --local", async () => {
		const m = machine();
		const atlas = join(m.home, "ShipFR", "atlas");
		cpSync(fileURLToPath(new URL("./fixtures/atlas", import.meta.url)), atlas, { recursive: true });
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const code = m.folder("dev/code");
		writeFileSync(join(code, "README.md"), "# Code\n");
		git(m, code, "init", "-q", "-b", "main");
		git(m, code, "remote", "add", "origin", "git@github.com:example/code.git");
		git(m, code, "add", "-A");
		git(m, code, "commit", "-q", "-m", "code");
		expect(shipfr(["project", "bind", "--project", "ATL"], code, m).code).toBe(0);
		rmSync(code, { recursive: true });
		const stale = one((await doctor(m, atlas)).report, "bindings");
		expect(stale).toMatchObject({
			status: "warn",
			code: "project.binding_stale",
			fix: "shipfr project unbind --local code --project ATL",
		});
		expect(
			(await m.run(["project", "unbind", "--local", "code", "--project", "ATL"], atlas)).code,
		).toBe(0);
		expect(one((await doctor(m, atlas)).report, "bindings").status).toBe("ok");
	});

	it("one check that can't read is skipped with its reason, never the whole report", async () => {
		const m = machine();
		const atlas = join(m.home, "ShipFR", "atlas");
		cpSync(fileURLToPath(new URL("./fixtures/atlas", import.meta.url)), atlas, { recursive: true });
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const code = m.folder("dev/code");
		writeFileSync(join(code, "README.md"), "# Code\n");
		git(m, code, "init", "-q", "-b", "main");
		git(m, code, "remote", "add", "origin", "git@github.com:example/code.git");
		git(m, code, "add", "-A");
		git(m, code, "commit", "-q", "-m", "code");
		expect(shipfr(["project", "bind", "--project", "ATL"], code, m).code).toBe(0);
		// The bound folder's parent can't be searched: resolving the binding throws.
		chmodUntilEnd(join(m.home, "dev"), 0o000);
		const { run, report } = await doctor(m, atlas);
		expect([0, 5], run.stdout).toContain(run.code);
		const bindings = one(report, "bindings");
		expect(bindings).toMatchObject({ status: "skipped", code: null, fix: null });
		expect(typeof bindings.details.reason).toBe("string");
		expect(one(report, "journal").status).toBe("ok");
		expect(one(report, "index").status).not.toBe("skipped");
		chmodSync(join(m.home, "dev"), 0o755);
		expect(one((await doctor(m, atlas)).report, "bindings").status).toBe("ok");
	});

	it("links/documents: a broken link warns with doc links --problems; writing the document fixes it", async () => {
		const { m, atlas } = await registered();
		mkdirSync(join(atlas, "docs"));
		writeFileSync(
			join(atlas, "docs", "index.md"),
			"# Docs\n\nRead [the spec](spec.md) and [[guide]].\n",
		);
		writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n");
		expect((await m.run(["doc", "mount", "docs"], atlas)).code).toBe(0);
		const broken = one((await doctor(m, atlas)).report, "documents");
		expect(broken).toMatchObject({
			group: "links",
			status: "warn",
			code: "link.document_unresolved",
			fix: "shipfr doc links --problems --project ATL",
			details: { unresolved: 1, ambiguous: 0 },
		});
		writeFileSync(join(atlas, "docs", "spec.md"), "# Spec\n");
		expect(one((await doctor(m, atlas)).report, "documents").status).toBe("ok");
	});

	it("links/records: with --links, a related issue that is gone warns with the file and key", async () => {
		const { m, atlas } = await registered();
		expect((await m.run(["issue", "relate", "ATL-42", "ATL-41"], atlas)).code).toBe(0);
		const blocker = join(atlas, ".shipfr", "issues", "ATL-41-plan-the-trip-page.md");
		const kept = readFileSync(blocker);
		rmSync(blocker);
		expect(named((await doctor(m, atlas)).report, "records")).toEqual([]);
		const found = named((await doctor(m, atlas, ["--links"])).report, "records");
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({
			status: "warn",
			code: "doctor.link_unresolved",
			details: { from: ".shipfr/issues/ATL-42-add-email-sign-in.md", key: "related" },
		});
		writeFileSync(blocker, kept);
		expect(one((await doctor(m, atlas, ["--links"])).report, "records").status).toBe("ok");
	});

	it("links/documents: a link two documents answer warns as ambiguous", async () => {
		const { m, atlas } = await registered();
		mkdirSync(join(atlas, "docs", "a"), { recursive: true });
		mkdirSync(join(atlas, "docs", "b"));
		writeFileSync(join(atlas, "docs", "index.md"), "# Docs\n\nRead [[guide]].\n");
		writeFileSync(join(atlas, "docs", "a", "guide.md"), "# Guide A\n");
		writeFileSync(join(atlas, "docs", "b", "guide.md"), "# Guide B\n");
		expect((await m.run(["doc", "mount", "docs"], atlas)).code).toBe(0);
		expect(one((await doctor(m, atlas)).report, "documents")).toMatchObject({
			status: "warn",
			code: "link.document_ambiguous",
			details: { unresolved: 0, ambiguous: 1 },
		});
		rmSync(join(atlas, "docs", "b"), { recursive: true });
		expect(one((await doctor(m, atlas)).report, "documents").status).toBe("ok");
	});

	it("index/index: no index for a registered project warns with index rebuild; rebuilding is ok", async () => {
		const { m, atlas } = await registered();
		rmSync(join(m.data, "index.sqlite"), { force: true });
		expect(one((await doctor(m, atlas)).report, "index")).toMatchObject({
			status: "warn",
			code: "index.bypassed",
			fix: "shipfr index rebuild",
			details: { state: "missing" },
		});
		expect((await m.run(["index", "rebuild"], atlas)).code).toBe(0);
		expect(one((await doctor(m, atlas)).report, "index").status).toBe("ok");
	});

	it("index/index: a damaged index fails with index rebuild; rebuilding is ok", async () => {
		const { m, atlas } = await registered();
		writeFileSync(join(m.data, "index.sqlite"), "x".repeat(4096));
		const damaged = one((await doctor(m, atlas)).report, "index");
		expect(damaged).toMatchObject({
			status: "fail",
			code: "store.index_unavailable",
			fix: "shipfr index rebuild",
			details: { state: "damaged" },
		});
		expect((await m.run(["index", "rebuild"], atlas)).code).toBe(0);
		expect(one((await doctor(m, atlas)).report, "index")).toMatchObject({ status: "ok" });
	});
});

describe("shipfr doctor", () => {
	it("AC-2: changes no byte in the data folder or the project, and starts no service", async () => {
		const { m, atlas } = await registered();
		for (const args of [
			["issue", "claim", "ATL-42", "--actor", "agent-1"],
			["search", "sign-in"],
			["activity"],
		]) {
			expect((await m.run(args, atlas)).code).toBe(0);
		}
		const data = snapshot(m.data);
		const project = snapshot(atlas);
		expect(Object.keys(data)).toEqual(
			expect.arrayContaining(["./runtime.sqlite", "./index.sqlite", "./activity.sqlite"]),
		);
		const dataModes = modes(m.data);
		const projectModes = modes(atlas);
		for (const args of [[], ["--links"], ["--all"]]) await doctor(m, atlas, args);
		const human = await m.runWith({ PATH: binFolder(m) }, ["doctor"], atlas);
		expect(human.stdout).toContain("nothing was changed.");
		expect(snapshot(m.data)).toStrictEqual(data);
		expect(snapshot(atlas)).toStrictEqual(project);
		expect(modes(m.data)).toStrictEqual(dataModes);
		expect(modes(atlas)).toStrictEqual(projectModes);
		expect(existsSync(join(m.data, "service", "service.json"))).toBe(false);
	});

	it("AC-3: a fail exits 5 with doctor.problems_found and every check in details; all ok or warn exits 0", async () => {
		const { m, atlas } = await registered();
		const good = await doctor(m, atlas);
		expect(good.run.code, good.run.stdout).toBe(0);
		expect(good.report.summary.fail).toBe(0);
		expect(good.report.ran_in).toBe("cli");
		expect(good.report.projects).toEqual([
			{ uid: "019b3fa1-2ce8-7000-8000-000000000001", key: "ATL", path: atlas },
		]);
		const open = await letOthersRead(m.data, 0o750);
		const bad = await doctor(m, atlas);
		expect(bad.run.code).toBe(5);
		const envelope = JSON.parse(bad.run.stdout) as Envelope<never>;
		if (envelope.ok) throw new Error("expected a failure");
		expect(envelope.error).toMatchObject({
			code: "doctor.problems_found",
			category: "validation_failed",
			message: "1 problem found; nothing was changed.",
			hint: "Run each fix above, then `shipfr doctor` again.",
		});
		expect(bad.report.checks.map((c) => `${c.group}/${c.name}`)).toEqual(
			good.report.checks.map((c) => `${c.group}/${c.name}`),
		);
		// The human table: every check, each fail with its fix, then the summary and the error.
		const human = await m.runWith({ PATH: binFolder(m) }, ["doctor"], atlas);
		expect(human.code).toBe(5);
		expect(human.stdout).toMatch(/^fail +data\/folder +The data folder/m);
		expect(human.stdout).toContain(`fix: ${open.fix}`);
		expect(human.stdout).toContain("1 problem found");
		expect(human.stderr).toContain(
			"error: 1 problem found; nothing was changed. (doctor.problems_found)",
		);
		open.close();
	});

	it("AC-3: the same checks come through the CLI, checkHealth over HTTP and MCP's health_check", async () => {
		const { m, atlas } = await registered();
		const cli = (await doctor(m, atlas)).report;
		const service = await startService(m);
		const { token } = JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as {
			token: string;
		};
		const response = await fetch(`${service.address}/v1/checkHealth`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ scope: { cwd: atlas } }),
		});
		const http = (await response.json()) as Outcome<HealthReport>;
		if (!http.ok) throw new Error(JSON.stringify(http));
		const viaMcp = (await mcpCall(m, atlas, "health_check", {})) as {
			structuredContent: { ok: boolean; data: HealthReport };
		};
		const mcp = viaMcp.structuredContent.data;
		const names = (report: HealthReport): string[] =>
			report.checks.map((c) => `${c.group}/${c.name}`);
		expect(names(http.value)).toEqual(names(cli));
		expect(names(mcp)).toEqual(names(cli));
		// The service judges no install: its environment isn't the caller's.
		for (const report of [http.value, mcp]) {
			expect(report.ran_in).toBe("service");
			for (const name of ["node", "path", "mcp"] as const) {
				expect(one(report, name)).toMatchObject({
					status: "skipped",
					details: { reason: "in_service" },
					fix: "Run `shipfr doctor` in a terminal.",
				});
			}
			expect(one(report, "service")).toMatchObject({ status: "ok", details: { running: true } });
		}
		// The rest agree, the service's own check apart (the CLI ran before it started).
		const rest = (report: HealthReport) =>
			report.checks
				.filter((c) => c.group !== "install" && c.group !== "service")
				.map(({ group, name, status, code }) => ({ group, name, status, code }));
		expect(rest(http.value)).toEqual(rest(cli));
		expect(rest(mcp)).toEqual(rest(cli));
		// From the service's own page on loopback it is a browser route; a page elsewhere is refused (local_only).
		const page = await fetch(`${service.address}/v1/checkHealth`, {
			method: "POST",
			headers: { origin: service.address, "content-type": "application/json" },
			body: JSON.stringify({ scope: { cwd: atlas } }),
		});
		expect(page.status).toBe(200);
		expect(shipfr(["service", "stop"], atlas, m).code).toBe(0);
	});

	it("checks every project outside a project's folder, and one with --project", async () => {
		const { m, atlas } = await registered();
		const other = m.project("atlas", "bags");
		const descriptor = join(other, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8")
				.replace("000000000001", "0000000000b1")
				.replace('key: "ATL"', 'key: "BAG"'),
		);
		expect((await m.run(["project", "add"], other)).code).toBe(0);
		const everywhere = (await doctor(m, m.home)).report;
		expect(everywhere.projects.map((p) => p.key)).toEqual(["ATL", "BAG"]);
		expect(named(everywhere, "state")).toHaveLength(2);
		const here = (await doctor(m, atlas)).report;
		expect(here.projects.map((p) => p.key)).toEqual(["ATL"]);
		expect((await doctor(m, atlas, ["--all"])).report.projects).toHaveLength(2);
		expect(
			(await doctor(m, m.home, ["--project", "BAG"])).report.projects.map((p) => p.key),
		).toEqual(["BAG"]);
		const refused = await m.runWith(
			{ PATH: binFolder(m) },
			["doctor", "--all", "--project", "ATL"],
			atlas,
		);
		expect(refused.code).toBe(2);
	});

	it("is the one doctor of the PATH check: mcp doctor's shipfr check judges the same", async () => {
		const { m, atlas } = await registered();
		const run = shipfr(["mcp", "doctor", "--json"], atlas, m, { PATH: m.folder("nothing") });
		const envelope = JSON.parse(run.stdout) as Envelope<never>;
		if (envelope.ok) throw new Error("expected a failure");
		expect(envelope.error.code).toBe("mcp.not_on_path");
		const doctorPath = one(
			(await doctor(m, atlas, [], { PATH: m.folder("nothing") })).report,
			"path",
		);
		expect(doctorPath.code).toBe("mcp.not_on_path");
	});
});
