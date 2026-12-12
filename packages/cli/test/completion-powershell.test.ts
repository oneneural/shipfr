import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMPLETION_SHELLS, MCP_CLIENTS, SETTING_NAMES } from "@shipfr/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { tempRoot } from "../../../test/temp.ts";
import { PROCESS_TIMEOUT, spawns } from "../../../test/timeouts.ts";
import type { CommandTable } from "../src/commands/table.ts";
import { completionScript } from "../src/completion.ts";
import { buildProgram } from "../src/run.ts";
import { createRunner } from "../src/runner.ts";

// SHIP-364.7, ADR 0036: `shipfr completion powershell` gives a Register-ArgumentCompleter script from the command
// table, for PowerShell 7 and Windows PowerShell 5.1. Without PowerShell, its tables are read here and checked
// against the command table and bash's lookups, and its code against the syntax 5.1 reads; where pwsh (or Windows'
// powershell.exe) is installed, as on Windows (ci.yml's windows job), TabExpansion2 completes through it. A line that
// completes nothing there says why: the token at the cursor, and what the completer answers when called directly.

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

/**
 * A command with flags of its own, `--expected-revision` among them, which the PowerShell tests complete a bare `--`
 * after; bash checks it below, so a command with only subcommands (`issue dep`) fails here, not on Windows.
 */
