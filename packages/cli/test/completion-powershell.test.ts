import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMPLETION_SHELLS, MCP_CLIENTS, SETTING_NAMES } from "@shipfr/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { tempRoot } from "../../../test/temp.ts";
import { spawns } from "../../../test/timeouts.ts";
import type { CommandTable } from "../src/commands/table.ts";
import { completionScript } from "../src/completion.ts";
import { buildProgram } from "../src/run.ts";
import { createRunner } from "../src/runner.ts";

// SHIP-364.7, ADR 0036: `shipfr completion powershell` gives a Register-ArgumentCompleter script from the command
// table, for PowerShell 7 and Windows PowerShell 5.1. Without PowerShell, its tables are read here and checked
// against the command table and bash's lookups, and its code against the syntax 5.1 reads; where pwsh (or Windows'
// powershell.exe) is installed, as on Windows (platforms.yml), TabExpansion2 completes through it.

const VERSION = "1.2.3";

function table(): CommandTable {
	const cli = createRunner(
		{
			argv: [],
			cwd: "/",
			env: {},
			stdout: { write: () => true },
			stderr: { write: () => true },
			version: VERSION,
		} as never,
		false,
	);
	return buildProgram(cli, { writeOut: () => undefined, writeErr: () => undefined }).table;
}

const script = completionScript(table(), "powershell", VERSION);

/** A PowerShell single-quoted string's text. */
const unquote = (quoted: string): string => quoted.slice(1, -1).replaceAll("''", "'");

