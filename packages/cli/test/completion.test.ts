import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BULK_FIELDS,
	COMPLETION_SHELLS,
	type CompletionShell,
	MCP_CLIENTS,
	SETTING_NAMES,
	type ServiceControl,
	type ShipfrApi,
} from "@shipfr/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeFolder } from "../../../test/temp.ts";
import { spawns } from "../../../test/timeouts.ts";
import { DOC_CLEARABLE } from "../src/commands/doc.ts";
import { CLEARABLE } from "../src/commands/issue-input.ts";
import { type CommandTable, VALUES } from "../src/commands/table.ts";
import { completionScript } from "../src/completion.ts";
import { runCli } from "../src/index.ts";
import { buildProgram } from "../src/run.ts";
import { createRunner } from "../src/runner.ts";

// SHIP-357.3, ADR 0034 call 2: `shipfr completion bash|zsh|fish` prints a static script from the command table. Each
// script parses in its shell; bash completes commands, subcommands, flags and fixed values, read through COMPREPLY;
// and no completion runs ShipFR. A shell that isn't installed is skipped, and the test's name says so.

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

/** The shells driven here; PowerShell's script has its own tests (completion-powershell.test.ts). */
const POSIX_SHELLS = ["bash", "zsh", "fish"] as const;
type PosixShell = (typeof POSIX_SHELLS)[number];

/** Whether a shell is installed: it starts and exits 0. */
function installed(shell: PosixShell): boolean {
	const result = spawnSync(shell, ["-c", "exit 0"], { stdio: "ignore" });
	return result.error === undefined && result.status === 0;
}

const HAS = Object.fromEntries(POSIX_SHELLS.map((shell) => [shell, installed(shell)])) as Record<
	PosixShell,
	boolean
>;
const named = (shell: PosixShell, title: string): string =>
	HAS[shell] ? title : `${title} (skipped: ${shell} isn't installed)`;

let root = "";
/** The folder the shells run in, with a file and a folder for file completion. */
let work = "";
/** A `shipfr` on PATH that leaves a mark if anything runs it. */
let mark = "";
let env: NodeJS.ProcessEnv = {};
const scripts = {} as Record<CompletionShell, string>;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "shipfr-completion-"));
	work = join(root, "work");
	mkdirSync(join(work, "notes"), { recursive: true });
	writeFileSync(join(work, "backlog.csv"), "title\n");
	const bin = join(root, "bin");
	mkdirSync(bin);
	mark = join(root, "ran");
	writeFileSync(join(bin, "shipfr"), `#!/bin/sh\ntouch '${mark}'\n`);
	chmodSync(join(bin, "shipfr"), 0o755);
	const home = join(root, "home");
	mkdirSync(home);
	env = {
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		HOME: home,
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_CACHE_HOME: join(home, ".cache"),
		LC_ALL: "C",
	};
	const commands = table();
	for (const shell of COMPLETION_SHELLS) {
		const path = join(root, `shipfr.${shell}`);
		writeFileSync(path, completionScript(commands, shell, VERSION));
		scripts[shell] = path;
	}
});

afterAll(async () => {
	expect(existsSync(mark), "a completion ran shipfr").toBe(false);
	await removeFolder(root);
});

const shQuote = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

function shell(command: string, args: readonly string[], input = ""): string {
	const result = spawnSync(command, args, { cwd: work, env, input, encoding: "utf8" });
	if (result.error !== undefined) throw result.error;
	expect(result.stderr, `${command} wrote to stderr`).toBe("");
	expect(result.status).toBe(0);
	return result.stdout;
}

/**
 * What bash completes for each line of words, the last being the word at the cursor: COMPREPLY, as a completion
 * function leaves it. One bash runs every line.
 */
