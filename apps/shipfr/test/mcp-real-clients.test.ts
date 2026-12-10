import { spawnSync } from "node:child_process";
import {
	accessSync,
	chmodSync,
	constants,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { arch, platform } from "node:os";
import { delimiter, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { McpDoctor, McpSetup, SuccessEnvelope } from "@shipfr/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// ADR 0035 (agent clients that are tested): each real agent client found on PATH, set up with `shipfr mcp setup`,
// listed by the client itself and checked with `shipfr mcp doctor`, plain and read-only. Everything runs in a temporary
// HOME, CODEX_HOME and XDG folders, the client gets only the environment written here (never the caller's profile),
// and no model is called. A client not on PATH is skipped, as in CI, which has none. The guide's table of tested
// clients ("Tested clients" in connect-an-agent.mdx) names exactly these clients. An installed client whose version
// isn't the table's is a warning on stderr, since clients update themselves often and that is no fault of the change
// under test. With SHIPFR_TEST_CLIENT_VERSIONS=1, the run that refreshes the table, the mismatch fails instead:
// `SHIPFR_TEST_CLIENT_VERSIONS=1 pnpm vitest run --project shipfr apps/shipfr/test/mcp-real-clients.test.ts`, then set
// the row's version, platform and date to what it printed.

interface RealClient {
	/** The name the guide's table gives it. */
	readonly name: string;
	/** Its command on PATH. */
	readonly command: string;
	/** The client `shipfr mcp setup` and `mcp doctor --client` take, or null when its entry is written by hand. */
	readonly setup: "claude-code" | "codex" | null;
}

const CLIENTS: readonly RealClient[] = [
	{ name: "Claude Code", command: "claude", setup: "claude-code" },
	{ name: "Codex", command: "codex", setup: "codex" },
	{ name: "OpenCode", command: "opencode", setup: null },
];

/** The executable file `command` names on the test's PATH, or null. */
function found(command: string): string | null {
	for (const folder of (process.env.PATH ?? "").split(delimiter)) {
		if (folder === "") continue;
		const path = join(folder, command);
		try {
			accessSync(path, constants.X_OK);
			if (statSync(path).isFile()) return path;
		} catch {
			// Not here: the next folder.
		}
	}
	return null;
}

type Machine = ReturnType<typeof machine>;

/** A registered project, the built binary on PATH as `shipfr`, and its service running on a test port. */
async function prepared() {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	const folder = m.folder("bin");
	writeFileSync(join(folder, "shipfr"), `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`);
	chmodSync(join(folder, "shipfr"), 0o755);
	const service = await startService(m);
	const env = clientEnv(m, folder, service.port);
	return { m, atlas, env };
}

/**
 * The whole environment a client and `shipfr` get: nothing of the caller's but PATH (after the shim) and TMPDIR. So no
 * CLAUDE_CONFIG_DIR, CODEX_HOME, SHIPFR_AGENT or SHIPFR_ACTOR of the person running the tests reaches them.
 */
function clientEnv(m: Machine, shim: string, port: number): Record<string, string> {
	const env: Record<string, string> = {
		PATH: `${shim}${delimiter}${process.env.PATH ?? ""}`,
		HOME: m.home,
		SHIPFR_HOME: m.data,
		SHIPFR_SERVICE_PORT: String(port),
		CODEX_HOME: join(m.home, "codex-home"),
		XDG_CONFIG_HOME: join(m.home, ".config"),
		XDG_DATA_HOME: join(m.home, ".local", "share"),
		XDG_STATE_HOME: join(m.home, ".local", "state"),
		XDG_CACHE_HOME: join(m.home, ".cache"),
		NO_COLOR: "1",
		TERM: "dumb",
		// No update checks, telemetry or other calls a listing doesn't need.
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
		DISABLE_AUTOUPDATER: "1",
		OPENCODE_DISABLE_AUTOUPDATE: "1",
	};
	const tmp = process.env.TMPDIR;
	if (tmp !== undefined && tmp !== "") env.TMPDIR = tmp;
	return env;
}

/**
 * Runs the client with only `env`, from `cwd`, and gives its output (and standard output alone) without colour codes.
 * A run that couldn't start, timed out or was killed says so at the end of `out`.
 */
function client(
	command: string,
	args: readonly string[],
	cwd: string,
	env: Record<string, string>,
): { code: number | null; out: string; stdout: string } {
	const run = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 45_000 });
	const stdout = stripVTControlCharacters(run.stdout ?? "");
	const stderr = stripVTControlCharacters(run.stderr ?? "");
	const ended =
		run.error !== undefined
			? `\n(${command} ${args.join(" ")}: ${run.error.message})`
			: run.signal !== null
				? `\n(${command} ${args.join(" ")}: ended by ${run.signal})`
				: "";
	return { code: run.status, out: stdout + stderr + ended, stdout };
}

