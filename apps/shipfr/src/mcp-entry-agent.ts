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
	const flag = agentFlag(strings(started.args));
	if (flag !== undefined) {
		const written = strings(entry.args)[flag.at] ?? "";
		return { name: flag.name, text: written.replace(/^--agent=/, ""), from: "args" };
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

function strings(args: unknown): string[] {
	return Array.isArray(args) ? args.map((arg) => String(arg)) : [];
}

function agentVariable(env: unknown): string | undefined {
	return typeof env === "object" && env !== null && "SHIPFR_AGENT" in env
		? String(env.SHIPFR_AGENT)
		: undefined;
}

/**
 * The last `--agent` after `mcp start`, as the CLI reads it, and which of the args holds its name: another option's
 * value and what follows `--` don't count.
 */
function agentFlag(
	args: readonly string[],
): { readonly name: string; readonly at: number } | undefined {
	const start = args.findIndex((arg, i) => arg === "mcp" && args[i + 1] === "start");
	if (start === -1) return undefined;
	let found: { name: string; at: number } | undefined;
	for (let at = start + 2; at < args.length && args[at] !== "--"; at += 1) {
		const arg = args[at] ?? "";
		if (arg.startsWith("--agent=")) found = { name: arg.slice("--agent=".length), at };
		else if (arg === "--agent" || arg === "--actor") {
			at += 1;
			const name = args[at];
			if (arg === "--agent") found = name === undefined ? undefined : { name, at };
		}
	}
	return found;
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