function bash(lines: readonly (readonly string[])[]): string[][] {
	const program = [
		`source ${shQuote(scripts.bash)}`,
		...lines.map(
			(words) =>
				`COMP_WORDS=(${words.map(shQuote).join(" ")}); COMP_CWORD=${words.length - 1}; COMPREPLY=(); _shipfr; printf '%s\\x1f' "\${COMPREPLY[@]}"; echo`,
		),
	].join("\n");
	const out = shell("bash", ["--norc", "--noprofile", "-s"], program);
	return out
		.split("\n")
		.slice(0, lines.length)
		.map((line) => line.split("\x1f").filter((word) => word !== ""));
}

const complete = (...words: string[]): string[] => bash([["shipfr", ...words]])[0] ?? [];

/** Runs one `shipfr` command with an API that fails the test if the command calls it. */
async function run(
	argv: readonly string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const calls: string[] = [];
	const api = new Proxy({} as ShipfrApi, {
		get: (_target, name) => async () => {
			calls.push(String(name));
			throw new Error("completion calls no API");
		},
	});
	const code = await runCli({
		argv,
		cwd: "/home/dana",
		env: { HOME: "/home/dana" },
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		api,
		service: {} as ServiceControl,
		version: VERSION,
	} as never);
	expect(calls).toStrictEqual([]);
	return { code, stdout, stderr };
}

describe("shipfr completion", () => {
	it.each(COMPLETION_SHELLS)("prints the %s script, naming its version", async (name) => {
		const result = await run(["completion", name]);
		expect(result).toMatchObject({ code: 0, stderr: "" });
		expect(result.stdout).toBe(completionScript(table(), name, VERSION));
		expect(result.stdout).toContain(`# shipfr completion for ${name}, from ShipFR ${VERSION}.`);
	});

	it("gives the script in an envelope with --json", async () => {
		const result = await run(["completion", "zsh", "--json"]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "completion",
			data: { shell: "zsh", version: VERSION, script: completionScript(table(), "zsh", VERSION) },
			meta: { warnings: [] },
		});
	});

	it("refuses another shell as a usage error, under its name", async () => {
		const result = await run(["completion", "tcsh", "--json"]);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "completion",
			error: { code: "invalid_input", hint: "Run `shipfr completion --help`." },
		});
		expect(JSON.parse(result.stdout).error.message).toContain("bash, zsh, fish");
	});

	it("says how to load the script in each shell", async () => {
		const { stdout } = await run(["completion", "--help"]);
		// eval, not source <(...): bash 3.2, macOS's, reads a process substitution as empty.
		expect(stdout).toContain('eval "$(shipfr completion bash)"');
		expect(stdout).toContain('eval "$(shipfr completion zsh)"');
		expect(stdout).not.toContain("source <(");
		expect(stdout).toContain("mkdir -p ~/.zfunc");
		expect(stdout).toContain("shipfr completion fish | source");
		expect(stdout).toContain("shipfr completion powershell | Out-String | Invoke-Expression");
		expect(stdout).toContain("$PROFILE");
		// A new Windows account has no profile folder, and the Restricted policy loads no profile.
		expect(stdout).toContain("New-Item -ItemType Directory -Force (Split-Path $PROFILE)");
		expect(stdout).toContain("Set-ExecutionPolicy -Scope CurrentUser RemoteSigned");
		expect(stdout).toContain("\nExamples:\n");
	});
});