/** The version the client says it is, and prints it with the platform, so a run shows what it tested. */
function tested(c: RealClient): string {
	const m = machine();
	const { out } = client(c.command, ["--version"], m.home, clientEnv(m, m.folder("bin"), 0));
	const version = /\d+\.\d+\.\d+/.exec(out)?.[0];
	if (version === undefined) throw new Error(`${c.command} --version said ${JSON.stringify(out)}`);
	process.stderr.write(`Tested ${c.name} ${version} on ${platform()} ${arch()}\n`);
	return version;
}

const GUIDE = "apps/site/src/content/docs/docs/connect-an-agent.mdx";
const guide = readFileSync(new URL(`../../../${GUIDE}`, import.meta.url), "utf8");

/** The rows of the guide's table under "## Tested clients", as cells. */
function rows(): string[][] {
	const section = guide.split(/^## Tested clients$/m)[1]?.split(/^## /m)[0] ?? "";
	const lines = section.split("\n").filter((line) => line.startsWith("|"));
	return lines.slice(2).map((line) =>
		line
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim()),
	);
}

/** Whether this run refreshes the guide's table, so a version that isn't the table's fails (SHIPFR_TEST_CLIENT_VERSIONS). */
const REFRESHING = !["", "0", undefined].includes(process.env.SHIPFR_TEST_CLIENT_VERSIONS);

/** The clients given their tests below, each by `forClient`. */
const described = new Set<string>();

/**
 * The tests of one client in CLIENTS, skipped when it isn't on PATH: first the guide's table against the version found
 * (a warning, or a failure under SHIPFR_TEST_CLIENT_VERSIONS), then `body`'s.
 */
function forClient(name: string, body: () => void): void {
	const c = CLIENTS.find((each) => each.name === name);
	if (c === undefined) throw new Error(`${name} is not in CLIENTS`);
	described.add(name);
	describe.skipIf(found(c.command) === null)(`${name}, as installed`, () => {
		let version = "";
		beforeAll(() => {
			version = tested(c);
		});

		it("is the version the guide's table names, or says it isn't", () => {
			const row = rows().find((cells) => cells[0] === name);
			if (row?.[1] === version) return;
			const message = `${GUIDE} names ${name} ${row?.[1] ?? "(no row)"}, but ${version} is installed: once the tests below pass, update its row's version, platform and date`;
			if (!REFRESHING) {
				process.stderr.write(
					`Warning: ${message} (SHIPFR_TEST_CLIENT_VERSIONS=1 makes this fail)\n`,
				);
				return;
			}
			expect(row?.[1], message).toBe(version);
		});

		body();
	});
}

function doctor(
	args: readonly string[],
	cwd: string,
	m: Machine,
	env: Record<string, string>,
): SuccessEnvelope<McpDoctor> {
	const run = shipfr(["mcp", "doctor", ...args, "--json"], cwd, m, env);
	expect(run.code, run.stdout + run.stderr).toBe(0);
	return JSON.parse(run.stdout) as SuccessEnvelope<McpDoctor>;
}

function setup(
	args: readonly string[],
	cwd: string,
	m: Machine,
	env: Record<string, string>,
): McpSetup {
	const run = shipfr(["mcp", "setup", ...args, "--write", "--json"], cwd, m, env);
	expect(run.code, run.stdout + run.stderr).toBe(0);
	return (JSON.parse(run.stdout) as SuccessEnvelope<McpSetup>).data;
}

const PLAIN = ["mcp", "start"];
const READ_ONLY = ["mcp", "start", "--read-only"];

/** Every check the doctor ran passed, with no warning. */
function allPassed(envelope: SuccessEnvelope<McpDoctor>, names: readonly string[]): void {
	expect(envelope.data.checks.map((c) => [c.name, c.status])).toStrictEqual(
		names.map((name) => [name, "ok"]),
	);
	expect(envelope.meta.warnings).toStrictEqual([]);
}

