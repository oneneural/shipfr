import type { McpClientName } from "@shipfr/contracts";
import { entryOf, leadsToShipfr, ownPathLeadsAlike } from "@shipfr/store";
import { isSystemCmd, throughCmd } from "./mcp-entry.ts";
import { codeVariables } from "./mcp-entry-env.ts";

// The program a client starts for an entry, and whether it is ShipFR (SHIP-678). An entry can come with a repository,
// so a path that only ends in `/shipfr` proves nothing: it has to lead to the `shipfr` on the PATH or to this one.
// Nothing is run to find out.

type Env = Readonly<Record<string, string | undefined>>;
type Fields = Readonly<Record<string, unknown>>;

export interface EntryProgramDeps {
	/** The folder the client starts the server in. */
	readonly cwd: string;
	/** The root of the work tree whose file holds the entry: a pull can bring any file there. None for a person's own. */
	readonly project?: string;
	/** This shell's environment, standing in for the client's. */
	readonly env: Env;
	readonly platform: NodeJS.Platform;
	/** This `shipfr`'s script; unknown in-process. */
	readonly entry?: string;
}

/**
 * An entry's fields as `client` starts them: Claude Code expands `${VAR}` and `${VAR:-default}` in `command`, `args`
 * and `env`, Codex nothing. Only to judge the entry: a value here can be a secret of the person's shell, so what is
 * shown is always the file's text (SHIP-681).
 */
export function asStarted(client: McpClientName, entry: Fields, env: Env): Fields {
	if (client !== "claude-code") return entry;
	const text = (value: unknown): unknown =>
		typeof value === "string" ? expand(value, env) : value;
	return {
		...entry,
		command: text(entry.command),
		args: Array.isArray(entry.args) ? entry.args.map(text) : entry.args,
		env: isObject(entry.env)
			? Object.fromEntries(Object.entries(entry.env).map(([name, value]) => [name, text(value)]))
			: entry.env,
	};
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

/**
 * Why an entry isn't ShipFR alone: its `command` leads to another `program`, its own `PATH` to another `shipfr` or
 * `node`, or `variables` of its `env`, by name, can make ShipFR run other code.
 */
export type NotShipfr =
	| { readonly kind: "program" }
	| { readonly kind: "path" }
	| { readonly kind: "variables"; readonly names: readonly string[] };

/** Judges the entry, as `asStarted` gives it: null when starting it, directly or through Windows' cmd, is ShipFR. */
export async function notShipfr(
	deps: EntryProgramDeps,
	started: Fields,
): Promise<NotShipfr | null> {
	const { cwd, env, platform } = deps;
	const project = deps.project ?? null;
	const entry = entryOf(started);
	if (entry === null) return { kind: "program" };
	const run = throughCmd(entry);
	if (run !== null) {
		if (!isSystemCmd(entry.command, env)) return { kind: "program" };
		// cmd would read these as the end of the command and the start of another, or as a variable that holds one.
		if ([run.command, ...run.args].some((word) => /[&|<>^%"\r\n]/.test(word))) {
			return { kind: "program" };
		}
	}
	const { command } = run ?? entry;
	if (!isShipfr(command)) return { kind: "program" };
	const ours = {
		path: env.PATH ?? "",
		entry: deps.entry,
		platform,
		...(env.PATHEXT === undefined ? {} : { pathext: env.PATHEXT }),
	};
	const isPath = /[\\/]/.test(command);
	// Codex can start a server in the entry's own `cwd`: then this folder says nothing of a relative path.
	const from = started.cwd === undefined ? cwd : null;
	if (isPath && !(await leadsToShipfr(command, from, ours))) return { kind: "program" };
	for (const path of ownPaths(started, platform)) {
		const programs = isPath ? (["node"] as const) : (["shipfr", "node"] as const);
		if (!(await ownPathLeadsAlike(path, project, programs, ours))) return { kind: "path" };
	}
	const names = await codeVariables(started.env, env, platform, project);
	return names.length === 0 ? null : { kind: "variables", names };
}

/** The PATHs an entry's `env` sets: Windows reads the name in any case, so there it can hold more than one. */
function ownPaths({ env }: Fields, platform: NodeJS.Platform): string[] {
	if (!isObject(env)) return [];
	return Object.entries(env)
		.filter(([name]) => (platform === "win32" ? name.toUpperCase() : name) === "PATH")
		.map(([, value]) => String(value));
}

/**
 * Whether the command names ShipFR on `platform`: `shipfr` or a path that ends in it, and on Windows npm's
 * `shipfr.cmd` too (any case of either). Whether a path leads to it is `notShipfr`'s to say.
 */
export function namesShipfr(command: string, platform: NodeJS.Platform): boolean {
	return (platform === "win32" ? /(^|[/\\])shipfr(\.cmd)?$/i : /(^|[/\\])shipfr$/).test(command);
}

/** Whether the command names ShipFR on some system: an entry with `shipfr.cmd` is ShipFR's on macOS and Linux too. */
export function isShipfr(command: string): boolean {
	return namesShipfr(command, "win32");
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
