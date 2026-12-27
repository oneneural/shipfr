import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	McpCheck,
	McpDoctor,
	McpEntry,
	Outcome,
	ProjectDetail,
	ServiceControl,
	ShipfrApi,
	ShipfrError,
} from "@shipfr/contracts";
import { AGENT_NAME } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { shipfrShim } from "../../../test/shipfr-shim.ts";
import { type McpDoctorDeps, mcpDoctor } from "../src/mcp-doctor.ts";
import { machine, snapshot } from "./harness.ts";
import { CLAUDE_LOCAL, throughCmd } from "./windows-entry.ts";

// `mcp doctor`'s checks (ADR 0015), each failure on its own, with `shipfr` on a temporary PATH: a shim that runs a
// scripted MCP server (`fake-mcp-entry.ts`), or one that exits or hangs. The real binary's run is in mcp-setup.test.
// On Windows the shim is npm's `shipfr.cmd`, and a client's entry starts it through `cmd /c` (ADR 0036, call 11).

const WINDOWS = process.platform === "win32";
const fake = fileURLToPath(new URL("./fake-mcp-entry.ts", import.meta.url));
const UID = "019b3fa1-2ce8-7000-8000-000000000001";

const project: ProjectDetail = {
	uid: UID,
	key: "ATL",
	name: "Atlas",
	path: "/home/dana/dev/atlas",
	added_at: "2026-12-01T00:00:00.000Z",
	state: "ok",
	diagnostics: [],
	issue_count: 0,
	git: null,
	archived_at: null,
	description: null,
	created_at: null,
	overview: null,
	documentation: [],
	descriptor: { file: ".shipfr/project.md", revision: null },
};

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

function api(shown: Outcome<ProjectDetail> = ok(project)): ShipfrApi {
	return {
		showProject: async () => shown,
		showWorkflow: async () => ok({ workflow: "software" }),
		showAgent: async ({ name }: { name: string }) =>
			!AGENT_NAME.test(name)
				? { ok: false, error: { code: "invalid_input", message: `${name} is no profile name.` } }
				: ["ship-cl", "ship-cx"].includes(name)
					? ok({ name })
					: {
							ok: false,
							error: {
								code: "not_found.agent",
								message: `No agent profile is named ${name}.`,
								details: { agents: ["ship-cl", "ship-cx"] },
							},
						},
	} as unknown as ShipfrApi;
}

const running: ServiceControl = {
	start: async () =>
		ok({
			outcome: "already_running",
			status: {
				running: true,
				stale: false,
				data_folder: "/d",
				pid: 1,
				address: "http://127.0.0.1:5600",
				version: "1.0.0",
				started_at: null,
				uptime_seconds: null,
				requests: null,
			},
		}),
} as unknown as ServiceControl;

/**
 * A PATH that can't hold any other `shipfr`: `bin`, a folder with only a link to this `node`, and the system's own
 * folders. Never node's folder itself, where a global install puts `shipfr` too (SHIP-285). On Windows no link: the
 * shims name this node by its path, and the system's folder holds cmd.
 */
function pathWith(m: ReturnType<typeof machine>, bin: string): string {
	if (WINDOWS) {
		return [bin, join(process.env.SystemRoot ?? "C:\\Windows", "System32")].join(delimiter);
	}
	const node = m.folder("node-bin");
	symlinkSync(process.execPath, join(node, "node"));
	return [bin, node, "/usr/bin", "/bin"].join(delimiter);
}

/**
 * A machine whose PATH folder holds `shipfr`: the scripted server in this mode, which keeps its arguments in the file
 * `args`, outside HOME. Null: no `shipfr`.
 */
function withShim(mode: string | null) {
	const m = machine();
	const bin = m.folder("bin");
	const args = join(m.root, "args");
	if (mode !== null) shipfrShim(bin, fake, { ...scripted(mode), FAKE_MCP_ARGS: args });
	const PATH = pathWith(m, bin);
	const deps = (extra: Partial<McpDoctorDeps> = {}): McpDoctorDeps => ({
		cwd: m.home,
		env: childEnv({ PATH, HOME: m.home }),
		home: m.home,
		version: "1.0.0",
		api: api(),
		service: running,
		...extra,
	});
	return { m, bin, args, deps };
}