/** The script's lookups as it writes them: `$name['key'] = 'value'` or `= @('a', 'b')`, and `$common = @(…)`. */
function tables(text: string): {
	readonly dictionaries: Map<string, Map<string, string | string[]>>;
	readonly common: string[];
} {
	const dictionaries = new Map<string, Map<string, string | string[]>>();
	const list = (value: string): string[] =>
		[...value.matchAll(/'(?:[^']|'')*'/g)].map((match) => unquote(match[0]));
	for (const [, name, key, value] of text.matchAll(/^\t\$(\w+)\[('(?:[^']|'')*')\] = (.*)$/gm)) {
		if (name === undefined || key === undefined || value === undefined) continue;
		const dictionary = dictionaries.get(name) ?? new Map<string, string | string[]>();
		dictionaries.set(name, dictionary);
		if (dictionary.has(unquote(key))) throw new Error(`${name} sets ${key} twice`);
		dictionary.set(unquote(key), value.startsWith("@(") ? list(value) : unquote(value));
	}
	const common = /^\t\$common = (@\(.*\))$/m.exec(text)?.[1] ?? "";
	return { dictionaries, common: list(common) };
}

/** The script's code without its strings and comments: what PowerShell parses as syntax. */
function code(text: string): string {
	let out = "";
	for (let at = 0; at < text.length; at += 1) {
		const char = text[at];
		if (char === "'") {
			at += 1;
			while (at < text.length && !(text[at] === "'" && text[at + 1] !== "'")) {
				at += text[at] === "'" ? 2 : 1;
			}
			out += "''";
		} else if (char === "#") {
			while (at < text.length && text[at] !== "\n") at += 1;
			out += "\n";
		} else out += char;
	}
	return out;
}

const lookups = tables(script);
const dictionary = (name: string): Map<string, string | string[]> =>
	lookups.dictionaries.get(name) ?? new Map();
const names = (pairs: string | string[] | undefined): string[] =>
	Array.isArray(pairs) ? pairs.filter((_, index) => index % 2 === 0) : [];

describe("shipfr completion powershell", () => {
	it("registers one native completer for shipfr and npm's two shims, naming its version and how to load it", () => {
		expect(script.split("\n").slice(0, 6)).toStrictEqual([
			`# shipfr completion for powershell, from ShipFR ${VERSION}. Load it again after an upgrade.`,
			"# Load it in this shell:  shipfr completion powershell | Out-String | Invoke-Expression",
			"# Load it in every shell: add that line to your profile, the file $PROFILE names.",
			"# It works in PowerShell 7 and in Windows PowerShell 5.1.",
			"# It never runs ShipFR: every command, flag and fixed value it completes is written below.",
			"Register-ArgumentCompleter -Native -CommandName 'shipfr', 'shipfr.cmd', 'shipfr.ps1' -ScriptBlock {",
		]);
		expect(script.endsWith("\n}\n")).toBe(true);
		expect(script.match(/Register-ArgumentCompleter/g)).toHaveLength(1);
	});

	it("is ASCII, so Windows PowerShell 5.1 reads a saved copy the same in any code page", () => {
		expect(script).toMatch(/^[\t\n\x20-\x7e]*$/);
	});

	it("uses only syntax Windows PowerShell 5.1 parses, its brackets balanced", () => {
		const syntax = code(script);
		// PowerShell 7's ternary, null operators and pipeline chains; double quotes, which expand $ and backticks.
		for (const newer of ["??", "?.", "&&", "||", " ? ", '"', "`"]) {
			expect(syntax.includes(newer), newer).toBe(false);
		}
		for (const [open, close] of [
			["{", "}"],
			["(", ")"],
			["[", "]"],
		] as const) {
			let depth = 0;
			let lowest = 0;
			for (const char of syntax) {
				if (char === open) depth += 1;
				if (char === close) depth -= 1;
				lowest = Math.min(lowest, depth);
			}
			expect({ open, depth, lowest }).toStrictEqual({ open, depth: 0, lowest: 0 });
		}
	});

	it("doubles a quote inside a string", () => {
		const descriptions = [...lookups.dictionaries.values()].flatMap((map) =>
			[...map.values()].flat(),
		);
		expect(descriptions.some((text) => text.includes("'"))).toBe(true);
		expect(script).toContain("''");
	});

	// A new command or flag is in the table, so it is in the script with no edit here.
	it("holds every visible command, flag and fixed value in the table", () => {
		const commands = table();
		const visible = commands.entries.filter((entry) => !entry.hidden);
		const child = dictionary("child");
		const flag = dictionary("flag");
		const arg = dictionary("arg");
		const variadic = dictionary("variadic");
		const words = dictionary("words");
		const flags = dictionary("flags");
		const wrong: string[] = [];
		for (const entry of visible) {
			const parent = entry.path.slice(0, -1).join(" ");
			const key = entry.path.join(" ");
			for (const word of [entry.path.at(-1) ?? "", ...entry.aliases]) {
				if (child.get(`${parent}/${word}`) !== key) wrong.push(`child ${parent}/${word}`);
			}
			if (!names(words.get(parent)).includes(entry.path.at(-1) ?? "")) {
				wrong.push(`words ${parent}: ${entry.path.at(-1)}`);
			}
			const offered = [...names(flags.get(key)), ...names(lookups.common)];
			for (let depth = 1; depth <= entry.path.length; depth += 1) {
				for (const option of commands.find(entry.path.slice(0, depth))?.options ?? []) {
					if (option.long !== null && !offered.includes(option.long)) {
						wrong.push(`flags ${key}: ${option.long}`);
					}
				}
			}
			for (const option of entry.options) {
				if (option.choices === null || option.long === null) continue;
				const answer = flag.get(`${key}/${option.long}`);
				if (typeof answer !== "string" || !answer.endsWith(option.choices.join(" "))) {
					wrong.push(`flag ${key}/${option.long}: ${String(answer)}`);
				}
			}
			entry.arguments.forEach((argument, index) => {
				if (argument.choices === null) return;
				const last = index === entry.arguments.length - 1 && argument.variadic;
				const answer = last ? variadic.get(key) : arg.get(`${key}/${index}`);
				if (typeof answer !== "string" || !answer.endsWith(argument.choices.join(" "))) {
					wrong.push(`arg ${key}/${index}: ${String(answer)}`);
				}
			});
		}
		expect(wrong).toStrictEqual([]);
		expect(names(lookups.common)).toEqual(
			expect.arrayContaining(["--json", "--project", "--read-only", "--help"]),
		);
		expect(child.size).toBeGreaterThan(150);
	});
});

const noBash =
	process.platform === "win32"
		? "the comparison with bash's lookups runs on macOS and Linux"
		: spawnSync("bash", ["-c", "exit 0"], { stdio: "ignore" }).status === 0
			? undefined
			: "bash isn't installed";

describe("its lookups", () => {
	// Every entry of the PowerShell tables, asked of the bash script's own lookup functions, which bash's tests drive:
	// the two scripts answer the same from the same table.
	it.skipIf(noBash !== undefined)(
		skipped("answer as bash's do, entry by entry", noBash),
		spawns,
		() => {
			const sh = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
			const split = (key: string): [string, string] => {
				const at = key.indexOf("/");
				return [key.slice(0, at), key.slice(at + 1)];
			};
			const asks: [string, string][] = [];
			const ask = (question: string, wanted: string): void => {
				asks.push([question, wanted]);
			};
			for (const [key, value] of dictionary("child")) {
				ask(`_shipfr_child ${split(key).map(sh).join(" ")}`, String(value));
			}
			for (const [key, value] of dictionary("flag")) {
				ask(`_shipfr_flag ${split(key).map(sh).join(" ")}`, String(value));
			}
			for (const [name, value] of dictionary("commonFlag")) {
				ask(`_shipfr_flag 'issue list' ${sh(name)}`, String(value));
			}
			for (const [key, value] of dictionary("arg")) {
				ask(`_shipfr_arg ${split(key).map(sh).join(" ")}`, String(value));
			}
			for (const [key, value] of dictionary("variadic")) {
				ask(`_shipfr_arg ${sh(key)} 99`, String(value));
			}
			for (const [key, value] of dictionary("words")) {
				ask(`_shipfr_words ${sh(key)} ''`, names(value).join(" "));
			}
			for (const [key, value] of dictionary("flags")) {
				ask(`_shipfr_flags ${sh(key)} ''`, names(value).join(" "));
			}
			const bash = completionScript(table(), "bash", VERSION);
			const program = [
				bash,
				...asks.map(([question]) => `r='<none>'; ${question}; printf '%s\\n' "$r"`),
				`printf '%s\\n' "$_shipfr_common"`,
			].join("\n");
			const result = spawnSync("bash", ["--norc", "--noprofile", "-s"], {
				input: program,
				encoding: "utf8",
				env: { PATH: process.env.PATH ?? "", LC_ALL: "C" },
			});
			expect(result.stderr).toBe("");
			const answers = result.stdout.split("\n");
			const differ = asks.flatMap(([question, wanted], index) =>
				answers[index] === wanted ? [] : [`${question}: bash ${answers[index]}, here ${wanted}`],
			);
			expect(differ).toStrictEqual([]);
			expect(answers[asks.length]).toBe(names(lookups.common).join(" "));
			expect(asks.length).toBeGreaterThan(500);
		},
	);
});

describe("PowerShell's stderr", () => {
	it("is empty when it holds only progress records, and kept whole when it holds anything else", () => {
		const progress = (text: string): string =>
			`<Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T><T>System.Object</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>${text}</AV><AI>0</AI><Nil /><PI>-1</PI><PC>-1</PC><T>Completed</T><SR>-1</SR><SD> </SD></PR></MS></Obj>`;
		const objs = (inner: string): string =>
			`<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">${inner}</Objs>`;
		const only = `#< CLIXML\r\n${objs(progress("Preparing modules for first use."))}\r\n`;
		const twice = `${only}#< CLIXML\r\n${objs(progress("a") + progress("b"))}`;
		const error = `#< CLIXML\r\n${objs(`${progress("a")}<S S="Error">Get-Content : not found_x000D__x000A_</S>`)}`;
		expect([only, twice, "", error, "plain error\n"].map(withoutProgress)).toStrictEqual([
			"",
			"",
			"",
			error,
			"plain error\n",
		]);
	});
});

/** pwsh is PowerShell 7 on any system; powershell is Windows PowerShell 5.1, on Windows only. */
const SHELLS = ["pwsh", "powershell"] as const;
type Shell = (typeof SHELLS)[number];

function installed(shell: Shell): boolean {
	const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
		stdio: "ignore",
		windowsHide: true,
	});
	return result.error === undefined && result.status === 0;
}

