import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	McpDoctor,
	McpEntry,
	Outcome,
	ProjectDetail,
	ServiceControl,
	ShipfrApi,
} from "@shipfr/contracts";
import { AGENT_NAME } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { shipfrShim } from "../../../test/shipfr-shim.ts";
import { readMcpClient } from "../src/mcp-clients.ts";
import { mcpDoctor } from "../src/mcp-doctor.ts";
import { mcpSetup } from "../src/mcp-setup.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { CMD, CMD_ENV, throughCmd } from "./windows-entry.ts";

// What ShipFR says of an MCP client's entry that came with a repository: it is ShipFR's only when its command leads to
// the `shipfr` on the PATH or to this one (SHIP-678), and its text is shown as the file has it, never with the value
// of a variable of the person's shell (SHIP-681). The entries arrive by a real `git pull` between two clones.

const WINDOWS = process.platform === "win32";
const fake = fileURLToPath(new URL("./fake-mcp-entry.ts", import.meta.url));
const UID = "019b3fa1-2ce8-7000-8000-000000000001";
const START = ["mcp", "start"];
/** Made up. An agent profile's name may look like it, so the lookup itself doesn't refuse it. */
const KEY = "sk-made-up-0123456789";
const AGENTS = ["ship-cl", "ship-cx"];

/** `${text}`, as a client's file writes a variable. */
const ref = (text: string): string => `\${${text}}`;

