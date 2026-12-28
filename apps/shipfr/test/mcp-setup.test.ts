import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { McpDoctor, McpSetup, ServerInfo, SuccessEnvelope } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { shipfrShim } from "../../../test/shipfr-shim.ts";
import { failed, machine, snapshot, success, VERSION } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";
import { CLAUDE_LOCAL, CMD, CMD_ENV, ONLY_PATH } from "./windows-entry.ts";

// SHIP-278.2 (ADR 0015): `shipfr mcp setup` and `mcp doctor` from a project folder, and MCP `server_info` from the
// built binary. HOME, CODEX_HOME and SHIPFR_HOME are temporary: no test reads or writes a real client's file.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

// On Windows a client starts npm's `shipfr.cmd` only through `cmd /c` (ADR 0036, call 11): Codex's own file gets that
// entry, and setup names Claude Code's command for a local one, while the project's shared `.mcp.json` stays the same.
const WINDOWS = process.platform === "win32";

/** The start of Codex's entry as setup writes it on this system, up to `mcp start`'s arguments. */
const CODEX_ENTRY = WINDOWS
	? `command = ${JSON.stringify(CMD)}\nargs = ["/c", "shipfr", `
	: 'command = "shipfr"\nargs = [';
/** What follows its arguments. */
const CODEX_ENV = WINDOWS ? `env = { ${ONLY_PATH} = "1" }\n` : "";

