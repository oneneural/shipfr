import { join } from "node:path";
import type { McpEntry } from "@shipfr/contracts";
import { sameEntry, windowsTool } from "@shipfr/store";

// ShipFR's entry in an MCP client's configuration, and the clients' own commands that add and remove one (ADR 0015).
// `mcp setup` gives it, `mcp doctor` starts it, and the reader of the clients' files (mcp-clients.ts) knows it by it.

type Env = Readonly<Record<string, string | undefined>>;

/** Claude Code's scopes that are the person's own, in `~/.claude.json`, which ShipFR reads and never writes. */
export type ClaudeOwnScope = "local" | "user";

/**
 * The entry ShipFR's MCP server is started by: `shipfr mcp start`, then `--read-only` for a read-only server (ADR 0035:
 * the flag, never the variable, so an older ShipFR refuses the entry instead of writing), then `--agent <name>` and
 * `--actor <name>`.
 */
export function mcpEntry(agent: string | undefined, readOnly: boolean, actor?: string): McpEntry {
	return {
		command: "shipfr",
		args: [
			"mcp",
			"start",
			...(readOnly ? ["--read-only"] : []),
			...(agent === undefined ? [] : ["--agent", agent]),
			...(actor === undefined ? [] : ["--actor", actor]),
		],
	};
}

/**
 * The same entry for one Windows machine: `cmd /c shipfr mcp start` (ADR 0036, call 11). npm installs `shipfr.cmd`,
 * which a client that starts its server without a shell can't run, so cmd finds and runs it. Never written into a
 * file shared through a project, which teammates on macOS and Linux read too.
 *
 * Windows looks for a program given by name in the working folder before the PATH, and a client starts the server in
 * the project's folder, so nothing here is left to that (SHIP-518): cmd is the system folder's, by its full path, and
 * `ONLY_ON_PATH` has cmd look for `shipfr`, and npm's `shipfr.cmd` for node, on the PATH alone.
 */
export function windowsEntry(entry: McpEntry, env: Env): McpEntry {
	return {
		command: windowsTool("cmd", env),
		args: ["/c", entry.command, ...entry.args],
		env: ONLY_ON_PATH,
	};
}

/** With this variable set, to anything, cmd never looks for a program in the working folder. */
export const ONLY_ON_PATH: NonNullable<McpEntry["env"]> = {
	NoDefaultCurrentDirectoryInExePath: "1",
};

/** What `cmd /c <command> <args>` runs (cmd's `/d`, `/q` and `/s` before `/c` allowed, any case); null otherwise. */
export function throughCmd(entry: McpEntry): McpEntry | null {
	if (!/(^|[/\\])cmd(\.exe)?$/i.test(entry.command)) return null;
	let at = 0;
	while (/^\/[dqs]$/i.test(entry.args[at] ?? "")) at += 1;
	if (!/^\/c$/i.test(entry.args[at] ?? "")) return null;
	const [command, ...args] = entry.args.slice(at + 1);
	return command === undefined ? null : { command, args };
}

/** Whether an entry's `command` is Windows' own cmd: by its name, or by its path in the system folder. */
export function isSystemCmd(command: string, env: Env): boolean {
	const path = /\.exe$/i.test(command) ? command : `${command}.exe`;
	return path.toLowerCase() === "cmd.exe" || sameWindowsFolder(path, windowsTool("cmd", env));
}

/** Whether two paths name the same place on Windows: either separator, any case, a trailing separator or none. */
export function sameWindowsFolder(a: string, b: string): boolean {
	const plain = (path: string): string =>
		path
			.replaceAll("/", "\\")
			.replace(/(?<=.)\\+$/, "")
			.toLowerCase();
	return plain(a) === plain(b);
}

/** Whether `current` starts `entry` through cmd: ShipFR's own entry for Windows, however old. */
export function startsThroughCmd(current: McpEntry, entry: McpEntry): boolean {
	const run = throughCmd(current);
	return run !== null && sameEntry(run, entry);
}

/** An entry's variables as the options both clients' own commands take. */
export function envOptions(entry: McpEntry): string[] {
	return Object.entries(entry.env ?? {}).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
}

/**
 * Claude Code's own command that adds a machine-local entry: its local scope, for this project on this machine,
 * or its user scope, for every folder. Its `--env` takes every word up to the next option, so the name never follows it.
 */
export function claudeLocalCommand(
	name: string,
	entry: McpEntry,
	scope: ClaudeOwnScope = "local",
): string[] {
	const options = [...envOptions(entry), "--scope", scope];
	return ["claude", "mcp", "add", ...options, name, "--", entry.command, ...entry.args];
}

/** Codex's own file: `$CODEX_HOME/config.toml`, or `~/.codex/config.toml` when `CODEX_HOME` is unset. */
export function codexConfigPath(env: Env, home: string): string {
	const codexHome = env.CODEX_HOME;
	return codexHome !== undefined && codexHome !== ""
		? join(codexHome, "config.toml")
		: join(home, ".codex", "config.toml");
}

/** Claude Code's own command that removes an entry: it adds none over one of the same name. */
export function claudeRemoveCommand(name: string, scope: string): string[] {
	return ["claude", "mcp", "remove", "--scope", scope, name];
}
