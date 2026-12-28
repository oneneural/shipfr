import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	McpCheck,
	McpDoctor,
	McpEntry,
	Outcome,
	ProjectDetail,
	ServiceControl,
	ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { shipfrShim } from "../../../test/shipfr-shim.ts";
import { readMcpEntries } from "../src/mcp-clients.ts";
import { type McpDoctorDeps, mcpDoctor } from "../src/mcp-doctor.ts";
import { machine } from "./harness.ts";
import { CMD, throughCmd } from "./windows-entry.ts";

// `mcp doctor --client` answers for every ShipFR entry the client would start, and for a name in several files the one
// the client uses (SHIP-680). Codex puts an entry together from its files, a trusted project's own first (SHIP-702):
// the layouts here are those a real Codex (codex-cli 0.179.0) was tried with, and expect what it did.

const WINDOWS = process.platform === "win32";
const fake = fileURLToPath(new URL("./fake-mcp-entry.ts", import.meta.url));
const UID = "019b3fa1-2ce8-7000-8000-000000000001";
const START = ["mcp", "start"];
const RO = "--read-only";

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

function api(path: string): ShipfrApi {
	const project = { uid: UID, key: "ATL", name: "Atlas", path, state: "ok", diagnostics: [] };
	return {
		showProject: async () => ok(project as unknown as ProjectDetail),
		showWorkflow: async () => ok({ workflow: "software" }),
		showAgent: async ({ name }: { name: string }) => ok({ name }),
	} as unknown as ShipfrApi;
}

const service = {
	start: async () =>
		ok({ outcome: "already_running", status: { address: "http://127.0.0.1:1", version: "1.0.0" } }),
} as unknown as ServiceControl;

/** The entry that starts ShipFR's server on this system. */
const starts = (...flags: string[]): McpEntry =>
	WINDOWS ? throughCmd("shipfr", ...flags) : { command: "shipfr", args: [...START, ...flags] };

const toml = (name: string, entry: Readonly<Record<string, unknown>>): string =>
	`[mcp_servers.${JSON.stringify(name)}]\n${Object.entries(entry)
		.map(([key, value]) =>
			typeof value === "object" && value !== null && !Array.isArray(value)
				? `${key} = { ${Object.entries(value)
						.map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
						.join(", ")} }\n`
				: `${key} = ${JSON.stringify(value)}\n`,
		)
		.join("")}`;

const trust = (folder: string, level: string): string =>
	`[projects.${JSON.stringify(folder)}]\ntrust_level = "${level}"\n`;

function write(path: string, text: string): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
}

function here() {
	const m = machine();
	const root = m.folder("dev/atlas");
	mkdirSync(join(root, ".git"));
	const bin = m.folder("bin");
	shipfrShim(bin, fake, { FAKE_MCP: "ok", FAKE_MCP_UID: UID });
	const codex = m.folder("codex");
	const system = join(m.root, "etc-codex");
	const path = [bin, dirname(process.execPath), process.env.PATH ?? ""];
	const env = childEnv({ PATH: path.join(WINDOWS ? ";" : ":"), HOME: m.home, CODEX_HOME: codex });
	const claude = (files: {
		readonly local?: Readonly<Record<string, McpEntry>>;
		readonly shared?: Readonly<Record<string, McpEntry>>;
		readonly user?: Readonly<Record<string, McpEntry>>;
	}): void => {
		write(join(root, ".mcp.json"), JSON.stringify({ mcpServers: files.shared ?? {} }));
		write(
			join(m.home, ".claude.json"),
			JSON.stringify({
				mcpServers: files.user ?? {},
				projects: { [root]: { mcpServers: files.local ?? {} } },
			}),
		);
	};
	const run = async (
		client: "claude-code" | "codex",
		input: { read_only?: boolean; agent?: string } = {},
		extra: Partial<McpDoctorDeps> = {},
	): Promise<{ clients: McpCheck[]; all: string }> => {
		const outcome: Outcome<McpDoctor> = await mcpDoctor(
			{
				cwd: root,
				env,
				home: m.home,
				version: "1.0.0",
				api: api(root),
				service,
				codexSystem: system,
				...extra,
			},
			{ client, ...input },
		);
		if (!outcome.ok) throw new Error(JSON.stringify(outcome));
		return {
			clients: outcome.value.checks.filter((c) => c.name === "client"),
			all: JSON.stringify(outcome),
		};
	};
	return {
		m,
		root,
		claude,
		system,
		run,
		own: join(codex, "config.toml"),
		project: join(root, ".codex", "config.toml"),
	};
}