async function registered() {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

describe("shipfr mcp setup claude-code", () => {
	it("prints the entry for the project's .mcp.json and writes nothing", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(m.home);
		const run = await m.run(["mcp", "setup", "claude-code", "--json"], join(atlas, "src"));
		const { data } = success<McpSetup>(run);
		expect(data).toStrictEqual({
			client: "claude-code",
			name: "shipfr",
			entry: { command: "shipfr", args: ["mcp", "start"] },
			client_command: [
				"claude",
				"mcp",
				"add",
				"--scope",
				"project",
				"shipfr",
				"--",
				"shipfr",
				"mcp",
				"start",
			],
			local_command: WINDOWS ? CLAUDE_LOCAL : null,
			remove_command: null,
			local_leaves_out: [],
			keep: null,
			config: {
				path: join(atlas, ".mcp.json"),
				scope: "project",
				state: "absent",
				revision: null,
				current: null,
			},
			snippet: '"shipfr": {\n  "command": "shipfr",\n  "args": [\n    "mcp",\n    "start"\n  ]\n}',
			write: null,
		});
		expect(snapshot(m.home)).toStrictEqual(before);
		const text = await m.run(["mcp", "setup", "claude-code"], atlas);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("claude mcp add --scope project shipfr -- shipfr mcp start");
		expect(text.stdout).toContain(
			`File: ${join("~", "dev", "atlas", ".mcp.json")} (this project's file, shared through its repository)`,
		);
	});

	it("adds the entry with --write, and a second run changes nothing", async () => {
		const { m, atlas } = await registered();
		const first = success<McpSetup>(
			await m.run(["mcp", "setup", "claude-code", "--write", "--json"], atlas),
		);
		expect(first.data.write).toMatchObject({ change: "added", previous_revision: null });
		expect(JSON.parse(readFileSync(join(atlas, ".mcp.json"), "utf8"))).toStrictEqual({
			mcpServers: { shipfr: { command: "shipfr", args: ["mcp", "start"] } },
		});
		const before = snapshot(m.home);
		const second = success<McpSetup>(
			await m.run(["mcp", "setup", "claude-code", "--write", "--json"], atlas),
		);
		expect(second.data.config.state).toBe("same");
		expect(second.data.write).toMatchObject({ change: "unchanged", lines: [] });
		expect(snapshot(m.home)).toStrictEqual(before);
		// Claude Code's own file is never written.
		expect(existsSync(join(m.home, ".claude.json"))).toBe(false);
	});

	it("warns that a profile in .mcp.json is shared, and refuses one that doesn't exist", async () => {
		const { m, atlas } = await registered();
		const unknown = await m.run(
			["mcp", "setup", "claude-code", "--agent", "ship-cl", "--json"],
			atlas,
		);
		expect(unknown.code).toBe(2);
		expect(JSON.parse(unknown.stdout)).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { field: "agent", value: "ship-cl", agents: [] } },
		});
		expect((await m.run(["agent", "add", "ship-cl"], atlas)).code).toBe(0);
		const run = success<McpSetup>(
			await m.run(["mcp", "setup", "claude-code", "--agent", "ship-cl", "--json"], atlas),
		);
		expect(run.data.entry.args).toStrictEqual(["mcp", "start", "--agent", "ship-cl"]);
		expect(run.meta.warnings).toMatchObject([{ code: "setup.agent_shared" }]);
	});

	it("warns that an actor in .mcp.json is everyone's, and not in Codex's own file (SHIP-680)", async () => {
		const { m, atlas } = await registered();
		for (const flags of [[], ["--write"]]) {
			const args = ["mcp", "setup", "claude-code", "--actor", "dana", ...flags, "--json"];
			const { meta } = success<McpSetup>(await m.run(args, atlas));
			expect(meta.warnings).toMatchObject([{ code: "setup.agent_shared" }]);
			expect(meta.warnings[0]?.message).toContain("work as dana");
			expect(meta.warnings[0]?.message).toContain("Set SHIPFR_ACTOR in your own launcher");
		}
		const codex = await m.run(["mcp", "setup", "codex", "--actor", "dana", "--json"], atlas);
		expect(success<McpSetup>(codex).meta.warnings).toStrictEqual([]);
	});

	it("needs a project", async () => {
		const m = machine();
		const run = await m.run(
			["mcp", "setup", "claude-code", "--write", "--json"],
			m.folder("elsewhere"),
		);
		expect(run.code).toBe(3);
		expect(failed(run).error.code).toBe("scope.no_project");
	});

	it("refuses another entry of that name (exit 4) and a file that isn't JSON (exit 5), writing nothing", async () => {
		const { m, atlas } = await registered();
		const other = '{\n  "mcpServers": {\n    "shipfr": { "command": "old", "args": [] }\n  }\n}\n';
		writeFileSync(join(atlas, ".mcp.json"), other);
		const exists = await m.run(["mcp", "setup", "claude-code", "--write", "--json"], atlas);
		expect(exists.code).toBe(4);
		expect(failed(exists).error).toMatchObject({
			code: "setup.entry_exists",
			details: {
				current: { command: "old", args: [] },
				wanted: { command: "shipfr", args: ["mcp", "start"] },
			},
		});
		expect(readFileSync(join(atlas, ".mcp.json"), "utf8")).toBe(other);
		const replaced = await m.run(["mcp", "setup", "claude-code", "--write", "--replace"], atlas);
		expect(replaced.code).toBe(0);
		expect(readFileSync(join(atlas, ".mcp.json"), "utf8")).toBe(
			'{\n  "mcpServers": {\n    "shipfr": { "command": "shipfr", "args": ["mcp", "start"] }\n  }\n}\n',
		);

		writeFileSync(join(atlas, ".mcp.json"), "{ not json");
		const invalid = await m.run(["mcp", "setup", "claude-code", "--write", "--json"], atlas);
		expect(invalid.code).toBe(5);
		expect(failed(invalid).error.code).toBe("setup.config_invalid");
		expect(readFileSync(join(atlas, ".mcp.json"), "utf8")).toBe("{ not json");
	});
});

describe("shipfr mcp setup codex", () => {
	it("writes ~/.codex/config.toml, 0600 in a folder 0700, from any folder, warning outside a project", async () => {
		const m = machine();
		const path = join(m.home, ".codex", "config.toml");
		const run = await m.run(["mcp", "setup", "codex", "--write", "--json"], m.folder("elsewhere"));
		const { data, meta } = success<McpSetup>(run);
		expect(data.config).toMatchObject({ path, scope: "user", state: "absent" });
		expect(data.write).toMatchObject({ change: "added" });
		expect(meta.warnings).toMatchObject([{ code: "scope.no_project" }]);
		expect(readFileSync(path, "utf8")).toBe(
			`[mcp_servers.shipfr]\n${CODEX_ENTRY}"mcp", "start"]\n${CODEX_ENV}`,
		);
		// Windows has no such modes: there the file is private as the profile folder it is in is.
		if (!WINDOWS) {
			expect(statSync(path).mode & 0o777).toBe(0o600);
			expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
		}
		const again = success<McpSetup>(
			await m.run(["mcp", "setup", "codex", "--write", "--json"], m.home),
		);
		expect(again.data.write).toMatchObject({ change: "unchanged" });
	});

	it("keeps every other byte of an existing config.toml", async () => {
		const { m, atlas } = await registered();
		const path = join(m.home, ".codex", "config.toml");
		await m.run(["mcp", "setup", "codex", "--write"], atlas);
		const text = `model = "o3"\n\n${readFileSync(path, "utf8")}`;
		writeFileSync(path, text);
		const named = success<McpSetup>(
			await m.run(["mcp", "setup", "codex", "--write", "--name", "sf", "--json"], atlas),
		);
		expect(named.meta.warnings).toStrictEqual([]);
		expect(readFileSync(path, "utf8")).toBe(
			`${text}\n[mcp_servers.sf]\n${CODEX_ENTRY}"mcp", "start"]\n${CODEX_ENV}`,
		);
		const bad = await m.run(["mcp", "setup", "codex", "--name", "a b", "--json"], atlas);
		expect(bad.code).toBe(2);
		expect(failed(bad).error.code).toBe("invalid_input");
	});
});

