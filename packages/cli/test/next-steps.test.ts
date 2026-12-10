import {
	COMMAND_ARGUMENTS,
	ERROR_CATEGORY,
	type ErrorCode,
	type McpControl,
	NEXT_STEPS,
	type Outcome,
	type ServiceControl,
	type ShipfrApi,
	withNextStep,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import type { CommandTable } from "../src/commands/table.ts";
import { runCli } from "../src/index.ts";
import { buildProgram } from "../src/run.ts";
import { createRunner } from "../src/runner.ts";

// SHIP-357.4, ADR 0034: calm errors that name the next step. Every code has a fallback hint, used when core gave none;
// an internal error says it is a bug and points to `shipfr diagnostics`; a usage error names its noun's help.

const CWD = "/home/dana/dev/atlas";
const DIAGNOSTICS = "Run `shipfr diagnostics` and include the file in a report; nothing is sent.";

const unused = async (): Promise<never> => {
	throw new Error("not used by this test");
};

/** An API whose every method answers `outcome`. */
function answering(outcome: Outcome<unknown>): ShipfrApi {
	return new Proxy({} as ShipfrApi, { get: () => async () => outcome });
}

async function run(
	argv: readonly string[],
	api: ShipfrApi = answering({ ok: true, value: {}, warnings: [] }),
	extra: { readonly stderrIsLog?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const mcp: McpControl = { serve: unused, setup: unused, doctor: unused };
	const code = await runCli({
		argv,
		cwd: CWD,
		env: { HOME: "/home/dana", TZ: "UTC" },
		stdin: { isTTY: false, readAll: async () => new Uint8Array() },
		writeFile: async (path: string) => path,
		writeNewFile: async (path: string) => path,
		exportArchive: unused,
		exportSite: unused,
		writeBackup: unused,
		restoreBackupInto: unused,
		trustBackupKey: unused,
		checkProject: unused,
		readFile: async () => new Uint8Array(),
		stdout: { write: (t: string) => (stdout += t), isTTY: false },
		stderr: { write: (t: string) => (stderr += t), isTTY: false },
		api,
		service: {} as ServiceControl,
		mcp,
		browser: { open: async () => true },
		holders: { tokenFor: unused, existingToken: unused },
		version: "1.2.3",
		...extra,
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

/**
 * What is wrong with a `shipfr ...` a hint names, by the table: its words, up to the first flag or placeholder, must
 * be a command, and each flag must be that command's or the program's.
 */
function commandProblems(commands: CommandTable, text: string): string[] {
	const words = text.split(/\s+/).slice(1);
	const end = words.findIndex((word) => word.startsWith("-") || word.startsWith("<"));
	const path = end === -1 ? words : words.slice(0, end);
	const entry = path.length === 0 ? null : commands.find(path);
	if (path.length > 0 && entry === undefined) return [`\`${text}\` names no command`];
	const options = [...(entry?.options ?? []), ...commands.globals];
	const flags = words.filter((word) => word.startsWith("--")).map((word) => word.split("=")[0]);
	return flags
		.filter((flag) => flag !== "--help" && !options.some((option) => option.long === flag))
		.map((flag) => `\`${text}\`: ${path.join(" ") || "shipfr"} takes no ${flag}`);
}

/** What is wrong with a hint's words: plain sentences, ending with a stop, without an em dash. */
function wordingProblems(hint: string): string[] {
	const problems: string[] = [];
	if (hint.trim() === "") problems.push("it is empty");
	if (hint.includes("—")) problems.push("it has an em dash");
	if (!/[.?]$/.test(hint)) problems.push("it doesn't end with a stop");
	if (hint.length > 160) problems.push(`it is ${hint.length} characters, over 160`);
	return problems;
}

describe("a next step for every error code", () => {
	const codes = Object.keys(ERROR_CATEGORY) as ErrorCode[];

	// AC-1: a code with neither a core hint at its raise sites nor a fallback fails here. Every code has a fallback, so
	// a raise site without a hint still names a next step.
	it("gives every ErrorCode a fallback hint, and no other key", () => {
		const missing = codes.filter((code) => (NEXT_STEPS[code] ?? "") === "");
		const extra = Object.keys(NEXT_STEPS).filter((code) => !(code in ERROR_CATEGORY));
		if (missing.length > 0 || extra.length > 0)
			expect({ missing, extra }).toEqual({ missing: [], extra: [] });
	});

	it("writes each fallback plainly, naming only commands and flags that exist", () => {
		const commands = table();
		// A flag named alone (`--attach`) must be some command's, since a fallback doesn't know which command ran.
		const flags = new Set(
			[...commands.globals, ...commands.entries.flatMap((entry) => entry.options)].map(
				(option) => option.long,
			),
		);
		const problems = codes.flatMap((code) => {
			const hint = NEXT_STEPS[code];
			const named = [...hint.matchAll(/`(shipfr[^`]*)`/g)].map((match) => match[1] ?? "");
			const alone = [...hint.matchAll(/`(--[a-z][a-z-]*)[^`]*`/g)].map((match) => match[1] ?? "");
			return [
				...wordingProblems(hint),
				...named.flatMap((text) => commandProblems(commands, text)),
				...alone.filter((flag) => !flags.has(flag)).map((flag) => `no command takes ${flag}`),
			].map((problem) => `${code}: ${problem}`);
		});
		if (problems.length > 0) expect(problems).toEqual([]);
	});

	// SHIP-357.12: the web copies a hint's command only when it names a command with all its arguments, by this table.
	it("keeps the contracts' count of each command's arguments equal to the command table", () => {
		const counted = Object.fromEntries(
			table()
				.entries.filter((entry) => entry.runs)
				.map((entry) => [
					entry.path.join(" "),
					entry.arguments.filter((argument) => argument.required).length,
				]),
		);
		expect(COMMAND_ARGUMENTS).toStrictEqual(counted);
	});

	it("keeps core's hint, and gives the fallback only when core gave none", () => {
		expect(
			withNextStep({ code: "not_found.issue", message: "No issue ATL-9.", hint: "Try ATL-8." })
				.hint,
		).toBe("Try ATL-8.");
		expect(
			withNextStep({ code: "scope.no_project", message: `No registered project contains ${CWD}.` }),
		).toEqual({
			code: "scope.no_project",
			message: `No registered project contains ${CWD}.`,
			hint: "Run `shipfr project add` in the project's folder, or pass `--project <key>`.",
		});
	});

	it("puts the fallback in the --json envelope's hint, keeping the code and the exit code", async () => {
		const result = await run(
			["issue", "show", "ATL-9", "--json"],
			answering({
				ok: false,
				error: { code: "not_found.issue", message: "No issue ATL-9 in ATL." },
			}),
		);
		expect(result.code).toBe(3);
		expect(JSON.parse(result.stdout).error).toEqual({
			code: "not_found.issue",
			category: "not_found",
			message: "No issue ATL-9 in ATL.",
			hint: NEXT_STEPS["not_found.issue"],
			retryable: false,
			details: {},
		});
	});

	it("gives an invalid_input core returned without a hint the code's own step, as MCP and the API do", async () => {
		const result = await run(
			["epic", "show", "EP-9", "--json"],
			answering({
				ok: false,
				error: { code: "invalid_input", message: '"EP-9" is not an epic reference.' },
			}),
		);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout).error.hint).toBe(NEXT_STEPS.invalid_input);
	});

	it("prints the fallback as the hint line in text", async () => {
		const result = await run(
			["issue", "list"],
			answering({
				ok: false,
				error: { code: "scope.no_project", message: `No registered project contains ${CWD}.` },
			}),
		);
		expect(result.code).toBe(3);
		expect(result.stderr).toBe(
			`error: No registered project contains ${CWD}. (scope.no_project)\nhint: Run \`shipfr project add\` in the project's folder, or pass \`--project <key>\`.\n`,
		);
	});
});

describe("an internal error", () => {
	// AC-2: a bug says so, and points to `shipfr diagnostics`; no stack reaches the person.
	it("says it is a bug in ShipFR and points to shipfr diagnostics, exit 1", async () => {
		const result = await run(
			["issue", "list"],
			answering({
				ok: false,
				error: { code: "internal", message: "Appending to docs/a.md changed nothing" },
			}),
		);
		expect(result.code).toBe(1);
		expect(result.stderr).toBe(
			`error: Appending to docs/a.md changed nothing. This is a bug in ShipFR. (internal)\nhint: ${DIAGNOSTICS}\n`,
		);
	});

	it("says it once when the message already does, in the envelope too", async () => {
		const result = await run(
			["issue", "list", "--json"],
			answering({
				ok: false,
				error: {
					code: "internal",
					message: "Unexpected error: boom. This is a bug in ShipFR.",
					hint: DIAGNOSTICS,
				},
			}),
		);
		expect(result.code).toBe(1);
		expect(JSON.parse(result.stdout).error).toMatchObject({
			code: "internal",
			category: "internal",
			message: "Unexpected error: boom. This is a bug in ShipFR.",
			hint: DIAGNOSTICS,
		});
	});

	it("is the fallback for internal", () => {
		expect(NEXT_STEPS.internal).toBe(DIAGNOSTICS);
	});
});

describe("a command that throws", () => {
	// Review r1: a bug in a command reaches a person as a calm internal error, never a crash line with frames.
	const throwing = new Proxy({} as ShipfrApi, {
		get: () => async () => {
			throw new TypeError("Cannot read properties of undefined (reading 'uid')");
		},
	});

	it("is an internal error in a terminal, exit 1, with no stack", async () => {
		const text = await run(["issue", "list"], throwing);
		expect(text).toStrictEqual({
			code: 1,
			stdout: "",
			stderr: `error: Unexpected error: Cannot read properties of undefined (reading 'uid'). This is a bug in ShipFR. (internal)\nhint: ${DIAGNOSTICS}\n`,
		});
		const json = await run(["issue", "list", "--json"], throwing);
		expect(json.code).toBe(1);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: false,
			command: "issue.list",
			error: { code: "internal", category: "internal", hint: DIAGNOSTICS },
		});
		expect(json.stderr).toBe("");
	});

	it("is thrown on where stderr is a log, so the crash handler logs it and the process exits", async () => {
		await expect(run(["issue", "list"], throwing, { stderrIsLog: true })).rejects.toThrow(
			TypeError,
		);
	});
});

describe("a usage error", () => {
	// AC-2: a usage error names its noun's help, from the command table.
	it.each([
		[["issue", "lst"], "Run `shipfr issue --help`."],
		[["doc", "mount"], "Run `shipfr doc mount --help`."],
		[["issue", "list", "--limit", "many"], "Run `shipfr issue list --help`."],
		[["bogus"], "Run `shipfr --help`."],
	])("%j names its help, exit 2", async (argv, hint) => {
		const text = await run(argv);
		expect(text.code).toBe(2);
		expect(text.stderr.endsWith(`hint: ${hint}\n`)).toBe(true);
		const json = await run([...argv, "--json"]);
		expect(JSON.parse(json.stdout).error).toMatchObject({ code: "invalid_input", hint });
	});
});
