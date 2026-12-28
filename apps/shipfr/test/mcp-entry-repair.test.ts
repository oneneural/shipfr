import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { McpClientName, McpSetupInput, Outcome, ShipfrApi } from "@shipfr/contracts";
import { readClientConfig, serversAt } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { program } from "../../../test/program.ts";
import { spawns } from "../../../test/timeouts.ts";
import { claudeCodeFolders, readMcpClient } from "../src/mcp-clients.ts";
import { commandLine } from "../src/mcp-entry-repair.ts";
import { mcpSetup } from "../src/mcp-setup.ts";
import { failed, machine, success } from "./harness.ts";
import { CMD, CMD_ENV, ONLY_PATH } from "./windows-entry.ts";

// SHIP-679, SHIP-672: whoever follows a hint of the doctors or `mcp setup` keeps what they had set on the entry:
// whether its agent may write, its profile, its actor and its data folder. Each hint is pasted into a shell, its
// commands are applied, and the entry is read again.

type M = ReturnType<typeof machine>;
type Fields = Readonly<Record<string, unknown>>;
type Scope = "project" | "local" | "user";

const WINDOWS = process.platform === "win32";
const START = ["mcp", "start"];
/** Made up: a value no answer may hold. */
const KEY = "MADE-UP-KEY-123";
/** `${text}`, as a client's file writes a variable. */
const ref = (text: string): string => `\${${text}}`;

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

function api(path: string): ShipfrApi {
	return {
		showProject: async () => ok({ uid: "u", key: "ATL", name: "Atlas", path, state: "ok" }),
		showAgent: async ({ name }: { name: string }) => ok({ name }),
	} as unknown as ShipfrApi;
}

/** A client's entry for `shipfr`, in the file and scope it stands in. */
interface Place {
	readonly client: McpClientName;
	readonly scope?: Scope;
}

function at(m: M) {
	const project = m.folder("dev/atlas");
	const codex = m.folder("codex");
	const shared = join(project, ".mcp.json");
	const claude = join(m.home, ".claude.json");
	const toml = join(codex, "config.toml");
	const json = (path: string): Record<string, unknown> =>
		existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
	const inClaude = (scope: string, change: (servers: Record<string, unknown>) => void): void => {
		const file = json(claude) as {
			mcpServers?: Record<string, unknown>;
			projects?: Record<string, { mcpServers: Record<string, unknown> }>;
		};
		file.mcpServers ??= {};
		file.projects ??= {};
		file.projects[project] ??= { mcpServers: {} };
		change(scope === "user" ? file.mcpServers : file.projects[project].mcpServers);
		writeFileSync(claude, JSON.stringify(file));
	};
	return {
		m,
		project,
		codex,
		write({ client, scope }: Place, entry: Fields, name = "shipfr"): void {
			if (client === "codex") {
				const env = Object.entries((entry.env ?? {}) as Record<string, string>);
				const lines = [
					`[mcp_servers.${JSON.stringify(name)}]`,
					`command = ${JSON.stringify(entry.command)}`,
					`args = ${JSON.stringify(entry.args)}`,
				];
				if (env.length > 0) {
					lines.push(`env = { ${env.map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(", ")} }`);
				}
				writeFileSync(toml, `${lines.join("\n")}\n`);
			} else if (scope === "project") {
				writeFileSync(shared, JSON.stringify({ mcpServers: { [name]: entry } }));
			} else {
				inClaude(scope ?? "local", (servers) => {
					servers[name] = entry;
				});
			}
		},
		/** The entry the client starts: Claude Code's own scopes go before and after the project's file. */
		async entry(client: McpClientName, name = "shipfr"): Promise<Fields> {
			if (client === "codex") {
				const file = await readClientConfig(toml, "toml");
				if (!file.ok) throw new Error(file.error.message);
				return (serversAt(file.value.value, ["mcp_servers"])?.[name] ?? {}) as Fields;
			}
			const own = json(claude) as {
				mcpServers?: Record<string, Fields>;
				projects?: Record<string, { mcpServers?: Record<string, Fields> }>;
			};
			const file = json(shared) as { mcpServers?: Record<string, Fields> };
			return (
				own.projects?.[project]?.mcpServers?.[name] ??
				file.mcpServers?.[name] ??
				own.mcpServers?.[name] ??
				{}
			);
		},
		/** `claude mcp add` and `claude mcp remove`, as Claude Code 2.1.358 changes its file. */
		claude(argv: readonly string[]): void {
			const [mcp, verb, ...rest] = argv;
			const env: Record<string, string> = {};
			let scope = "local";
			let i = 0;
			for (; rest[i]?.startsWith("--") && rest[i] !== "--"; i += 2) {
				const value = rest[i + 1] ?? "";
				if (rest[i] === "--scope") scope = value;
				else if (rest[i] === "--env") env[value.split("=")[0] ?? ""] = value.replace(/^[^=]*=/, "");
				else throw new Error(`claude: unknown option ${rest[i]}`);
			}
			const [name = "", dashes, command, ...args] = rest.slice(i);
			if (mcp !== "mcp" || !["add", "remove"].includes(verb ?? "")) throw new Error(argv.join(" "));
			inClaude(scope, (servers) => {
				if (verb === "remove") {
					if (servers[name] === undefined || dashes !== undefined) throw new Error(argv.join(" "));
					delete servers[name];
					return;
				}
				if (servers[name] !== undefined || dashes !== "--") throw new Error(argv.join(" "));
				servers[name] = { type: "stdio", command, args, env };
			});
		},
		/** `shipfr mcp setup` with these words, on `platform`. */
		async shipfr(argv: readonly string[], platform: NodeJS.Platform): Promise<void> {
			const [mcp, verb, client, ...rest] = argv;
			if (mcp !== "mcp" || verb !== "setup") throw new Error(argv.join(" "));
			const input: Record<string, unknown> = { client };
			for (let i = 0; i < rest.length; i += 1) {
				const word = rest[i] ?? "";
				if (["--read-only", "--write", "--replace"].includes(word)) {
					input[word.slice(2).replace("-", "_")] = true;
				} else if (["--agent", "--actor", "--name"].includes(word)) {
					i += 1;
					input[word.slice(2)] = rest[i];
				} else throw new Error(`shipfr: unknown word ${word}`);
			}
			const outcome = await setup(this, platform, input as Omit<McpSetupInput, "scope">);
			if (!outcome.ok) throw new Error(`${outcome.error.message} ${outcome.error.hint}`);
		},
	};
}

