import {
	COMMAND_NAMES,
	type CommandName,
	type McpControl,
	type Outcome,
	type ProjectDetail,
	type ProjectListItem,
	type ServiceControl,
	type ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { ALSO_NAMED, type CommandTable, GROUPS } from "../src/commands/table.ts";
import { EXAMPLES } from "../src/help/examples.ts";
import { runCli } from "../src/index.ts";
import { buildProgram } from "../src/run.ts";
import { createRunner } from "../src/runner.ts";

// SHIP-357.2, ADR 0034: one command grammar. The command table drives help, usage errors and `commandOf`; every
// visible noun's help ends with examples; bare `shipfr` says where to start.

const CWD = "/home/dana/dev/atlas";

const unused = async (): Promise<never> => {
	throw new Error("not used by this test");
};

/** An API whose every method answers `outcome`, recording each call. */
function fakeApi(answers: Partial<Record<keyof ShipfrApi, Outcome<unknown>>> = {}): {
	api: ShipfrApi;
	calls: string[];
} {
	const calls: string[] = [];
	const api = new Proxy({} as ShipfrApi, {
		get: (_target, name) => async () => {
			calls.push(String(name));
			const answer = answers[name as keyof ShipfrApi];
			if (answer === undefined) throw new Error(`${String(name)} is not used by this test`);
			return answer;
		},
	});
	return { api, calls };
}

async function run(
	argv: readonly string[],
	api: ShipfrApi = fakeApi().api,
	mcp: McpControl = { serve: unused, setup: unused, doctor: unused },
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const code = await runCli({
		argv,
		cwd: CWD,
		env: { HOME: "/home/dana", TZ: "UTC" },
		stdin: { isTTY: false, readAll: async () => new Uint8Array() },
		writeFile: async (path: string) => path,
		writeNewFile: async (path: string) => path,
		exportArchive: unused,
		writeBackup: unused,
		restoreBackupInto: unused,
		trustBackupKey: unused,
		readFile: async () => new Uint8Array(),
		stdout: { write: (t: string) => (stdout += t), isTTY: false },
		stderr: { write: (t: string) => (stderr += t), isTTY: false },
		api,
		service: {} as ServiceControl,
		mcp,
		browser: { open: async () => true },
		holders: { tokenFor: unused, existingToken: unused },
		version: "1.2.3",
	});
	return { code, stdout, stderr };
}

function table(): CommandTable {
	const cli = createRunner(
		{
			argv: [],
			cwd: CWD,
			env: {},
			stdout: { write: () => true },
			stderr: { write: () => true },
			version: "1.2.3",
		} as never,
		false,
	);
	return buildProgram(cli, { writeOut: () => undefined, writeErr: () => undefined }).table;
}

/** The names no CLI command has: MCP's own, and the two the program itself reports. */
const NOT_COMMANDS: readonly CommandName[] = ["server.info", "shipfr", "shipfr.start"];

describe("the command table", () => {
	it("names every command that runs, and every CommandName has a command", () => {
		const entries = table().entries;
		const unnamed = entries.filter((entry) => entry.runs && !entry.hidden && entry.name === null);
		expect(unnamed.map((entry) => entry.path.join(" "))).toStrictEqual([]);
		const named = new Set<string>([
			...entries.flatMap((entry) => (entry.name === null ? [] : [entry.name])),
			...Object.values(ALSO_NAMED),
		]);
		const missing = COMMAND_NAMES.filter(
			(name) => !named.has(name) && !NOT_COMMANDS.includes(name),
		);
		expect(missing).toStrictEqual([]);
	});

	it("puts every top-level command in a group, and every group word is a command", () => {
		const top = table().entries.filter((entry) => entry.path.length === 1);
		const words = top.map((entry) => entry.path[0] ?? "");
		expect(words.filter((word) => GROUPS[word] === undefined)).toStrictEqual([]);
		expect(Object.keys(GROUPS).filter((word) => !words.includes(word))).toStrictEqual([]);
	});

	it("hides mcp start and the aliases, and keeps their paths", () => {
		const commands = table();
		expect(
			commands.entries.filter((entry) => entry.hidden).map((entry) => entry.path),
		).toStrictEqual([["mcp", "start"]]);
		expect(commands.find(["doc", "edit"])?.path).toStrictEqual(["doc", "update"]);
		expect(commands.find(["import", "backlog"])?.path).toStrictEqual(["import", "backlog-md"]);
	});

	it("reads each option's value from the table when walking the arguments", () => {
		const commands = table();
		const reached = (argv: readonly string[]) => commands.reached(argv)?.path.join(" ") ?? null;
		expect(reached(["--project", "issue", "issue", "show", "ATL-1"])).toBe("issue show");
		expect(reached(["issue", "list", "--status", "show", "--json"])).toBe("issue list");
		expect(reached(["--project=issue", "doc", "edit", "docs/a.md"])).toBe("doc update");
		expect(reached(["issue", "dep", "add", "ATL-1", "ATL-2"])).toBe("issue dep add");
		expect(reached(["--json"])).toBe(null);
		expect(reached(["nope", "issue"])).toBe(null);
		expect(reached(["issue", "--", "list"])).toBe("issue");
	});
});

describe("usage errors", () => {
	// Every command, given a flag it doesn't take, reports its own name (ADR 0034, AC-1).
	const entries = table().entries.filter((entry) => entry.runs && entry.name !== null);
	it.each(entries.map((entry) => [entry.path.join(" "), entry] as const))(
		"%s reports its own name",
		async (_path, entry) => {
			const result = await run([...entry.path, "--not-a-flag", "--json"]);
			expect(result.code).toBe(2);
			const envelope = JSON.parse(result.stdout);
			const expected = ALSO_NAMED[entry.path.join(" ")] ?? entry.name;
			expect(envelope.command).toBe(expected);
			// A missing required option is reported before an unknown one: either way, a usage error under its name.
			expect(envelope.error).toMatchObject({
				code: "invalid_input",
				hint: `Run \`shipfr ${entry.path.join(" ")} --help\`.`,
			});
		},
	);

	it("names a command by the flags it was given, and an alias by its command", async () => {
		const evidence = await run(["issue", "evidence", "ATL-1", "--ac", "AC-1", "--x", "--json"]);
		expect(JSON.parse(evidence.stdout).command).toBe("issue.evidence");
		const alias = await run(["doc", "edit", "docs/a.md", "--x", "--json"]);
		expect(JSON.parse(alias.stdout)).toMatchObject({
			command: "doc.update",
			error: { hint: "Run `shipfr doc update --help`." },
		});
		const backlog = await run(["import", "backlog", "backlog", "--x", "--json"]);
		expect(JSON.parse(backlog.stdout).command).toBe("import.backlog-md");
	});

	it("names the noun of an unknown verb, with its help", async () => {
		const result = await run(["issue", "lst", "--json"]);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "shipfr",
			error: {
				code: "invalid_input",
				message: "Unknown command 'lst' for issue. Did you mean list?",
				hint: "Run `shipfr issue --help`.",
			},
		});
		const nested = await run(["issue", "dep", "ad"]);
		expect(nested.stderr).toBe(
			"error: Unknown command 'ad' for issue dep. Did you mean add? (invalid_input)\nhint: Run `shipfr issue dep --help`.\n",
		);
	});

	it("points an unknown word to shipfr --help", async () => {
		const result = await run(["bogus", "--json"]);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "shipfr",
			error: { message: "Unknown command 'bogus'.", hint: "Run `shipfr --help`." },
		});
	});

	it("names the command a usage error in its action is for", async () => {
		// `context` takes `issue context`'s name, and the hint is the word the person ran.
		const result = await run(["context", "ATL-1", "--budget", "lots", "--json"]);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.context",
			error: { code: "invalid_input", hint: "Run `shipfr context --help`." },
		});
	});
});

