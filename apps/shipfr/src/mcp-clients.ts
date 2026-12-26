import { dirname, join, resolve } from "node:path";
import type { McpClientName, McpEntry } from "@shipfr/contracts";
import { MCP_ENTRY_NAME } from "@shipfr/contracts";
import type { McpClientRead, McpClientsAsk } from "@shipfr/core";
import {
	type ClientConfigFormat,
	entryOf,
	missingEnv,
	readClientConfig,
	serversAt,
	shownEntry,
} from "@shipfr/store";
import {
	type ClaudeOwnScope,
	claudeLocalCommand,
	claudeRemoveCommand,
	codexConfigPath,
	mcpEntry,
	ONLY_ON_PATH,
	startsThroughCmd,
	throughCmd,
	windowsEntry,
} from "./mcp-entry.ts";
import { type EntryAgent, entryAgent } from "./mcp-entry-agent.ts";

// The one reader of the MCP clients' entries for ShipFR (ADR 0034): `shipfr doctor`'s `install/mcp` and `shipfr mcp
// doctor`'s `client` check both call it. It reads the clients' files and never writes them.

/** A client's entry, judged, and for one that starts ShipFR's server the agent profile it starts under, if any. */
export interface McpEntryRead extends McpClientRead {
	readonly agent?: EntryAgent;
	/** Windows: the scope of Claude Code's that holds an older ShipFR's entry, to be renewed there (SHIP-518). */
	readonly older?: ClaudeOwnScope;
}

export interface McpClientsDeps {
	readonly home: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The system the client runs on: on Windows only an entry through `cmd /c` starts (ADR 0036). */
	readonly platform: NodeJS.Platform;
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
	/** Claude Code's scope this place is, for the command that changes an entry there; none for Codex. */
	readonly scope?: "project" | "local" | "user";
	/** For Claude Code's local scope: the folder its `projects` key names, matched as Windows matches folders there. */
	readonly folder?: string;
}