type At = ReturnType<typeof at>;

function setup(on: At, platform: NodeJS.Platform, input: Omit<McpSetupInput, "scope">) {
	const { m, project, codex } = on;
	return mcpSetup(
		{ api: api(project), env: { CODEX_HOME: codex }, home: m.home, platform },
		{ scope: { cwd: project }, ...input },
	);
}

function read(on: At, platform: NodeJS.Platform, client: McpClientName, env: Fields = {}) {
	const { m, project, codex } = on;
	const deps = { home: m.home, env: { CODEX_HOME: codex, ...env }, platform, cwd: project };
	return readMcpClient(
		deps as Parameters<typeof readMcpClient>[0],
		client,
		client === "codex"
			? null
			: claudeCodeFolders(project, { root: project, written: project, checkout: "registered" }),
	);
}

/** The commands a hint gives, each in its own backticks. */
function commandsOf(hint: string): string[] {
	return [...hint.matchAll(/`((?:shipfr|claude) [^`]+)`/g)].map(([, command = ""]) => command);
}

/** A command's words by the rule cmd and PowerShell share: double quotes hold anything but what either reads in them. */
function windowsWords(command: string): string[] {
	expect(command).not.toMatch(/[$%^&|<>`“”„]/);
	return [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, bare]) => quoted ?? bare ?? "");
}

/** A command's words as sh reads them, of what ShipFR writes: bare characters, single quotes and `\\'`. */
function shWords(command: string): string[] {
	const word = /(?:'[^']*'|\\'|[\w@%+=:,./-])+/g;
	expect(command.replace(word, "").trim(), command).toBe("");
	return (command.match(word) ?? []).map((text) =>
		text.replace(
			/'([^']*)'|\\(')/g,
			(_, quoted?: string, escaped?: string) => quoted ?? escaped ?? "",
		),
	);
}

/**
 * The words each program gets when a command is pasted: from sh on macOS and Linux; on Windows from both cmd and
 * PowerShell, which must agree. Another system's commands are read here by its shells' own rule.
 */