// The built binary: `mcp doctor` starts `shipfr mcp start` from PATH, as a client would.

interface Agent {
	readonly client: Client;
}
const agents: Agent[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.client.close().catch(() => undefined);
});

/** A machine with the built binary on PATH as `shipfr`, its service already running on a test port. */
async function onPath() {
	const { m, atlas } = await registered();
	const folder = m.folder("bin");
	shipfrShim(folder, bin);
	const service = await startService(m);
	const env = {
		PATH: `${folder}${delimiter}${process.env.PATH ?? ""}`,
		SHIPFR_SERVICE_PORT: String(service.port),
		CODEX_HOME: join(m.home, "codex-home"),
	};
	return { m, atlas, env };
}

describe("shipfr mcp doctor", () => {
	it("checks shipfr on PATH, the project, the service and mcp start with its tools", async () => {
		const { m, atlas, env } = await onPath();
		const run = shipfr(
			["mcp", "doctor", "--client", "codex", "--json"],
			join(atlas, "src"),
			m,
			env,
		);
		expect(run.code, run.stdout).toBe(0);
		const { data, meta } = JSON.parse(run.stdout) as SuccessEnvelope<McpDoctor>;
		expect(data.checks.map((c) => [c.name, c.status])).toStrictEqual([
			["shipfr", "ok"],
			["project", "ok"],
			["service", "ok"],
			["mcp", "ok"],
			["client", "warn"],
		]);
		expect(data.project).toMatchObject({
			uid: ATLAS_UID,
			key: "ATL",
			path: atlas,
			workflow: "simple",
		});
		expect(data.tools.count).toBe(78);
		expect(data.tools.names).toContain("server_info");
		expect(data.protocol_versions).toContain(data.protocol_version);
		// The shim on PATH is a wrapper that runs this binary, so it is this ShipFR; the client has no entry yet.
		expect(meta.warnings.map((w) => w.code)).toStrictEqual(["mcp.client_not_configured"]);

		shipfr(["mcp", "setup", "codex", "--write"], atlas, m, env);
		const text = shipfr(["mcp", "doctor", "--client", "codex"], atlas, m, env);
		expect(text.code).toBe(0);
		expect(text.stdout).toMatch(/^ok\s+client\s+codex has the entry shipfr in /m);
		expect(text.stdout).toContain(
			`Ready: a client started here gets ShipFR's 78 tools for ATL over MCP ${data.protocol_version}.`,
		);
	});

	it("never says read-only of a client with a second entry that writes (SHIP-680)", async () => {
		const { m, atlas, env } = await onPath();
		const setup = (...flags: string[]) =>
			shipfr(["mcp", "setup", "codex", ...flags], atlas, m, env);
		expect(setup("--read-only", "--write", "--name", "shipfr-ro").code).toBe(0);
		const doctor = () =>
			shipfr(["mcp", "doctor", "--read-only", "--client", "codex"], atlas, m, env);
		expect(doctor().stdout).toMatch(/\nReady: .*, read-only\.\n$/);
		expect(setup("--write").code).toBe(0);
		const both = doctor();
		expect(both.stdout).toMatch(/^warn\s+client\s+codex's entry shipfr in .* can write\.$/m);
		expect(both.stdout).toMatch(/^ok\s+client\s+codex has the entry shipfr-ro in /m);
		expect(both.stdout).toMatch(/\nReady: .*, but its agent can write\.\n$/);
	});

	it("fails outside a project, showing every check (exit 3)", async () => {
		const { m, env } = await onPath();
		const run = shipfr(["mcp", "doctor"], m.folder("elsewhere"), m, env);
		expect(run.code).toBe(3);
		expect(run.stdout).toMatch(/^fail\s+project\s+No registered project contains/m);
		expect(run.stdout).toMatch(/^skipped\s+mcp\s+/m);
		expect(run.stderr).toContain("(scope.no_project)");
	});

	it("fails when no shipfr is on PATH", async () => {
		const { m, atlas, env } = await onPath();
		const run = shipfr(["mcp", "doctor", "--json"], atlas, m, { ...env, PATH: "/usr/bin:/bin" });
		expect(run.code).toBe(3);
		expect(JSON.parse(run.stdout)).toMatchObject({ ok: false, error: { code: "mcp.not_on_path" } });
	});
});

// SHIP-363.3, ADR 0035: --read-only (one global option) writes the flag into the entry, and the doctor checks that the
// server it starts is read-only. SHIPFR_READ_ONLY alone is an agent's environment: it may print the entry, not write it.
describe("shipfr mcp setup and mcp doctor --read-only", () => {
	it("writes --read-only into the entry, before --agent, and the doctor checks access read", async () => {
		const { m, atlas, env } = await onPath();
		const claude = JSON.parse(
			shipfr(["mcp", "setup", "claude-code", "--read-only", "--write", "--json"], atlas, m, env)
				.stdout,
		) as SuccessEnvelope<McpSetup>;
		expect(claude.data.entry).toStrictEqual({
			command: "shipfr",
			args: ["mcp", "start", "--read-only"],
		});
		expect(JSON.parse(readFileSync(join(atlas, ".mcp.json"), "utf8"))).toStrictEqual({
			mcpServers: { shipfr: { command: "shipfr", args: ["mcp", "start", "--read-only"] } },
		});
		expect(shipfr(["agent", "add", "ship-cl"], atlas, m, env).code).toBe(0);
		// The flag anywhere on the line is the same one option.
		const codex = shipfr(
			["--read-only", "mcp", "setup", "codex", "--agent", "ship-cl", "--write"],
			atlas,
			m,
			env,
		);
		expect(codex.code, codex.stderr).toBe(0);
		expect(readFileSync(join(env.CODEX_HOME, "config.toml"), "utf8")).toBe(
			`[mcp_servers.shipfr]\n${CODEX_ENTRY}"mcp", "start", "--read-only", "--agent", "ship-cl"]\n${CODEX_ENV}`,
		);
		expect(codex.stdout).toContain("Check it with `shipfr mcp doctor --read-only --client codex`");
		// On Windows the shared entry can't start: the person runs the local command setup gave, whose entry Claude Code
		// keeps in ~/.claude.json and uses instead.
		if (WINDOWS) {
			const local = claude.data.local_command ?? [];
			const [command, ...args] = local.slice(local.indexOf("--") + 1);
			writeFileSync(
				join(m.home, ".claude.json"),
				JSON.stringify({
					projects: {
						[atlas]: { mcpServers: { shipfr: { type: "stdio", command, args, env: CMD_ENV } } },
					},
				}),
			);
		}

		const run = shipfr(
			["mcp", "doctor", "--read-only", "--client", "claude-code", "--json"],
			atlas,
			m,
			env,
		);
		expect(run.code, run.stdout).toBe(0);
		const { data, meta } = JSON.parse(run.stdout) as SuccessEnvelope<McpDoctor>;
		expect(data.checks.map((c) => [c.name, c.status])).toStrictEqual([
			["shipfr", "ok"],
			["project", "ok"],
			["service", "ok"],
			["mcp", "ok"],
			["access", "ok"],
			["client", "ok"],
		]);
		expect(meta.warnings).toStrictEqual([]);
		const text = shipfr(["mcp", "doctor", "--client", "claude-code"], atlas, m, {
			...env,
			SHIPFR_READ_ONLY: "1",
		});
		expect(text.stdout).toMatch(/^ok\s+access\s+mcp start --read-only is read-only/m);
		expect(text.stdout).toMatch(/over MCP [\d-]+, read-only\.$/m);
	});

	it("warns when the client's entry isn't read-only, naming the command that makes it so", async () => {
		const { m, atlas, env } = await onPath();
		expect(shipfr(["mcp", "setup", "codex", "--write"], atlas, m, env).code).toBe(0);
		const run = shipfr(
			["mcp", "doctor", "--read-only", "--client", "codex", "--json"],
			atlas,
			m,
			env,
		);
		const { data, meta } = JSON.parse(run.stdout) as SuccessEnvelope<McpDoctor>;
		expect(data.checks.at(-1)).toMatchObject({
			name: "client",
			status: "warn",
			hint: "Run `shipfr mcp setup codex --read-only --write --replace`.",
		});
		expect(meta.warnings.map((w) => w.code)).toStrictEqual(["mcp.client_entry_differs"]);
		expect(
			shipfr(["mcp", "setup", "codex", "--read-only", "--write", "--replace"], atlas, m, env).code,
		).toBe(0);
		const fixed = shipfr(
			["mcp", "doctor", "--read-only", "--client", "codex", "--json"],
			atlas,
			m,
			env,
		);
		expect(JSON.parse(fixed.stdout)).toMatchObject({ ok: true, meta: { warnings: [] } });
	});

	it("prints a read-only entry under SHIPFR_READ_ONLY, and refuses to write it there", async () => {
		const { m, atlas, env } = await onPath();
		const agentEnv = { ...env, SHIPFR_READ_ONLY: "1" };
		const before = snapshot(atlas);
		const printed = JSON.parse(
			shipfr(["mcp", "setup", "claude-code", "--json"], atlas, m, agentEnv).stdout,
		) as SuccessEnvelope<McpSetup>;
		expect(printed.data.entry.args).toStrictEqual(["mcp", "start", "--read-only"]);
		expect(printed.data.client_command.slice(-4)).toStrictEqual([
			"shipfr",
			"mcp",
			"start",
			"--read-only",
		]);
		const written = shipfr(
			["mcp", "setup", "claude-code", "--write", "--json"],
			atlas,
			m,
			agentEnv,
		);
		expect(written.code).toBe(5);
		expect(JSON.parse(written.stdout)).toMatchObject({
			ok: false,
			error: {
				code: "access.read_only",
				details: { command: "mcp setup --write", access: "read", where: "cli" },
			},
		});
		expect(snapshot(atlas)).toStrictEqual(before);
	});
});

describe("MCP server_info", () => {
	async function connect(
		m: { home: string; data: string },
		cwd: string,
		env: Record<string, string>,
	) {
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd,
			env: childEnv({ HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", ...env }),
			stderr: "pipe",
		});
		const client = new Client({ name: "probe", version: "9" });
		await client.connect(transport);
		agents.push({ client });
		const result = await client.callTool({ name: "server_info", arguments: {} });
		return result.structuredContent as unknown as SuccessEnvelope<ServerInfo>;
	}

	it("reports the project, the protocol, the client and the tools from a project folder", async () => {
		const { m, atlas, env } = await onPath();
		const envelope = await connect(m, join(atlas, "src"), env);
		expect(envelope).toMatchObject({ ok: true, command: "server.info", meta: { warnings: [] } });
		expect(envelope.data).toMatchObject({
			shipfr_version: VERSION,
			client: { name: "probe", version: "9" },
			session: { agent: null, via: "mcp probe" },
			cwd: join(atlas, "src"),
			project: {
				uid: ATLAS_UID,
				key: "ATL",
				path: atlas,
				state: "ok",
				workflow: "simple",
				worktree: null,
			},
			project_problem: null,
			access: "write",
			service: { version: VERSION, current: true },
			tools: { count: 78 },
		});
		expect(envelope.data.protocol_versions).toContain(envelope.data.protocol_version);
		expect(envelope.data.session.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
	});

	it("never fails outside a project: it says why", async () => {
		const { m, env } = await onPath();
		const envelope = await connect(m, m.folder("elsewhere"), env);
		expect(envelope.ok).toBe(true);
		expect(envelope.data.project).toBeNull();
		expect(envelope.data.project_problem).toMatchObject({ code: "scope.no_project" });
		expect(envelope.meta.warnings).toMatchObject([{ code: "scope.unresolved" }]);
	});
});
