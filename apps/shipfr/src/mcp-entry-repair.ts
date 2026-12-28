import { MCP_ENTRY_NAME, MCP_ENTRY_NAME_PATTERN, type McpClientName } from "@shipfr/contracts";
import { AGENT_NAME, fixShellOf, quotedWord } from "@shipfr/core";
import { entryOf, isAbsolutePath, sameEntry, shownEntry } from "@shipfr/store";
import {
	type ClaudeOwnScope,
	claudeLocalCommand,
	isSystemCmd,
	mcpEntry,
	startsThroughCmd,
	throughCmd,
	windowsEntry,
} from "./mcp-entry.ts";
import { READ_ONLY_WORD, startOptions, strings } from "./mcp-entry-agent.ts";
import { asStarted, isShipfr } from "./mcp-entry-program.ts";

// The commands ShipFR prints to repair a client's entry, all built here from the entry itself (SHIP-679, SHIP-672).
// Whoever pastes one keeps what they had set: whether the agent may write, its profile, its actor and the data folder.
// What a command can't carry is named beside it, a variable without its value. An entry's text can come with a
// repository, so a word of it goes into a command only when it stays that one word there.

type Env = Readonly<Record<string, string | undefined>>;
type Fields = Readonly<Record<string, unknown>>;

/** An entry as its client's file has it, and where it runs. */
export interface HeldEntry {
	readonly client: McpClientName;
	readonly name: string;
	readonly raw: Fields;
	/** This shell's environment, standing in for the client's. */
	readonly env: Env;
	readonly platform: NodeJS.Platform;
}

/** What the person asks of the new entry; it goes before what the old one has. */
export interface AskedSettings {
	readonly read_only?: boolean;
	readonly agent?: string;
	readonly actor?: string;
}

/**
 * A command and what it leaves out: `--agent`, `--actor`, `env.API_KEY`, `args.SHIPFR_HOME`, `cwd`, and `args`, `env` or `keys` for others
 * that it doesn't name.
 */
export interface Repair {
	readonly command: readonly string[];
	readonly leavesOut: readonly string[];
}

/** An entry's settings as its file has them. */
export interface EntrySettings {
	/** What its `args` ask for. A null value is one no command can carry, such as a word that expands to a whole option. */
	readonly args: {
		readonly readOnly: boolean;
		readonly agent?: string | null;
		readonly actor?: string | null;
		readonly others: boolean;
		/** ShipFR's variables that the line itself sets, as `env SHIPFR_HOME=/x shipfr mcp start` does. */
		readonly sets: readonly string[];
	};
	/** Whether SHIPFR_READ_ONLY in its `env` makes it read-only. */
	readonly readOnlyEnv: boolean;
}

/**
 * Whether the entry was meant to start ShipFR, by whatever program: its command is a `shipfr`, or its line names one
 * before `mcp start`, as `npx -y shipfr mcp start`, a shell's `-c` or a checkout's own build does. Any other program under
 * ShipFR's name has options of its own, which may mean something else.
 */