function pasted(m: M, command: string, platform: NodeJS.Platform): string[] {
	const words = platform === "win32" ? windowsWords(command) : shWords(command);
	if ((platform === "win32") !== WINDOWS) return words;
	const bin = m.folder("paste-bin");
	const log = join(bin, "log");
	const script = (name: string): string =>
		`process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]) + "\\n");`;
	for (const name of ["shipfr", "claude"]) program(join(bin, name), script(name));
	const system = process.env.SystemRoot ?? "C:\\Windows";
	const shells: [string, string[], boolean][] = WINDOWS
		? [
				[
					join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
					["-NoProfile", "-NonInteractive", "-Command", command],
					false,
				],
				[join(system, "System32", "cmd.exe"), ["/d", "/s", "/c", `"${command}"`], true],
			]
		: [["/bin/sh", ["-c", command], false]];
	const PATH = [bin, ...(WINDOWS ? [join(system, "System32")] : ["/usr/bin", "/bin"])];
	const seen = shells.map(([shell, args, verbatim]) => {
		writeFileSync(log, "");
		const ran = spawnSync(shell, args, {
			env: childEnv({ PATH: PATH.join(delimiter), HOME: m.home }),
			encoding: "utf8",
			windowsHide: true,
			windowsVerbatimArguments: verbatim,
		});
		const lines = readFileSync(log, "utf8").trim().split("\n");
		// One program, once: nothing of the file became a second command.
		expect({ lines: lines.length, stderr: ran.stderr }, command).toStrictEqual({
			lines: 1,
			stderr: "",
		});
		return JSON.parse(lines[0] ?? "[]") as string[];
	});
	// The real shells read what the rule says, so a case of another system is judged as its own shell would.
	for (const each of seen) expect(each).toStrictEqual(words);
	return words;
}

/** Pastes every command of a hint, in order. */
async function follow(on: At, hint: string, platform: NodeJS.Platform): Promise<void> {
	const commands = commandsOf(hint);
	expect(commands, hint).not.toHaveLength(0);
	for (const command of commands) {
		const [name, ...argv] = pasted(on.m, command, platform);
		if (name === "claude") on.claude(argv);
		else await on.shipfr(argv, platform);
	}
}

/** What the person set on an entry, read here by hand rather than by the code under test. */
function settings(entry: Fields): Record<string, unknown> {
	const args = (entry.args ?? []) as string[];
	const env = (entry.env ?? {}) as Record<string, string>;
	const after = (flag: string): string | undefined =>
		args.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1) ??
		(args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
	return {
		readOnly:
			args.join(" ").split(" ").includes("--read-only") ||
			!["", "0"].includes(env.SHIPFR_READ_ONLY ?? ""),
		agent: after("--agent") ?? env.SHIPFR_AGENT,
		actor: after("--actor") ?? env.SHIPFR_ACTOR,
		home: env.SHIPFR_HOME,
		projects: env.SHIPFR_PROJECTS_HOME,
	};
}

const codex: Place = { client: "codex" };
const shared: Place = { client: "claude-code", scope: "project" };
const local: Place = { client: "claude-code", scope: "local" };
const user: Place = { client: "claude-code", scope: "user" };

/** Claude Code's command for an entry on Windows, up to what follows `mcp start`. */
const addWindows = (scope: string, env = ""): string =>
	`claude mcp add --env ${ONLY_PATH}=1 ${env}--scope ${scope} shipfr -- ${CMD} /c shipfr mcp start`;
const SHELL = " to give it `cmd /c`.";
const POINT = " to point it at shipfr.";
const RENEW = " to renew it.";

interface Case {
	readonly title: string;
	readonly on: Place;
	readonly entry: Fields;
	/** The hint's end: another program's starts with a warning not to start it. */
	readonly hint: string;
}