let root = "";
/** The folder the shell runs in, with a file and a folder for file completion. */
let work = "";
let saved = "";
let driver = "";

beforeAll(() => {
	root = tempRoot("shipfr-completion-ps-");
	work = join(root, "work");
	mkdirSync(join(work, "notes"), { recursive: true });
	writeFileSync(join(work, "backlog.csv"), "title\n");
	saved = join(root, "shipfr.ps1");
	writeFileSync(saved, script);
	// Loads the script as a profile would, then completes each line of a file with the cursor at its end, printing the
	// completions of each on one line, separated by \x1f.
	driver = join(root, "driver.ps1");
	writeFileSync(
		driver,
		[
			"param([string]$Script, [string]$Lines)",
			// Progress records ("Preparing modules for first use") go to a redirected stderr as CLIXML.
			"$ProgressPreference = 'SilentlyContinue'",
			"$ErrorActionPreference = 'Stop'",
			"Get-Content -Raw -LiteralPath $Script | Invoke-Expression",
			"$separator = [string][char]0x1f",
			"foreach ($line in [System.IO.File]::ReadAllLines($Lines)) {",
			"\t$found = TabExpansion2 -inputScript $line -cursorColumn $line.Length",
			"\t$texts = @($found.CompletionMatches | ForEach-Object { $_.CompletionText })",
			"\t[Console]::Out.WriteLine($texts -join $separator)",
			"}",
			"",
		].join("\n"),
	);
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

/** This environment with another PATH, under whatever case Windows spells it in. */
function withPath(path: string): NodeJS.ProcessEnv {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"),
	);
	return { ...env, PATH: path };
}

/**
 * PowerShell's stderr without its progress records, which a redirected stderr gets as CLIXML when progress is shown
 * before the driver silences it ("Preparing modules for first use"); any other record keeps the whole of it.
 */
function withoutProgress(stderr: string): string {
	const rest = stderr
		.replaceAll("#< CLIXML", "")
		.replace(/<Obj S="progress"[\s\S]*?<\/Obj>/g, "")
		.replace(/<Objs\b[^>]*>\s*<\/Objs>/g, "")
		.trim();
	return stderr.startsWith("#< CLIXML") && rest === "" ? "" : stderr;
}

/** What PowerShell completes for each line, with the cursor at its end; one PowerShell runs every line. */
function complete(shell: Shell, lines: readonly string[], path?: string): string[][] {
	const file = join(root, `lines-${shell}.txt`);
	writeFileSync(file, `${lines.join("\n")}\n`);
	const result = spawnSync(
		shell,
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			driver,
			"-Script",
			saved,
			"-Lines",
			file,
		],
		{
			cwd: work,
			encoding: "utf8",
			windowsHide: true,
			env: path === undefined ? process.env : withPath(path),
		},
	);
	if (result.error !== undefined) throw result.error;
	expect(withoutProgress(result.stderr), `${shell} wrote to stderr`).toBe("");
	expect(result.status).toBe(0);
	return result.stdout
		.split(/\r?\n/)
		.slice(0, lines.length)
		.map((line) => line.split("\x1f").filter((word) => word !== ""));
}