/** The scripted server's environment: its mode, and the project it answers for. */
const scripted = (mode: string) => ({ FAKE_MCP: mode, FAKE_MCP_UID: UID });

/** The entry that starts ShipFR's server on this system: through `cmd /c` on Windows (ADR 0036, call 11). */
function starts(command: string, ...flags: string[]): McpEntry {
	const args = ["mcp", "start", ...flags];
	return WINDOWS ? throughCmd(command, ...flags) : { command, args };
}

/** Codex's `config.toml` with this one entry. */
const codexToml = (name: string, { command, args, env = {} }: McpEntry): string =>
	`[mcp_servers.${name}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n\n[mcp_servers.${name}.env]\n${Object.entries(
		env,
	)
		.map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`)
		.join("")}`;

/** The fix when Claude Code has no entry: setup, or on Windows its own command for a local entry through cmd. */
const CLAUDE_SETUP = WINDOWS
	? `Run \`${CLAUDE_LOCAL.join(" ")}\` here to add your own entry; \`shipfr mcp setup claude-code\` prints it.`
	: "Run `shipfr mcp setup claude-code --write`.";

function failed(
	outcome: Outcome<McpDoctor>,
): ShipfrError & { details: { checks: { name: string; status: string }[] } } {
	if (outcome.ok) throw new Error("the doctor passed");
	return outcome.error as ShipfrError & { details: { checks: { name: string; status: string }[] } };
}