forClient("Claude Code", () => {
	/** Approves the project's server in the temporary user settings, as a person does at Claude Code's first start. */
	function approve(m: Machine): void {
		const folder = join(m.home, ".claude");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "settings.json"), '{ "enabledMcpjsonServers": ["shipfr"] }\n');
	}

	it("lists the entry setup wrote as connected, and the doctor passes", async () => {
		const { m, atlas, env } = await prepared();
		expect(setup(["claude-code"], atlas, m, env).entry.args).toStrictEqual(PLAIN);
		// Before approval Claude Code doesn't start a project's server.
		expect(client("claude", ["mcp", "list"], atlas, env).out).toMatch(
			/^shipfr: shipfr mcp start - .*Pending approval/m,
		);
		approve(m);
		const listed = client("claude", ["mcp", "list"], atlas, env);
		expect(listed.out).toMatch(/^shipfr: shipfr mcp start - .*\bConnected$/m);
		allPassed(doctor(["--client", "claude-code"], atlas, m, env), [
			"shipfr",
			"project",
			"service",
			"mcp",
			"client",
		]);
	});

	it("lists the read-only entry as connected, and the read-only doctor passes", async () => {
		const { m, atlas, env } = await prepared();
		setup(["claude-code"], atlas, m, env);
		expect(
			setup(["--read-only", "claude-code", "--replace"], atlas, m, env).entry.args,
		).toStrictEqual(READ_ONLY);
		approve(m);
		const listed = client("claude", ["mcp", "list"], atlas, env);
		expect(listed.out).toMatch(/^shipfr: shipfr mcp start --read-only - .*\bConnected$/m);
		allPassed(doctor(["--read-only", "--client", "claude-code"], atlas, m, env), [
			"shipfr",
			"project",
			"service",
			"mcp",
			"access",
			"client",
		]);
	});
});

forClient("Codex", () => {
	interface CodexServer {
		readonly name: string;
		readonly enabled: boolean;
		readonly transport: {
			readonly type: string;
			readonly command: string;
			readonly args: string[];
		};
	}

	/** ShipFR's entry as `codex mcp list --json` reads it from the temporary CODEX_HOME. */
	function listed(cwd: string, env: Record<string, string>): CodexServer | undefined {
		const run = client("codex", ["mcp", "list", "--json"], cwd, env);
		expect(run.code, run.out).toBe(0);
		return (JSON.parse(run.stdout) as CodexServer[]).find((server) => server.name === "shipfr");
	}

	it("lists the entry setup wrote, and the doctor passes", async () => {
		const { m, atlas, env } = await prepared();
		setup(["codex"], atlas, m, env);
		expect(listed(atlas, env)).toMatchObject({
			enabled: true,
			transport: { type: "stdio", command: "shipfr", args: PLAIN },
		});
		allPassed(doctor(["--client", "codex"], atlas, m, env), [
			"shipfr",
			"project",
			"service",
			"mcp",
			"client",
		]);
	});

	it("lists the read-only entry, and the read-only doctor passes", async () => {
		const { m, atlas, env } = await prepared();
		setup(["codex"], atlas, m, env);
		setup(["--read-only", "codex", "--replace"], atlas, m, env);
		expect(listed(atlas, env)).toMatchObject({
			enabled: true,
			transport: { type: "stdio", command: "shipfr", args: READ_ONLY },
		});
		allPassed(doctor(["--read-only", "--client", "codex"], atlas, m, env), [
			"shipfr",
			"project",
			"service",
			"mcp",
			"access",
			"client",
		]);
	});
});

// `shipfr mcp setup` doesn't write OpenCode's file, so its entry is the guide's, written by hand, and its doctor runs
// without --client.
forClient("OpenCode", () => {
	function entry(cwd: string, args: readonly string[]): void {
		const config = { mcp: { shipfr: { type: "local", command: ["shipfr", ...args] } } };
		writeFileSync(join(cwd, "opencode.json"), `${JSON.stringify(config, null, 2)}\n`);
	}

	it("lists the entry as connected, and the doctor passes", async () => {
		const { m, atlas, env } = await prepared();
		entry(atlas, PLAIN);
		const listed = client("opencode", ["mcp", "list"], atlas, env);
		expect(listed.code, listed.out).toBe(0);
		expect(listed.out).toMatch(/✓ shipfr\s+connected\s*\n\W*shipfr mcp start\s*\n/);
		allPassed(doctor([], atlas, m, env), ["shipfr", "project", "service", "mcp"]);
	});

	it("lists the read-only entry as connected, and the read-only doctor passes", async () => {
		const { m, atlas, env } = await prepared();
		entry(atlas, READ_ONLY);
		const listed = client("opencode", ["mcp", "list"], atlas, env);
		expect(listed.code, listed.out).toBe(0);
		expect(listed.out).toMatch(/✓ shipfr\s+connected\s*\n\W*shipfr mcp start --read-only\s*\n/);
		allPassed(doctor(["--read-only"], atlas, m, env), [
			"shipfr",
			"project",
			"service",
			"mcp",
			"access",
		]);
	});
});

describe("the guide's tested clients", () => {
	it("lists exactly the clients this test runs, each with its version, platform and date", () => {
		const table = rows();
		expect(table.map((cells) => cells[0])).toStrictEqual(CLIENTS.map((c) => c.name));
		for (const [name, version, where, date] of table) {
			expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
			expect(where, name).toMatch(/^(Linux|macOS|Windows)\b/);
			expect(date, name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		}
	});

	it("has tests for every client in CLIENTS", () => {
		expect([...described].sort()).toStrictEqual(CLIENTS.map((c) => c.name).sort());
	});
});