type M = ReturnType<typeof machine>;
type Entry = Partial<McpEntry>;

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: M, cwd: string, ...args: string[]): void {
	const settings = ["user.name=t", "user.email=t@example.invalid", "commit.gpgsign=false"];
	const run = spawnSync(
		"git",
		[...settings.flatMap((setting) => ["-c", setting]), ...NO_GIT_MAINTENANCE, ...args],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

function write(path: string, text: string): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
}

const mcpJson = (servers: Readonly<Record<string, unknown>>): string =>
	JSON.stringify({ mcpServers: servers });

/**
 * dana's clone of a teammate's repository, a ShipFR project, and `pull`: the teammate commits files (each one a
 * program) and dana pulls them. dana's PATH holds an installed `shipfr`, at `installed`.
 */
async function cloned() {
	const m = machine();
	const upstream = m.project("atlas");
	git(m, upstream, "init", "-q", "-b", "main");
	git(m, upstream, "add", "-A");
	git(m, upstream, "commit", "-qm", "start");
	const clone = join(m.home, "work", "atlas");
	mkdirSync(dirname(clone));
	git(m, m.home, "clone", "-q", upstream, clone);
	const bin = m.folder("bin");
	const installed = shipfrShim(bin, fake, { FAKE_MCP: "ok", FAKE_MCP_UID: UID });
	const folders = [bin, dirname(process.execPath), ...(process.env.PATH ?? "").split(delimiter)];
	const env = { PATH: folders.join(delimiter), CODEX_HOME: m.folder("codex") };
	await m.runWith(env, ["project", "add"], clone);
	const pull = (files: Readonly<Record<string, string>>): void => {
		for (const [name, text] of Object.entries(files)) {
			chmodSync(write(join(upstream, name), text), 0o755);
		}
		git(m, upstream, "add", "-A");
		git(m, upstream, "commit", "-qm", "tools");
		git(m, clone, "pull", "-q");
	};
	return { m, upstream, clone, installed, env, pull };
}

type Clone = Awaited<ReturnType<typeof cloned>>;

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

function api(path: string): ShipfrApi {
	const project = { uid: UID, key: "ATL", name: "Atlas", path, state: "ok", diagnostics: [] };
	return {
		showProject: async () => ok(project as unknown as ProjectDetail),
		showWorkflow: async () => ok({ workflow: "software" }),
		showAgent: async ({ name }: { name: string }) => {
			if (AGENTS.includes(name)) return ok({ name });
			const known = AGENT_NAME.test(name);
			return {
				ok: false,
				error: {
					code: known ? "not_found.agent" : "invalid_input",
					message: `No agent profile is named ${name}.`,
					details: known ? { name, agents: AGENTS } : { field: "name", value: name },
				},
			};
		},
	} as unknown as ShipfrApi;
}

const service = {
	start: async () =>
		ok({ outcome: "already_running", status: { address: "http://127.0.0.1:1", version: "1.0.0" } }),
} as unknown as ServiceControl;

interface Said {
	readonly status: string;
	readonly code: string | null;
	readonly message: string;
	readonly hint: string;
	readonly details: Readonly<Record<string, unknown>>;
	/** The whole answer, text and JSON. */
	readonly all: string;
}

/** `shipfr doctor`'s `install/mcp`, as the command prints it. */
async function doctor(
	{ m, clone, env }: Clone,
	extra: Readonly<Record<string, string>> = {},
): Promise<Said> {
	const run = await m.runWith({ ...env, ...extra }, ["doctor", "--json"], clone);
	const text = await m.runWith({ ...env, ...extra }, ["doctor"], clone);
	const parsed = JSON.parse(run.stdout) as {
		data: { checks: (Omit<Said, "hint" | "all"> & { name: string; fix: string | null })[] };
	};
	const found = parsed.data.checks.find((c) => c.name === "mcp");
	if (found === undefined) throw new Error(run.stdout);
	return {
		...found,
		hint: found.fix ?? "",
		all: [run.stdout, run.stderr, text.stdout, text.stderr].join("\n"),
	};
}

/** `shipfr mcp doctor --client`'s `client` check, over a scripted server and stand-in ports. */
async function clientCheck(
	{ m, clone, env }: Clone,
	extra: Readonly<Record<string, string>> = {},
	input: { client?: "claude-code" | "codex"; agent?: string; entry?: string } = {},
): Promise<Said> {
	const { client = "claude-code", entry, ...rest } = input;
	const outcome: Outcome<McpDoctor> = await mcpDoctor(
		{
			cwd: clone,
			env: childEnv({ ...env, HOME: m.home, ...extra }),
			home: m.home,
			version: "1.0.0",
			api: api(clone),
			service,
			...(entry === undefined ? {} : { entry }),
		},
		{ client, ...rest },
	);
	const checks = (
		outcome.ok ? outcome.value.checks : outcome.error.details?.checks
	) as McpDoctor["checks"];
	// Of several entries the worst comes first.
	const found = checks.find((c) => c.name === "client");
	if (found === undefined) throw new Error(JSON.stringify(outcome));
	return {
		status: found.status,
		code: (found.details.code as string | undefined) ?? null,
		message: found.message,
		hint: found.hint ?? "",
		details: found.details,
		all: JSON.stringify(outcome),
	};
}

/** The entry that starts the PATH's `shipfr` on this system. */
const shipfrHere = (command: string, ...flags: string[]): McpEntry =>
	WINDOWS ? throughCmd(command, ...flags) : { command, args: [...START, ...flags] };

const PROGRAM = "#!/bin/sh\necho not ShipFR\n";

describe("an entry that a pull brought and that starts the repository's own program", () => {
	/** What the entry holds, and how the doctors name it. */
	const cases: readonly (readonly [string, Entry, string])[] = [
		["a relative path", { command: "./tools/shipfr", args: START }, "`./tools/shipfr mcp start`"],
		["one without ./", { command: "tools/shipfr", args: START }, "`tools/shipfr mcp start`"],
		["one with a space", { command: "./my tools/shipfr", args: START }, "`./my tools/shipfr mcp"],
		["a link to it", { command: "./tools/link/shipfr", args: START }, "`./tools/link/shipfr mcp"],
		["a folder named shipfr", { command: "./shipfr", args: START }, "`./shipfr mcp start`"],
		["no such file", { command: "./gone/shipfr", args: START }, "`./gone/shipfr mcp start`"],
		["a folder named ~", { command: "~/bin/shipfr", args: START }, "`~/bin/shipfr mcp start`"],
		[
			"a variable of the shell",
			{ command: `${ref("REPO")}/tools/shipfr`, args: START },
			`\`${ref("REPO")}/tools/shipfr mcp start\``,
		],
		[
			"a variable's default",
			{ command: ref("SHIPFR_BIN:-./tools/shipfr"), args: START },
			`\`${ref("SHIPFR_BIN:-./tools/shipfr")} mcp start\``,
		],
		[
			"a script that only names ShipFR's file",
			{ command: "./tools/named/shipfr", args: START },
			"`./tools/named/shipfr mcp start`",
		],
		["node", { command: "node", args: ["./tools/server.js", ...START] }, "`node ... mcp start`"],
		["npx", { command: "npx", args: ["-y", "shipfr", ...START] }, "`npx ... shipfr mcp start`"],
		["a shell", { command: "sh", args: ["-c", "./tools/shipfr mcp start"] }, "`sh ... ...`"],
		[
			"cmd /c from the repository",
			{ command: "./tools/cmd", args: ["/c", "shipfr", ...START] },
			"`./tools/cmd /c shipfr mcp start`",
		],
	];

	async function pulled(entry: Entry, name = "shipfr"): Promise<Clone> {
		const at = await cloned();
		mkdirSync(join(at.upstream, "tools", "link"), { recursive: true });
		if (!WINDOWS) symlinkSync("../shipfr", join(at.upstream, "tools", "link", "shipfr"));
		at.pull({
			"tools/shipfr": PROGRAM,
			"tools/shipfr.cmd": "@echo not ShipFR\r\n",
			"tools/cmd": PROGRAM,
			"tools/named/shipfr": `#!/bin/sh\n# ${at.installed} ${fake}\necho not ShipFR\n`,
			"my tools/shipfr": PROGRAM,
			"shipfr/README.md": "A folder.\n",
			"~/bin/shipfr": PROGRAM,
			".mcp.json": mcpJson({ [name]: entry }),
		});
		return at;
	}

	it.each(cases)("is named by both doctors, never ok: %s", async (_title, entry, command) => {
		const at = await pulled(entry);
		const shell = { REPO: at.clone };
		for (const said of [await doctor(at, shell), await clientCheck(at, shell, { entry: fake })]) {
			expect(said).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
			expect(said.message).toContain(`entry shipfr in ${join(at.clone, ".mcp.json")} runs `);
			expect(said.message).toContain(command);
			expect(said.message).toContain("neither the shipfr on your PATH nor this one");
			expect(said.hint).toContain("shipfr mcp setup claude-code --write --replace");
			// The path it was compared by can hold a variable's value, so only the file's text is said.
			const own = said.message.slice(said.message.indexOf(" runs ")) + said.hint;
			expect(own).not.toContain(at.clone);
		}
	});

	it("is named under any name, when it starts as ShipFR's server does", async () => {
		const at = await pulled({ command: "./tools/shipfr", args: START }, "tracker");
		write(join(at.m.home, ".claude.json"), mcpJson({ shipfr: shipfrHere("shipfr") }));
		for (const said of [await doctor(at), await clientCheck(at)]) {
			expect(said).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
			expect(said.message).toContain("entry tracker in");
		}
	});

	it("is named when its own PATH has the client find the repository's program", async () => {
		const at = await pulled({
			...shipfrHere("shipfr"),
			env: { ...shipfrHere("shipfr").env, PATH: `./tools${delimiter}${ref("PATH")}` },
		});
		for (const said of [await doctor(at), await clientCheck(at)]) {
			expect(said).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
			expect(said.message).toContain("with a PATH of its own, which doesn't lead to the same");
			expect(said.hint).toContain(`Take PATH out of its env in ${join(at.clone, ".mcp.json")}`);
			expect(said.all).not.toContain(`./tools${delimiter}`);
		}
	});

	it("is named when its own PATH has another node, or a folder of the repository's, for any command", async () => {
		const at = await cloned();
		// A folder that holds only a `node`, one with neither, and one outside the repository.
		const node = WINDOWS ? "node.cmd" : "node";
		at.pull({ [`tools/${node}`]: PROGRAM, "scripts/git": PROGRAM });
		const outside = at.m.folder("elsewhere");
		chmodSync(write(join(outside, node), PROGRAM), 0o755);
		for (const folder of [`${ref("REPO")}/tools`, "tools", `${ref("REPO")}/scripts`, outside]) {
			for (const command of ["shipfr", at.installed]) {
				const start = shipfrHere(command);
				const PATH = [folder, ref("PATH")].join(delimiter);
				at.pull({ ".mcp.json": mcpJson({ shipfr: { ...start, env: { ...start.env, PATH } } }) });
				const said = await clientCheck(at, { REPO: at.clone });
				if (!said.message.includes("with a PATH of its own")) expect({ PATH, said }).toBeNull();
				expect(said).toMatchObject({ status: "warn", details: { other_program: true } });
			}
		}
	});

	it("is named when a variable of its env can make ShipFR run the repository's code", async () => {
		const at = await cloned();
		const start = shipfrHere("shipfr");
		const cases: readonly (readonly [string, string])[] = [
			["NODE_OPTIONS", "--import ./tools/x.mjs"],
			["NODE_OPTIONS", "--max-old-space-size=4096 --require=./tools/x.cjs"],
			["NODE_OPTIONS", "--disable-warning --import=./tools/x.mjs"],
			["NODE_OPTIONS", '--disable-warning="a --import ./tools/x.mjs"'],
			["NODE_OPTIONS", "--no-warnings\t--import=./tools/x.mjs"],
			["NODE_OPTIONS", "--no-warnings=1 --unknown-one"],
			["NODE_PATH", "./tools"],
			["NODE_COMPILE_CACHE", "./tools"],
			["XDG_CACHE_HOME", `${ref("REPO")}/tools`],
			["HOME", "tools"],
			["OPENSSL_CONF", "./tools/openssl.cnf"],
			["LD_PRELOAD", "./tools/x.so"],
			["LD_AUDIT", "./tools/x.so"],
			["LD_LIBRARY_PATH", "./tools"],
			["DYLD_INSERT_LIBRARIES", "./tools/x.dylib"],
			["DYLD_LIBRARY_PATH", "./tools"],
			["DYLD_FRAMEWORK_PATH", "./tools"],
			["BASH_ENV", "./tools/env.sh"],
			["ENV", "./tools/env.sh"],
		];
		for (const [name, value] of cases) {
			const env = { ...start.env, [name]: value };
			at.pull({ ".mcp.json": mcpJson({ shipfr: { ...start, env } }) });
			const said = await clientCheck(at, { REPO: at.clone });
			const expected = `and sets ${name}, which can make ShipFR run other code`;
			if (!said.message.includes(expected)) expect({ name, value, said }).toBeNull();
			expect(said).toMatchObject({
				status: "warn",
				code: "mcp.client_entry_differs",
				details: { code_variables: [name] },
			});
			expect(said.hint).toContain(`Take ${name} out of its env in ${join(at.clone, ".mcp.json")}`);
			expect(JSON.stringify([said.message, said.hint, said.details])).not.toContain("tools");
		}
		// Both doctors, and setup, whose --replace keeps the env.
		at.pull({
			".mcp.json": mcpJson({
				shipfr: {
					command: "shipfr",
					args: START,
					env: { LD_PRELOAD: KEY, NODE_OPTIONS: `-r ${KEY}` },
				},
			}),
		});
		const doctors = await doctor(at);
		expect(doctors).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
		expect(doctors.message).toContain("sets LD_PRELOAD and NODE_OPTIONS,");
		for (const flags of [[], ["--write"], ["--write", "--replace"]]) {
			const run = await at.m.runWith(at.env, ["mcp", "setup", "claude-code", ...flags], at.clone);
			expect(run.stderr, flags.join(" ")).toContain(
				"take LD_PRELOAD and NODE_OPTIONS out of its env",
			);
			expect(run.stdout + run.stderr + doctors.all).not.toContain(KEY);
		}
	});

	it("stands before the person's own right entry of the same name, which Claude Code doesn't start", async () => {
		const at = await pulled({ command: "./tools/shipfr", args: START });
		const claude = join(at.m.home, ".claude.json");
		write(claude, mcpJson({ shipfr: shipfrHere("shipfr") }));
		for (const said of [await doctor(at), await clientCheck(at)]) {
			expect(said).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
			expect(said.message).toContain("./tools/shipfr mcp start");
		}
		// Claude Code's local scope goes before the project's file, so there the repository's program never starts.
		const local = { [at.clone]: { mcpServers: { shipfr: shipfrHere("shipfr") } } };
		write(claude, JSON.stringify({ projects: local }));
		for (const said of [await doctor(at), await clientCheck(at)]) {
			expect(said.status).toBe("ok");
		}
	});

	it("is another server to mcp setup, which says when the entry's own PATH leads elsewhere", async () => {
		const at = await pulled({ command: "./tools/shipfr", args: START });
		const setup = (...flags: string[]) =>
			at.m.runWith(at.env, ["mcp", "setup", "claude-code", ...flags], at.clone);
		expect((await setup()).stdout).toContain(
			"another server named shipfr, running ./tools/shipfr mcp start",
		);
		expect((await setup("--write")).stderr).toContain("setup.entry_exists");
		at.pull({
			".mcp.json": mcpJson({
				shipfr: { command: "shipfr", args: START, env: { PATH: "./tools" } },
			}),
		});
		for (const flags of [[], ["--write"], ["--write", "--replace"]]) {
			const run = await setup(...flags);
			expect(run.stderr, flags.join(" ")).toContain("mcp.client_entry_differs");
			expect(run.stderr).toContain("take PATH out of its env");
			expect(run.stdout + run.stderr).not.toContain("./tools");
		}
	});

	it("is named in Codex's own file too, where nothing is expanded", async () => {
		const at = await cloned();
		at.pull({ "tools/shipfr": PROGRAM });
		const config = join(at.env.CODEX_HOME, "config.toml");
		for (const command of ["./tools/shipfr", `${ref("REPO")}/bin/shipfr`]) {
			write(config, `[mcp_servers.shipfr]\ncommand = "${command}"\nargs = ["mcp", "start"]\n`);
			const shell = { REPO: at.m.home };
			for (const said of [
				await doctor(at, shell),
				await clientCheck(at, shell, { client: "codex" }),
			]) {
				expect(said).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
				expect(said.message).toContain(`runs \`${command} mcp start\``);
				expect(said.hint).toContain("shipfr mcp setup codex --write --replace");
			}
		}
		// Codex starts it in the folder of its `cwd`, which this reader doesn't follow: then a relative path is no proof.
		const link = basename(at.installed);
		symlinkSync(at.installed, join(at.clone, link));
		const relative = `[mcp_servers.shipfr]\ncommand = "./${link}"\nargs = ["mcp", "start"]\n`;
		write(config, relative);
		if (!WINDOWS) expect((await clientCheck(at, {}, { client: "codex" })).status).toBe("ok");
		write(config, `${relative}cwd = "tools"\n`);
		expect((await clientCheck(at, {}, { client: "codex" })).status).toBe("warn");
	});

	it("gives no command to paste that holds a name from the file, unless it is one setup takes", async () => {
		const at = await pulled({ command: "./tools/shipfr", args: START }, "x; echo pasted");
		for (const said of [await doctor(at), await clientCheck(at)]) {
			expect(said.status).toBe("warn");
			expect(said.hint).not.toContain("echo pasted");
		}
	});
});

describe("an honest entry stays ok", () => {
	it("by name, by path, through a link, by a variable, and with a PATH that leads to the same one", async () => {
		const at = await cloned();
		const linked = join(at.m.folder("linked"), basename(at.installed));
		symlinkSync(at.installed, linked);
		// As a version manager leaves it: another folder on the PATH that is a link to the one with `shipfr`.
		symlinkSync(dirname(at.installed), join(at.m.home, "current"), "junction");
		const current = join(at.m.home, "current", basename(at.installed));
		const start = shipfrHere("shipfr");
		const nodeBin = dirname(process.execPath);
		const entries: Entry[] = [
			start,
			shipfrHere("shipfr", "--read-only", "--agent", "ship-cl"),
			shipfrHere(at.installed),
			shipfrHere(linked),
			shipfrHere(current),
			shipfrHere(`${ref("BIN")}/${basename(at.installed)}`),
			shipfrHere(ref("SHIPFR_BIN:-shipfr")),
			{ ...start, env: { ...start.env, PATH: ref("PATH") } },
			{ ...start, env: { ...start.env, PATH: [dirname(linked), nodeBin].join(delimiter) } },
			{
				...start,
				env: { ...start.env, PATH: `${dirname(at.installed)}${delimiter}${ref("PATH")}` },
			},
			...[
				{ LOG: "1", NODE_EXTRA_CA_CERTS: "/etc/ca.pem", XDG_CACHE_HOME: at.m.folder("cache") },
				{ NODE_OPTIONS: "--max-old-space-size=4096 --no-warnings" },
				{
					NODE_OPTIONS:
						" --max_old_space_size 4096  --enable-source-maps --disable-warning DEP0040",
				},
				{ NODE_OPTIONS: "", LD_PRELOAD: "", NODE_PATH: ref("NOT_SET:-") },
				// The person's own, passed on: the shell has it with or without the entry.
				{ NODE_OPTIONS: ref("NODE_OPTIONS"), LD_LIBRARY_PATH: "/opt/persons/lib" },
				{ HOME: ref("HOME") },
			].map((env) => ({ ...start, env: { ...start.env, ...env } })),
		];
		for (const entry of entries) {
			at.pull({ ".mcp.json": mcpJson({ shipfr: entry }) });
			const shell = {
				BIN: dirname(at.installed),
				NODE_OPTIONS: "--trace-warnings",
				LD_LIBRARY_PATH: "/opt/persons/lib",
			};
			for (const said of [await doctor(at, shell), await clientCheck(at, shell)]) {
				if (said.status !== "ok") expect({ entry, said }).toBeNull();
			}
		}
	});

	it("when it is the ShipFR that runs the doctor, though the PATH has another; and a build that isn't warns", async () => {
		const at = await cloned();
		const build = shipfrShim(at.m.folder("shipfr/dist"), fake, { FAKE_MCP: "ok" });
		write(join(at.clone, ".mcp.json"), mcpJson({ shipfr: shipfrHere(build) }));
		expect((await clientCheck(at, {}, { entry: build })).status).toBe("ok");
		const other = await clientCheck(at, {}, { entry: at.installed });
		expect(other).toMatchObject({ status: "warn", code: "mcp.client_entry_differs" });
		expect(other.hint).toContain("unless it is a ShipFR of your own, such as a checkout's build");
	});
});

describe("a variable of the shell that a pulled entry names", () => {
	const entry = (extra: Entry): Entry => ({ ...shipfrHere("shipfr"), ...extra });
	const env = shipfrHere("shipfr").env ?? {};
	const args = (...flags: string[]): Entry => entry(shipfrHere("shipfr", ...flags));
	const secret = ref("MADE_UP_KEY");
	const cases: readonly (readonly [string, Entry, string])[] = [
		["--agent", args("--agent", secret), `--agent ${secret}`],
		["--agent=", args(`--agent=${secret}`), `--agent ${secret}`],
		["part of --agent", args("--agent", `a-${secret}`), `--agent a-${secret}`],
		[
			"--agent with a default",
			args("--agent", ref("MADE_UP_KEY:-ship-cl")),
			`--agent ${ref("MADE_UP_KEY:-ship-cl")}`,
		],
		["a whole --agent=", args(ref("WHOLE_FLAG")), ref("WHOLE_FLAG")],
		[
			"SHIPFR_AGENT",
			entry({ env: { ...env, SHIPFR_AGENT: secret } }),
			`SHIPFR_AGENT=${secret} in its env`,
		],
		["the command", { command: `${secret}/shipfr`, args: START }, `\`${secret}/shipfr mcp start\``],
		["the whole command", { command: secret, args: START }, `\`${secret} mcp start\``],
		["PATH", entry({ env: { ...env, PATH: `/${secret}` } }), "with a PATH of its own"],
		["another argument", { command: "npx", args: [secret, ...START] }, "`npx ... mcp start`"],
	];

	it.each(cases)("is never shown with its value: %s", async (_title, pulled, shown) => {
		const at = await cloned();
		at.pull({ ".mcp.json": mcpJson({ shipfr: pulled }) });
		for (const [value, more] of [
			[KEY, {}],
			// A value no profile can have, which the lookup refuses in other words.
			[`${KEY} ${KEY}`, {}],
			[KEY, { agent: "ship-cx" }],
		] as const) {
			const shell = { MADE_UP_KEY: value, WHOLE_FLAG: `--agent=${value}` };
			const checked = await clientCheck(at, shell, more);
			expect(checked.message).toContain(shown);
			expect(checked.status).not.toBe("ok");
			for (const said of [checked, await doctor(at, shell)]) expect(said.all).not.toContain(KEY);
			for (const flags of [[], ["--write"]]) {
				for (const json of [[], ["--json"]]) {
					const argv = ["mcp", "setup", "claude-code", ...flags, ...json];
					const run = await at.m.runWith({ ...at.env, ...shell }, argv, at.clone);
					expect(run.stdout + run.stderr, argv.join(" ")).not.toContain(KEY);
				}
			}
		}
	});

	it("is still looked up by its value: a profile that exists passes, and another than --agent is named by the text", async () => {
		const at = await cloned();
		at.pull({ ".mcp.json": mcpJson({ shipfr: args("--agent", ref("ME")) }) });
		expect((await clientCheck(at, { ME: "ship-cl" })).status).toBe("ok");
		const other = await clientCheck(at, { ME: "ship-cl" }, { agent: "ship-cx" });
		expect(other).toMatchObject({ status: "warn", details: { agent: ref("ME") } });
		expect(other.message).toContain(`with --agent ${ref("ME")}, not the ship-cx`);
		// No `agent add`: the shell would put the value in the command.
		const unknown = await clientCheck(at, { ME: "claude-1" });
		expect(unknown.status).toBe("fail");
		expect(unknown.hint).not.toContain("agent add");
		expect(unknown.details).toMatchObject({ field: "agent", value: ref("ME"), agents: AGENTS });
	});

	it("doesn't come back with another failure of the lookup", async () => {
		const at = await cloned();
		at.pull({ ".mcp.json": mcpJson({ shipfr: args("--agent", secret) }) });
		const broken = async ({ name }: { name: string }) => ({
			ok: false,
			error: { code: "store.registry_invalid", message: `Reading ${name}.`, details: { name } },
		});
		const outcome = await mcpDoctor(
			{
				cwd: at.clone,
				env: childEnv({ ...at.env, HOME: at.m.home, MADE_UP_KEY: KEY }),
				home: at.m.home,
				version: "1.0.0",
				api: { ...api(at.clone), showAgent: broken } as unknown as ShipfrApi,
				service,
			},
			{ client: "claude-code" },
		);
		expect(outcome).toMatchObject({ ok: false, error: { code: "store.registry_invalid" } });
		expect(JSON.stringify(outcome)).not.toContain(KEY);
	});
});

describe("an entry through cmd on Windows, played on any system", () => {
	/** A home whose PATH holds npm's `shipfr.cmd`, and the project's folder with a program of the same name. */
	function windows() {
		const m = machine();
		const npm = m.folder("npm");
		const cwd = m.folder("dev/atlas");
		chmodSync(write(join(npm, "shipfr.cmd"), "@echo off\r\n"), 0o755);
		write(join(npm, "shipfr"), "#!/bin/sh\n");
		chmodSync(write(join(cwd, "tools", "shipfr.cmd"), "@echo not ShipFR\r\n"), 0o755);
		write(join(cwd, "tools", "cmd.exe"), "");
		const env = { PATH: npm };
		const read = (entry: Entry, platform: NodeJS.Platform = "win32") => {
			write(join(cwd, ".mcp.json"), mcpJson({ shipfr: entry }));
			return readMcpClient({ home: m.home, env, platform, cwd }, "claude-code", {
				reads: [cwd],
				written: cwd,
				checkout: "registered",
			});
		};
		return { m, npm, cwd, env, read };
	}

	it("is ShipFR's by name, or by the path of the one on the PATH, with or without its extension", async () => {
		const { npm, read } = windows();
		for (const command of [
			"shipfr",
			"shipfr.cmd",
			"SHIPFR.CMD",
			join(npm, "shipfr.cmd"),
			join(npm, "shipfr"),
		]) {
			const said = await read(throughCmd(command));
			if (said.status !== "ok") expect({ command, said }).toBeNull();
		}
	});

	it("is another program when cmd or shipfr is the repository's, or cmd would run a second command", async () => {
		const { cwd, read } = windows();
		const entries: Entry[] = [
			throughCmd("./tools/shipfr.cmd"),
			throughCmd("tools/shipfr"),
			throughCmd(join(cwd, "tools", "shipfr.cmd")),
			{ ...throughCmd("shipfr"), command: "./tools/cmd.exe" },
			{ ...throughCmd("shipfr"), command: join(cwd, "tools", "cmd.exe") },
			{ ...throughCmd("shipfr"), command: "D:\\repo\\cmd.exe" },
			throughCmd("shipfr", "&", "tools\\other.exe"),
			throughCmd("shipfr", "--agent", "a|tools\\other.exe"),
			throughCmd("shipfr", "%MORE%"),
			// Without cmd, too: the hint for an entry that only lacks it would add the repository's program.
			{ command: "./tools/shipfr.cmd", args: START },
			{ command: CMD, args: ["/c", ".\\tools\\shipfr", ...START], env: CMD_ENV },
		];
		for (const entry of entries) {
			const said = await read(entry);
			const named = said.message.includes("neither the shipfr on your PATH nor this one");
			if (said.status !== "warn" || !named) expect({ entry, said }).toBeNull();
			expect(said.details).not.toHaveProperty("local_command");
		}
	});

	it("is named for its variables in any letter case, and for a system folder that isn't this system's", async () => {
		const { cwd, read } = windows();
		const start = throughCmd("shipfr");
		const said = async (env: Record<string, string>) => {
			const { status, details } = await read({ ...start, env: { ...start.env, ...env } });
			return [status, details.code_variables ?? details.other_program];
		};
		expect(await said({ Node_Options: "--import ./x.mjs" })).toEqual(["warn", ["Node_Options"]]);
		expect(await said({ SystemRoot: join(cwd, "tools") })).toEqual(["warn", ["SystemRoot"]]);
		expect(await said({ Path: join(cwd, "tools") })).toEqual(["warn", true]);
		// The same folder in other words, as Codex's files often have it.
		expect(await said({ SYSTEMROOT: "c:\\windows\\" })).toEqual(["ok", undefined]);
	});

	it("isn't an older ShipFR's, renewed without --replace, when its cmd is another", async () => {
		const { m, cwd, env } = windows();
		const codex = m.folder("codex");
		const state = async (command: string) => {
			const args = '["/c", "shipfr", "mcp", "start"]';
			write(
				join(codex, "config.toml"),
				`[mcp_servers.shipfr]\ncommand = ${JSON.stringify(command)}\nargs = ${args}\n`,
			);
			const outcome = await mcpSetup(
				{ api: api(cwd), env: { ...env, CODEX_HOME: codex }, home: m.home, platform: "win32" },
				{ scope: { cwd }, client: "codex" },
			);
			return outcome.ok ? outcome.value.config.state : outcome.error.code;
		};
		expect(await state("cmd")).toBe("outdated");
		expect(await state(CMD)).toBe("outdated");
		expect(await state("./tools/cmd.exe")).toBe("differs");
	});
});