describe("the fixed values", () => {
	it("names only flags and arguments the table has", () => {
		const commands = table();
		const missing = Object.keys(VALUES).filter((key) => {
			const words = key.split(" ");
			const last = words.pop() ?? "";
			const entry = commands.find(words);
			if (entry === undefined || entry.path.join(" ") !== words.join(" ")) return true;
			return last.startsWith("<")
				? !entry.arguments.some((argument) => `<${argument.name}>` === last)
				: !entry.options.some((option) => option.long === last);
		});
		expect(missing).toStrictEqual([]);
	});

	// Each list is either the one the command checks (a constant it shares) or a copy: either way its help names
	// every value, so a value added to or taken from one shows up here.
	it.each(Object.entries(VALUES))("%s: each value is named in its help", async (key, values) => {
		const words = key.split(" ").slice(0, -1);
		const { code, stdout } = await run([...words, "--help"]);
		expect(code).toBe(0);
		const help = stdout.replace(/\s+/g, " ");
		expect(values.filter((value) => !help.includes(value))).toStrictEqual([]);
	});

	it("takes the --clear lists from the commands that check them", () => {
		const commands = table();
		const clear = (path: string[]) =>
			commands.find(path)?.options.find((option) => option.long === "--clear")?.choices;
		expect(clear(["issue", "edit"])).toBe(CLEARABLE);
		expect(clear(["issue", "bulk"])).toStrictEqual(
			CLEARABLE.filter((field) => (BULK_FIELDS as readonly string[]).includes(field)),
		);
		expect(clear(["doc", "update"])).toBe(DOC_CLEARABLE);
	});
});

describe("each script parses in its shell", () => {
	const check: Record<PosixShell, (path: string) => readonly [string, string[]]> = {
		bash: (path) => ["bash", ["-n", path]],
		zsh: (path) => ["zsh", ["-n", path]],
		fish: (path) => ["fish", ["--no-execute", path]],
	};
	for (const name of POSIX_SHELLS) {
		it.skipIf(!HAS[name])(named(name, `${name} parses it`), spawns, () => {
			const [command, args] = check[name](scripts[name]);
			shell(command, args);
		});
	}
});

