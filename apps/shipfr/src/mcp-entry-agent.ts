import type { McpClientName } from "@shipfr/contracts";

/** The agent profile a client's entry starts ShipFR's MCP server under, and where the entry's server gets it. */
export interface EntryAgent {
	/** As `mcp start` receives it: it may be no profile's name, or no valid name at all. */
	readonly name: string;
	/** The entry's `args`, its `env`, or the environment the client was started in. */
	readonly from: "args" | "env" | "client";
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The profile `shipfr mcp start` works under when `client` starts this entry, as `mcp start` picks it (ADR 0015,
 * call 9): `--agent`, else SHIPFR_AGENT, where an empty one is none. The server's SHIPFR_AGENT is the entry's `env`
 * value, else the client's own: Claude Code passes its whole environment on, Codex only what `env_vars` lists. Claude
 * Code also expands `${VAR}` in both. `env` is this shell's, standing in for the client's.
 */
export function entryAgent(
	client: McpClientName,
	entry: Readonly<Record<string, unknown>>,
	env: Env,
): EntryAgent | null {
	const text = (value: unknown): string =>
		client === "claude-code" ? expand(String(value), env) : String(value);
	const flag = agentFlag(Array.isArray(entry.args) ? entry.args.map(text) : []);
	if (flag !== undefined) return { name: flag, from: "args" };
	const own = entry.env;
	if (typeof own === "object" && own !== null && "SHIPFR_AGENT" in own) {
		const name = text(own.SHIPFR_AGENT);
		return name === "" ? null : { name, from: "env" };
	}
	const passed = client === "claude-code" || lists(entry.env_vars, "SHIPFR_AGENT");
	const name = passed ? env.SHIPFR_AGENT : undefined;
	return name === undefined || name === "" ? null : { name, from: "client" };
}

/** The last `--agent` after `mcp start`, as the CLI reads it: another option's value and what follows `--` don't count. */
function agentFlag(args: readonly string[]): string | undefined {
	const start = args.findIndex((arg, i) => arg === "mcp" && args[i + 1] === "start");
	if (start === -1) return undefined;
	let name: string | undefined;
	for (let at = start + 2; at < args.length && args[at] !== "--"; at += 1) {
		const arg = args[at] ?? "";
		if (arg.startsWith("--agent=")) name = arg.slice("--agent=".length);
		else if (arg === "--agent" || arg === "--actor") {
			at += 1;
			if (arg === "--agent") name = args[at];
		}
	}
	return name;
}

/** `${VAR}` and `${VAR:-default}`; a variable that isn't set and has no default stays as written. */
function expand(text: string, env: Env): string {
	return text.replace(/\$\{([^}]+)\}/g, (written, inner: string) => {
		const at = inner.indexOf(":-");
		const name = at === -1 ? inner : inner.slice(0, at);
		const value = Object.hasOwn(env, name) ? env[name] : undefined;
		return value ?? (at === -1 ? written : inner.slice(at + 2));
	});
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