const WITH_FLAGS = "issue dep add";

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
	for (const [, name, key, value] of text.matchAll(/^\t+\$(\w+)\[('(?:[^']|'')*')\] = (.*)$/gm)) {
		if (name === undefined || key === undefined || value === undefined) continue;
		const dictionary = dictionaries.get(name) ?? new Map<string, string | string[]>();
		dictionaries.set(name, dictionary);
		if (dictionary.has(unquote(key))) throw new Error(`${name} sets ${key} twice`);
		dictionary.set(unquote(key), value.startsWith("@(") ? list(value) : unquote(value));
	}
	const common = /^\t+\$common = (@\(.*\))$/m.exec(text)?.[1] ?? "";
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
		const lines = script.split("\n");
		expect(lines.slice(0, 8)).toStrictEqual([
			`# shipfr completion for powershell, from ShipFR ${VERSION}. Load it again after an upgrade.`,
			"# Load it in this shell:  shipfr completion powershell | Out-String | Invoke-Expression",
			"# Load it in every shell: add that line to your profile, the file $PROFILE names.",
			"# It works in PowerShell 7 and in Windows PowerShell 5.1, where it also defines TabExpansion.",
			"# It never runs ShipFR: every command, flag and fixed value it completes is written below.",
			// A scope of its own: in PowerShell 7 loading it defines nothing else.
			"& {",
			"\t$complete = {",
			"\t\tparam($wordToComplete, $commandAst, $cursorPosition)",
		]);
		// The completer's block closes before it is registered, at the script's own level.
		const registered = lines.indexOf(
			"\tRegister-ArgumentCompleter -Native -CommandName 'shipfr', 'shipfr.cmd', 'shipfr.ps1' -ScriptBlock $complete",
		);
		expect(lines[registered - 1]).toBe("\t}");
		expect(
			lines.slice(8, registered - 1).every((line) => line === "" || line.startsWith("\t\t")),
		).toBe(true);
		expect(script.endsWith("\n\t}\n}\n")).toBe(true);
		expect(script.match(/Register-ArgumentCompleter/g)).toHaveLength(1);
	});

	// Windows PowerShell 5.1 has no case for a bare `--` in its completion (PowerShell 6.0 added it), so it calls no
	// completer there; it calls a function named TabExpansion first, if there is one (PowerShell 7.4 stopped). Where 5.1
	// runs, "powershell completes" below proves it; here, that the hook is 5.1's only and passes other lines on.
	it("in Windows PowerShell 5.1 only, answers a bare -- through TabExpansion and passes every other line on", () => {
		const lines = script.split("\n");
		const gate = lines.indexOf("\tif ($PSVersionTable.PSVersion.Major -lt 6) {");
		expect(gate).toBeGreaterThan(0);
		const hook = lines.slice(gate, lines.indexOf("\t}", gate) + 1);
		expect(lines.slice(gate + hook.length)).toStrictEqual(["}", ""]);
		// The function TabExpansion before it, taken before this one replaces it, gets every line this one doesn't answer.
		expect(hook.slice(1, 4)).toStrictEqual([
			"\t\t$previous = $null",
			"\t\t$defined = Get-Item -Path 'function:TabExpansion' -ErrorAction Ignore",
			"\t\tif ($null -ne $defined) { $previous = $defined.ScriptBlock }",
		]);
		expect(hook).toContain("\t\t\tparam($line, $lastWord)");
		expect(hook).toContain("\t\t\tif ($lastWord -ceq '--') {");
		expect(hook).toContain(
			"\t\t\t\t\tif (@('shipfr', 'shipfr.cmd', 'shipfr.ps1') -contains $name) {",
		);
		expect(hook).toContain("\t\t\t\t\t\treturn & $complete '--' $command $line.Length");
		expect(hook).toContain("\t\t\tif ($null -ne $previous) { & $previous $line $lastWord }");
		expect(hook.at(-2)).toBe(
			"\t\tSet-Item -Path 'function:global:TabExpansion' -Value $hook.GetNewClosure()",
		);
		expect(script.match(/TabExpansion'/g)).toHaveLength(2);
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

	// The line the PowerShell tests type for a command's own flags, completed by bash's script from the same table.
	it.skipIf(noBash !== undefined)(
		skipped(
			`give ${WITH_FLAGS}'s own flags after a bare --, as the PowerShell tests expect`,
			noBash,
		),
		spawns,
		() => {
			const words = ["shipfr", ...WITH_FLAGS.split(" "), "--"];
			const program = [
				completionScript(table(), "bash", VERSION),
				`COMP_WORDS=(${words.join(" ")}); COMP_CWORD=${words.length - 1}; COMPREPLY=(); _shipfr; printf '%s\\n' "\${COMPREPLY[@]}"`,
			].join("\n");
			const result = spawnSync("bash", ["--norc", "--noprofile", "-s"], {
				input: program,
				encoding: "utf8",
				env: { PATH: process.env.PATH ?? "", LC_ALL: "C" },
			});
			expect(result.stderr).toBe("");
			const flags = result.stdout.split("\n").filter((word) => word !== "");
			expect(flags).toContain("--expected-revision");
			expect(flags.every((word) => word.startsWith("--"))).toBe(true);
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

/** The time for the test that completes a line for every command, flag and value: about three times its time on Windows. */
const EVERY_LINE = { timeout: 3 * PROCESS_TIMEOUT } as const;

/**
 * pwsh is PowerShell 7 on any system; powershell is Windows PowerShell 5.1 on Windows, but on macOS's GitHub runner a
 * link to pwsh (SHIP-387). A test that depends on the version asks the shell for it, never goes by its name.
 */
const SHELLS = ["pwsh", "powershell"] as const;
type Shell = (typeof SHELLS)[number];

/** The shell's PowerShell version, such as 5.1.22621.4391 or 7.6.11, or undefined when it isn't installed. */
function installed(shell: Shell): string | undefined {
	const result = spawnSync(
		shell,
		["-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"],
		{ encoding: "utf8", windowsHide: true },
	);
	if (result.error !== undefined || result.status !== 0) return undefined;
	return result.stdout.trim();
}

let root = "";
/** The folder the shell runs in, with a file and a folder for file completion. */
let work = "";
let saved = "";
/** A script that completes nothing, loaded in place of ShipFR's to see what PowerShell completes without it. */
let none = "";
let driver = "";

beforeAll(() => {
	root = tempRoot("shipfr-completion-ps-");
	work = join(root, "work");
	mkdirSync(join(work, "notes"), { recursive: true });
	writeFileSync(join(work, "backlog.csv"), "title\n");
	saved = join(root, "shipfr.ps1");
	writeFileSync(saved, script);
	none = join(root, "none.ps1");
	writeFileSync(none, "# Completes nothing.\n");
	// Runs the file -Before names, if any, then loads the script as a profile would, then completes each line of a file with the
	// cursor at its end, printing the completions of each on one line, separated by \x1f. A line that completes nothing
	// gets, after \x1e, why: PowerShell's version, the token at the cursor, whether a TabExpansion is defined (Windows
	// PowerShell 5.1 calls it first) and what the script's completer, $complete, answers when called directly.
	driver = join(root, "driver.ps1");
	writeFileSync(
		driver,
		[
			"param([string]$Script, [string]$Lines, [string]$Before = '')",
			// Progress records ("Preparing modules for first use") go to a redirected stderr as CLIXML.
			"$ProgressPreference = 'SilentlyContinue'",
			"$ErrorActionPreference = 'Stop'",
			"if ($Before -ne '') { Get-Content -Raw -LiteralPath $Before | Invoke-Expression }",
			"$text = Get-Content -Raw -LiteralPath $Script",
			"$text | Invoke-Expression",
			"function Why([string]$line) {",
			"\ttry {",
			"\t\t$tokens = $null",
			"\t\t$errors = $null",
			"\t\t$ast = [System.Management.Automation.Language.Parser]::ParseInput($line, [ref]$tokens, [ref]$errors)",
			"\t\t$at = $null",
			"\t\tforeach ($token in $tokens) {",
			"\t\t\tif ($token.Kind -ne 'EndOfInput' -and $token.Extent.EndOffset -eq $line.Length) { $at = $token }",
			"\t\t}",
			"\t\t$word = ''",
			"\t\t$kind = 'none, a new word'",
			"\t\tif ($null -ne $at) { $word = $at.Text; $kind = [string]$at.Kind }",
			"\t\t$command = $null",
			"\t\tforeach ($node in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true)) { $command = $node }",
			"\t\t$whole = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$null)",
			"\t\t$assigned = $whole.Find({ $args[0] -is [System.Management.Automation.Language.AssignmentStatementAst] -and $args[0].Left.Extent.Text -eq '$complete' }, $true)",
			"\t\t$block = $assigned.Right.Extent.Text",
			"\t\t$complete = [scriptblock]::Create($block.Substring(1, $block.Length - 2))",
			"\t\t$direct = 'no command at the cursor'",
			"\t\tif ($null -ne $command) {",
			"\t\t\t$words = @(& $complete $word $command $line.Length | ForEach-Object { $_.CompletionText })",
			"\t\t\t$direct = 'nothing'",
			"\t\t\tif ($words.Count -gt 0) { $direct = ($words | Select-Object -First 4) -join ' ' }",
			"\t\t\tif ($words.Count -gt 4) { $direct = $direct + ' and ' + ($words.Count - 4) + ' more' }",
			"\t\t}",
			"\t\t$hook = 'none'",
			"\t\tif (Test-Path -Path 'function:TabExpansion') { $hook = 'defined' }",
			`\t\treturn "PowerShell $($PSVersionTable.PSVersion), the token at the cursor $kind '$word', TabExpansion $hook, the completer called directly answers $direct"`,
			"\t} catch {",
			`\t\treturn "no reason found: $_"`,
			"\t}",
			"}",
			"$separator = [string][char]0x1f",
			"$because = [string][char]0x1e",
			"foreach ($line in [System.IO.File]::ReadAllLines($Lines)) {",
			"\t$found = TabExpansion2 -inputScript $line -cursorColumn $line.Length",
			"\t$texts = @($found.CompletionMatches | ForEach-Object { $_.CompletionText })",
			"\t$out = $texts -join $separator",
			"\tif ($texts.Count -eq 0) { $out = $because + ((Why $line) -replace '\\s+', ' ') }",
			"\t[Console]::Out.WriteLine($out)",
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

/** PowerShell's stdout for a file of its code, run in the folder with file completions, after checking stderr is empty. */
function runPowerShell(
	shell: Shell,
	file: string,
	args: readonly string[],
	path: string | undefined,
): string {
	const result = spawnSync(
		shell,
		["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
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
	return result.stdout;
}

/** What PowerShell completed for a line and, when that is nothing, why: the driver's diagnosis. */
interface Answer {
	readonly words: string[];
	readonly why: string;
}

/** The driver's line for one completion: the words separated by \x1f, else \x1e and why there are none. */
function readAnswer(line: string): Answer {
	const [words = "", why = ""] = line.split("\x1e");
	return { words: words.split("\x1f").filter((word) => word !== ""), why };
}

interface Options {
	/** PATH for PowerShell, in place of this one. */
	readonly path?: string;
	/** PowerShell run before the script loads, as a profile's earlier lines would. */
	readonly before?: string;
	/** A file to load in place of ShipFR's script, to see what PowerShell completes without it. */
	readonly script?: string;
}

/** What PowerShell completes for each line, with the cursor at its end; one PowerShell runs every line. */
function complete(shell: Shell, lines: readonly string[], options: Options = {}): string[][] {
	return answers(shell, lines, options).map((answer) => answer.words);
}

/** The same, each with why it completes nothing when it does. */
function answers(shell: Shell, lines: readonly string[], options: Options = {}): Answer[] {
	const file = join(root, `lines-${shell}.txt`);
	writeFileSync(file, `${lines.join("\n")}\n`);
	const stdout = runPowerShell(
		shell,
		driver,
		[
			"-Script",
			options.script ?? saved,
			"-Lines",
			file,
			...(options.before === undefined ? [] : ["-Before", before(shell, options.before)]),
		],
		options.path,
	);
	return stdout.split(/\r?\n/).slice(0, lines.length).map(readAnswer);
}

/** What each PowerShell expression gives, as one line, when run after `first` and then the script, loaded as a profile would. */
function evaluate(shell: Shell, first: string, expressions: readonly string[]): string[] {
	const file = join(root, `evaluate-${shell}.ps1`);
	writeFileSync(
		file,
		[
			"param([string]$Script)",
			"$ProgressPreference = 'SilentlyContinue'",
			"$ErrorActionPreference = 'Stop'",
			first,
			"Get-Content -Raw -LiteralPath $Script | Invoke-Expression",
			...expressions.map((expression) => `[Console]::Out.WriteLine([string](${expression}))`),
			"",
		].join("\n"),
	);
	return runPowerShell(shell, file, ["-Script", saved], undefined)
		.split(/\r?\n/)
		.slice(0, expressions.length);
}

/** A file holding PowerShell to run first, so no quoting of a command line reaches it. */
function before(shell: Shell, text: string): string {
	const file = join(root, `before-${shell}.ps1`);
	writeFileSync(file, `${text}\n`);
	return file;
}

for (const shell of SHELLS) {
	const version = installed(shell);
	const why =
		version !== undefined
			? undefined
			: shell === "pwsh"
				? "pwsh isn't installed"
				: "Windows PowerShell is Windows' own";

	describe.skipIf(why !== undefined)(skipped(`${shell} completes`, why), () => {
		it("commands, subcommands and flags, leaving hidden ones out", spawns, () => {
			const [is, top, show, dep, mcp, direction, project, version, alias, after, bare] = complete(
				shell,
				[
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
					"shipfr --",
				],
			);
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
			// A bare --: Windows PowerShell 5.1 answers it through the script's TabExpansion.
			expect(bare).toEqual(expect.arrayContaining(["--json", "--project", "--help"]));
			expect((bare ?? []).every((word) => word.startsWith("--"))).toBe(true);
		});

		// The script replaces a TabExpansion defined before it in Windows PowerShell 5.1 only, with one that answers a bare
		// -- after shipfr and passes every other line to it. In PowerShell 6 and later it defines none, so the one before
		// stays as it was (7.4 and later call none when completing). The version decides, not the shell's name.
		it("with a TabExpansion defined before it, which keeps answering its own lines", spawns, () => {
			const first = [
				"function global:TabExpansion($line, $lastWord) {",
				"\tif ($lastWord -ceq '--x') { 'from-before' }",
				"}",
			].join("\n");
			const lines = ["other --x", `shipfr ${WITH_FLAGS} --`, "other --"];
			const [own, flags, other] = complete(shell, lines, { before: first });
			expect(flags).toContain("--expected-revision");
			expect((flags ?? []).every((word) => word.startsWith("--"))).toBe(true);
			expect(other).toStrictEqual([]);
			// Called as PowerShell calls it, it answers its own line in every version.
			expect(evaluate(shell, first, ["TabExpansion 'other --x' '--x'"])).toStrictEqual([
				"from-before",
			]);
			// Completing its line, 5.1 reaches it through the script's TabExpansion; 6 and later complete what they would
			// without the script.
			const without = complete(shell, ["other --x"], { before: first, script: none });
			const major = Number(version?.split(".")[0]);
			expect({ version, own }).toStrictEqual({
				version,
				own: major < 6 ? ["from-before"] : without[0],
			});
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
			const found = complete(
				shell,
				[
					"shipfr is",
					"shipfr.cmd is",
					"shipfr.ps1 is",
					"shipfr issue list --dir",
					`shipfr.ps1 ${WITH_FLAGS} --`,
				],
				{ path: `${bin}${separator}${process.env.PATH ?? process.env.Path ?? ""}` },
			);
			expect(found.slice(0, 4)).toStrictEqual([["issue"], ["issue"], ["issue"], ["--direction"]]);
			expect(found[4]).toContain("--expected-revision");
		});

		// A new command or flag is in the table, so it completes with no edit here. One PowerShell completes every line,
		// over 300 of them, and each completion runs the completer's script block, which builds its lookups again: on
		// Windows' runner that took 55 s in 5.1 and 63 s in pwsh (run 48976103596), past `spawns`' 60 s (SHIP-364.20).
		it("every visible command, flag and fixed value in the table", EVERY_LINE, () => {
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
			const found = answers(shell, lines);
			const wrong = expected.flatMap(({ has, exact }, index) => {
				const { words: got, why } = found[index] ?? {
					words: [],
					why: "PowerShell printed no line",
				};
				const ok = exact
					? JSON.stringify(got) === JSON.stringify(has)
					: has.every((word) => got.includes(word));
				const because = why === "" ? "" : `; why: ${why}`;
				return ok ? [] : [`${lines[index]}: ${got.join(" ")} (wanted ${has.join(" ")}${because})`];
			});
			expect(wrong).toStrictEqual([]);
			expect(lines.length).toBeGreaterThan(300);
		});
	});
}