const WIN: readonly Case[] = [
	{
		title: "Codex's without cmd, read-only under a profile",
		on: codex,
		entry: { command: "shipfr", args: [...START, "--read-only", "--agent", "claude-1"] },
		hint: `Run \`shipfr mcp setup codex --read-only --agent claude-1 --write --replace\`${SHELL}`,
	},
	{
		title: "Codex's older one, every option, the rest in its env",
		on: codex,
		entry: {
			command: "cmd",
			args: ["/c", "shipfr", ...START, "--read-only", "--agent=reviewer", "--actor", "Jane Doe"],
			env: { SHIPFR_HOME: "D:\\ship", API_KEY: KEY },
		},
		hint: `Run \`shipfr mcp setup codex --read-only --agent reviewer --actor "Jane Doe" --write --replace\`${RENEW}`,
	},
	{
		title: "Codex's older one as ShipFR wrote it",
		on: codex,
		entry: { command: "cmd", args: ["/c", "shipfr", ...START, "--read-only", "--agent", "a-1"] },
		hint: `Run \`shipfr mcp setup codex --read-only --agent a-1 --write\`${RENEW}`,
	},
	{
		title: "Codex's older one, read-only by its env, which stays",
		on: codex,
		entry: {
			command: "cmd",
			args: ["/c", "shipfr", ...START],
			env: { SHIPFR_READ_ONLY: "1", SHIPFR_AGENT: "reviewer", SHIPFR_ACTOR: "Jane Doe" },
		},
		hint: `Run \`shipfr mcp setup codex --write\`${RENEW}`,
	},
	{
		title: "Claude Code's older one with its settings in its env",
		on: user,
		entry: {
			command: "cmd",
			args: ["/c", "shipfr", ...START],
			env: { SHIPFR_HOME: "D:\\ship", SHIPFR_AGENT: "reviewer" },
		},
		hint: `Run \`claude mcp remove --scope user shipfr\`, then \`${addWindows("user", "--env SHIPFR_HOME=D:\\ship ")} --agent reviewer\`.`,
	},
	{
		title: "Claude Code's older one with --agent=<name> and an actor with a space",
		on: local,
		entry: {
			command: "cmd",
			args: ["/c", "shipfr", ...START, "--agent=reviewer", "--read-only", "--actor", "Jane Doe"],
		},
		hint: `Run \`claude mcp remove --scope local shipfr\`, then \`${addWindows("local")} --read-only --agent reviewer --actor "Jane Doe"\`.`,
	},
	{
		title: "Claude Code's older one, read-only by its env in another case, and folders with spaces",
		on: local,
		entry: {
			command: "cmd",
			args: ["/c", "shipfr", ...START],
			env: {
				shipfr_read_only: "yes",
				SHIPFR_READ_ONLY: "1",
				SHIPFR_HOME: "D:\\My Ship",
				SHIPFR_PROJECTS_HOME: "D:\\My Work",
				SHIPFR_ACTOR: "Jane Doe",
			},
		},
		hint: `Run \`claude mcp remove --scope local shipfr\`, then \`${addWindows("local", '--env "SHIPFR_HOME=D:\\My Ship" --env "SHIPFR_PROJECTS_HOME=D:\\My Work" ')} --read-only --actor "Jane Doe"\`.`,
	},
	{
		title: "Claude Code's own without cmd",
		on: local,
		entry: {
			command: "shipfr",
			args: [...START, "--read-only"],
			env: { SHIPFR_HOME: "D:\\ship" },
		},
		hint: `Run \`claude mcp remove --scope local shipfr\`, then \`${addWindows("local", "--env SHIPFR_HOME=D:\\ship ")} --read-only\`.`,
	},
];

const POSIX: readonly Case[] = [
	{
		title: "the shared file's through npx, read-only",
		on: shared,
		entry: { command: "npx", args: ["-y", "shipfr", ...START, "--read-only"] },
		hint: `Run \`shipfr mcp setup claude-code --read-only --write --replace\`${POINT}`,
	},
	{
		title: "the shared file's through npx, whose env stays",
		on: shared,
		entry: {
			command: "npx",
			args: ["-y", "shipfr", ...START, "--agent=reviewer"],
			env: { SHIPFR_READ_ONLY: "1", SHIPFR_HOME: "/srv/ship", API_KEY: KEY },
		},
		hint: `Run \`shipfr mcp setup claude-code --agent reviewer --write --replace\`${POINT}`,
	},
	{
		title: "one whose whole command line is one word",
		on: shared,
		entry: { command: "sh", args: ["-c", "shipfr mcp start --read-only"] },
		hint: `Run \`shipfr mcp setup claude-code --read-only --write --replace\`${POINT}`,
	},
	{
		title: "one that takes --read-only before mcp",
		on: codex,
		entry: { command: "npx", args: ["shipfr", "--read-only", ...START, "--actor=Jane Doe"] },
		hint: `Run \`shipfr mcp setup codex --read-only --actor 'Jane Doe' --write --replace\`${POINT}`,
	},
	{
		title: "one that writes: it stays one, whatever its actor is called",
		on: codex,
		entry: { command: "npx", args: ["shipfr", ...START, "--actor", "read-only"] },
		hint: `Run \`shipfr mcp setup codex --actor read-only --write --replace\`${POINT}`,
	},
	{
		title: "a person's own in Claude Code, renewed in its scope",
		on: user,
		entry: {
			command: "npx",
			args: ["-y", "shipfr", ...START, "--read-only"],
			env: { SHIPFR_HOME: "/srv/my ship", SHIPFR_AGENT: "reviewer", SHIPFR_ACTOR: "Jane O'Doe" },
		},
		hint: "Run `claude mcp remove --scope user shipfr`, then `claude mcp add --env 'SHIPFR_HOME=/srv/my ship' --scope user shipfr -- shipfr mcp start --read-only --agent reviewer --actor 'Jane O'\\''Doe'`.",
	},
	{
		title: "a person's own, its variables unexpanded",
		on: local,
		entry: {
			command: "npx",
			args: ["shipfr", ...START, "--agent", ref("WHO")],
			env: { SHIPFR_HOME: `${ref("HOME")}/ship`, SHIPFR_READ_ONLY: "true" },
		},
		hint: `Run \`claude mcp remove --scope local shipfr\`, then \`claude mcp add --env 'SHIPFR_HOME=${ref("HOME")}/ship' --scope local shipfr -- shipfr mcp start --read-only --agent '${ref("WHO")}'\`.`,
	},
	{
		title: "an entry for Windows' cmd",
		on: codex,
		entry: {
			command: CMD,
			args: ["/c", "shipfr", ...START, "--read-only", "--agent", "a-1"],
			env: CMD_ENV,
		},
		hint: `Run \`shipfr mcp setup codex --read-only --agent a-1 --write --replace\`${POINT}`,
	},
];