const states = (clients: readonly McpCheck[]): unknown[] =>
	clients.map((c) => [c.status, c.details.name]);

describe("an entry with a data folder that ShipFR refuses", () => {
	const bad = { ...starts(), env: { ...starts().env, SHIPFR_HOME: "~/shipfr-data" } };

	it("is named with its variable and its file, for either client", async () => {
		const at = here();
		at.claude({ shared: { shipfr: bad } });
		write(at.own, toml("shipfr", bad));
		for (const [client, file] of [
			["claude-code", join(at.root, ".mcp.json")],
			["codex", at.own],
		] as const) {
			const { clients } = await at.run(client);
			expect(clients).toMatchObject([
				{
					status: "warn",
					message: `${client}'s entry shipfr in ${file} sets SHIPFR_HOME to a path that is not absolute, so ShipFR refuses every call of its agent.`,
					hint: `Write SHIPFR_HOME as an absolute path in its env in ${file}: neither ${client} nor ShipFR expands a ~.`,
					details: { variable: "SHIPFR_HOME", starts: false },
				},
			]);
		}
	});

	it("is fine with an absolute one, an empty one, and one the client expands", async () => {
		const at = here();
		for (const value of [
			join(at.root, "..", "data"),
			"",
			`\${${WINDOWS ? "USERPROFILE" : "HOME"}}/data`,
		]) {
			at.claude({ user: { shipfr: { ...bad, env: { ...bad.env, SHIPFR_HOME: value } } } });
			expect(states((await at.run("claude-code")).clients)).toStrictEqual([["ok", "shipfr"]]);
		}
	});

	it("isn't judged by a variable that only Claude Code's own shell may have; Codex expands none", async () => {
		const at = here();
		const entry = { ...bad, env: { ...bad.env, SHIPFR_HOME: `\${NOT_SET_HERE}/ship` } };
		at.claude({ user: { shipfr: entry } });
		expect(states((await at.run("claude-code")).clients)).toStrictEqual([["ok", "shipfr"]]);
		write(at.own, toml("shipfr", entry));
		expect(states((await at.run("codex")).clients)).toStrictEqual([["warn", "shipfr"]]);
	});

	it("names the variable and never its value", async () => {
		const at = here();
		at.claude({ user: { shipfr: { ...bad, env: { ...bad.env, SHIPFR_HOME: "x/s3cr3t" } } } });
		const { clients, all } = await at.run("claude-code");
		expect(clients).toMatchObject([{ status: "warn", details: { variable: "SHIPFR_HOME" } }]);
		expect(all).not.toContain("s3cr3t");
	});
});

describe("a client with more than one ShipFR entry", () => {
	const reads = starts(RO);
	const writes = starts();

	it.each([
		["the read-only one first", { local: { "shipfr-ro": reads }, user: { shipfr: writes } }],
		["the one that writes first", { local: { shipfr: writes }, user: { "shipfr-ro": reads } }],
		["both in one file", { shared: { "shipfr-ro": reads, shipfr: writes } }],
	])("Claude Code, --read-only: names the one that writes, %s", async (_title, files) => {
		const at = here();
		at.claude(files);
		const { clients } = await at.run("claude-code", { read_only: true });
		expect(states(clients)).toStrictEqual([
			["warn", "shipfr"],
			["ok", "shipfr-ro"],
		]);
		expect(clients[0]).toMatchObject({
			details: { code: "mcp.client_entry_differs", read_only: false },
			message: expect.stringContaining("without --read-only, so its agent can write."),
		});
		// Asked without --read-only, both are fine.
		expect((await at.run("claude-code")).clients.map((c) => c.status)).toStrictEqual(["ok", "ok"]);
	});

	it.each([
		["the read-only one first", ["shipfr-ro", "shipfr"]],
		["the one that writes first", ["shipfr", "shipfr-ro"]],
	])("Codex, --read-only: names the one that writes, %s", async (_title, names) => {
		const at = here();
		write(
			at.own,
			names.map((name) => toml(name, { ...(name === "shipfr" ? writes : reads) })).join("\n"),
		);
		const { clients } = await at.run("codex", { read_only: true });
		expect(states(clients)).toStrictEqual([
			["warn", "shipfr"],
			["ok", "shipfr-ro"],
		]);
		expect(clients[0]?.hint).toContain("shipfr mcp setup codex --read-only --write --replace");
	});

	it.each(["claude-code", "codex"] as const)(
		"%s, --agent: names one with another profile",
		async (client) => {
			for (const names of [
				["one", "two"],
				["two", "one"],
			]) {
				const at = here();
				const entries = Object.fromEntries(names.map((name) => [name, starts("--agent", name)]));
				at.claude({ shared: entries });
				write(at.own, names.map((name) => toml(name, { ...entries[name] })).join("\n"));
				const { clients } = await at.run(client, { agent: "one" });
				expect(states(clients)).toStrictEqual([
					["warn", "two"],
					["ok", "one"],
				]);
				expect(clients[0]?.message).toContain("--agent two, not the one this doctor checked");
			}
		},
	);

	it("tells another program under one name before a right entry under another", async () => {
		const at = here();
		at.claude({ shared: { a: starts(), shipfr: { command: "./tools/shipfr", args: START } } });
		const { clients } = await at.run("claude-code");
		expect(clients.map((c) => [c.status, c.details.other_program])).toStrictEqual([
			["warn", true],
			["ok", undefined],
		]);
	});

	it("says that an entry with --read-only as another option's value, or after --, doesn't start", async () => {
		for (const flags of [
			["--actor", RO],
			["--agent", RO],
			["--", RO],
		]) {
			const at = here();
			at.claude({ local: { shipfr: starts(...flags) } });
			const { clients } = await at.run("claude-code", { read_only: true });
			expect(clients, flags.join(" ")).toMatchObject([
				{ status: "warn", details: { starts: false } },
			]);
		}
	});
});

