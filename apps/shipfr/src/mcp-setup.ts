import { dirname, join } from "node:path";
import {
	type BindingRoute,
	type Diagnostic,
	MCP_CLIENTS,
	MCP_ENTRY_NAME,
	MCP_ENTRY_NAME_PATTERN,
	type McpClientName,
	type McpEntry,
	type McpSetup,
	type McpSetupInput,
	type Outcome,
	type ShipfrApi,
} from "@shipfr/contracts";
import {
	type ClientConfigFormat,
	entrySnippet,
	entryState,
	readClientConfig,
	serversAt,
	shownEntry,
	writeClientEntry,
} from "@shipfr/store";
import { claudeCodeFolders, ownVariablesOf, readMcpClient } from "./mcp-clients.ts";
import {
	type ClaudeOwnScope,
	claudeLocalCommand,
	claudeRemoveCommand,
	codexConfigPath,
	envOptions,
	isSystemCmd,
	mcpEntry,
	startsThroughCmd,
	windowsEntry,
} from "./mcp-entry.ts";
import { asStarted, notShipfr } from "./mcp-entry-program.ts";

export interface McpSetupDeps {
	readonly api: ShipfrApi;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly home: string;
	/** The system the client runs on: Windows gets a machine-local entry through `cmd /c` (ADR 0036). */
	readonly platform: NodeJS.Platform;
	/** This `shipfr`'s script, to compare an entry's program with; unknown in-process. */
	readonly entry?: string;
}

/** Where each client keeps its servers, and in which format (ADR 0015). */
const FORMAT: Readonly<Record<McpClientName, ClientConfigFormat>> = {
	"claude-code": "json",
	codex: "toml",
};

/** The key of each client's file that holds its servers. */
const SERVERS: Readonly<Record<McpClientName, string>> = {
	"claude-code": "mcpServers",
	codex: "mcp_servers",
};

/** The client's own command that adds the entry, for a person to run. */
function clientCommand(client: McpClientName, name: string, entry: McpEntry): string[] {
	const run = ["--", entry.command, ...entry.args];
	return client === "claude-code"
		? ["claude", "mcp", "add", "--scope", "project", name, ...run]
		: ["codex", "mcp", "add", name, ...envOptions(entry), ...run];
}

/**
 * `shipfr mcp setup <client>`: the entry, the client's own command and what its file holds; with `write`, adds the
 * entry to that file and nothing else. Claude Code's file is the project's `.mcp.json` (never `~/.claude.json`);
 * Codex's is the user's own `config.toml`, for every folder. On Windows (ADR 0036, call 11) the shared `.mcp.json`
 * keeps `shipfr mcp start`, and the result names Claude Code's command for the person's own local entry through
 * `cmd /c`; Codex's file is the user's own, so it gets that entry itself. When Claude Code holds an older ShipFR's
 * entry of that name, the command that removes it comes too, and the new one keeps its scope (SHIP-518).
 */