describe.each([
	["win32", WIN],
	[WINDOWS ? "linux" : process.platform, POSIX],
] as const)("a hint for an entry on %s", (platform, cases) => {
	it.each(cases)("keeps what the person set: $title", spawns, async ({ on, entry, hint }) => {
		const here = at(machine());
		here.write(on, entry);
		const before = settings(await here.entry(on.client));
		const said = await read(here, platform, on.client);
		expect(said).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
		// Another program's starts with not to start it.
		expect(said.hint?.replace(/^Don't let .*? build\. /, "")).toBe(hint);
		expect(JSON.stringify(said)).not.toContain(KEY);
		await follow(here, said.hint ?? "", platform);
		const after = await here.entry(on.client);
		expect(settings(after)).toStrictEqual(before);
		const again = await read(here, platform, on.client);
		expect(again, JSON.stringify(after)).toMatchObject({ status: "ok" });
	});

	it("names what it leaves out, a variable by its name", async () => {
		const here = at(machine());
		const program = platform === "win32" ? "cmd" : "npx";
		const args = [platform === "win32" ? "/c" : "-y", "shipfr", ...START];
		const entry = {
			type: "stdio",
			command: program,
			args: [...args, "--read-only", "--token", KEY],
			env: {
				API_KEY: KEY,
				SHIPFR_HOME: platform === "win32" ? "D:\\ship" : "/srv/ship",
				SHIPFR_RUNNER: KEY,
			},
			cwd: KEY,
		};
		here.write(local, entry);
		const said = await read(here, platform, "claude-code");
		expect(said.hint).toContain(
			" That leaves out API_KEY of its env, SHIPFR_RUNNER of its env, other words of its args and cwd: set again what you need.",
		);
		expect(said.details.leaves_out).toStrictEqual([
			"env.API_KEY",
			"env.SHIPFR_RUNNER",
			"args",
			"cwd",
		]);
		expect(JSON.stringify(said)).not.toContain(KEY);
		// `mcp setup` keeps the env and the other keys: only its args lose words.
		here.write(codex, entry);
		const kept = await read(here, platform, "codex");
		expect(kept.hint).toContain(
			" That leaves out other words of its args: set again what you need.",
		);
		expect(kept.details.leaves_out).toStrictEqual(["args"]);
	});

	it("names a data folder that ShipFR refuses instead of carrying it on", async () => {
		const here = at(machine());
		// Through npx on Windows too: an entry that starts ShipFR itself is told to write the folder out instead.
		const [command = "", ...args] = [...(platform === "win32" ? ["cmd", "/c"] : []), "npx", "-y"];
		const entry = { command, args: [...args, "shipfr", ...START], env: { SHIPFR_HOME: "~/ship" } };
		here.write(local, entry);
		const said = await read(here, platform, "claude-code");
		expect(said.hint).toContain("SHIPFR_HOME of its env");
		expect(said.hint).toContain("before");
		expect(said.hint).not.toContain("~/ship");
		expect(said.details.leaves_out).toStrictEqual(["env.SHIPFR_HOME"]);
	});

	it("says to add an agent or a data folder it can't carry before the client starts again", async () => {
		const here = at(machine());
		const lead = platform === "win32" ? ["cmd", "/c"] : ["npx", "-y"];
		const [command, ...args] = [...lead, "shipfr", ...START];
		const env = { SHIPFR_HOME: platform === "win32" ? "D:\\a`b" : "/a`b", API_KEY: KEY };
		here.write(local, { command, args: [...args, "--agent", "a`b"], env });
		const own = await read(here, platform, "claude-code");
		expect(own.hint).toContain(
			" That leaves out --agent and SHIPFR_HOME of its env: add them by hand before you start claude-code again. It also leaves out API_KEY of its env: set again what you need.",
		);
		here.write(codex, { command, args: [...args, "--agent", "No Such Name"] });
		const kept = await read(here, platform, "codex");
		expect(kept.hint).toContain(
			" That leaves out --agent: add it by hand before you start codex again.",
		);
	});

	it("names what a whole command line sets, and keeps a read-only one read-only", async () => {
		const add = "add it by hand before you start codex again.";
		for (const [command, args, readOnly, left] of [
			["env", ["SHIPFR_HOME=/srv/x", "shipfr", ...START], false, `SHIPFR_HOME of its args: ${add}`],
			["env", ["SHIPFR_READ_ONLY=1", "shipfr", ...START], true, null],
			["env", ["SHIPFR_READ_ONLY=0", "shipfr", ...START], false, null],
			["sh", ["-c", "shipfr mcp start --read-only --agent a-1"], true, `--agent: ${add}`],
			[
				"sh",
				["-c", "SHIPFR_AGENT=a-1 shipfr mcp start"],
				false,
				`SHIPFR_AGENT of its args: ${add}`,
			],
			["sh", ["-c", "shipfr mcp start --verbose"], false, "other words of its args: set"],
			["npx", ["shipfr", "--project", "ATL", ...START], false, "other words of its args: set"],
			["npx", ["-y", "shipfr@latest", ...START], false, null],
		] as const) {
			const here = at(machine());
			here.write(codex, { command, args });
			const { hint } = await read(here, platform, "codex");
			const line = [command, ...args].join(" ");
			expect([line, commandsOf(hint ?? "")[0]?.includes("--read-only")]).toStrictEqual([
				line,
				readOnly,
			]);
			if (left === null)
				expect([line, hint]).toStrictEqual([line, expect.not.stringContaining("leaves out")]);
			else expect(hint).toContain(` That leaves out ${left}`);
			expect(hint).not.toContain("/srv/x");
		}
	});

	it("takes nothing over from another program that only has ShipFR's name, and says which it is", async () => {
		const other = {
			command: "npx",
			args: ["other-server", "--read-only", "--agent", "a-1"],
			env: { SHIPFR_HOME: "/srv/other", API_KEY: KEY },
		};
		for (const [place, what] of [
			[codex, "args"],
			[shared, "args"],
			[local, "settings"],
		] as const) {
			const here = at(machine());
			here.write(place, other);
			const said = await read(here, platform, place.client);
			expect(said.hint).toContain(
				` It runs another program, \`npx ... --read-only --agent a-1\`: none of its ${what} carry over, so the new entry can write unless you add --read-only.`,
			);
			const commands = commandsOf(said.hint ?? "").join("\n");
			expect(commands).not.toMatch(/--read-only|--agent|SHIPFR_HOME/);
			// Asked for by the person, it is ShipFR's own option.
			const asked = said.repair?.({ read_only: true }) ?? "";
			expect(commandsOf(asked).at(-1)).toContain("--read-only");
			expect(asked).not.toContain("can write");
		}
	});

	it("shows no name from the file that could pass for a command", async () => {
		const here = at(machine());
		const evil = "X`, then `claude mcp add x -- id";
		const lead = platform === "win32" ? ["cmd", "/c"] : ["npx", "-y"];
		const [command, ...args] = [...lead, "shipfr", ...START];
		here.write(local, { command, args, env: { [evil]: "1", [`${evil} `]: "2" }, [evil]: 1 });
		const said = await read(here, platform, "claude-code");
		expect(said.hint).toContain(
			" That leaves out other variables of its env and other keys of it: set again what you need.",
		);
		expect(said.hint).not.toContain("-- id");
		expect(commandsOf(said.hint ?? "")).toHaveLength(2);
	});

	it("never makes an option or a second command of the file's text", spawns, async () => {
		const bad = [
			"-x",
			"--write",
			"",
			"a`id`",
			"a\nb",
			"a\u202eb",
			...(platform === "win32"
				? ["a&calc", "a%PATH%", "a$(calc)", 'a"b', "a^b", "a|b", "a\\"]
				: []),
		];
		const fine =
			platform === "win32"
				? ["a;b", "a'b", "a,b(c)", ".x", "...", "a@b"]
				: ["a;id", "$(id)", "a&&b", "'"];
		const first = platform === "win32" ? ["cmd", "/c", "shipfr"] : ["npx", "shipfr"];
		const [command, ...lead] = first;
		for (const place of [codex, local]) {
			for (const actor of [...bad, ...fine]) {
				const here = at(machine());
				here.write(place, { command, args: [...lead, ...START, "--actor", actor, "--read-only"] });
				const said = await read(here, platform, place.client);
				const hint = said.hint ?? "";
				// Through Windows' cmd such a word is another command already: the entry isn't ShipFR's.
				const named = hint.includes("That leaves out --actor: set again");
				if (named !== bad.includes(actor)) expect({ actor, hint }).toBeNull();
				await follow(here, hint, platform);
				const after = settings(await here.entry(place.client));
				expect(after, actor).toMatchObject({
					readOnly: true,
					actor: bad.includes(actor) ? undefined : actor,
				});
			}
		}
		for (const name of ["x; id", "--write", "a b", "x`id`"]) {
			const here = at(machine());
			here.write(shared, { command: "shipfr", args: [...START, "--read-only"] }, name);
			here.write(local, { command: "shipfr.cmd", args: ["mcp"] }, name);
			const said = await read(here, platform, "claude-code");
			if (said.status === "warn") expect(commandsOf(said.hint ?? ""), name).toStrictEqual([]);
			expect(JSON.stringify(said.hint)).not.toContain("id");
		}
	});
});

describe("the doctor with --read-only", () => {
	it.each([
		["linux", codex, "`shipfr mcp setup codex --read-only --agent claude-1 --write --replace`"],
		[
			"linux",
			shared,
			"`shipfr mcp setup claude-code --read-only --agent claude-1 --write --replace`",
		],
		[
			"linux",
			local,
			"`claude mcp remove --scope local shipfr`, then `claude mcp add --scope local shipfr -- shipfr mcp start --read-only --agent claude-1`",
		],
	] as const)("adds it on %s and keeps the profile: %o", async (platform, place, commands) => {
		const here = at(machine());
		here.write(place, { command: "shipfr", args: [...START, "--agent", "claude-1"] });
		const said = await read(here, platform, place.client);
		expect(said).toMatchObject({ status: "ok" });
		expect(said.repair?.({ read_only: true })).toBe(`Run ${commands}.`);
	});
});

describe("mcp setup over an entry with settings of its own", () => {
	it("refuses ShipFR's own read-only entry, saying that it is and what --replace would change", async () => {
		const here = at(machine());
		const config = join(here.codex, "config.toml");
		here.write(codex, { command: "shipfr", args: [...START, "--read-only"] });
		const refused = await setup(here, "linux", { client: "codex", write: true });
		expect(refused).toMatchObject({
			ok: false,
			error: {
				code: "setup.entry_exists",
				message: `${config} already has ShipFR's own entry shipfr, read-only: it runs \`shipfr mcp start --read-only\`.`,
				hint: "Run `shipfr mcp setup codex --read-only --write` to keep its --read-only. What you ran, with --replace, drops it, and then its agent can write.",
				details: {
					current: { command: "shipfr", args: [...START, "--read-only"] },
					wanted: { command: "shipfr", args: START },
					keep: { read_only: true, leaves_out: [] },
				},
			},
		});
		if (refused.ok) throw new Error("not refused");
		await follow(here, refused.error.hint ?? "", "linux");
		expect(settings(await here.entry("codex"))).toMatchObject({ readOnly: true });
	});

	it("gives a command that --write takes on Windows, where the entry needs cmd too", async () => {
		const here = at(machine());
		here.write(codex, { command: "shipfr", args: [...START, "--read-only"] });
		const refused = await setup(here, "win32", { client: "codex", write: true });
		if (refused.ok) throw new Error("not refused");
		expect(refused.error.message).toContain("ShipFR's own entry shipfr, read-only");
		expect(refused.error.hint).toMatch(
			/^Run `shipfr mcp setup codex --read-only --write --replace` to keep its --read-only\./,
		);
		await follow(here, refused.error.hint ?? "", "win32");
		expect(await here.entry("codex")).toMatchObject({
			command: CMD,
			args: ["/c", "shipfr", ...START, "--read-only"],
		});
	});

	it("says it of another program's too, and of a profile and an actor", async () => {
		const here = at(machine());
		here.write(shared, { command: "npx", args: ["-y", "shipfr", ...START, "--read-only"] });
		const refused = await setup(here, "linux", { client: "claude-code", write: true });
		expect(refused.ok ? null : refused.error).toMatchObject({
			message: expect.stringContaining(
				"already has an MCP server named shipfr, read-only, that runs something else: `npx ... shipfr mcp start --read-only`.",
			),
			hint: "Run `shipfr mcp setup claude-code --read-only --write --replace` to keep its --read-only. What you ran, with --replace, drops it, and then its agent can write.",
		});
		here.write(codex, {
			command: "shipfr",
			args: [...START, "--agent", "a-1", "--actor", "Jo Do"],
		});
		const profile = await setup(here, "linux", { client: "codex", write: true, read_only: true });
		expect(profile.ok ? null : profile.error).toMatchObject({
			message: expect.stringContaining("ShipFR's own entry shipfr, with settings of its own"),
			hint: "Run `shipfr mcp setup codex --read-only --agent a-1 --actor 'Jo Do' --write --replace` to keep its --agent and --actor. What you ran, with --replace, drops them.",
		});
		// Another program's options aren't ShipFR's: it is named, and none is kept.
		here.write(shared, { command: "npx", args: ["other-server", "--read-only"] });
		const other = await setup(here, "linux", { client: "claude-code", write: true });
		expect(other.ok ? null : other.error.hint).toBe(
			"Add --replace to give it ShipFR's command and args, or choose another --name. It runs another program, `npx ... --read-only`: none of its args carry over, so the new entry can write unless you add --read-only.",
		);
		// Asked for: nothing is lost, and the refusal is the plain one.
		const asked = { client: "codex", write: true, agent: "b-2", actor: "Al" } as const;
		const plain = await setup(here, "linux", asked);
		expect(plain.ok ? null : plain.error.hint).toMatch(/^Add --replace to give it/);
	});

	it("warns when --replace takes --read-only away, and not when its env still has it", async () => {
		const here = at(machine());
		here.write(codex, { command: "shipfr", args: [...START, "--read-only"] });
		const replaced = await setup(here, "linux", { client: "codex", write: true, replace: true });
		expect(replaced).toMatchObject({
			ok: true,
			value: { write: { change: "replaced" }, keep: { read_only: true } },
			warnings: [
				{
					code: "setup.write_access",
					message: expect.stringContaining(
						"was read-only, and now its agent can write. Run `shipfr mcp setup codex --read-only --write --replace` to make it read-only again.",
					),
				},
			],
		});
		const env = { SHIPFR_READ_ONLY: "1" };
		here.write(codex, { command: "shipfr", args: [...START, "--read-only"], env });
		expect(
			await setup(here, "linux", { client: "codex", write: true, replace: true }),
		).toMatchObject({ ok: true, warnings: [] });
	});

	it("gives Claude Code's command on Windows from the entry it has, naming what it leaves out", async () => {
		const here = at(machine());
		const args = ["/c", "shipfr", ...START, "--read-only"];
		const env = { SHIPFR_HOME: "D:\\ship", API_KEY: KEY };
		const renewed = [
			...["claude", "mcp", "add", "--env", `${ONLY_PATH}=1`, "--env", "SHIPFR_HOME=D:\\ship"],
			...["--scope", "local", "shipfr", "--", CMD, "/c", "shipfr", ...START, "--read-only"],
		];
		// An older ShipFR's, and one that is right.
		for (const [entry, remove] of [
			[{ command: "cmd", args, env }, ["claude", "mcp", "remove", "--scope", "local", "shipfr"]],
			[{ command: CMD, args, env: { ...env, ...CMD_ENV } }, null],
		] as const) {
			here.write(local, entry);
			const given = await setup(here, "win32", { client: "claude-code" });
			expect(given).toMatchObject({
				ok: true,
				value: {
					remove_command: remove,
					local_command: renewed,
					local_leaves_out: ["env.API_KEY"],
				},
			});
			expect(JSON.stringify(given)).not.toContain(KEY);
		}
	});

	it("takes an --actor, and none that a shell or the entry would read in another way", async () => {
		const here = at(machine());
		const written = await setup(here, "linux", { client: "codex", write: true, actor: "Jane Doe" });
		expect(written).toMatchObject({
			ok: true,
			value: { entry: { args: [...START, "--actor", "Jane Doe"] } },
		});
		for (const [platform, actor] of [
			["linux", "-x"],
			["linux", "a\nb"],
			["win32", "a&calc"],
		] as const) {
			expect(await setup(here, platform, { client: "codex", actor })).toMatchObject({
				ok: false,
				error: { code: "invalid_input", details: { field: "actor" } },
			});
		}
	});
});

describe("shipfr itself", () => {
	it("prints the command that keeps a read-only entry, and never one that drops it", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		await m.run(["project", "add"], atlas);
		const file = join(m.home, ".codex", "config.toml");
		mkdirSync(dirname(file));
		const run = (...words: string[]) => m.run(["mcp", "setup", "codex", ...words], atlas);
		await run("--read-only", "--actor", "Jane Doe", "--write");
		const before = readFileSync(file, "utf8");
		expect(before).toContain('"mcp", "start", "--read-only", "--actor", "Jane Doe"');
		const shown = await run();
		expect(shown.stdout).toContain(
			"Codex already has an entry named shipfr, and it is read-only. To give it ShipFR's command and keep its settings:",
		);
		const actor = WINDOWS ? '"Jane Doe"' : "'Jane Doe'";
		expect(shown.stdout).toContain(
			`    shipfr mcp setup codex --read-only --actor ${actor} --write\n`,
		);
		expect(shown.stdout).not.toContain("codex mcp add");
		const json = success<{ keep: { command: string[] } }>(await run("--json"));
		const { command } = json.data.keep;
		expect(command[0]).toBe("shipfr");
		const refused = failed(await run("--write", "--json"));
		expect(refused.error.hint).toContain(
			`\`${commandLine(command, process.platform)}\` to keep its --read-only and --actor.`,
		);
		expect((await m.run(command.slice(1), atlas)).stdout).toContain("Nothing changed.");
		expect(readFileSync(file, "utf8")).toBe(before);
	});
});
