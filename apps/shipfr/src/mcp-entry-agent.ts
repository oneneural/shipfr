import type { McpClientName } from "@shipfr/contracts";
import { asStarted } from "./mcp-entry-program.ts";

/** The agent profile a client's entry starts ShipFR's MCP server under, and where the entry's server gets it. */
export interface EntryAgent {
	/**
	 * As `mcp start` receives it: it may be no profile's name, or no valid name at all. Only to look it up, never shown:
	 * a file can name any variable of the person's shell here, and this holds its value (SHIP-681).
	 */
	readonly name: string;
	/** As the file has it, `${VAR}` unexpanded: what is shown. */
	readonly text: string;
	/** The entry's `args`, its `env`, or the environment the client was started in. */
	readonly from: "args" | "env" | "client";
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The profile `shipfr mcp start` works under when `client` starts this entry, as `mcp start` picks it (ADR 0015,
 * call 9): `--agent`, else SHIPFR_AGENT, where an empty one is none. The server's SHIPFR_AGENT is the entry's `env`
 * value, else the client's own: Claude Code passes its whole environment on, Codex only what `env_vars` lists. Claude
 * Code also expands `${VAR}` in both (`asStarted`). `env` is this shell's, standing in for the client's.
 */
export function entryAgent(
	client: McpClientName,
	entry: Readonly<Record<string, unknown>>,
	env: Env,
): EntryAgent | null {
	const started = asStarted(client, entry, env);
	const flag = startOptions(strings(started.args)).agent;
	if (flag !== undefined) {
		const written = strings(entry.args)[flag.at] ?? "";
		return { name: flag.value, text: written.replace(/^--agent=/, ""), from: "args" };
	}
	const own = agentVariable(started.env);
	if (own !== undefined) {
		return own === "" ? null : { name: own, text: agentVariable(entry.env) ?? "", from: "env" };
	}
	const passed = client === "claude-code" || lists(entry.env_vars, "SHIPFR_AGENT");
	const name = passed ? env.SHIPFR_AGENT : undefined;
	// ShipFR's own variable, which a file can't choose, so its value is the text.
	return name === undefined || name === "" ? null : { name, text: name, from: "client" };
}

/** An entry's `args` as words; none when it isn't a list. */
export function strings(args: unknown): string[] {
	return Array.isArray(args) ? args.map((arg) => String(arg)) : [];
}

function agentVariable(env: unknown): string | undefined {
	return typeof env === "object" && env !== null && "SHIPFR_AGENT" in env
		? String(env.SHIPFR_AGENT)
		: undefined;
}

/** An option's value, and which of the args holds it. */
interface OptionValue {
	readonly value: string;
	readonly at: number;
}

/** What an entry's args ask of `mcp start`. */
export interface StartOptions {
	readonly agent?: OptionValue;
	readonly actor?: OptionValue;
	/** `--read-only` anywhere but as another option's value: the CLI takes it before `mcp` too. */
	readonly readOnly: boolean;
	/** Whether a word after `mcp start` is none of these: `mcp start` refuses it, or it is newer than this ShipFR. */
	readonly others: boolean;
}

/** `--read-only` as a word, alone or in a command line given as one word (`sh -c "shipfr mcp start --read-only"`). */
export const READ_ONLY_WORD: RegExp = /(?:^|\s)--read-only(?![\w-])/;

/**
 * The options after `mcp start`, as the CLI reads them: of two alike the last one counts, and neither another option's
 * value nor what follows `--` is one. A `--read-only` where the CLI would refuse it still counts: when in doubt, an
 * entry is one that only reads.
 */
export function startOptions(args: readonly string[]): StartOptions {
	const start = args.findIndex((arg, i) => arg === "mcp" && args[i + 1] === "start");
	const first = start === -1 ? args.length : start + 2;
	let readOnly = args.slice(0, first).some((arg) => READ_ONLY_WORD.test(arg));
	let others = false;
	const found: { agent?: OptionValue; actor?: OptionValue } = {};
	for (let at = first; at < args.length; at += 1) {
		const arg = args[at] ?? "";
		if (arg === "--") {
			others = true;
			readOnly ||= args.slice(at).some((word) => READ_ONLY_WORD.test(word));
			break;
		}
		const [, name, joined] = /^--(agent|actor)(?:=(.*))?$/s.exec(arg) ?? [];
		if (name === "agent" || name === "actor") {
			if (joined === undefined) at += 1;
			const value = joined ?? args[at];
			if (value === undefined) delete found[name];
			else found[name] = { value, at };
		} else if (READ_ONLY_WORD.test(arg)) readOnly = true;
		else others = true;
	}
	return { ...found, readOnly, others };
}

/**
 * What an entry's words make of the access: `--read-only` as a word of its own reads. As the value of `--agent` or
 * `--actor`, or after `--`, `mcp start` refuses it and doesn't start.
 */
export function startAccess(args: readonly string[]): "read" | "write" | "refused" {
	for (let at = 0; at < args.length; at += 1) {
		const arg = args[at];
		if (arg === "--read-only") return "read";
		const next = arg === "--" ? args.slice(at + 1) : args.slice(at + 1, at + 2);
		if (arg !== "--" && arg !== "--agent" && arg !== "--actor") continue;
		if (next.includes("--read-only")) return "refused";
		at += next.length;
	}
	return "write";
}

/** Whether Codex's `env_vars` lists the variable: by its name, or as a table with that `name`. */
function lists(vars: unknown, name: string): boolean {
	return (
		Array.isArray(vars) &&
		vars.some((v: unknown) =>
			typeof v === "object" && v !== null && "name" in v ? v.name === name : v === name,
		)
	);
}
