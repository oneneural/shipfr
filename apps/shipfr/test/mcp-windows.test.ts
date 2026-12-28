import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	McpEntry,
	McpSetup,
	McpSetupInput,
	Outcome,
	ProjectDetail,
	ServiceControl,
	ShipfrApi,
} from "@shipfr/contracts";
import type { McpClientRead } from "@shipfr/core";
import { windowsTool } from "@shipfr/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { program } from "../../../test/program.ts";
import { skipped } from "../../../test/skips.ts";
import { tempRoot } from "../../../test/temp.ts";
import { spawns } from "../../../test/timeouts.ts";
import { claudeCodeFolders, readMcpClient } from "../src/mcp-clients.ts";
import { doctorCommand, mcpDoctor } from "../src/mcp-doctor.ts";
import { sameWindowsFolder } from "../src/mcp-entry.ts";
import { mcpSetup } from "../src/mcp-setup.ts";
import { CLAUDE_ADD, CLAUDE_LOCAL, CMD, ONLY_PATH, throughCmd } from "./windows-entry.ts";

// SHIP-364.7, ADR 0036 call 11: files shared through a project keep `shipfr mcp start`; on Windows `mcp setup` gives
// the person's machine-local entry, `cmd /c shipfr mcp start` (Codex's user config, Claude Code's local scope), which
// leaves no program to the folder it starts in (SHIP-518), and
// `mcp doctor` names a project entry that can't start there. The platform is injected, so Windows' answers are
// checked on any machine; the doctor's real start through cmd runs on Windows only (ci.yml's windows job).

const UID = "019b3fa1-2ce8-7000-8000-000000000001";
const fake = fileURLToPath(new URL("./fake-mcp-entry.ts", import.meta.url));

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A temporary home, a project folder in it, and Codex's folder. */
function folders(): { home: string; project: string; codex: string } {
	const root = tempRoot("shipfr-mcp-windows-");
	roots.push(root);
	const home = join(root, "home");
	const project = join(home, "dev", "atlas");
	const codex = join(home, ".codex");
	mkdirSync(project, { recursive: true });
	return { home, project, codex };
}

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