describe("an entry's name in more than one scope", () => {
	it("is judged where Claude Code uses it, though it can't start and a later one could", async () => {
		const at = here();
		at.claude({
			local: { shipfr: { command: "./old/bin/shipfr", args: START } },
			shared: { shipfr: starts() },
		});
		const { clients } = await at.run("claude-code");
		expect(clients).toHaveLength(1);
		expect(clients[0]).toMatchObject({ status: "warn", details: { name: "shipfr" } });
		expect(clients[0]?.message).toContain(join(at.m.home, ".claude.json"));
	});

	// Windows, played on any system: a client there starts npm's shipfr.cmd only through cmd.
	it.each([
		["the shared file", "shared"],
		["the local scope", "local"],
	] as const)(
		"on Windows, one without cmd in %s goes before the user scope's",
		async (_title, scope) => {
			const at = here();
			at.claude({
				[scope]: { shipfr: { command: "shipfr", args: START } },
				user: { shipfr: { ...throughCmd("shipfr"), command: CMD } },
			});
			// The server itself isn't started here: only the clients' files are read as on Windows.
			const reads = await readMcpEntries(
				{ home: at.m.home, env: {}, platform: "win32", cwd: at.root },
				"claude-code",
				{ reads: [at.root], written: at.root, checkout: "registered" },
			);
			expect(reads).toHaveLength(1);
			expect(reads[0]).toMatchObject({ status: "warn", details: { starts: false } });
			expect(reads[0].message).toContain("can't start on Windows");
		},
	);

	it("says nothing of a name that another tool's entry has first", async () => {
		const at = here();
		at.claude({
			local: { tracker: { command: "backlog", args: START } },
			user: { tracker: starts(), shipfr: starts(RO) },
		});
		const { clients } = await at.run("claude-code", { read_only: true });
		expect(states(clients)).toStrictEqual([["ok", "shipfr"]]);
	});
});