function meantForShipfr({ client, raw, env }: HeldEntry): boolean {
	const entry = entryOf(asStarted(client, raw, env));
	if (entry === null) return false;
	const line = [entry.command, ...entry.args].join(" ");
	return (
		isShipfr((throughCmd(entry) ?? entry).command) ||
		/(?:^|[\s\\/"'])shipfr(?:\.cmd|@[^\s\\/]+)?(?=[\s\\/"']|$).*\smcp\s+start(?![\w-])/is.test(line)
	);
}

/** No setting: another program's options and variables aren't ShipFR's. */
const NONE: EntrySettings = {
	args: { readOnly: false, others: false, sets: [] },
	readOnlyEnv: false,
};

/** The variables that say which data ShipFR works on. */
const FOLDERS = ["SHIPFR_HOME", "SHIPFR_PROJECTS_HOME"] as const;

export function settingsOf(held: HeldEntry): EntrySettings {
	if (!meantForShipfr(held)) return NONE;
	const { client, raw, env, platform } = held;
	const started = asStarted(client, raw, env);
	const written = strings(raw.args);
	const options = startOptions(strings(started.args));
	const line = inLine([String(started.command ?? ""), ...strings(started.args)]);
	const text = (name: "agent" | "actor"): string | null | undefined => {
		const option = options[name];
		if (option === undefined) return line[name] ? null : undefined;
		const word = written[option.at] ?? "";
		const joined = `--${name}=`;
		if (word.startsWith(joined)) return word.slice(joined.length);
		return written[option.at - 1] === `--${name}` ? word : null;
	};
	const agent = text("agent");
	const actor = text("actor");
	return {
		args: {
			readOnly: options.readOnly || line.readOnly,
			others: options.others || line.others,
			sets: line.sets,
			...(agent === undefined ? {} : { agent }),
			...(actor === undefined ? {} : { actor }),
		},
		readOnlyEnv: variables(started.env, platform).some(
			// As the CLI reads it (ADR 0035): anything but empty or `0`.
			({ name, value }) => name === "SHIPFR_READ_ONLY" && value !== "" && value !== "0",
		),
	};
}

/**
 * What a whole command line says beside the options `mcp start` is given as words of their own: ShipFR's variables that
 * it sets (`env SHIPFR_HOME=/x shipfr ...`), words between `shipfr` and `mcp start`, and the options in a line that is
 * one word (`sh -c "shipfr mcp start --agent x"`). No command carries these but read-only, so the rest is named.
 */
function inLine(entry: readonly string[]): {
	readonly readOnly: boolean;
	readonly agent: boolean;
	readonly actor: boolean;
	readonly others: boolean;
	readonly sets: readonly string[];
} {
	const words = entry.flatMap((word) => word.split(/[\s"']+/)).filter((word) => word !== "");
	const start = words.findIndex((word, i) => word === "mcp" && words[i + 1] === "start");
	const before = words.slice(0, Math.max(start, 0));
	const program = before.findLastIndex((word) =>
		/(?:^|[\\/])shipfr(?:\.cmd|@[^\\/]+)?(?:[\\/]|$)/i.test(word),
	);
	const isReadOnly = (word: string): boolean => READ_ONLY_WORD.test(word);
	const set = before.flatMap((word) => {
		const [, name, value] = /^(SHIPFR_[A-Z_]+)=(.*)$/.exec(word) ?? [];
		return name === undefined || value === undefined ? [] : [{ name, value }];
	});
	// `mcp` and `start` as words of their own: the options after them are read as the CLI does (startOptions).
	const apart = entry.some((word, i) => word === "mcp" && entry[i + 1] === "start");
	const after = apart || start === -1 ? [] : words.slice(start + 2);
	const has = (option: string): boolean =>
		after.some((word) => word === option || word.startsWith(`${option}=`));
	const between = program === -1 ? [] : before.slice(program + 1);
	return {
		readOnly:
			isReadOnly(entry[0] ?? "") ||
			set.some(({ name, value }) => name === "SHIPFR_READ_ONLY" && value !== "" && value !== "0"),
		agent: has("--agent"),
		actor: has("--actor"),
		others: [...between, ...after.filter((word) => word.startsWith("-"))].some(
			(word) => !isReadOnly(word) && !/^--(?:agent|actor)(?:=|$)/.test(word),
		),
		sets: [...new Set(set.map(({ name }) => name))].filter((name) => name !== "SHIPFR_READ_ONLY"),
	};
}

/** An `env`'s variables by the name the system knows them by: Windows reads one in any case. */
export function variables(
	env: unknown,
	platform: NodeJS.Platform,
): { readonly name: string; readonly written: string; readonly value: string }[] {
	if (typeof env !== "object" || env === null || Array.isArray(env)) return [];
	return Object.entries(env).map(([written, value]) => ({
		name: platform === "win32" ? written.toUpperCase() : written,
		written,
		value: String(value),
	}));
}

/**
 * Whether `text` can be one word of a command to paste, and of the entry that command makes: every shell of the platform
 * reads it back as it is, and it isn't taken for an option. On Windows that is cmd and PowerShell, and the entry runs
 * through cmd, which would read `&` as the start of another command.
 */
export function carries(text: string, platform: NodeJS.Platform): boolean {
	if (text === "" || text.startsWith("-") || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`]/u.test(text))
		return false;
	return platform !== "win32" || (!/[$"“”„%^&|<>]/.test(text) && !/\\$/.test(text));
}

/**
 * Whether a folder, as the client starts it, begins with a variable that only the client's own shell may have (Claude
 * Code's `${DATA}/ship`): whether it is absolute can't be told here. Codex expands none.
 */
export function unknownHere(client: McpClientName, started: string): boolean {
	return client === "claude-code" && started.startsWith("${");
}

/** Whether an entry's name can go into a command: one `mcp setup` takes, and not one that reads as an option. */
export function nameCarries(name: string): boolean {
	return MCP_ENTRY_NAME_PATTERN.test(name) && !name.startsWith("-");
}

/** A command as a person pastes it: in sh on macOS and Linux, in PowerShell or cmd on Windows. */
export function commandLine(words: readonly string[], platform: NodeJS.Platform): string {
	const shell = fixShellOf(platform);
	const bare = shell === "sh" ? /^[\w@%+:,./-][\w@%+=:,./-]*$/ : /^[\w.:\\/-][\w.:\\/=@-]*$/;
	return words.map((word) => (bare.test(word) ? word : quotedWord(word, shell))).join(" ");
}

/**
 * `shipfr mcp setup` with what gives the entry ShipFR's command and keeps its settings. The write changes `command` and
 * `args` alone, so only what the `args` hold goes in; what its `env` sets stays there.
 */
export function setupRepair(held: HeldEntry, asked: AskedSettings = {}): Repair {
	const { client, name, raw, env, platform } = held;
	const { args } = settingsOf(held);
	const leavesOut: string[] = [];
	const readOnly = asked.read_only === true || args.readOnly;
	let agent = asked.agent;
	if (agent === undefined && args.agent !== undefined) {
		// Setup takes a profile's name only.
		if (args.agent !== null && AGENT_NAME.test(args.agent)) agent = args.agent;
		else leavesOut.push("--agent");
	}
	let actor = asked.actor;
	if (actor === undefined && args.actor !== undefined) {
		if (args.actor !== null && carries(args.actor, platform)) actor = args.actor;
		else leavesOut.push("--actor");
	}
	leavesOut.push(...args.sets.map((variable) => `args.${variable}`));
	if (args.others) leavesOut.push("args");
	const wanted = mcpEntry(agent, readOnly, actor);
	const now = entryOf(raw) ?? { command: "", args: [] };
	const through = platform === "win32" && client === "codex";
	const ours = through
		? isSystemCmd(now.command, env) && startsThroughCmd(now, wanted)
		: sameEntry(now, wanted);
	return {
		command: [
			...["shipfr", "mcp", "setup", client],
			...wanted.args.slice(2),
			"--write",
			...(ours ? [] : ["--replace"]),
			...(name === MCP_ENTRY_NAME ? [] : ["--name", name]),
		],
		leavesOut,
	};
}

/**
 * Claude Code's own command that adds the entry in a scope of the person's, running `program`. Nothing of the old entry
 * stays there by itself, so its settings go in from its `env` too.
 */
export function claudeRepair(
	held: HeldEntry,
	scope: ClaudeOwnScope,
	program: string,
	asked: AskedSettings = {},
): Repair {
	const { client, name, raw, env, platform } = held;
	const { args, readOnlyEnv } = settingsOf(held);
	const leavesOut: string[] = [];
	const meant = meantForShipfr(held);
	const written = meant ? variables(raw.env, platform) : [];
	const started = variables(asStarted(client, raw, env).env, platform);
	/** The names in its `env` that the command answers for. */
	const answered = new Set<string>(readOnlyEnv ? ["SHIPFR_READ_ONLY"] : []);
	const pick = (option: "agent" | "actor"): string | undefined => {
		const variable = `SHIPFR_${option.toUpperCase()}`;
		const word = args[option];
		const given = asked[option];
		if (given !== undefined || word !== undefined) {
			// The option goes before the variable, which has no effect beside it.
			answered.add(variable);
			if (given !== undefined) return given;
			if (word != null && carries(word, platform)) return word;
			leavesOut.push(`--${option}`);
			return undefined;
		}
		// Of a name written twice, in two cases, only the system knows which counts.
		const [set, ...more] = written.filter((v) => v.name === variable);
		if (set === undefined || more.length > 0 || !carries(set.value, platform)) return undefined;
		if (started.find((v) => v.name === variable)?.value === "") return undefined;
		answered.add(variable);
		return set.value;
	};
	const agent = pick("agent");
	const actor = pick("actor");
	const folders = FOLDERS.flatMap((variable) => {
		const [set, ...more] = written.filter((v) => v.name === variable);
		if (set === undefined || more.length > 0 || !carries(set.value, platform)) return [];
		// A data folder that ShipFR refuses isn't carried on: it is named, to be set right by hand (SHIP-653).
		const value = started.find((v) => v.name === variable)?.value ?? "";
		const refused = value !== "" && !isAbsolutePath(value, platform) && !unknownHere(client, value);
		if (variable === "SHIPFR_HOME" && refused) return [];
		answered.add(variable);
		return [[variable, set.value] as const];
	});
	for (const variable of written) {
		// The new entry on Windows sets this one itself; elsewhere it does nothing.
		if (/^NoDefaultCurrentDirectoryInExePath$/i.test(variable.name)) continue;
		if (answered.has(variable.name)) continue;
		leavesOut.push(isPlain(variable.written) ? `env.${variable.written}` : "env");
	}
	leavesOut.push(...args.sets.map((variable) => `args.${variable}`));
	if (args.others) leavesOut.push("args");
	for (const key of meant ? Object.keys(raw) : []) {
		if (!["type", "command", "args", "env"].includes(key)) {
			leavesOut.push(isPlain(key) ? key : "keys");
		}
	}
	const run = {
		...mcpEntry(agent, asked.read_only === true || args.readOnly || readOnlyEnv, actor),
		command: program,
	};
	const entry = platform === "win32" ? windowsEntry(run, env) : run;
	return {
		command: claudeLocalCommand(
			name,
			{ ...entry, env: { ...entry.env, ...Object.fromEntries(folders) } },
			scope,
		),
		leavesOut: [...new Set(leavesOut)],
	};
}

/** Whether a name from the file can stand in a sentence beside a command: no text that could pass for one. */
function isPlain(name: string): boolean {
	return /^\w[\w.-]{0,63}$/.test(name);
}

/** What the names that stand for several things say. */
const OTHERS: ReadonlyMap<string, string> = new Map([
	["args", "other words of its args"],
	["env", "other variables of its env"],
	["keys", "other keys of it"],
]);

/** What decides whose work the agent's is and on which data: without it, the client must not start the entry. */
const NEEDED = /^(?:--agent|(?:env|args)\.(?:SHIPFR_AGENT|SHIPFR_HOME|SHIPFR_PROJECTS_HOME))$/i;

/**
 * What a command leaves out, as a sentence to follow it, with a space before; empty when it carries everything. The
 * agent profile and the data folder are to be set before the client starts the entry, not after.
 */
export function leftOut(leavesOut: readonly string[], client: McpClientName): string {
	const said = (names: readonly string[]): string =>
		list(
			names.map((name) => OTHERS.get(name) ?? name.replace(/^(env|args)\.(.*)$/s, "$2 of its $1")),
		);
	const needed = leavesOut.filter((name) => NEEDED.test(name));
	const rest = leavesOut.filter((name) => !NEEDED.test(name));
	const them = needed.length === 1 ? "it" : "them";
	return [
		needed.length === 0
			? ""
			: ` That leaves out ${said(needed)}: add ${them} by hand before you start ${client} again.`,
		rest.length === 0
			? ""
			: ` ${needed.length === 0 ? "That" : "It also"} leaves out ${said(rest)}: set again what you need.`,
	].join("");
}

/** For another program under ShipFR's name: which it is, and that nothing of it carries over. Else empty. */
export function takesNothing(held: HeldEntry, asked: AskedSettings, keepsEnv: boolean): string {
	const entry = entryOf(held.raw);
	if (entry === null || meantForShipfr(held)) return "";
	const { command, args } = shownEntry(entry);
	const access =
		asked.read_only === true ? "" : ", so the new entry can write unless you add --read-only";
	return ` It runs another program, \`${[command, ...args].join(" ").trim()}\`: none of its ${keepsEnv ? "args" : "settings"} carry over${access}.`;
}

/** `a, b and c`. */
export function list(names: readonly string[]): string {
	return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