for (const shell of SHELLS) {
	const why = installed(shell)
		? undefined
		: shell === "pwsh"
			? "pwsh isn't installed"
			: "Windows PowerShell is Windows' own";

	describe.skipIf(why !== undefined)(skipped(`${shell} completes`, why), () => {
		it("commands, subcommands and flags, leaving hidden ones out", spawns, () => {
			const [is, top, show, dep, mcp, direction, project, version, alias, after] = complete(shell, [
				"shipfr is",
				"shipfr ",
				"shipfr issue sh",
				"shipfr issue dep a",
				"shipfr mcp s",
				"shipfr issue list --dir",
				"shipfr --pro",
				"shipfr issue list --vers",
				"shipfr doc edit --cl",
				"shipfr --project issue issue li",
			]);
			expect(is).toStrictEqual(["issue"]);
			expect(top).toContain("completion");
			expect(top).toContain("doctor");
			expect(top).not.toContain("help");
			expect(show).toStrictEqual(["show"]);
			expect(dep).toStrictEqual(["add"]);
			expect(mcp).toStrictEqual(["setup"]);
			expect(direction).toStrictEqual(["--direction"]);
			expect(project).toStrictEqual(["--project"]);
			expect(version).toStrictEqual([]);
			expect(alias).toStrictEqual(["--clear"]);
			expect(after).toStrictEqual(["list", "link", "links"]);
		});

		it("fixed values, after a flag, with = and as arguments", spawns, () => {
			const [spaced, joined, clients, settings, shells, sort] = complete(shell, [
				"shipfr issue list --direction ",
				"shipfr issue list --direction=d",
				"shipfr mcp setup ",
				"shipfr settings unset retention.",
				"shipfr completion ",
				"shipfr issue list --status todo --sort ti",
			]);
			expect(spaced).toStrictEqual(["asc", "desc"]);
			expect(joined).toStrictEqual(["--direction=desc"]);
			expect(clients).toStrictEqual([...MCP_CLIENTS]);
			expect(settings).toStrictEqual(SETTING_NAMES.filter((name) => name.startsWith("retention.")));
			expect(shells).toStrictEqual([...COMPLETION_SHELLS]);
			expect(sort).toStrictEqual(["title"]);
		});

		it("files and folders where a path goes", spawns, () => {
			const [file, folder] = complete(shell, [
				"shipfr import csv back",
				"shipfr issue edit ATL-1 --body-file no",
			]);
			// PowerShell writes a path from the folder: `.\backlog.csv` on Windows, `./backlog.csv` elsewhere.
			expect(file).toStrictEqual([expect.stringMatching(/^\.[/\\]backlog\.csv$/)]);
			expect(folder).toStrictEqual([expect.stringMatching(/^\.[/\\]notes[/\\]?$/)]);
		});

		// npm's shims on PATH, as a global install leaves them: PowerShell runs `shipfr.ps1` (or `shipfr.cmd`) for
		// `shipfr`, and the completer is registered under each name.
		it("with npm's shims on PATH, typed as shipfr, shipfr.cmd or shipfr.ps1", spawns, () => {
			const bin = join(root, "npm");
			mkdirSync(bin, { recursive: true });
			writeFileSync(join(bin, "shipfr.ps1"), "#!/usr/bin/env pwsh\nexit 0\n");
			writeFileSync(join(bin, "shipfr.cmd"), "@exit /b 0\r\n");
			const separator = process.platform === "win32" ? ";" : ":";
			const answers = complete(
				shell,
				["shipfr is", "shipfr.cmd is", "shipfr.ps1 is", "shipfr issue list --dir"],
				`${bin}${separator}${process.env.PATH ?? process.env.Path ?? ""}`,
			);
			expect(answers).toStrictEqual([["issue"], ["issue"], ["issue"], ["--direction"]]);
		});

		// A new command or flag is in the table, so it completes with no edit here.
		it("every visible command, flag and fixed value in the table", spawns, () => {
			const commands = table();
			const visible = commands.entries.filter((entry) => !entry.hidden);
			const lines: string[] = [];
			const expected: { readonly has: readonly string[]; readonly exact: boolean }[] = [];
			const ask = (words: readonly string[], has: readonly string[], exact = false): void => {
				lines.push(["shipfr", ...words].join(" "));
				expected.push({ has, exact });
			};
			for (const entry of visible) {
				const word = entry.path.at(-1) ?? "";
				ask([...entry.path.slice(0, -1), word.slice(0, 2)], [word]);
				const flags = entry.path.flatMap((_, depth) =>
					(commands.find(entry.path.slice(0, depth + 1))?.options ?? []).flatMap((option) =>
						option.long === null ? [] : [option.long],
					),
				);
				ask([...entry.path, "--"], [...flags, "--json", "--project", "--help"]);
				for (const option of entry.options) {
					if (option.choices === null || option.long === null) continue;
					ask([...entry.path, option.long, ""], option.choices, true);
				}
				const children = visible.some(
					(child) =>
						child.path.length === entry.path.length + 1 &&
						child.path.slice(0, -1).join(" ") === entry.path.join(" "),
				);
				const first = entry.arguments[0];
				if (!children && first?.choices) ask([...entry.path, ""], first.choices, true);
			}
			const answers = complete(shell, lines);
			const wrong = expected.flatMap(({ has, exact }, index) => {
				const got = answers[index] ?? [];
				const ok = exact
					? JSON.stringify(got) === JSON.stringify(has)
					: has.every((word) => got.includes(word));
				return ok ? [] : [`${lines[index]}: ${got.join(" ")} (wanted ${has.join(" ")})`];
			});
			expect(wrong).toStrictEqual([]);
			expect(lines.length).toBeGreaterThan(300);
		});
	});
}