interface Found {
	readonly runs: boolean;
	readonly place: Place;
	readonly name: string;
	readonly entry: McpEntry;
	/** The entry as the file has it. Never shown: its `env` can hold a secret. */
	readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * ShipFR's entry in these files: the first that starts `shipfr mcp start` on this system, else the first other entry
 * that is ShipFR's. An entry is ShipFR's only when its command is `shipfr` (through `cmd /c` too) or its name is the
 * one setup writes (SHIP-287): another tool's server, such as `backlog mcp start`, is never ShipFR's, whatever its args.
 */
async function findEntry(
	places: readonly Place[],
	platform: NodeJS.Platform,
): Promise<Found | null> {
	let other: Found | null = null;
	for (const place of places) {
		const read = await readClientConfig(place.path, place.format);
		// A missing or broken file holds no entry; it is the client's, and the doctor only reads it.
		if (!read.ok) continue;
		const servers = serversIn(read.value.value, place, platform) ?? {};
		for (const [name, value] of Object.entries(servers)) {
			const entry = entryOf(value);
			if (entry === null) continue;
			const run = throughCmd(entry) ?? entry;
			if (!(isShipfr(run.command) || name === MCP_ENTRY_NAME)) continue;
			const raw = value as Readonly<Record<string, unknown>>;
			if (startsHere(entry, platform)) return { runs: true, place, name, entry, raw };
			other ??= { runs: false, place, name, entry, raw };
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
): Promise<McpEntryRead> {
	const claude = join(deps.home, ".claude.json");
	const places: Place[] =
		folders === null
			? [{ path: codexConfigPath(deps.env, deps.home), format: "toml", at: ["mcp_servers"] }]
			: [
					// As Claude Code picks one of two entries with a name: its local scope, the project's file, its user scope.
					// `~/.claude.json` is Claude Code's own file, read only; its local scope is under the folder it starts in.
					...folders.reads.map((folder) => ({
						path: claude,
						format: "json" as const,
						at: ["projects", folder, "mcpServers"],
						scope: "local" as const,
						folder,
					})),
					...folders.reads.map((folder) => ({
						path: join(folder, ".mcp.json"),
						format: "json" as const,
						at: ["mcpServers"],
						scope: "project" as const,
					})),
					{ path: claude, format: "json", at: ["mcpServers"], scope: "user" },
				];
	const windows = deps.platform === "win32";
	const found = await findEntry(places, deps.platform);
	if (found?.runs === true) {
		const agent = entryAgent(client, found.raw, deps.env);
		if (windows && !onlyOnPath(found)) return outdated(deps, client, found, agent);
		return {
			client,
			status: "ok",
			code: null,
			message: `${client} has the entry ${found.name} in ${found.place.path}.`,
			hint: null,
			details: {
				client,
				path: found.place.path,
				name: found.name,
				entry: shownEntry(found.entry),
			},
			...(agent === null ? {} : { agent }),
		};
	}
	// On Windows, an entry that starts `shipfr mcp start` elsewhere but not through cmd (ADR 0036, call 11).
	if (found !== null && windows && startsMcpServer(found.entry, "win32")) {
		return needsShell(deps, client, found);
	}
	if (found !== null) {
		const shown = shownEntry(found.entry);
		const runs = [shown.command, ...shown.args].join(" ");
		return {
			client,
			status: "warn",
			code: "mcp.client_entry_differs",
			message: `${client}'s entry ${found.name} in ${found.place.path} runs \`${runs}\`, not \`shipfr mcp start\`.`,
			hint: `Run \`shipfr mcp setup ${client} --write --replace --name ${found.name}\` to point it at shipfr.`,
			details: { client, path: found.place.path, name: found.name, command: shown.command },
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
		const there = await findEntry([written], deps.platform);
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
	const local = claudeLocalCommand(MCP_ENTRY_NAME, windowsEntry(SHIPFR_MCP_START, deps.env));
	return {
		client,
		status: "warn",
		code: "mcp.client_not_configured",
		message: `${client} has no entry that starts shipfr mcp start${windows ? " on Windows" : ""} (looked in ${paths.join(", ")}).`,
		hint:
			windows && client === "claude-code"
				? `Run \`${local.join(" ")}\` here to add your own entry; \`shipfr mcp setup claude-code\` prints it.`
				: `Run \`shipfr mcp setup ${client} --write\`.`,
		details: {
			client,
			paths,
			...(windows && client === "claude-code" ? { local_command: local } : {}),
		},
	};
}

const SHIPFR_MCP_START: McpEntry = { command: "shipfr", args: ["mcp", "start"] };

/**
 * Windows: ShipFR's entry runs `shipfr` itself, which a client starting its server without a shell can't run there
 * (npm installs `shipfr.cmd`). A project's `.mcp.json` stays as it is for teammates on other systems: the fix is the
 * person's own local entry through `cmd /c`, which Claude Code uses instead. An entry in a file of their own is
 * replaced by that one.
 */
function needsShell(deps: McpClientsDeps, client: McpClientName, found: Found): McpClientRead {
	const shown = shownEntry(found.entry);
	const runs = [shown.command, ...shown.args].join(" ");
	const message = `${client}'s entry ${found.name} in ${found.place.path} runs \`${runs}\`, which ${client} can't start on Windows: npm's shipfr.cmd needs a shell, as \`cmd /c ${runs}\` gives it.`;
	const details = {
		client,
		path: found.place.path,
		name: found.name,
		command: shown.command,
	};
	if (client === "codex") {
		return {
			client,
			status: "warn",
			code: "mcp.client_entry_differs",
			message,
			hint: `Run \`shipfr mcp setup codex --write --replace --name ${found.name}\` to give it \`cmd /c\`.`,
			details,
		};
	}
	const { hint, ...local } = ownClaudeEntry(deps, found, found.entry, "local");
	return {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message,
		hint,
		details: { ...details, ...local },
	};
}

/** How the person gets an entry of their own in Claude Code, running `run` in `into`, in place of the one found. */
function ownClaudeEntry(
	deps: McpClientsDeps,
	found: Found,
	run: McpEntry,
	into: ClaudeOwnScope,
): { readonly hint: string; readonly scope: string; readonly local_command: string[] } {
	// Only what ShipFR shows: a word it hides is none of `mcp start`'s, and the command is one to paste.
	const { command, args } = shownEntry(run);
	const own = { command, args: args.filter((arg, i) => arg === run.args[i]) };
	const local = claudeLocalCommand(found.name, windowsEntry(own, deps.env), into);
	const scope = found.place.scope ?? "project";
	const hint =
		scope === "project"
			? `Keep ${found.place.path} as it is for teammates on other systems, and run \`${local.join(" ")}\` here to add your own entry, which Claude Code uses instead.`
			: `Run \`${claudeRemoveCommand(found.name, scope).join(" ")}\`, then \`${local.join(" ")}\`.`;
	return { hint, scope, local_command: local };
}

/**
 * Windows: whether an entry that starts through cmd leaves no program to the folder it starts in (SHIP-518): cmd by
 * its full path, and the variable that has cmd look only on the PATH.
 */
function onlyOnPath({ entry, raw }: Found): boolean {
	const full = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(entry.command);
	return full && missingEnv(raw, ONLY_ON_PATH).length === 0;
}

/** Windows: ShipFR's entry as an older ShipFR wrote it. It starts, but a program in the project's folder could too. */
function outdated(
	deps: McpClientsDeps,
	client: McpClientName,
	found: Found,
	agent: EntryAgent | null,
): McpEntryRead {
	const { entry, name, place } = found;
	const run = throughCmd(entry) ?? entry;
	const base = {
		client,
		status: "warn",
		code: "mcp.client_entry_differs",
		message: `${client}'s entry ${name} in ${place.path} is an older ShipFR's: on Windows it can start a program from the project's folder, such as a shipfr.cmd there, in place of ShipFR.`,
		...(agent === null ? {} : { agent }),
	} as const;
	const details = { client, path: place.path, name, command: shownEntry(entry).command };
	if (client === "claude-code") {
		// Renewed in the scope it has; one in the shared file stays, and the person's own local one goes before it.
		const own = place.scope === "local" || place.scope === "user" ? place.scope : undefined;
		const { hint, ...local } = ownClaudeEntry(deps, found, run, own ?? "local");
		return {
			...base,
			hint,
			details: { ...details, ...local },
			...(own === undefined ? {} : { older: own }),
		};
	}
	// The options that give the entry's own args; any other entry than ShipFR's own needs --replace.
	const readOnly = run.args.includes("--read-only");
	const named = agent?.from === "args" ? agent.name : undefined;
	const words = ["shipfr", "mcp", "setup", client];
	if (readOnly) words.push("--read-only");
	if (named !== undefined) words.push("--agent", named);
	words.push("--write");
	if (!startsThroughCmd(entry, mcpEntry(named, readOnly))) words.push("--replace");
	if (name !== MCP_ENTRY_NAME) words.push("--name", name);
	return { ...base, hint: `Run \`${words.join(" ")}\` to renew it.`, details };
}

/**
 * Whether the entry starts ShipFR's MCP server on `platform`: `shipfr … mcp start`, or on Windows the same through
 * `cmd /c`, which cmd needs to run npm's `shipfr.cmd` (ADR 0036). Elsewhere a `cmd` entry starts nothing.
 */
function startsHere(entry: McpEntry, platform: NodeJS.Platform): boolean {
	const run = platform === "win32" ? throughCmd(entry) : entry;
	return run !== null && startsMcpServer(run, platform);
}

/** `shipfr … mcp start`, as macOS and Linux start it; on Windows `shipfr.cmd … mcp start` too. */
function startsMcpServer(entry: McpEntry, platform: NodeJS.Platform): boolean {
	return runsShipfr(entry.command, platform) && startsMcp(entry.args);
}

/**
 * Whether the command runs ShipFR on `platform`: `shipfr` or a path to it, and on Windows npm's `shipfr.cmd` too, by
 * name or path (any case of `.cmd`).
 */
function runsShipfr(command: string, platform: NodeJS.Platform): boolean {
	return (platform === "win32" ? /(^|[/\\])shipfr(\.cmd)?$/i : /(^|[/\\])shipfr$/).test(command);
}

/** Whether the command is ShipFR's on some system, so an entry naming `shipfr.cmd` is ShipFR's on macOS and Linux too. */
function isShipfr(command: string): boolean {
	return runsShipfr(command, "win32");
}

/**
 * The servers at a place in its file. Claude Code's local scope is keyed by its folder, which on Windows it may
 * write with `/` for `\\` and another case (`C:/Users/...` for `c:\\Users\\...`): the exact key first, then on
 * Windows the first key that is the same folder there.
 */
function serversIn(
	value: Readonly<Record<string, unknown>> | null,
	place: Place,
	platform: NodeJS.Platform,
): Readonly<Record<string, unknown>> | null {
	const exact = serversAt(value, place.at);
	if (exact !== null || place.folder === undefined || platform !== "win32") return exact;
	const projects = serversAt(value, ["projects"]);
	const key = Object.keys(projects ?? {}).find((k) => sameWindowsFolder(k, place.folder ?? ""));
	return key === undefined ? null : serversAt(projects, [key, "mcpServers"]);
}

/** Whether two paths name the same folder on Windows: either separator, any case, a trailing separator or none. */
export function sameWindowsFolder(a: string, b: string): boolean {
	const plain = (path: string): string =>
		path
			.replaceAll("/", "\\")
			.replace(/(?<=.)\\+$/, "")
			.toLowerCase();
	return plain(a) === plain(b);
}

/** `mcp` followed by `start` among the args. */
function startsMcp(args: readonly string[]): boolean {
	return args.some((arg, i) => arg === "mcp" && args[i + 1] === "start");
}