export async function mcpSetup(
	deps: McpSetupDeps,
	input: McpSetupInput,
): Promise<Outcome<McpSetup>> {
	const { client } = input;
	if (!(MCP_CLIENTS as readonly string[]).includes(client)) {
		return invalid(`ShipFR can't set up ${String(client)}.`, { clients: [...MCP_CLIENTS] });
	}
	const name = input.name ?? MCP_ENTRY_NAME;
	if (!MCP_ENTRY_NAME_PATTERN.test(name)) {
		return invalid(
			`--name ${JSON.stringify(name)} isn't a name for an MCP server: use 1 to 64 letters, digits, - or _.`,
			{
				field: "name",
				value: name,
			},
		);
	}
	// The profile is looked up as `mcp start --agent` looks it up, so the entry never starts a server that refuses it.
	if (input.agent !== undefined) {
		const profile = await deps.api.showAgent({ name: input.agent });
		if (!profile.ok) {
			if (profile.error.code !== "not_found.agent") return profile;
			return {
				ok: false,
				error: {
					code: "invalid_input",
					message: `--agent ${input.agent} names no agent profile, so mcp start would refuse the entry.`,
					hint: profile.error.hint ?? "Run `shipfr agent list`.",
					details: {
						field: "agent",
						value: input.agent,
						agents: profile.error.details?.agents ?? [],
					},
				},
			};
		}
	}
	const shared = mcpEntry(input.agent, input.read_only === true);
	const windows = deps.platform === "win32";
	const entry = windows && client === "codex" ? windowsEntry(shared, deps.env) : shared;
	// An entry an older ShipFR wrote for Windows is ShipFR's own, so `--write` renews it without `--replace`.
	const isOlder = (current: McpEntry): boolean =>
		entry !== shared && isSystemCmd(current.command, deps.env) && startsThroughCmd(current, shared);
	const warnings: Diagnostic[] = [];
	let path: string;
	let worktree: string | undefined;
	let binding: BindingRoute | undefined;
	let older: ClaudeOwnScope | null = null;
	if (client === "claude-code") {
		// The project's own file: outside a project this is the scope error any command gives.
		const project = await deps.api.showProject(input.scope);
		if (!project.ok) return project;
		path = join(project.value.path, ".mcp.json");
		worktree = project.worktree;
		binding = project.binding;
		// Reached through a repository binding: the file goes in the bound checkout, where Claude Code starts the
		// server for that repository (ADR 0016).
		const bound = (project.value.repositories ?? []).find((r) => r.key === binding?.key);
		if (bound?.local != null) path = join(bound.local.path, ".mcp.json");
		if (windows) {
			const root = binding?.root ?? worktree ?? project.value.path;
			const folders = claudeCodeFolders(input.scope.cwd ?? root, {
				root,
				written: dirname(path),
				checkout: binding === undefined ? "registered" : "bound",
			});
			const cwd = input.scope.cwd ?? root;
			const read = await readMcpClient({ ...deps, cwd }, client, folders);
			if (read.older !== undefined && read.details.name === name) older = read.older;
		}
		if (input.agent !== undefined) {
			warnings.push({
				code: "setup.agent_shared",
				severity: "warning",
				message: `.mcp.json is shared through the project's repository, and another person may have no ${input.agent} profile. Set SHIPFR_AGENT in your own launcher instead to keep the file the same for everyone.`,
			});
		}
	} else {
		path = codexConfigPath(deps.env, deps.home);
		// Codex's entry serves every folder; each session's server finds its project where Codex starts it.
		const project = await deps.api.showProject(input.scope);
		if (!project.ok && project.error.code === "scope.no_project") {
			warnings.push({
				code: "scope.no_project",
				severity: "warning",
				message: `${project.error.message} The entry is for every folder, but ShipFR's tools need a project where Codex starts them.`,
			});
		}
	}
	const format = FORMAT[client];
	const read = await readClientConfig(path, format);
	if (!read.ok) return read;
	const { state, current } = entryState(read.value, name, entry, isOlder);
	const held = serversAt(read.value.value, [SERVERS[client]])?.[name];
	let write: McpSetup["write"] = null;
	if (input.write === true) {
		const written = await writeClientEntry({
			path,
			format,
			name,
			entry,
			replace: input.replace === true,
			isOlder,
		});
		if (!written.ok) return written;
		write = written.value;
	}
	// ShipFR's own command and args, in an entry whose `env` can have the client start other code (SHIP-678).
	if (state === "same" || state === "outdated" || write?.change === "replaced") {
		const env = typeof held === "object" && held !== null && "env" in held ? held.env : undefined;
		const cwd = input.scope.cwd ?? dirname(path);
		const project = client === "claude-code" ? { project: dirname(path) } : {};
		const started = asStarted(client, { ...entry, env }, deps.env);
		const why = await notShipfr({ ...deps, cwd, ...project }, started);
		if (why !== null && why.kind !== "program") {
			const own = ownVariablesOf(why);
			warnings.push({
				code: "mcp.client_entry_differs",
				severity: "warning",
				message: `The entry ${name} in ${path} runs ShipFR ${own.does}. Unless you set that yourself, take ${own.names} out of its env.`,
			});
		}
	}
	return {
		ok: true,
		value: {
			client,
			name,
			entry,
			client_command: clientCommand(client, name, entry),
			local_command:
				windows && client === "claude-code"
					? claudeLocalCommand(name, windowsEntry(shared, deps.env), older ?? "local")
					: null,
			remove_command: older === null ? null : claudeRemoveCommand(name, older),
			config: {
				path,
				scope: client === "claude-code" ? "project" : "user",
				state,
				revision: read.value.revision,
				current: current === null ? null : shownEntry(current),
			},
			snippet: entrySnippet(format, name, entry),
			write,
		},
		warnings,
		...(worktree === undefined ? {} : { worktree }),
		...(binding === undefined ? {} : { binding }),
	};
}

function invalid(message: string, details: Readonly<Record<string, unknown>>): Outcome<never> {
	return {
		ok: false,
		error: {
			code: "invalid_input",
			message,
			hint: "Run `shipfr mcp setup --help`.",
			details,
		},
	};
}