describe("mcp doctor", () => {
	it("passes when mcp start from PATH answers with tools and server_info names the project", async () => {
		const { bin, deps } = withShim("ok");
		// The entry this doctor runs from is the one on PATH: no mismatch.
		const outcome = await mcpDoctor(
			deps({ entry: join(bin, WINDOWS ? "shipfr.cmd" : "shipfr") }),
			{},
		);
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		expect(outcome.value.checks.map((c) => [c.name, c.status])).toStrictEqual([
			["shipfr", "ok"],
			["project", "ok"],
			["service", "ok"],
			["mcp", "ok"],
		]);
		expect(outcome.value.project).toMatchObject({
			uid: UID,
			key: "ATL",
			workflow: "software",
			worktree: null,
		});
		expect(outcome.value.tools).toStrictEqual({ count: 2, names: ["project_show", "server_info"] });
		expect(outcome.value.protocol_version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(outcome.warnings).toStrictEqual([]);
	});

	it("warns when the shipfr on PATH isn't the one running the doctor", async () => {
		const { m, deps } = withShim("ok");
		// Another install's script: the shim on PATH never names it.
		const other = join(m.folder("other"), "bin.js");
		writeFileSync(other, "");
		const outcome = await mcpDoctor(deps({ entry: other }), {});
		expect(outcome).toMatchObject({ ok: true, warnings: [{ code: "mcp.path_mismatch" }] });
		expect(outcome.ok && outcome.value.checks[0]).toMatchObject({ name: "shipfr", status: "warn" });
	});

	it("gives no mismatch for a wrapper script that runs the doctor's own entry, as pnpm's shims do", async () => {
		const m = machine();
		const bin = m.folder("bin");
		// pnpm's global shim: the entry named relative to the shim's folder, symlinked like a package store.
		const store = m.folder("store/shipfr/dist");
		writeFileSync(join(store, "bin.ts"), readFileSync(fake));
		mkdirSync(join(m.home, "pkgs"), { recursive: true });
		// A junction on Windows, as pnpm makes there; elsewhere the type means nothing.
		symlinkSync(join(m.home, "store", "shipfr"), join(m.home, "pkgs", "shipfr"), "junction");
		const shim = join(bin, WINDOWS ? "shipfr.cmd" : "shipfr");
		writeFileSync(
			shim,
			WINDOWS
				? [
						"@SETLOCAL",
						`@SET FAKE_MCP=ok&@SET FAKE_MCP_UID=${UID}`,
						'@IF EXIST "%~dp0\\node.exe" (',
						'  "%~dp0\\node.exe"  "%~dp0\\..\\pkgs\\shipfr\\dist\\bin.ts" %*',
						") ELSE (",
						"  @SET PATHEXT=%PATHEXT:;.JS;=;%",
						`  "${process.execPath}"  "%~dp0\\..\\pkgs\\shipfr\\dist\\bin.ts" %*`,
						")",
						"",
					].join("\r\n")
				: [
						"#!/bin/sh",
						`basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")`,
						`export FAKE_MCP=ok FAKE_MCP_UID=${UID}`,
						'if [ -x "$basedir/node" ]; then',
						'  exec "$basedir/node"  "$basedir/../pkgs/shipfr/dist/bin.ts" "$@"',
						"else",
						`  exec "${process.execPath}"  "$basedir/../pkgs/shipfr/dist/bin.ts" "$@"`,
						"fi",
						"",
					].join("\n"),
		);
		chmodSync(shim, 0o755);
		const deps: McpDoctorDeps = {
			cwd: m.home,
			env: childEnv({ PATH: pathWith(m, bin), HOME: m.home }),
			home: m.home,
			version: "1.0.0",
			entry: join(store, "bin.ts"),
			api: api(),
			service: running,
		};
		const outcome = await mcpDoctor(deps, {});
		expect(outcome).toMatchObject({ ok: true, warnings: [] });
		expect(outcome.ok && outcome.value.checks[0]).toMatchObject({ name: "shipfr", status: "ok" });
	});

	it("fails with mcp.not_on_path when no shipfr is on PATH, and skips the server", async () => {
		const { deps } = withShim(null);
		const error = failed(await mcpDoctor(deps(), {}));
		expect(error).toMatchObject({ code: "mcp.not_on_path", details: { on_path: null } });
		expect(error.details.checks.map((c) => [c.name, c.status])).toStrictEqual([
			["shipfr", "fail"],
			["project", "ok"],
			["service", "ok"],
			["mcp", "skipped"],
		]);
	});

	it.each([
		["scope.no_project", "Run the doctor in the folder your client starts the server in"],
		["scope.ambiguous", "Pass --project"],
	] as const)("fails with %s, with a fix, and skips the server", async (code, hint) => {
		const { deps } = withShim("ok");
		const shown: Outcome<ProjectDetail> = {
			ok: false,
			error: { code, message: "No single project here.", hint: "Pass --project." },
		};
		const error = failed(await mcpDoctor(deps({ api: api(shown) }), {}));
		expect(error.code).toBe(code);
		expect(error.hint).toContain(hint);
		expect(error.details.checks.find((c) => c.name === "mcp")?.status).toBe("skipped");
	});

	it("fails with validation.failed for an invalid descriptor", async () => {
		const { deps } = withShim("ok");
		const outcome = await mcpDoctor(deps({ api: api(ok({ ...project, state: "invalid" })) }), {});
		expect(failed(outcome).code).toBe("validation.failed");
	});

	it("fails with mcp.no_tools when the server lists none", async () => {
		const { deps } = withShim("none");
		const error = failed(await mcpDoctor(deps(), {}));
		expect(error.code).toBe("mcp.no_tools");
		expect(error.details.checks.at(-1)).toMatchObject({ name: "mcp", status: "fail" });
	});

	it("fails when the server resolves another project", async () => {
		const { deps } = withShim("other");
		expect(failed(await mcpDoctor(deps(), {}))).toMatchObject({
			code: "mcp.handshake_failed",
			details: { reason: "project" },
		});
	});

	it("fails with the server's stderr when it exits", async () => {
		const { deps } = withShim("exits");
		expect(failed(await mcpDoctor(deps(), {}))).toMatchObject({
			code: "mcp.handshake_failed",
			details: { reason: "exited", stderr: expect.stringContaining("something broke") },
		});
	});

	it("fails with a timeout when the server never answers, and stops it", async () => {
		const { deps } = withShim("hangs");
		const started = Date.now();
		const error = failed(await mcpDoctor(deps({ handshakeMs: 500, exitMs: 500 }), {}));
		expect(error).toMatchObject({ code: "mcp.handshake_failed", details: { reason: "timeout" } });
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	it("passes --agent, or SHIPFR_AGENT, to mcp start", async () => {
		const { args, deps } = withShim("ok");
		await mcpDoctor(deps(), { agent: "ship-cl" });
		expect(readFileSync(args, "utf8")).toBe("mcp start --agent ship-cl\n");
		const base = deps();
		const outcome = await mcpDoctor({ ...base, env: { ...base.env, SHIPFR_AGENT: "ship-cx" } }, {});
		expect(readFileSync(args, "utf8")).toBe("mcp start --agent ship-cx\n");
		expect(outcome.ok && outcome.value.checks.find((c) => c.name === "agent")).toMatchObject({
			status: "ok",
		});
	});

	it("fails on an agent profile that doesn't exist, naming the known ones, and starts nothing", async () => {
		const { args, deps } = withShim("ok");
		const outcome = await mcpDoctor(deps(), { agent: "ship-zz" });
		expect(failed(outcome)).toMatchObject({
			code: "invalid_input",
			details: { field: "agent", value: "ship-zz", agents: ["ship-cl", "ship-cx"] },
		});
		expect(existsSync(args)).toBe(false);
		const checks = outcome.ok ? [] : (outcome.error.details?.checks as McpCheck[]);
		expect(checks.find((c) => c.name === "mcp")).toMatchObject({ status: "skipped" });
	});
});

// SHIP-363.3, ADR 0035: with --read-only the doctor starts `mcp start --read-only` and checks that it says access read.
describe("mcp doctor --read-only", () => {
	it("starts mcp start --read-only and passes the access check when server_info says read", async () => {
		const { deps } = withShim("ok");
		const outcome = await mcpDoctor(deps(), { read_only: true });
		expect(outcome.ok && outcome.value.checks.map((c) => [c.name, c.status])).toStrictEqual([
			["shipfr", "ok"],
			["project", "ok"],
			["service", "ok"],
			["mcp", "ok"],
			["access", "ok"],
		]);
	});

	it("fails the access check when the server says write, and skips it when mcp start failed", async () => {
		const writes = withShim("writes");
		const error = failed(await mcpDoctor(writes.deps(), { read_only: true }));
		expect(error).toMatchObject({
			code: "mcp.handshake_failed",
			details: { reason: "access", access: "write" },
		});
		expect(error.details.checks.at(-1)).toMatchObject({ name: "access", status: "fail" });
		const exits = withShim("exits");
		const skipped = failed(await mcpDoctor(exits.deps(), { read_only: true }));
		expect(skipped.details.checks.slice(-2).map((c) => [c.name, c.status])).toStrictEqual([
			["mcp", "fail"],
			["access", "skipped"],
		]);
	});

	it("warns on a client entry without --read-only, with the command that replaces it", async () => {
		const { m, deps } = withShim("ok");
		const codexHome = m.folder("codex");
		const base = deps();
		const env = { ...base.env, CODEX_HOME: codexHome };
		writeFileSync(join(codexHome, "config.toml"), codexToml("sf", starts("shipfr")));
		const differs = await mcpDoctor({ ...base, env }, { client: "codex", read_only: true });
		expect(differs).toMatchObject({ ok: true, warnings: [{ code: "mcp.client_entry_differs" }] });
		expect(differs.ok && differs.value.checks.at(-1)?.hint).toBe(
			"Run `shipfr mcp setup codex --read-only --write --replace --name sf`.",
		);
		writeFileSync(join(codexHome, "config.toml"), codexToml("sf", starts("shipfr", "--read-only")));
		expect(await mcpDoctor({ ...base, env }, { client: "codex", read_only: true })).toMatchObject({
			ok: true,
			warnings: [],
		});
		// Without --read-only, the same read-only entry is fine.
		expect(await mcpDoctor({ ...base, env }, { client: "codex" })).toMatchObject({
			ok: true,
			warnings: [],
		});
	});
});

describe("mcp doctor --client", () => {
	it("warns when the client has no entry, with the setup command as the fix", async () => {
		const { deps } = withShim("ok");
		const outcome = await mcpDoctor(deps(), { client: "codex" });
		expect(outcome).toMatchObject({ ok: true, warnings: [{ code: "mcp.client_not_configured" }] });
		expect(outcome.ok && outcome.value.checks.at(-1)).toMatchObject({
			name: "client",
			status: "warn",
			hint: "Run `shipfr mcp setup codex --write`.",
		});
	});

	it("finds Codex's entry in CODEX_HOME, and one that runs another command", async () => {
		const { m, bin, deps } = withShim("ok");
		const codexHome = m.folder("codex");
		const base = deps();
		const env = { ...base.env, CODEX_HOME: codexHome };
		const installed = join(bin, WINDOWS ? "shipfr.cmd" : "shipfr");
		writeFileSync(join(codexHome, "config.toml"), codexToml("sf", starts(installed)));
		expect(await mcpDoctor({ ...base, env }, { client: "codex" })).toMatchObject({
			ok: true,
			warnings: [],
		});
		// The entry named shipfr is ShipFR's whatever it runs; another name running another command isn't (SHIP-287).
		writeFileSync(
			join(codexHome, "config.toml"),
			'[mcp_servers.shipfr]\ncommand = "npx"\nargs = ["shipfr", "mcp", "start"]\n',
		);
		const differs = await mcpDoctor({ ...base, env }, { client: "codex" });
		expect(differs).toMatchObject({ ok: true, warnings: [{ code: "mcp.client_entry_differs" }] });
		expect(differs.ok && differs.value.checks.at(-1)?.hint).toBe(
			"Don't let codex start it unless it is a ShipFR of your own, such as a checkout's build. Run `shipfr mcp setup codex --write --replace --name shipfr` to point it at shipfr.",
		);
		writeFileSync(
			join(codexHome, "config.toml"),
			'[mcp_servers.sf]\ncommand = "npx"\nargs = ["shipfr", "mcp", "start"]\n',
		);
		expect(await mcpDoctor({ ...base, env }, { client: "codex" })).toMatchObject({
			ok: true,
			warnings: [{ code: "mcp.client_not_configured" }],
		});
	});

	it("leaves another tool's mcp start entry alone, beside ShipFR's or without it (SHIP-287)", async () => {
		const { m, deps } = withShim("ok");
		const root = m.folder("dev/atlas");
		const shown = ok({ ...project, path: root });
		const backlog = { command: "backlog", args: ["mcp", "start"] };
		const shipfr = starts("shipfr");
		// Another project's tracker in the user scope, read before nothing else gives an entry.
		writeFileSync(
			join(m.home, ".claude.json"),
			JSON.stringify({ mcpServers: { "backlog-studio": backlog } }),
		);
		writeFileSync(
			join(root, ".mcp.json"),
			JSON.stringify({ mcpServers: { "backlog-platform": backlog, shipfr } }),
		);
		const run = () => mcpDoctor(deps({ cwd: root, api: api(shown) }), { client: "claude-code" });
		const beside = await run();
		expect(beside).toMatchObject({ ok: true, warnings: [] });
		expect(beside.ok && beside.value.checks.at(-1)).toMatchObject({
			status: "ok",
			details: { name: "shipfr", path: join(root, ".mcp.json") },
		});
		// Without ShipFR's entry: not configured, and never a fix that would replace the other tool's entry.
		writeFileSync(
			join(root, ".mcp.json"),
			JSON.stringify({ mcpServers: { "backlog-platform": backlog } }),
		);
		const alone = await run();
		expect(alone).toMatchObject({ ok: true, warnings: [{ code: "mcp.client_not_configured" }] });
		expect(alone.ok && alone.value.checks.at(-1)?.hint).toBe(CLAUDE_SETUP);
		expect(JSON.stringify(alone)).not.toContain("--replace");
	});

	describe("in a repository bound to a home project (SHIP-284)", () => {
		/** Atlas in the home, bound to `~/dev/code`; the doctor runs in `apps` of `here`, the checkout or a worktree. */
		function bound(here: "checkout" | "worktree") {
			const shim = withShim("ok");
			const { m } = shim;
			const atlas = m.folder("ShipFR/atlas");
			const code = m.folder("dev/code");
			const wt = m.folder("dev/code-wt");
			const root = here === "checkout" ? code : wt;
			const shown: Outcome<ProjectDetail> = {
				ok: true,
				value: {
					...project,
					path: atlas,
					repositories: [
						{
							key: "code",
							remote: "github.com/example/code",
							path_base: null,
							local: { common_dir: join(code, ".git"), path: code },
						},
					],
				},
				warnings: [],
				binding: { key: "code", path_base: null, root },
			};
			const run = () =>
				mcpDoctor(
					shim.deps({
						cwd: m.folder(join(root === code ? "dev/code" : "dev/code-wt", "apps")),
						api: api(shown),
					}),
					{
						client: "claude-code",
					},
				);
			return { m, atlas, code, wt, run };
		}
		const entry = JSON.stringify({ mcpServers: { shipfr: starts("shipfr") } });

		it("reads the .mcp.json of the bound checkout it runs in, not the project folder's", async () => {
			const { code, run } = bound("checkout");
			writeFileSync(join(code, ".mcp.json"), entry);
			const outcome = await run();
			expect(outcome).toMatchObject({ ok: true, warnings: [] });
			expect(outcome.ok && outcome.value.checks.at(-1)).toMatchObject({
				name: "client",
				status: "ok",
				details: { path: join(code, ".mcp.json"), name: "shipfr" },
			});
		});

		it("reads the .mcp.json of a worktree it runs in", async () => {
			const { wt, run } = bound("worktree");
			writeFileSync(join(wt, ".mcp.json"), entry);
			const outcome = await run();
			expect(outcome).toMatchObject({ ok: true, warnings: [] });
			expect(outcome.ok && outcome.value.checks.at(-1)?.details).toMatchObject({
				path: join(wt, ".mcp.json"),
			});
		});

		it("reads ~/.claude.json's local scope under the work tree it runs in", async () => {
			const { m, wt, run } = bound("worktree");
			writeFileSync(
				join(m.home, ".claude.json"),
				JSON.stringify({
					projects: {
						[wt]: { mcpServers: { shipfr: starts("shipfr") } },
					},
				}),
			);
			expect(await run()).toMatchObject({ ok: true, warnings: [] });
		});

		it("in a worktree without the file, says the bound checkout has it and to commit it", async () => {
			const { code, wt, run } = bound("worktree");
			writeFileSync(join(code, ".mcp.json"), entry);
			const outcome = await run();
			expect(outcome).toMatchObject({
				ok: true,
				warnings: [{ code: "mcp.client_not_configured" }],
			});
			const client = outcome.ok ? outcome.value.checks.at(-1) : undefined;
			expect(client).toMatchObject({ name: "client", status: "warn" });
			expect(client?.message).toContain(join(code, ".mcp.json"));
			expect(client?.message).toContain(wt);
			expect(client?.hint).toContain("Commit");
			expect(client?.hint).not.toContain("mcp setup");
		});

		it("with no file anywhere, gives the setup command", async () => {
			const { atlas, run } = bound("worktree");
			writeFileSync(join(atlas, ".mcp.json"), entry);
			// The project folder's file isn't one Claude Code reads in the repository.
			const outcome = await run();
			expect(outcome).toMatchObject({
				ok: true,
				warnings: [{ code: "mcp.client_not_configured" }],
			});
			expect(outcome.ok && outcome.value.checks.at(-1)?.hint).toBe(CLAUDE_SETUP);
		});
	});

	it("finds Claude Code's entry in .mcp.json, or in ~/.claude.json under the project, reading it only", async () => {
		const { m, deps } = withShim("ok");
		const root = m.folder("dev/atlas");
		const shown = ok({ ...project, path: root });
		writeFileSync(
			join(m.home, ".claude.json"),
			JSON.stringify({
				projects: {
					[root]: {
						mcpServers: { shipfr: { type: "stdio", ...starts("shipfr") } },
					},
				},
			}),
		);
		const before = snapshot(m.home);
		const outcome = await mcpDoctor(deps({ cwd: root, api: api(shown) }), {
			client: "claude-code",
		});
		expect(outcome).toMatchObject({ ok: true, warnings: [] });
		expect(outcome.ok && outcome.value.checks.at(-1)?.details).toMatchObject({
			path: join(m.home, ".claude.json"),
		});
		// Read only: nothing in HOME changed.
		expect(snapshot(m.home)).toStrictEqual(before);
	});

	// SHIP-402: `mcp start` refuses an agent profile that doesn't exist, so the entry's own is looked up.
	describe("the agent profile the entry names", () => {
		/** Atlas with these entries: `.mcp.json`'s or Codex's, and `~/.claude.json`'s local and user scopes. */
		function entries(client: "claude-code" | "codex") {
			const { m, args, deps } = withShim("ok");
			const root = m.folder("dev/atlas");
			const codexHome = m.folder("codex");
			const file = client === "codex" ? join(codexHome, "config.toml") : join(root, ".mcp.json");
			const claude = join(m.home, ".claude.json");
			const write = (flags: string[], env: Record<string, string> = {}) => {
				const started = starts("shipfr", ...flags);
				const entry = { ...started, env: { ...started.env, ...env } };
				if (client === "claude-code") {
					writeFileSync(file, JSON.stringify({ mcpServers: { shipfr: entry } }));
					return;
				}
				writeFileSync(file, codexToml("shipfr", entry));
			};
			const run = (
				input: { agent?: string; read_only?: boolean } = {},
				env: Record<string, string> = {},
			) => {
				const base = deps({ cwd: root, api: api(ok({ ...project, path: root })) });
				return mcpDoctor(
					{ ...base, env: { ...base.env, CODEX_HOME: codexHome, ...env } },
					{ client, ...input },
				);
			};
			return { root, file, claude, args, write, run };
		}

		describe.each(["claude-code", "codex"] as const)("%s", (client) => {
			it("fails when no such profile exists, naming it, the file and the fix", async () => {
				const { file, write, run } = entries(client);
				write(["--agent", "claude-1"]);
				const error = failed(await run());
				expect(error).toMatchObject({
					code: "invalid_input",
					message: `${client}'s entry shipfr in ${file} starts the server with --agent claude-1, which names no agent profile, so mcp start would refuse it.`,
					hint: `Run \`shipfr agent add claude-1\`, or change it in ${file} to one from \`shipfr agent list\`.`,
					details: {
						field: "agent",
						value: "claude-1",
						agents: ["ship-cl", "ship-cx"],
						path: file,
						name: "shipfr",
					},
				});
				expect(error.details.checks.map((c) => [c.name, c.status])).toStrictEqual([
					["shipfr", "ok"],
					["project", "ok"],
					["service", "ok"],
					["mcp", "ok"],
					["client", "fail"],
				]);
				// A good --agent on the doctor doesn't make the entry start.
				expect(failed(await run({ agent: "ship-cl" })).details).toMatchObject({
					value: "claude-1",
				});
				expect(failed(await run({ read_only: true })).details).toMatchObject({ value: "claude-1" });
			});

			it("fails on SHIPFR_AGENT in the entry's env, keeping the env's other values to itself", async () => {
				const { file, write, run } = entries(client);
				write([], { SHIPFR_AGENT: "claude-1", OTHER: "kept-private" });
				const error = failed(await run());
				expect(error.message).toBe(
					`${client}'s entry shipfr in ${file} starts the server with SHIPFR_AGENT=claude-1 in its env, which names no agent profile, so mcp start would refuse it.`,
				);
				expect(JSON.stringify(error)).not.toContain("kept-private");
			});

			it("passes on a profile that exists, and warns when --agent checked another", async () => {
				const { file, write, run } = entries(client);
				write(["--agent", "ship-cl"]);
				expect(await run()).toMatchObject({ ok: true, warnings: [] });
				expect(await run({ agent: "ship-cl" })).toMatchObject({ ok: true, warnings: [] });
				const other = await run({ agent: "ship-cx" });
				expect(other).toMatchObject({
					ok: true,
					warnings: [{ code: "mcp.client_entry_differs" }],
				});
				expect(other.ok && other.value.checks.at(-1)).toMatchObject({
					name: "client",
					status: "warn",
					message: `${client}'s entry shipfr in ${file} starts the server with --agent ship-cl, not the ship-cx this doctor checked.`,
					hint: `Run the doctor without --agent, or change it in ${file}.`,
				});
			});

			it("passes an entry that names none, whatever --agent checked", async () => {
				const { write, run } = entries(client);
				write([]);
				expect(await run()).toMatchObject({ ok: true, warnings: [] });
				expect(await run({ agent: "ship-cx" })).toMatchObject({ ok: true, warnings: [] });
			});
		});

		it("fails on the SHIPFR_AGENT a Claude Code entry inherits, even when --agent named a good one", async () => {
			const { file, write, run } = entries("claude-code");
			write([]);
			const error = failed(await run({ agent: "ship-cl" }, { SHIPFR_AGENT: "claude-1" }));
			expect(error).toMatchObject({
				message: `claude-code's entry shipfr in ${file} starts the server with SHIPFR_AGENT=claude-1 from this shell, which names no agent profile, so mcp start would refuse it.`,
				hint: "Run `shipfr agent add claude-1`, or set SHIPFR_AGENT to one from `shipfr agent list`.",
			});
		});

		it("offers no `agent add` for a name no profile can have", async () => {
			const { file, write, run } = entries("claude-code");
			const unset = `\${NOT_SET}`;
			write(["--agent", unset]);
			const base = failed(await run());
			expect(base.message).toContain(`--agent ${unset}, which names no agent profile`);
			expect(base.hint).toBe(`Change it in ${file} to one from \`shipfr agent list\`.`);
		});

		it("checks the entry Claude Code uses when two scopes have the name: local, then project, then user", async () => {
			const { root, file, claude, write, run } = entries("claude-code");
			const entry = (agent: string) => ({
				mcpServers: { shipfr: starts("shipfr", "--agent", agent) },
			});
			// The person's own local entry stands in for the shared one, whose profile they don't have.
			write(["--agent", "claude-1"]);
			writeFileSync(claude, JSON.stringify({ projects: { [root]: entry("ship-cl") } }));
			expect(await run()).toMatchObject({ ok: true, warnings: [] });
			write(["--agent", "ship-cl"]);
			writeFileSync(claude, JSON.stringify({ projects: { [root]: entry("claude-1") } }));
			expect(failed(await run()).details).toMatchObject({ path: claude, value: "claude-1" });
			writeFileSync(claude, JSON.stringify(entry("claude-1")));
			const shared = await run();
			expect(shared.ok && shared.value.checks.at(-1)?.details).toMatchObject({ path: file });
		});
	});

	it("skips the client check for Claude Code without a project", async () => {
		const { deps } = withShim("ok");
		const shown: Outcome<ProjectDetail> = {
			ok: false,
			error: { code: "scope.no_project", message: "No project." },
		};
		const error = failed(await mcpDoctor(deps({ api: api(shown) }), { client: "claude-code" }));
		expect(error.details.checks.at(-1)).toMatchObject({ name: "client", status: "skipped" });
	});

	it("a broken client file is no entry, never an error", async () => {
		const { m, deps } = withShim("ok");
		mkdirSync(join(m.home, ".codex"));
		writeFileSync(join(m.home, ".codex", "config.toml"), "[[[ not toml");
		expect(await mcpDoctor(deps(), { client: "codex" })).toMatchObject({
			ok: true,
			warnings: [{ code: "mcp.client_not_configured" }],
		});
	});

	it("follows a symbolic link to shipfr when comparing it with this one", async () => {
		const { m, bin, deps } = withShim(null);
		const real = shipfrShim(m.folder("real"), fake, scripted("ok"));
		symlinkSync(real, join(bin, basename(real)));
		const outcome = await mcpDoctor(deps({ entry: real }), {});
		expect(outcome).toMatchObject({ ok: true, warnings: [] });
	});
});