describe("help", () => {
	it("lists the top-level commands under their groups, shortcuts last", async () => {
		const { code, stdout } = await run(["--help"]);
		expect(code).toBe(0);
		const headings = stdout
			.split("\n")
			.filter((line) => /^[A-Z][A-Za-z ]+:$/.test(line))
			.slice(1);
		expect(headings).toStrictEqual([
			"Projects:",
			"Issues:",
			"Planning:",
			"Docs:",
			"Agents and runs:",
			"Import and export:",
			"This machine:",
			"Shortcuts:",
			"Commands:",
			"Start here:",
		]);
		expect(stdout).toMatch(/\n {2}next \[options\] +as `shipfr issue next`: /);
		expect(stdout).toContain("--json | jq -r .data.path");
	});

	it("hides mcp start and the aliases, which still run", async () => {
		expect((await run(["mcp", "--help"])).stdout).not.toMatch(/^ {2}start\b/m);
		expect((await run(["doc", "--help"])).stdout).not.toContain("|edit");
		expect((await run(["import", "--help"])).stdout).not.toContain("|backlog");
		const served: unknown[] = [];
		const mcp: McpControl = {
			serve: async (input) => {
				served.push(input);
				return { ok: true, value: null, warnings: [] };
			},
			setup: unused,
			doctor: unused,
		};
		const started = await run(["mcp", "start", "--actor", "ship-cl"], fakeApi().api, mcp);
		expect(started.code).toBe(0);
		expect(served).toStrictEqual([{ actor: "ship-cl" }]);
	});

	// Every visible noun's help ends with a happy path and one --json automation example (ADR 0034, AC-2).
	const nouns = table().entries.filter((entry) => entry.path.length === 1 && !entry.hidden);
	it.each(nouns.map((entry) => [entry.path[0] ?? ""] as const))(
		"shipfr %s --help ends with examples",
		async (noun) => {
			const examples = EXAMPLES[noun];
			expect(examples, `help/${noun}.ts`).toBeDefined();
			if (examples === undefined) return;
			expect(examples.happy.length).toBeGreaterThanOrEqual(2);
			expect(examples.happy.length).toBeLessThanOrEqual(6);
			for (const [command] of examples.happy) expect(command).toMatch(/^shipfr /);
			expect(examples.script[0]).toMatch(/^shipfr .*--json.*\| jq /);
			const { code, stdout } = await run([noun, "--help"]);
			expect(code).toBe(0);
			expect(stdout).toContain("\nExamples:\n");
			expect(stdout).toContain(`):\n  ${examples.script[0]}\n`);
		},
	);

	it("has examples only for commands that exist", () => {
		const words = new Set(nouns.map((entry) => entry.path[0]));
		expect(Object.keys(EXAMPLES).filter((noun) => !words.has(noun))).toStrictEqual([]);
	});
});