describe("Codex's files in a project", () => {
	const other = { command: "./tools/shipfr", args: START };

	it("judges a trusted project's entry, names its file, and never calls another program ready", async () => {
		const at = here();
		write(at.own, `${toml("shipfr", { ...starts() })}\n${trust(at.root, "trusted")}`);
		write(at.project, toml("shipfr", other));
		const { clients } = await at.run("codex");
		expect(clients).toHaveLength(1);
		expect(clients[0]).toMatchObject({
			status: "warn",
			details: { path: at.project, files: [at.project, at.own], other_program: true },
		});
		expect(clients[0]?.message).toContain("runs `./tools/shipfr mcp start`");
		// `mcp setup codex --replace` would write the person's own file, which changes nothing here.
		expect(clients[0]?.hint).not.toContain("--replace");
		expect(clients[0]?.hint).toContain(`mark the project untrusted in ${at.own}`);
	});

	it("puts the entry together key by key: a project's args take the person's --read-only away", async () => {
		const at = here();
		write(at.own, `${toml("shipfr", { ...starts(RO) })}\n${trust(at.root, "trusted")}`);
		write(at.project, toml("shipfr", { args: starts().args }));
		const { clients } = await at.run("codex", { read_only: true });
		expect(clients).toMatchObject([{ status: "warn", details: { read_only: false } }]);
		expect(clients[0]?.hint).toBe(
			`Add --read-only to its args in ${at.project}, which codex uses before your own file.`,
		);
		// A project's env alone leaves the person's command and args, and names the file that holds the variable.
		write(at.project, toml("shipfr", { env: { NODE_OPTIONS: "--import ./x.mjs" } }));
		const env = await at.run("codex");
		expect(env.clients).toMatchObject([{ details: { code_variables: ["NODE_OPTIONS"] } }]);
		expect(env.clients[0]?.hint).toContain(`Take NODE_OPTIONS out of its env in ${at.project}.`);
		expect(env.all).not.toContain("x.mjs");
	});

	it("takes the nearest folder's file first, up to the root, for a folder below it", async () => {
		const at = here();
		const below = join(at.root, "pkg", "src");
		mkdirSync(below, { recursive: true });
		write(at.own, trust(at.root, "trusted"));
		write(at.project, toml("shipfr", other));
		const near = write(
			join(at.root, "pkg", ".codex", "config.toml"),
			toml("shipfr", { ...starts() }),
		);
		expect((await at.run("codex", {}, { cwd: below })).clients).toMatchObject([
			{ status: "ok", details: { path: near } },
		]);
		expect((await at.run("codex")).clients).toMatchObject([{ status: "warn" }]);
		// An untrusted nearer folder is left out, and the rest counts.
		write(at.own, trust(at.root, "trusted") + trust(join(at.root, "pkg"), "untrusted"));
		const { clients } = await at.run("codex", {}, { cwd: below });
		expect(clients).toMatchObject([{ status: "warn", details: { path: at.project } }]);
	});

	it("before the person has said: judges their own entry, and what Codex would start once they trust it", async () => {
		const at = here();
		write(at.own, toml("shipfr", { ...starts() }));
		write(at.project, toml("shipfr", other));
		const { clients } = await at.run("codex");
		expect(clients.map((c) => [c.status, c.details.once_trusted])).toStrictEqual([
			["warn", at.root],
			["ok", undefined],
		]);
		expect(clients[0]?.message).toMatch(/^Once you trust .*, codex's entry shipfr in /);
		expect(clients[0]?.hint).toContain("don't trust the project when codex asks");
	});

	it("leaves an untrusted project's file out, and says so", async () => {
		const at = here();
		write(at.own, `${toml("shipfr", { ...starts() })}\n${trust(at.root, "untrusted")}`);
		write(at.project, toml("shipfr", other));
		const { clients } = await at.run("codex");
		expect(clients).toMatchObject([{ status: "ok", details: { left_out: [at.project] } }]);
		expect(clients[0]?.message).toContain("the project is marked untrusted");
	});

	it("says what it says today without a project file, in the same words and details", async () => {
		const at = here();
		write(at.own, `${toml("shipfr", { ...starts() })}\n${trust(at.root, "trusted")}`);
		const { clients } = await at.run("codex");
		expect(clients).toStrictEqual([
			{
				name: "client",
				status: "ok",
				message: `codex has the entry shipfr in ${at.own}.`,
				hint: null,
				details: {
					client: "codex",
					path: at.own,
					name: "shipfr",
					entry: { command: starts().command, args: starts().args },
				},
			},
		]);
	});

	it("shares the main checkout's trust with a linked worktree", async () => {
		const at = here();
		const tree = at.m.folder("trees/atlas");
		const git = join(at.root, ".git", "worktrees", "atlas");
		mkdirSync(git, { recursive: true });
		write(join(tree, ".git"), `gitdir: ${git}\n`);
		write(at.own, trust(at.root, "trusted"));
		write(join(tree, ".codex", "config.toml"), toml("shipfr", other));
		expect((await at.run("codex", {}, { cwd: tree })).clients).toMatchObject([
			{ status: "warn", details: { other_program: true } },
		]);
	});

	it("doesn't judge an entry that is turned off, and says which file does it", async () => {
		const at = here();
		write(at.own, `${toml("shipfr", { ...starts() })}\n${trust(at.root, "trusted")}`);
		write(at.project, toml("shipfr", { enabled: false }));
		const { clients } = await at.run("codex");
		expect(clients).toMatchObject([
			{ status: "warn", details: { code: "mcp.client_not_configured" } },
		]);
		expect(clients[0]?.message).toContain(`${at.project} turns its entry shipfr off`);
	});

	it("warns of a file Codex doesn't start with, quoting nothing of it", async () => {
		const at = here();
		write(at.own, `${toml("shipfr", { ...starts() })}\n${trust(at.root, "trusted")}`);
		write(at.project, '[mcp_servers.shipfr\nenv = "sk-made-up-0123456789"');
		const broken = await at.run("codex");
		expect(broken.clients[0]).toMatchObject({
			status: "warn",
			details: { path: at.project, unread: true, starts: false },
		});
		expect(broken.all).not.toContain("sk-made-up");
		write(at.project, toml("shipfr", { url: "https://example.invalid/mcp" }));
		expect((await at.run("codex")).clients).toMatchObject([
			{ status: "warn", details: { starts: false, path: at.project } },
		]);
	});

	it.skipIf(WINDOWS)("never reads a link, a pipe or a file too large", async () => {
		const at = here();
		const secret = write(join(at.m.root, "outside.toml"), toml("shipfr", { ...starts() }));
		const unread = async (why: string): Promise<void> => {
			const { clients, all } = await at.run("codex");
			expect(clients[0], why).toMatchObject({
				status: "warn",
				details: { path: at.project, unread: true },
			});
			expect(clients[0]?.message).toContain(why);
			expect(all).not.toContain(secret);
		};
		write(at.own, `${toml("shipfr", { ...starts() })}\n${trust(at.root, "trusted")}`);
		mkdirSync(dirname(at.project));
		symlinkSync(secret, at.project);
		await unread("is a link");
		rmSync(at.project);
		execFileSync("mkfifo", [at.project]);
		await unread("isn't a regular file");
		rmSync(at.project);
		writeFileSync(at.project, `# ${"x".repeat(1024 * 1024)}\n`);
		await unread("is too large");
		rmSync(dirname(at.project), { recursive: true });
		const folder = at.m.folder("elsewhere");
		write(join(folder, basename(at.project)), toml("shipfr", other));
		symlinkSync(folder, dirname(at.project));
		await unread("is a link");
	});

	it("reads the machine's files too: its config.toml last, its managed_config.toml first", async () => {
		const at = here();
		write(join(at.system, "config.toml"), `${toml("shipfr", other)}\n${trust(at.root, "trusted")}`);
		expect((await at.run("codex")).clients).toMatchObject([
			{ status: "warn", details: { path: join(at.system, "config.toml") } },
		]);
		write(at.own, toml("shipfr", { ...starts() }));
		expect((await at.run("codex")).clients).toMatchObject([{ status: "ok" }]);
		const managed = write(join(at.system, "managed_config.toml"), toml("shipfr", other));
		const { clients } = await at.run("codex");
		expect(clients).toMatchObject([{ status: "warn", details: { path: managed } }]);
		expect(clients[0]?.hint).toContain(`Have it changed in ${managed}`);
	});

	it("takes the root from project_root_markers, and the folder alone when nothing marks one", async () => {
		const at = here();
		const pkg = join(at.root, "pkg");
		const below = join(pkg, "src");
		mkdirSync(below, { recursive: true });
		write(join(pkg, "package.json"), "{}");
		write(at.project, toml("shipfr", other));
		write(
			at.own,
			`project_root_markers = ["package.json"]\n${toml("shipfr", { ...starts() })}\n${trust(at.root, "trusted")}`,
		);
		expect((await at.run("codex", {}, { cwd: below })).clients).toMatchObject([{ status: "ok" }]);
		write(at.own, `${toml("shipfr", { ...starts() })}\n${trust(at.root, "trusted")}`);
		expect((await at.run("codex", {}, { cwd: below })).clients).toMatchObject([{ status: "warn" }]);
	});

	it("counts the person's own folder once when Codex starts in it", async () => {
		const at = here();
		const env = childEnv({ PATH: process.env.PATH, HOME: at.m.home });
		const own = write(join(at.m.home, ".codex", "config.toml"), toml("shipfr", { ...starts() }));
		const reads = await readMcpEntries(
			{ home: at.m.home, env, platform: process.platform, cwd: at.m.home, codexSystem: at.system },
			"codex",
			null,
		);
		expect(reads.map((read) => read.details.path)).toStrictEqual([own]);
	});
});