describe.skipIf(!HAS.bash)(named("bash", "bash completes"), () => {
	it("commands and subcommands, leaving hidden ones out", spawns, () => {
		const [is, top, show, dep, mcp, ended, after] = bash([
			["shipfr", "is"],
			["shipfr", ""],
			["shipfr", "issue", "sh"],
			["shipfr", "issue", "dep", "a"],
			["shipfr", "mcp", "s"],
			["shipfr", "--", "is"],
			["shipfr", "issue", "show", "ATL-1", ""],
		]);
		expect(is).toStrictEqual(["issue"]);
		expect(top).toContain("completion");
		expect(top).toContain("doctor");
		expect(top).toContain("next");
		expect(top).not.toContain("help");
		expect(show).toStrictEqual(["show"]);
		expect(dep).toStrictEqual(["add"]);
		// `mcp start` is for MCP clients: hidden, so never offered.
		expect(mcp).toStrictEqual(["setup"]);
		expect(ended).toStrictEqual([]);
		expect(after).toStrictEqual([]);
	});

	it("flags, the command's own, its parents' and the program's", spawns, () => {
		expect(complete("issue", "list", "--dir")).toStrictEqual(["--direction"]);
		expect(complete("--pro")).toStrictEqual(["--project"]);
		expect(complete("--vers")).toStrictEqual(["--version"]);
		expect(complete("issue", "list", "--vers")).toStrictEqual([]);
		const flags = complete("issue", "dep", "add", "--");
		expect(flags).toContain("--expected-revision");
		expect(flags).toContain("--json");
		expect(flags).toContain("--help");
		// An alias walks to its command: `doc edit` is `doc update`.
		expect(complete("doc", "edit", "--cl")).toStrictEqual(["--clear"]);
	});

	it("fixed values, after a flag, with = and as arguments", spawns, () => {
		const [spaced, joined, split, splitEmpty, args, settings, shells] = bash([
			["shipfr", "issue", "list", "--direction", ""],
			["shipfr", "issue", "list", "--direction=d"],
			// Bash splits `--direction=d` at "=" (COMP_WORDBREAKS); the word it completes is then `d` alone.
			["shipfr", "issue", "list", "--direction", "=", "d"],
			["shipfr", "issue", "list", "--direction", "="],
			["shipfr", "mcp", "setup", ""],
			["shipfr", "settings", "unset", "retention."],
			["shipfr", "completion", ""],
		]);
		expect(spaced).toStrictEqual(["asc", "desc"]);
		expect(joined).toStrictEqual(["--direction=desc"]);
		expect(split).toStrictEqual(["desc"]);
		expect(splitEmpty).toStrictEqual(["asc", "desc"]);
		expect(args).toStrictEqual([...MCP_CLIENTS]);
		expect(settings).toStrictEqual(SETTING_NAMES.filter((name) => name.startsWith("retention.")));
		expect(shells).toStrictEqual([...COMPLETION_SHELLS]);
	});

	it("steps over each flag's value, and completes nothing a project holds", spawns, () => {
		const [project, value, status, to, ref] = bash([
			["shipfr", "--project", "issue", "issue", "li"],
			["shipfr", "issue", "list", "--status", "todo", "--sort", "ti"],
			["shipfr", "issue", "list", "--status", ""],
			["shipfr", "issue", "move", "ATL-1", "--to", ""],
			["shipfr", "issue", "show", ""],
		]);
		expect(project).toStrictEqual(["list", "link", "links"]);
		expect(value).toStrictEqual(["title"]);
		expect(status).toStrictEqual([]);
		expect(to).toStrictEqual([]);
		expect(ref).toStrictEqual([]);
	});

	it("each value of a comma list, and none after a comma elsewhere", spawns, () => {
		const [after, joined, split, single] = bash([
			["shipfr", "issue", "edit", "ATL-1", "--clear", "priority,a"],
			["shipfr", "issue", "edit", "ATL-1", "--clear=priority,d"],
			["shipfr", "issue", "edit", "ATL-1", "--clear", "=", "priority,d"],
			["shipfr", "issue", "list", "--direction", "asc,d"],
		]);
		expect(after).toStrictEqual(["priority,assignee"]);
		expect(joined).toStrictEqual([
			"--clear=priority,delegate",
			"--clear=priority,documents",
			"--clear=priority,due",
		]);
		expect(split).toStrictEqual(["priority,delegate", "priority,documents", "priority,due"]);
		expect(single).toStrictEqual([]);
	});

	it("once loaded with eval, as help says", spawns, () => {
		const out = shell("bash", [
			"--norc",
			"--noprofile",
			"-c",
			`eval "$(cat ${shQuote(scripts.bash)})"; complete -p shipfr`,
		]);
		expect(out).toBe("complete -F _shipfr shipfr\n");
	});

	it("files and folders where a path goes", spawns, () => {
		const [file, folder] = bash([
			["shipfr", "import", "csv", "back"],
			["shipfr", "issue", "edit", "ATL-1", "--body-file", "no"],
		]);
		expect(file).toStrictEqual(["backlog.csv"]);
		expect(folder).toStrictEqual(["notes"]);
	});

	// A new command or flag is in the table, so it completes with no edit here.
	it("every visible command, flag and fixed value in the table", spawns, () => {
		const commands = table();
		const visible = commands.entries.filter((entry) => !entry.hidden);
		// The walk covers each command the table has, doctor and export site among them.
		expect(visible.map((entry) => entry.path.join(" "))).toEqual(
			expect.arrayContaining(["doctor", "export site", "completion"]),
		);
		const lines: string[][] = [];
		const expected: {
			readonly line: string[];
			readonly has: readonly string[];
			readonly exact: boolean;
		}[] = [];
		const ask = (line: string[], has: readonly string[], exact = false): void => {
			lines.push(["shipfr", ...line]);
			expected.push({ line, has, exact });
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
		const answers = bash(lines);
		const wrong = expected.flatMap(({ line, has, exact }, index) => {
			const got = answers[index] ?? [];
			const ok = exact
				? JSON.stringify(got) === JSON.stringify(has)
				: has.every((word) => got.includes(word));
			return ok ? [] : [`shipfr ${line.join(" ")}: ${got.join(" ")} (wanted ${has.join(" ")})`];
		});
		expect(wrong).toStrictEqual([]);
		expect(lines.length).toBeGreaterThan(300);
	});
});

describe.skipIf(!HAS.zsh)(named("zsh", "zsh completes"), () => {
	/**
	 * The line zsh leaves after completing each line, run by compsys in an interactive zsh on a terminal (zpty): a key
	 * runs complete-word, then writes the line to a file. The driver waits for every line to arrive, at most 30 s.
	 * The key is Ctrl-G, which no terminal takes for itself: the lines are typed while zsh starts, and until then a
	 * Mac's terminal swallows its status key, Ctrl-T. The driver reads what the terminal shows, since zsh stops once
	 * nobody does and the terminal's buffer is full.
	 */
	const zsh = (lines: readonly string[]): string[] => {
		const out = join(root, "zsh-lines");
		writeFileSync(out, "");
		const driver = [
			"zmodload zsh/zpty",
			'zpty -b z "zsh -f -i"',
			"shown() { local text; while zpty -r -t z text; do :; done; }",
			`zpty -w z ${shQuote(
				[
					`autoload -U compinit; compinit -u -D; source ${shQuote(scripts.zsh)}`,
					`_t() { zle complete-word; print -r -- "$BUFFER" >> ${shQuote(out)}; BUFFER=; }`,
					"zle -N _t; bindkey '^G' _t",
				].join("; "),
			)}`,
			...lines.map((line) => `zpty -w -n z ${shQuote(line)}$'\\C-g'; shown`),
			`for i in {1..300}; do shown; (( $(wc -l < ${shQuote(out)}) >= ${lines.length} )) && break; sleep 0.1; done`,
			"zpty -d z",
		].join("\n");
		shell("zsh", ["-f", "-s"], driver);
		return readFileSync(out, "utf8").split("\n").slice(0, -1);
	};

	it("commands, flags, fixed values and files, in compsys", spawns, () => {
		expect(
			zsh([
				"shipfr is",
				"shipfr --project ATL issue sh",
				"shipfr doc edit --cl",
				"shipfr issue list --sort ti",
				"shipfr issue list --direction=d",
				"shipfr settings unset retention.ev",
				"shipfr import csv back",
				"shipfr issue show ",
				"shipfr issue bulk ATL-1 --clear priority,l",
			]),
		).toStrictEqual([
			"shipfr issue ",
			"shipfr --project ATL issue show ",
			"shipfr doc edit --clear ",
			"shipfr issue list --sort title ",
			"shipfr issue list --direction=desc ",
			"shipfr settings unset retention.evidence_days ",
			"shipfr import csv backlog.csv ",
			"shipfr issue show ",
			"shipfr issue bulk ATL-1 --clear priority,labels ",
		]);
	});
});

describe.skipIf(!HAS.fish)(named("fish", "fish completes"), () => {
	const fish = (lines: readonly string[]): string[][] => {
		const program = [
			`source '${scripts.fish}'`,
			...lines.map((line) => `complete -C '${line}' | string split -f 1 \\t; echo '<end>'`),
		].join("\n");
		const out = shell("fish", ["--no-config", "-c", program]);
		return out
			.split("<end>\n")
			.slice(0, lines.length)
			.map((block) => block.split("\n").filter((line) => line !== ""));
	};

	it("commands, flags, fixed values and files", spawns, () => {
		const [top, show, flags, value, joined, file, ref, list] = fish([
			"shipfr is",
			"shipfr --project ATL issue sh",
			"shipfr doc edit --cl",
			"shipfr issue list --direction ",
			"shipfr issue list --direction=",
			"shipfr import csv back",
			"shipfr issue show ",
			"shipfr issue bulk ATL-1 --clear priority,l",
		]);
		expect(top).toStrictEqual(["issue"]);
		expect(show).toStrictEqual(["show"]);
		expect(flags).toStrictEqual(["--clear"]);
		expect(value).toStrictEqual(["asc", "desc"]);
		expect(joined).toStrictEqual(["--direction=asc", "--direction=desc"]);
		expect(file).toStrictEqual(["backlog.csv"]);
		expect(ref).toStrictEqual([]);
		expect(list).toStrictEqual(["priority,labels"]);
	});
});
