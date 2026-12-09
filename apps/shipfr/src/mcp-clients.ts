import { dirname, join, resolve } from "node:path";
import type { McpClientName, McpEntry } from "@shipfr/contracts";
import { MCP_ENTRY_NAME } from "@shipfr/contracts";
import type { McpClientRead, McpClientsAsk } from "@shipfr/core";
import { type ClientConfigFormat, entryOf, readClientConfig, serversAt } from "@shipfr/store";
import { codexConfigPath } from "./mcp-setup.ts";

// The one reader of the MCP clients' entries for ShipFR (ADR 0034): `shipfr doctor`'s `install/mcp` and `shipfr mcp
// doctor`'s `client` check both call it. It reads the clients' files and never writes them.

export interface McpClientsDeps {
	readonly home: string;
	readonly env: Readonly<Record<string, string | undefined>>;
}

/** Claude Code's entry for the project the folder resolves to (when there is one), then Codex's. */
export async function readMcpClients(
	deps: McpClientsDeps,
	ask: McpClientsAsk,
): Promise<McpClientRead[]> {
	const reads: McpClientRead[] = [];
	if (ask.project !== null) {
		reads.push(await readMcpClient(deps, "claude-code", claudeCodeFolders(ask.cwd, ask.project)));
	}
	reads.push(await readMcpClient(deps, "codex", null));
	return reads;
}

/**
 * Where Claude Code started in `cwd` looks for its entry (SHIP-284): `.mcp.json` in each folder from `cwd` up to the
 * root of the work tree it runs in (a binding's root, another worktree's root, or the project folder). `written` is
 * where `mcp setup` writes it, the bound or registered checkout, which another worktree gets only through Git.
 */
export interface ClaudeCodeFolders {
	readonly reads: readonly string[];
	readonly written: string;
	readonly checkout: "bound" | "registered";
}

export function claudeCodeFolders(
	cwd: string,
	project: NonNullable<McpClientsAsk["project"]>,
): ClaudeCodeFolders {
	return {
		reads: foldersUp(cwd, project.root),
		written: project.written,
		checkout: project.checkout,
	};
}

/** `from` and each folder above it up to `root`, nearest first; only `root` when `from` isn't inside it. */
function foldersUp(from: string, root: string): string[] {
	const top = resolve(root);
	const out: string[] = [];
	for (let at = resolve(from); ; at = dirname(at)) {
		out.push(at);
		if (at === top) return out;
		if (dirname(at) === at) return [top];
	}
}

interface Place {
	readonly path: string;
	readonly format: ClientConfigFormat;
	readonly at: string[];
}

interface Found {
	readonly runs: boolean;
	readonly place: Place;
	readonly name: string;
	readonly entry: McpEntry;
}

/**
 * ShipFR's entry in these files: the first that runs `shipfr mcp start`, else the first other entry that is ShipFR's.
 * An entry is ShipFR's only when its command is `shipfr` or its name is the one setup writes (SHIP-287): another
 * tool's server, such as `backlog mcp start`, is never ShipFR's, whatever its args.
 */
async function findEntry(places: readonly Place[]): Promise<Found | null> {
	let other: Found | null = null;
	for (const place of places) {
		const read = await readClientConfig(place.path, place.format);
		// A missing or broken file holds no entry; it is the client's, and the doctor only reads it.
		if (!read.ok) continue;
		const servers = serversAt(read.value.value, place.at) ?? {};
		for (const [name, value] of Object.entries(servers)) {
			const entry = entryOf(value);
			if (entry === null || !(runsShipfr(entry.command) || name === MCP_ENTRY_NAME)) continue;
			if (runsShipfr(entry.command) && startsMcp(entry.args)) {
				return { runs: true, place, name, entry };
			}
			other ??= { runs: false, place, name, entry };
		}
	}
	return other;
}

/**
 * Read-only: does the client's file hold ShipFR's entry, running `shipfr mcp start`? `folders` are Claude Code's;
 * null reads Codex's file.
 */
export async function readMcpClient(
	deps: McpClientsDeps,
	client: McpClientName,
	folders: ClaudeCodeFolders | null,
): Promise<McpClientRead> {
	const claude = join(deps.home, ".claude.json");
	const places: Place[] =
		folders === null
			? [{ path: codexConfigPath(deps.env, deps.home), format: "toml", at: ["mcp_servers"] }]
			: [
					...folders.reads.map((folder) => ({
						path: join(folder, ".mcp.json"),
						format: "json" as const,
						at: ["mcpServers"],
					})),
					// Claude Code's own file, read only: its local scope, under the folder it starts in, and its user scope.
					...folders.reads.map((folder) => ({
						path: claude,
						format: "json" as const,
						at: ["projects", folder, "mcpServers"],
					})),
					{ path: claude, format: "json", at: ["mcpServers"] },
				];
	const found = await findEntry(places);
	if (found?.runs === true) {
		return {
			client,
			status: "ok",
			code: null,
			message: `${client} has the entry ${found.name} in ${found.place.path}.`,
			hint: null,
			details: { client, path: found.place.path, name: found.name, entry: found.entry },
		};
	}
	if (found !== null) {
		const runs = [found.entry.command, ...found.entry.args].join(" ");
		return {
			client,
			status: "warn",
			code: "mcp.client_entry_differs",
			message: `${client}'s entry ${found.name} in ${found.place.path} runs \`${runs}\`, not \`shipfr mcp start\`.`,
			hint: `Run \`shipfr mcp setup ${client} --write --replace --name ${found.name}\` to point it at shipfr.`,
			details: { client, path: found.place.path, name: found.name, command: found.entry.command },
		};
	}
	const paths = places.map((p) => p.path).filter((p, i, all) => all.indexOf(p) === i);
	// The file setup wrote, in a checkout this worktree gets it from only through Git.
	if (folders !== null && !folders.reads.includes(resolve(folders.written))) {
		const written: Place = {
			path: join(folders.written, ".mcp.json"),
			format: "json",
			at: ["mcpServers"],
		};
		const there = await findEntry([written]);
		if (there?.runs === true) {
			const here = join(folders.reads.at(-1) ?? ".", ".mcp.json");
			return {
				client,
				status: "warn",
				code: "mcp.client_not_configured",
				message: `${client} has the entry ${there.name} in ${written.path}, the ${folders.checkout} checkout's, but started here it reads ${here}, which has none.`,
				hint: `Commit ${written.path} and bring that commit into this worktree: a worktree gets .mcp.json only through Git.`,
				details: { client, paths, written: written.path },
			};
		}
	}
	return {
		client,
		status: "warn",
		code: "mcp.client_not_configured",
		message: `${client} has no entry that starts shipfr mcp start (looked in ${paths.join(", ")}).`,
		hint: `Run \`shipfr mcp setup ${client} --write\`.`,
		details: { client, paths },
	};
}

/** The command of ShipFR's entry: `shipfr`, or a path to it. */
function runsShipfr(command: string): boolean {
	return command === "shipfr" || /[/\\]shipfr$/.test(command);
}

/** `mcp` followed by `start` among the args. */
function startsMcp(args: readonly string[]): boolean {
	return args.some((arg, i) => arg === "mcp" && args[i + 1] === "start");
}