describe("bare shipfr", () => {
	const project = (key: string, path: string): ProjectListItem => ({
		uid: `uid-${key}`,
		key,
		name: key,
		path,
		added_at: "2026-11-29T10:00:00Z",
		state: "ok",
		diagnostics: [],
		issue_count: 0,
		git: null,
		archived_at: null,
		location: "folder",
	});
	const home = { path: "/home/dana/ShipFR", source: "default" };
	const list = (projects: ProjectListItem[]): Outcome<unknown> => ({
		ok: true,
		value: { projects, home },
		warnings: [],
	});

	it("prints where to start and exits 0, reading only", async () => {
		const { api, calls } = fakeApi({ listProjects: list([]) });
		const result = await run([], api);
		expect(result).toMatchObject({ code: 0, stderr: "" });
		expect(result.stdout).toContain("Start here:\n  shipfr project add --init --key ATL");
		expect(result.stdout).toContain("\nNo projects yet.\n`shipfr --help` lists every command.\n");
		expect(calls).toStrictEqual(["listProjects"]);
	});

	it("says how many projects there are and which one this folder is in", async () => {
		const atlas = project("ATL", CWD);
		const shown: Outcome<unknown> = {
			ok: true,
			value: { ...atlas, description: null } as unknown as ProjectDetail,
			warnings: [],
		};
		const { api } = fakeApi({
			listProjects: list([atlas, project("WEB", "/w")]),
			showProject: shown,
		});
		expect((await run([], api)).stdout).toContain("\n2 projects; you are in ATL.\n");
		const json = JSON.parse((await run(["--json"], api)).stdout);
		expect(json).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "shipfr.start",
			data: {
				projects: [atlas, project("WEB", "/w")],
				current: { uid: "uid-ATL", key: "ATL", name: "ATL", path: CWD },
			},
			meta: { warnings: [] },
		});
	});

	it("gives null for a folder in no project", async () => {
		const { api } = fakeApi({
			listProjects: list([project("WEB", "/w")]),
			showProject: { ok: false, error: { code: "scope.no_project", message: "No project." } },
		});
		expect((await run([], api)).stdout).toContain("\n1 project; this folder is in none of them.\n");
		expect(JSON.parse((await run(["--json"], api)).stdout).data.current).toBe(null);
	});

	it("fails as project list does when the registry can't be read", async () => {
		const { api } = fakeApi({
			listProjects: {
				ok: false,
				error: { code: "store.registry_invalid", message: "config.json is not JSON." },
			},
		});
		const result = await run(["--json"], api);
		expect(result.code).toBe(6);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: false,
			command: "shipfr.start",
			error: { code: "store.registry_invalid" },
		});
	});
});

describe("a noun without its verb", () => {
	it("prints the noun's help on stdout and exits 2", async () => {
		const result = await run(["issue"]);
		expect(result.code).toBe(2);
		expect(result.stderr).toBe("");
		expect(result.stdout).toMatch(/^Usage: shipfr issue \[options\] \[command\]\n/);
		expect(result.stdout).toContain("\nExamples:\n");
	});

	it("prints only the failure envelope with --json, naming the noun's help", async () => {
		for (const [argv, noun, verb] of [
			[["issue", "--json"], "issue", "list"],
			[["--json", "issue", "dep"], "issue dep", "add"],
		] as const) {
			const result = await run(argv);
			expect(result.code).toBe(2);
			expect(result.stderr).toBe("");
			expect(JSON.parse(result.stdout)).toStrictEqual({
				schema_version: 1,
				ok: false,
				command: "shipfr",
				error: {
					code: "invalid_input",
					category: "invalid_argument",
					message: `\`shipfr ${noun}\` needs a command, such as \`shipfr ${noun} ${verb}\`.`,
					hint: `Run \`shipfr ${noun} --help\`.`,
					retryable: false,
					details: {},
				},
			});
		}
	});
});