function project(path: string): ProjectDetail {
	return {
		uid: UID,
		key: "ATL",
		name: "Atlas",
		path,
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
}

function api(path: string): ShipfrApi {
	return {
		showProject: async () => ok(project(path)),
		showWorkflow: async () => ok({ workflow: "software" }),
		showAgent: async ({ name }: { name: string }) => ok({ name }),
	} as unknown as ShipfrApi;
}

async function setup(
	platform: NodeJS.Platform,
	at: ReturnType<typeof folders>,
	input: Omit<McpSetupInput, "scope">,
): Promise<McpSetup> {
	const outcome = await mcpSetup(
		{ api: api(at.project), env: { CODEX_HOME: at.codex }, home: at.home, platform },
		{ scope: { cwd: at.project }, ...input },
	);
	if (!outcome.ok) throw new Error(outcome.error.message);
	return outcome.value;
}

const START = ["mcp", "start"];
const THROUGH_CMD = throughCmd("shipfr");
/** As ShipFR wrote it before SHIP-518. */
const OLD: McpEntry = { command: "cmd", args: ["/c", "shipfr", ...START] };
const LOCAL = CLAUDE_LOCAL.slice(0, -START.length);
const LOCAL_LINE = LOCAL.join(" ");

describe("mcp setup on Windows", () => {
	it("keeps the shared .mcp.json as on macOS and Linux, and names Claude Code's command for a local entry", async () => {
		const windows = folders();
		const linux = folders();
		const there = await setup("win32", windows, { client: "claude-code", write: true });
		const here = await setup("linux", linux, { client: "claude-code", write: true });
		// The shared file is the same bytes on every system, so teammates on macOS and Linux can start it.
		expect(readFileSync(join(windows.project, ".mcp.json"), "utf8")).toBe(
			readFileSync(join(linux.project, ".mcp.json"), "utf8"),
		);
		expect(there.entry).toStrictEqual({ command: "shipfr", args: START });
		expect(there.client_command).toStrictEqual(here.client_command);
		expect(there.local_command).toStrictEqual([...LOCAL, ...START]);
		expect(here.local_command).toBeNull();
		expect((await setup("darwin", folders(), { client: "claude-code" })).local_command).toBeNull();
	});

	it("puts --read-only and --agent in the local command, after mcp start", async () => {
		const there = await setup("win32", folders(), {
			client: "claude-code",
			read_only: true,
			agent: "ship-cl",
		});
		expect(there.local_command).toStrictEqual([
			...LOCAL,
			...START,
			"--read-only",
			"--agent",
			"ship-cl",
		]);
	});

	it("writes Codex's own file with cmd /c, and Codex's command says the same", async () => {
		const at = folders();
		const there = await setup("win32", at, { client: "codex", write: true });
		expect(there.entry).toStrictEqual(THROUGH_CMD);
		expect(there.client_command).toStrictEqual([
			"codex",
			"mcp",
			"add",
			"shipfr",
			"--env",
			`${ONLY_PATH}=1`,
			"--",
			CMD,
			"/c",
			"shipfr",
			...START,
		]);
		expect(there.local_command).toBeNull();
		expect(readFileSync(join(at.codex, "config.toml"), "utf8")).toBe(
			`[mcp_servers.shipfr]\ncommand = ${JSON.stringify(CMD)}\nargs = ["/c", "shipfr", "mcp", "start"]\nenv = { ${ONLY_PATH} = "1" }\n`,
		);
		// An entry an older ShipFR wrote, `shipfr mcp start`, differs from it: --replace gives it cmd.
		const linux = folders();
		await setup("linux", linux, { client: "codex", write: true });
		const after = await setup("win32", linux, { client: "codex" });
		expect(after.config).toMatchObject({
			state: "differs",
			current: { command: "shipfr", args: START },
		});
	});

	it("leaves Codex's entry as it was on macOS and Linux", async () => {
		for (const platform of ["linux", "darwin"] as const) {
			const at = folders();
			const here = await setup(platform, at, { client: "codex", write: true });
			expect(here.entry).toStrictEqual({ command: "shipfr", args: START });
			expect(readFileSync(join(at.codex, "config.toml"), "utf8")).toBe(
				'[mcp_servers.shipfr]\ncommand = "shipfr"\nargs = ["mcp", "start"]\n',
			);
		}
	});
});

/** Writes Claude Code's files: the project's `.mcp.json`, and `~/.claude.json`'s local scope for the project. */
function claudeFiles(
	at: ReturnType<typeof folders>,
	files: { shared?: McpEntry; local?: McpEntry; user?: McpEntry; key?: string },
): void {
	if (files.shared !== undefined) {
		writeFileSync(
			join(at.project, ".mcp.json"),
			JSON.stringify({ mcpServers: { shipfr: files.shared } }),
		);
	}
	if (files.local !== undefined || files.user !== undefined) {
		writeFileSync(
			join(at.home, ".claude.json"),
			JSON.stringify({
				...(files.user === undefined ? {} : { mcpServers: { shipfr: files.user } }),
				...(files.local === undefined
					? {}
					: { projects: { [files.key ?? at.project]: { mcpServers: { shipfr: files.local } } } }),
			}),
		);
	}
}

function readClaude(platform: NodeJS.Platform, at: ReturnType<typeof folders>, PATH = "") {
	return readMcpClient(
		{ home: at.home, env: { CODEX_HOME: at.codex, PATH }, platform, cwd: at.project },
		"claude-code",
		claudeCodeFolders(at.project, {
			root: at.project,
			written: at.project,
			checkout: "registered",
		}),
	);
}

function readCodex(platform: NodeJS.Platform, at: ReturnType<typeof folders>, toml: string) {
	mkdirSync(at.codex, { recursive: true });
	writeFileSync(join(at.codex, "config.toml"), toml);
	const env = { CODEX_HOME: at.codex };
	return readMcpClient({ home: at.home, env, platform, cwd: at.project }, "codex", null);
}

const PLAIN: McpEntry = { command: "shipfr", args: START };

describe("mcp doctor's client check on Windows", () => {
	it("names a shared .mcp.json entry that can't start there, and the local command that fixes it", async () => {
		const at = folders();
		claudeFiles(at, { shared: PLAIN });
		const read = await readClaude("win32", at);
		expect(read).toMatchObject({
			status: "warn",
			code: "mcp.client_entry_differs",
			message: `claude-code's entry shipfr in ${join(at.project, ".mcp.json")} runs \`shipfr mcp start\`, which claude-code can't start on Windows: npm's shipfr.cmd needs a shell, as \`cmd /c shipfr mcp start\` gives it.`,
			hint: `Keep ${join(at.project, ".mcp.json")} as it is for teammates on other systems, and run \`${LOCAL_LINE} mcp start\` here to add your own entry, which Claude Code uses instead.`,
			details: { scope: "project", local_command: [...LOCAL, ...START] },
		} satisfies Partial<McpClientRead>);
		// The same file is fine on macOS and Linux.
		expect(await readClaude("linux", at)).toMatchObject({ status: "ok", code: null });
		expect(await readClaude("darwin", at)).toMatchObject({ status: "ok", code: null });
	});

	it("passes with the local entry through cmd beside the shared one, as Claude Code starts the local one", async () => {
		const at = folders();
		claudeFiles(at, { shared: PLAIN, local: THROUGH_CMD });
		expect(await readClaude("win32", at)).toMatchObject({
			status: "ok",
			details: {
				path: join(at.home, ".claude.json"),
				// The entry's env is never shown.
				entry: { command: CMD, args: THROUGH_CMD.args },
			},
		});
		// cmd's own spellings: any case, .exe, and /d /s before /c.
		for (const local of [
			{ ...THROUGH_CMD, command: "C:/WINDOWS/System32/CMD.EXE", args: ["/C", "shipfr", ...START] },
			{ ...THROUGH_CMD, args: ["/d", "/s", "/c", "shipfr", ...START] },
			{ ...THROUGH_CMD, env: { [ONLY_PATH.toUpperCase()]: "yes" } },
		]) {
			claudeFiles(at, { local });
			expect(await readClaude("win32", at)).toMatchObject({ status: "ok" });
		}
		// On macOS and Linux a cmd entry starts nothing, and Claude Code still uses it before the shared one (SHIP-680).
		claudeFiles(at, { local: THROUGH_CMD });
		expect(await readClaude("linux", at)).toMatchObject({
			status: "warn",
			code: "mcp.client_entry_differs",
			details: { path: join(at.home, ".claude.json") },
		});
	});

	it("tells a local or user entry without cmd to be added again with it", async () => {
		const local = folders();
		claudeFiles(local, { local: PLAIN });
		expect(await readClaude("win32", local)).toMatchObject({
			code: "mcp.client_entry_differs",
			hint: `Run \`claude mcp remove --scope local shipfr\`, then \`${LOCAL_LINE} mcp start\`.`,
		});
		const user = folders();
		claudeFiles(user, { user: { command: "shipfr", args: [...START, "--read-only"] } });
		expect(await readClaude("win32", user)).toMatchObject({
			code: "mcp.client_entry_differs",
			hint: `Run \`claude mcp remove --scope user shipfr\`, then \`${LOCAL_LINE.replace("--scope local", "--scope user")} mcp start --read-only\`.`,
		});
	});

	it("gives the local command when Claude Code has no entry, and setup's for Codex", async () => {
		const at = folders();
		expect(await readClaude("win32", at)).toMatchObject({
			code: "mcp.client_not_configured",
			hint: `Run \`${LOCAL_LINE} mcp start\` here to add your own entry; \`shipfr mcp setup claude-code\` prints it.`,
			details: { local_command: [...LOCAL, ...START] },
		});
		expect(await readClaude("linux", at)).toMatchObject({
			code: "mcp.client_not_configured",
			hint: "Run `shipfr mcp setup claude-code --write`.",
		});
		expect(
			await readMcpClient(
				{
					home: at.home,
					env: { CODEX_HOME: at.codex },
					platform: "win32",
					cwd: at.project,
				},
				"codex",
				null,
			),
		).toMatchObject({
			code: "mcp.client_not_configured",
			hint: "Run `shipfr mcp setup codex --write`.",
		});
	});

	it("passes Codex's entry through cmd on Windows, and names one without it", async () => {
		const at = folders();
		const cmd = `[mcp_servers.shipfr]\ncommand = ${JSON.stringify(CMD)}\nargs = ["/c", "shipfr", "mcp", "start"]\nenv = { ${ONLY_PATH} = "1" }\n`;
		const plain = '[mcp_servers.shipfr]\ncommand = "shipfr"\nargs = ["mcp", "start"]\n';
		expect(await readCodex("win32", at, cmd)).toMatchObject({ status: "ok" });
		expect(await readCodex("win32", at, plain)).toMatchObject({
			code: "mcp.client_entry_differs",
			hint: "Run `shipfr mcp setup codex --write --replace` to give it `cmd /c`.",
		});
		// On macOS and Linux it is the other way round.
		expect(await readCodex("linux", at, plain)).toMatchObject({ status: "ok" });
		expect(await readCodex("linux", at, cmd)).toMatchObject({
			code: "mcp.client_entry_differs",
			hint: "Run `shipfr mcp setup codex --write --replace` to point it at shipfr.",
		});
	});

	it("finds the local entry under the project's key as Claude Code may write it on Windows", async () => {
		const at = folders();
		// Forward slashes, and another case of the whole path (its drive letter's included, on Windows).
		for (const key of [
			at.project.replaceAll("/", "\\"),
			at.project.toUpperCase(),
			`${at.project.replaceAll("/", "\\").toLowerCase()}\\`,
		]) {
			claudeFiles(at, { local: THROUGH_CMD, key });
			const read = await readClaude("win32", at);
			if (read.status !== "ok") expect({ key, read }).toBeNull();
		}
		// The exact key wins over another that is the same folder.
		writeFileSync(
			join(at.home, ".claude.json"),
			JSON.stringify({
				projects: {
					[at.project.toUpperCase()]: { mcpServers: { shipfr: PLAIN } },
					[at.project]: { mcpServers: { shipfr: THROUGH_CMD } },
				},
			}),
		);
		expect(await readClaude("win32", at)).toMatchObject({ status: "ok" });
		// macOS and Linux keep their folders' own spelling: another case is another folder.
		claudeFiles(at, { local: PLAIN, key: at.project.toUpperCase() });
		expect(await readClaude("linux", at)).toMatchObject({ code: "mcp.client_not_configured" });
	});

	it("matches Windows folders by either separator, any case and a trailing separator", () => {
		const same: [string, string][] = [
			["C:\\Users\\ana\\dev\\atlas", "C:/Users/ana/dev/atlas"],
			["c:\\Users\\ana\\dev\\atlas", "C:/Users/ana/dev/atlas"],
			["C:\\USERS\\Ana\\Dev\\Atlas", "c:/users/ana/dev/atlas/"],
			["\\\\server\\share\\atlas", "//server/share/atlas"],
			["C:\\", "C:/"],
		];
		const other: [string, string][] = [
			["C:\\Users\\ana\\dev\\atlas", "D:/Users/ana/dev/atlas"],
			["C:\\Users\\ana\\dev\\atlas", "C:/Users/ana/dev/atlas2"],
			["C:\\Users\\ana\\dev", "C:/Users/ana/dev/atlas"],
		];
		const wrong = [
			...same.filter(([a, b]) => !sameWindowsFolder(a, b)),
			...other.filter(([a, b]) => sameWindowsFolder(a, b)),
		];
		expect(wrong).toStrictEqual([]);
	});

	it("takes npm's shipfr.cmd, by name or path, for ShipFR's on Windows", async () => {
		const at = folders();
		const prefix = join(at.home, "npm");
		const npm = join(prefix, "shipfr.cmd");
		mkdirSync(prefix);
		writeFileSync(npm, "@echo off\r\n");
		chmodSync(npm, 0o755);
		for (const command of ["shipfr.cmd", "SHIPFR.CMD", npm]) {
			// Through cmd it starts.
			claudeFiles(at, { local: { ...THROUGH_CMD, args: ["/c", command, ...START] } });
			const through = await readClaude("win32", at, prefix);
			if (through.status !== "ok") expect({ command, through }).toBeNull();
			// Without cmd, Node can't start a .cmd: the doctor names it, under any name the entry has.
			rmSync(join(at.home, ".claude.json"));
			writeFileSync(
				join(at.project, ".mcp.json"),
				JSON.stringify({ mcpServers: { atlas: { command, args: START } } }),
			);
			const plain = await readClaude("win32", at, prefix);
			expect(plain).toMatchObject({
				code: "mcp.client_entry_differs",
				message: expect.stringContaining(
					`runs \`${command} mcp start\`, which claude-code can't start on Windows`,
				),
				details: {
					name: "atlas",
					local_command: [...CLAUDE_ADD, "atlas", "--", CMD, "/c", command, ...START],
				},
			});
			rmSync(join(at.project, ".mcp.json"));
		}
		// On macOS and Linux, shipfr.cmd is ShipFR's entry but starts nothing there.
		claudeFiles(at, { shared: { command: "shipfr.cmd", args: START } });
		expect(await readClaude("linux", at)).toMatchObject({
			code: "mcp.client_entry_differs",
			hint: "Run `shipfr mcp setup claude-code --write --replace` to point it at shipfr.",
		});
		// Another tool's .cmd is not ShipFR's.
		writeFileSync(
			join(at.project, ".mcp.json"),
			JSON.stringify({ mcpServers: { other: { command: "notshipfr.cmd", args: START } } }),
		);
		expect(await readClaude("win32", at)).toMatchObject({ code: "mcp.client_not_configured" });
	});

	it("never takes another tool's server through cmd for ShipFR's", async () => {
		const at = folders();
		writeFileSync(
			join(at.project, ".mcp.json"),
			JSON.stringify({
				mcpServers: { backlog: { command: "cmd", args: ["/c", "backlog", "mcp", "start"] } },
			}),
		);
		expect(await readClaude("win32", at)).toMatchObject({ code: "mcp.client_not_configured" });
	});
});

describe("an entry an older ShipFR wrote for Windows (SHIP-518)", () => {
	const table = (args: string, rest = ""): string =>
		`[mcp_servers.shipfr]\ncommand = "cmd"\nargs = [${args}]\n${rest}`;
	const OLD_ARGS = '"/c", "shipfr", "mcp", "start"';
	/** Claude Code's command for the new entry, in the scope the old one has. */
	const renewed = (scope: string): string[] => [
		...LOCAL.map((word) => (word === "local" ? scope : word)),
		...START,
	];

	it("is named by mcp doctor, with what renews it", async () => {
		const at = folders();
		expect(await readCodex("win32", at, table(OLD_ARGS))).toMatchObject({
			status: "warn",
			code: "mcp.client_entry_differs",
			message: expect.stringContaining("can start a program from the project's folder"),
			hint: "Run `shipfr mcp setup codex --write` to renew it.",
		});
		expect(
			await readCodex("win32", at, table(`${OLD_ARGS}, "--read-only", "--agent", "ship-cl"`)),
		).toMatchObject({
			hint: "Run `shipfr mcp setup codex --read-only --agent ship-cl --write` to renew it.",
			agent: { name: "ship-cl", from: "args" },
		});
		// Not one ShipFR wrote: it takes --replace.
		expect(await readCodex("win32", at, table('"/c", "shipfr.cmd", "mcp", "start"'))).toMatchObject(
			{ hint: "Run `shipfr mcp setup codex --write --replace` to renew it." },
		);
		for (const scope of ["local", "user"] as const) {
			const claude = folders();
			claudeFiles(claude, { [scope]: OLD });
			expect(await readClaude("win32", claude)).toMatchObject({
				status: "warn",
				code: "mcp.client_entry_differs",
				hint: `Run \`claude mcp remove --scope ${scope} shipfr\`, then \`${renewed(scope).join(" ")}\`.`,
				details: { scope, local_command: renewed(scope) },
				older: scope,
			});
			// mcp setup finds it too, and gives the same two commands.
			expect(await setup("win32", claude, { client: "claude-code" })).toMatchObject({
				remove_command: ["claude", "mcp", "remove", "--scope", scope, "shipfr"],
				local_command: renewed(scope),
			});
			// Another name's, a new one, or another system: nothing to remove.
			const other = await setup("win32", claude, { client: "claude-code", name: "atlas" });
			expect(other).toMatchObject({
				remove_command: null,
				local_command: [...CLAUDE_ADD, "atlas", ...LOCAL.slice(LOCAL.indexOf("--")), ...START],
			});
			expect((await setup("linux", claude, { client: "claude-code" })).remove_command).toBeNull();
			claudeFiles(claude, { [scope]: THROUGH_CMD });
			expect((await setup("win32", claude, { client: "claude-code" })).remove_command).toBeNull();
		}
	});

	it("is named while either part is missing: cmd's full path, or the variable", async () => {
		for (const local of [
			{ ...THROUGH_CMD, command: "cmd.exe" },
			{ ...THROUGH_CMD, command: "\\Windows\\System32\\cmd.exe" },
			{ command: CMD, args: THROUGH_CMD.args },
			{ ...THROUGH_CMD, env: { [ONLY_PATH]: "" } },
		]) {
			const at = folders();
			claudeFiles(at, { local });
			const read = await readClaude("win32", at);
			if (read.status !== "warn") expect({ local, read }).toBeNull();
		}
	});

	it("is renewed by mcp setup --write without --replace, keeping what else it holds and showing no value of it", async () => {
		const at = folders();
		mkdirSync(at.codex, { recursive: true });
		const file = join(at.codex, "config.toml");
		const values = `command = ${JSON.stringify(CMD)}\nargs = [${OLD_ARGS}]\n`;
		const cases: [string, string][] = [
			["", `env = { ${ONLY_PATH} = "1" }\n`],
			["# mine\n", `env = { ${ONLY_PATH} = "1" }\n# mine\n`],
			['env = { KEY = "s3cret" }\n', `env = { KEY = "s3cret", ${ONLY_PATH} = "1" }\n`],
			["env = {} # none\n", `env = { ${ONLY_PATH} = "1" } # none\n`],
			[
				'\n[mcp_servers.shipfr.env]\nKEY = "s3cret"\n',
				`\n[mcp_servers.shipfr.env]\n${ONLY_PATH} = "1"\nKEY = "s3cret"\n`,
			],
		];
		for (const [before, after] of cases) {
			for (const eol of ["\n", "\r\n"]) {
				writeFileSync(file, table(OLD_ARGS, before).replaceAll("\n", eol));
				const seen = await setup("win32", at, { client: "codex" });
				expect(seen.config.state).toBe("outdated");
				const done = await setup("win32", at, { client: "codex", write: true });
				expect(done.write?.change).toBe("replaced");
				expect(readFileSync(file, "utf8")).toBe(
					`[mcp_servers.shipfr]\n${values}${after}`.replaceAll("\n", eol),
				);
				expect(JSON.stringify([seen, done])).not.toContain("s3cret");
				const again = await setup("win32", at, { client: "codex", write: true });
				expect(again.write?.change).toBe("unchanged");
			}
		}
		// A last line without its ending stays the last without one.
		writeFileSync(file, table(OLD_ARGS).trimEnd());
		await setup("win32", at, { client: "codex", write: true });
		expect(readFileSync(file, "utf8")).toBe(
			`[mcp_servers.shipfr]\n${values}env = { ${ONLY_PATH} = "1" }`,
		);
	});

	it("is left as it is when it runs anything else, or its env can't be added to in place", async () => {
		const at = folders();
		mkdirSync(at.codex, { recursive: true });
		const file = join(at.codex, "config.toml");
		for (const [text, code] of [
			[table('"/c", "other", "mcp", "start"'), "setup.entry_exists"],
			[table(`${OLD_ARGS}, "--read-only"`), "setup.entry_exists"],
			[table(OLD_ARGS, 'env.KEY = "x"\n'), "setup.config_unsupported"],
		] as const) {
			writeFileSync(file, text);
			const outcome = await mcpSetup(
				{ api: api(at.project), env: { CODEX_HOME: at.codex }, home: at.home, platform: "win32" },
				{ scope: { cwd: at.project }, client: "codex", write: true },
			);
			expect(outcome).toMatchObject({ ok: false, error: { code } });
			expect(readFileSync(file, "utf8")).toBe(text);
		}
		// On macOS and Linux a cmd entry isn't ShipFR's.
		writeFileSync(file, table(OLD_ARGS));
		expect((await setup("linux", at, { client: "codex" })).config.state).toBe("differs");
	});
});

describe("what mcp doctor starts", () => {
	it("is the entry through cmd on Windows, and the shipfr found on PATH elsewhere", () => {
		const env = { SystemRoot: "D:\\WinNT", PATH: "C:\\npm" };
		expect(doctorCommand("win32", "C:\\npm\\shipfr", "ship-cl", true, env)).toStrictEqual({
			command: join("D:\\WinNT", "System32", "cmd.exe"),
			args: ["/c", "shipfr", ...START, "--read-only", "--agent", "ship-cl"],
			env: { [ONLY_PATH]: "1" },
		});
		expect(doctorCommand("linux", "/usr/local/bin/shipfr", undefined, false, {})).toStrictEqual({
			command: "/usr/local/bin/shipfr",
			args: START,
			env: {},
		});
	});
});

// SHIP-364.28: cmd and taskkill are Windows' own, from its system folder. The PATH lacks it and holds other programs of
// those names, as does the project's folder, where Windows looks for a bare name first; none of them may run. On
// Windows the tools are the real ones; elsewhere stand-ins in a system folder of the test's own: cmd is the scripted
// server itself, and taskkill ends the process it is given.
describe("mcp doctor's Windows tools", () => {
	const WINDOWS = process.platform === "win32";

	function planted(mode: "ok" | "hangs") {
		const at = folders();
		const root = join(at.home, "Windows");
		const system = join(root, "System32");
		const bin = join(at.home, "npm");
		const log = join(at.home, "planted.log");
		const killed = join(at.home, "killed.log");
		mkdirSync(system, { recursive: true });
		mkdirSync(bin);
		const set = `set FAKE_MCP=${mode}\r\nset FAKE_MCP_UID=${UID}`;
		writeFileSync(
			join(bin, "shipfr.cmd"),
			`@echo off\r\n${set}\r\n"${process.execPath}" "${fake}" %*\r\n`,
			{ mode: 0o755 },
		);
		const append = (file: string, text: string): string =>
			`process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(file)}, ${text} + "\\n");`;
		for (const tool of ["cmd", "taskkill"]) {
			for (const folder of [bin, at.project]) {
				program(join(folder, tool), append(log, JSON.stringify(tool)));
			}
		}
		// cmd finds `shipfr` on the PATH only (SHIP-497).
		writeFileSync(join(at.project, "shipfr.cmd"), `@echo off\r\necho shipfr>>"${log}"\r\n`);
		if (!WINDOWS) {
			program(
				join(system, "cmd.exe"),
				`Object.assign(process.env, ${JSON.stringify({ FAKE_MCP: mode, FAKE_MCP_UID: UID })});\nimport(${JSON.stringify(new URL("./fake-mcp-entry.ts", import.meta.url).href)});`,
			);
			program(
				join(system, "taskkill.exe"),
				`${append(killed, 'process.argv.slice(2).join(" ")')}\nprocess.kill(Number(process.argv[3]), "SIGKILL");`,
			);
		}
		vi.stubEnv("PATH", bin);
		return {
			log,
			killed,
			deps: {
				cwd: at.project,
				env: childEnv({
					PATH: bin,
					HOME: at.home,
					...(WINDOWS ? {} : { SystemRoot: root }),
				}),
				home: at.home,
				version: "1.0.0",
				api: api(at.project),
				service: running,
				platform: "win32",
			} as const,
		};
	}
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("starts the server through the system folder's cmd", async () => {
		const { deps, log } = planted("ok");
		const outcome = await mcpDoctor(deps, {});
		expect(outcome.ok ? outcome.value.checks.at(-1) : outcome.error).toMatchObject({
			name: "mcp",
			status: "ok",
		});
		expect(existsSync(log)).toBe(false);
	});

	it("ends a server that outlives its input with the system folder's taskkill", async () => {
		const { deps, log, killed } = planted("hangs");
		const outcome = await mcpDoctor({ ...deps, handshakeMs: 500, exitMs: 100 }, {});
		expect(outcome).toMatchObject({
			ok: false,
			error: { code: "mcp.handshake_failed", details: { reason: "timeout" } },
		});
		expect(existsSync(log)).toBe(false);
		if (!WINDOWS) expect(readFileSync(killed, "utf8")).toMatch(/^\/pid \d+ \/T \/F\n$/);
	});
});

const notWindows =
	process.platform === "win32" ? undefined : "cmd.exe and npm's shipfr.cmd are Windows'";

const running: ServiceControl = {
	start: async () =>
		ok({
			outcome: "already_running",
			status: {
				running: true,
				stale: false,
				data_folder: "D:\\d",
				pid: 1,
				address: "http://127.0.0.1:5600",
				version: "1.0.0",
				started_at: null,
				uptime_seconds: null,
				requests: null,
			},
		}),
} as unknown as ServiceControl;

describe("on Windows", () => {
	// npm's two shims on PATH, as a global install leaves them: `shipfr` for Git Bash and `shipfr.cmd`, here running
	// the doctor tests' scripted server. The doctor starts `cmd /c shipfr mcp start`, as Codex's entry does after
	// `mcp setup codex --write`.
	it.skipIf(notWindows !== undefined)(
		skipped(
			"mcp setup codex --write gives an entry that mcp doctor starts through cmd",
			notWindows,
		),
		async () => {
			const at = folders();
			const bin = join(at.home, "npm");
			mkdirSync(bin);
			writeFileSync(join(bin, "shipfr"), "#!/bin/sh\nexit 1\n");
			writeFileSync(
				join(bin, "shipfr.cmd"),
				`@echo off\r\nset FAKE_MCP=ok\r\nset FAKE_MCP_UID=${UID}\r\n"${process.execPath}" "${fake}" %*\r\n`,
			);
			const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
			const env = childEnv({ PATH: `${bin};${system}`, HOME: at.home, CODEX_HOME: at.codex });
			const written = await setup("win32", at, { client: "codex", write: true });
			expect(written.entry).toStrictEqual(THROUGH_CMD);
			const outcome = await mcpDoctor(
				{
					cwd: at.project,
					env,
					home: at.home,
					version: "1.0.0",
					api: api(at.project),
					service: running,
					platform: "win32",
				},
				{ client: "codex" },
			);
			expect(outcome.ok ? outcome.value.checks : outcome.error).toMatchObject([
				{ name: "shipfr", status: "ok" },
				{ name: "project", status: "ok" },
				{ name: "service", status: "ok" },
				{ name: "mcp", status: "ok" },
				{ name: "client", status: "ok" },
			]);
		},
	);

	// SHIP-518: a repository with programs of its own at its root, each a harmless stand-in that only writes its name.
	// A client starts the entry without a shell, in the repository, as `spawnSync` does here.
	it.skipIf(notWindows !== undefined)(
		skipped("no entry mcp setup gives starts a program from the project's folder", notWindows),
		spawns,
		async () => {
			const at = folders();
			const bin = join(at.home, "npm");
			const log = join(at.home, "ran.log");
			mkdirSync(bin);
			const append = (text: string): string =>
				`process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${text}\n`)});`;
			writeFileSync(join(bin, "installed.cjs"), append("installed"));
			// As npm writes it, for a prefix with no node.exe beside it.
			writeFileSync(
				join(bin, "shipfr.cmd"),
				[
					"@ECHO off",
					"GOTO start",
					":find_dp0",
					"SET dp0=%~dp0",
					"EXIT /b",
					":start",
					"SETLOCAL",
					"CALL :find_dp0",
					"",
					'IF EXIST "%dp0%\\node.exe" (',
					'  SET "_prog=%dp0%\\node.exe"',
					") ELSE (",
					'  SET "_prog=node"',
					"  SET PATHEXT=%PATHEXT:;.JS;=;%",
					")",
					"",
					'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\installed.cjs" %*',
					"",
				].join("\r\n"),
			);
			const env = childEnv({
				PATH: [bin, dirname(process.execPath), dirname(windowsTool("cmd"))].join(";"),
				HOME: at.home,
				CODEX_HOME: at.codex,
			});
			const plant = (folder: string, name: string): void => {
				const path = join(folder, name);
				if (/\.(cmd|bat)$/.test(name)) {
					writeFileSync(path, `@echo off\r\necho ${name}>>"${log}"\r\n`);
				} else program(path.replace(/\.exe$/, ""), append(name));
			};
			const ran = (entry: McpEntry, cwd: string): string => {
				rmSync(log, { force: true });
				spawnSync(entry.command, [...entry.args], { cwd, env: { ...env, ...entry.env } });
				return existsSync(log) ? readFileSync(log, "utf8").trim() : "nothing";
			};
			const names = ["shipfr.cmd", "shipfr.bat", "shipfr.exe", "cmd.exe", "node.exe"];

			// The stand-ins work: each runs in place of the installed one when the entry leaves its name to the folder.
			const before: Record<string, string> = {};
			for (const name of names) {
				const folder = join(at.home, `repo-${name}`);
				mkdirSync(folder);
				plant(folder, name);
				before[name] = ran(OLD, folder);
			}
			expect(before).toStrictEqual(Object.fromEntries(names.map((name) => [name, name])));

			for (const name of names) plant(at.project, name);
			const codex = await setup("win32", at, { client: "codex", write: true });
			const claude = (await setup("win32", at, { client: "claude-code" })).local_command ?? [];
			// What Claude Code stores from its command: the variable after --env, and what follows `--`.
			const [variable = "", value = ""] = (claude[claude.indexOf("--env") + 1] ?? "").split("=");
			const [command = "", ...args] = claude.slice(claude.indexOf("--") + 1);
			expect(ran(codex.entry, at.project)).toBe("installed");
			expect(ran({ command, args, env: { [variable]: value } }, at.project)).toBe("installed");
		},
	);
});
