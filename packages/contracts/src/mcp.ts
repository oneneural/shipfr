import type { Outcome, Scope } from "./api.ts";
import type { BindingRoute, ProjectRoute } from "./bindings.ts";
import type { CommentList } from "./comment.ts";
import type { CycleList } from "./cycle.ts";
import type { EpicList } from "./epic.ts";
import type { ErrorCode } from "./errors.ts";
import type { ExecutionRunnerInput } from "./execution.ts";
import type { MilestoneList } from "./milestone.ts";
import type { ProjectList, ProjectSummary } from "./records.ts";
import type { ReleaseList } from "./release.ts";
import type { SearchResult } from "./search.ts";
import type { ViewList } from "./view.ts";

/** One page of a list an MCP tool returns: the page's rows, and the cursor for the next page (null on the last). */
export interface ProjectPage extends ProjectList {
	/** Every registered project, before paging. */
	readonly total: number;
	readonly next_cursor: string | null;
}

/** `MilestoneList` a page at a time, for `milestone_list`; `total` counts every milestone file. */
export interface MilestonePage extends MilestoneList {
	readonly next_cursor: string | null;
}

/** `EpicList` a page at a time, for `epic_list`; `total` counts every epic file. */
export interface EpicPage extends EpicList {
	readonly next_cursor: string | null;
}

/** `CycleList` a page at a time, for `cycle_list`; `total` counts every cycle file. */
export interface CyclePage extends CycleList {
	readonly next_cursor: string | null;
}

/** `ReleaseList` a page at a time, for `release_list`; `total` counts every release file. */
export interface ReleasePage extends ReleaseList {
	readonly next_cursor: string | null;
}

/** `ViewList` a page at a time, for `view_list`; `total` counts every view file. */
export interface ViewPage extends ViewList {
	readonly next_cursor: string | null;
}

/** `CommentList` with the cursor for the next page of comments, for `issue_comments`. */
export interface CommentPage extends CommentList {
	readonly next_cursor: string | null;
}

/** `SearchResult` with the cursor for the next page of hits. */
export interface SearchPage extends SearchResult {
	readonly next_cursor: string | null;
}

/** `shipfr mcp start`: serves MCP on the process's standard input and output until the client goes away. */
export interface McpControl {
	/**
	 * Resolves once the client has closed the connection (or a signal stopped the server). `actor` is who the session's
	 * claims are shown as; the session holds them with a token of its own, which the agent never sees.
	 */
	serve(input: {
		readonly actor: string;
		/** The agent profile the session works under (`--agent`, ADR 0014), already looked up; none without it. */
		readonly agent?: string;
		/** The runner the environment names (`SHIPFR_RUNNER`, ADR 0030), recorded on attempts the session starts. */
		readonly runner?: ExecutionRunnerInput;
		/**
		 * A read-only session (`--read-only` or `SHIPFR_READ_ONLY`, ADR 0035): every call carries the service's read token,
		 * so the service refuses each write with `access.read_only`.
		 */
		readonly read_only?: boolean;
	}): Promise<Outcome<null>>;
	/** `shipfr mcp setup`: prints a client's configuration, and with `write` adds ShipFR's entry to its file. */
	setup(input: McpSetupInput): Promise<Outcome<McpSetup>>;
	/** `shipfr mcp doctor`: the checks a client depends on, in order; the first failed one is the error. */
	doctor(input: McpDoctorInput): Promise<Outcome<McpDoctor>>;
}

/** The MCP clients `shipfr mcp setup` and `mcp doctor --client` know (ADR 0015). */
export const MCP_CLIENTS = ["claude-code", "codex"] as const;
export type McpClientName = (typeof MCP_CLIENTS)[number];

/** The entry's name when `--name` is left out. */
export const MCP_ENTRY_NAME = "shipfr";
/** A valid `--name`: 1 to 64 letters, digits, `-` or `_`. */
export const MCP_ENTRY_NAME_PATTERN: RegExp = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * What a client's configuration entry runs: `shipfr mcp start`, and `--agent <name>` when given. On Windows a
 * machine-local entry runs it through `cmd /c` (ADR 0036): npm installs `shipfr.cmd`, which needs a shell.
 */
export interface McpEntry {
	readonly command: string;
	readonly args: readonly string[];
	/** The variables ShipFR's own entry sets, on Windows only. Never those of an entry read from a file. */
	readonly env?: Readonly<Record<string, string>>;
}

/**
 * What the client's file holds now: no file, no entry of that name, ShipFR's entry, ShipFR's entry as an older ShipFR
 * wrote it on Windows (`write` renews it), or another entry of that name.
 */
export type McpConfigState = "absent" | "missing_entry" | "same" | "outdated" | "differs";

/** `project`: Claude Code's `.mcp.json`, shared through the project's repository; `user`: Codex's own file. */
export type McpConfigScope = "project" | "user";

export interface McpSetupInput {
	/** Claude Code's entry goes in this scope's project; Codex's needs none. */
	readonly scope: Scope;
	readonly client: McpClientName;
	/** The entry's name: `shipfr` when left out. */
	readonly name?: string;
	readonly agent?: string;
	/** Who the server's claims are shown as: `mcp start --actor <name>`. */
	readonly actor?: string;
	/** The entry starts a read-only server: `mcp start --read-only` (ADR 0035). */
	readonly read_only?: boolean;
	/** Writes the entry; without it nothing is written. */
	readonly write?: boolean;
	/** With `write`: an entry of that name with another `command` or `args` gets ShipFR's two values. */
	readonly replace?: boolean;
}

/** `shipfr mcp setup`: the entry, the client's own command, the file and what it holds, and what a write did. */
export interface McpSetup {
	readonly client: McpClientName;
	readonly name: string;
	readonly entry: McpEntry;
	/** The client's own command that adds the entry, as its words, for a person to run. */
	readonly client_command: readonly string[];
	/**
	 * On Windows, for Claude Code: its own command that adds the person's machine-local entry, `cmd /c shipfr mcp start`,
	 * in its local scope, which it uses instead of the shared `.mcp.json`'s (ADR 0036, call 11). Null elsewhere, and for
	 * Codex, whose entry is the user's own file.
	 */
	readonly local_command: readonly string[] | null;
	/**
	 * On Windows, when Claude Code holds an older ShipFR's entry of that name: its own command that removes it, to run
	 * before `local_command`, which then keeps that entry's scope. Null otherwise.
	 */
	readonly remove_command: readonly string[] | null;
	/**
	 * What `local_command` leaves out of the entry Claude Code has now, which it otherwise renews with its settings:
	 * `env.API_KEY`, `args.SHIPFR_HOME` (set in its command line), `cwd`, `--agent`, and `args`, `env` or `keys` for others it doesn't name. Never a value.
	 */
	readonly local_leaves_out: readonly string[];
	readonly config: {
		/** The file `--write` edits, absolute. */
		readonly path: string;
		readonly scope: McpConfigScope;
		readonly state: McpConfigState;
		/** The file's revision before any write; null when there is no file. */
		readonly revision: string | null;
		/**
		 * The entry of that name the file holds now, its `command` and `args`; null when it holds none. `...` stands for a
		 * word that isn't ShipFR's, which can be another tool's key.
		 */
		readonly current: McpEntry | null;
	};
	/**
	 * When the file's entry of that name has an option that `entry` lacks (`--read-only`, `--agent` or `--actor`): how to
	 * give it ShipFR's command and keep them. Null when a write takes nothing of the kind away.
	 */
	readonly keep: McpSetupKeep | null;
	/** The text `--write` adds to the file. */
	readonly snippet: string;
	/** What `--write` did; null without it. */
	readonly write: McpSetupWrite | null;
}

/** An entry's own settings, and `shipfr mcp setup`'s command that keeps them. */
export interface McpSetupKeep {
	/** Whether the entry is read-only now: `--replace` without `--read-only` lets its agent write. */
	readonly read_only: boolean;
	readonly command: readonly string[];
	/** What the command can't carry: `--agent`, `--actor`, or `args` for other words. Never a value. */
	readonly leaves_out: readonly string[];
}

export interface McpSetupWrite {
	readonly change: "added" | "replaced" | "unchanged";
	/** The file's revision before the write; null when there was no file. */
	readonly previous_revision: string | null;
	readonly revision: string;
	/** What the write added or changed, from ShipFR's own entry and never cut out of the file; empty when unchanged. */
	readonly lines: readonly string[];
	/** The names of what a replaced entry held besides and keeps, such as `type` or `env.API_KEY`; never a value. */
	readonly kept: readonly string[];
}

export type McpCheckName = "shipfr" | "project" | "agent" | "service" | "mcp" | "access" | "client";
export type McpCheckStatus = "ok" | "warn" | "fail" | "skipped";

/** One check of `shipfr mcp doctor`, in the order they run. */
export interface McpCheck {
	readonly name: McpCheckName;
	readonly status: McpCheckStatus;
	readonly message: string;
	/** The fix, when the check failed or warned. */
	readonly hint: string | null;
	readonly details: Readonly<Record<string, unknown>>;
}

/** Run in the folder the client will start the server in. */
export interface McpDoctorInput {
	/** Also checks that client's configuration holds an entry for ShipFR. */
	readonly client?: McpClientName;
	readonly agent?: string;
	/**
	 * Checks `mcp start --read-only` (ADR 0035): its `server_info` must say `access: "read"`, and the client's entry, with
	 * `client`, must start it with `--read-only`.
	 */
	readonly read_only?: boolean;
}

/** The project a server resolves from its folder, as `server_info` and `mcp doctor` report it. */
export interface McpProject {
	readonly uid: string;
	readonly key: string | null;
	readonly name: string | null;
	readonly path: string;
	readonly state: ProjectSummary["state"];
	/** The descriptor's `workflow` value (`simple` when it names none); null when the workflow can't be read. */
	readonly workflow: string | null;
	/** The Git worktree the server's folder is in, when it isn't the registered checkout. */
	readonly worktree: string | null;
	/** How the folder reached the project (ADR 0016); absent from servers before it. */
	readonly route?: ProjectRoute;
	/** The repository binding the folder reached the project through; null for every other route. */
	readonly binding?: BindingRoute | null;
}

/** The tools a server lists, in its order. */
export interface McpTools {
	readonly count: number;
	readonly names: readonly string[];
}

/** `shipfr mcp doctor` when every check passed (warnings in `meta.warnings`). */
export interface McpDoctor {
	readonly checks: readonly McpCheck[];
	readonly project: McpProject | null;
	/** The protocol version the doctor's handshake agreed. */
	readonly protocol_version: string | null;
	/** Every version ShipFR pins. */
	readonly protocol_versions: readonly string[];
	readonly tools: McpTools;
}

/** MCP `server_info`: the connection as the server sees it (ADR 0015). */
export interface ServerInfo {
	readonly shipfr_version: string;
	/** The version this connection agreed; null before it agreed one. */
	readonly protocol_version: string | null;
	readonly protocol_versions: readonly string[];
	/** The client's `name` and `version` from its `initialize`; null when it gave none. */
	readonly client: { readonly name: string; readonly version: string } | null;
	/** Who this session's writes and claims are by. No token. */
	readonly session: {
		readonly id: string | null;
		readonly agent: string | null;
		readonly actor: string;
		readonly via: string;
	};
	/** The server's folder: the scope of calls without `project`. */
	readonly cwd: string;
	readonly project: McpProject | null;
	/** Why there is no project: the error its resolution gave. Null when there is one. */
	readonly project_problem: {
		readonly code: ErrorCode;
		readonly message: string;
		readonly hint: string | null;
		readonly details: Readonly<Record<string, unknown>>;
	} | null;
	/**
	 * What this connection may do (ADR 0035): `read` when it carries the service's read token, so every write is refused
	 * with `access.read_only`; `write` otherwise.
	 */
	readonly access: "read" | "write";
	readonly service: {
		/** The version of the service its calls go through; null when none answers. */
		readonly version: string | null;
		/** Whether it is this ShipFR's version. */
		readonly current: boolean;
	};
	readonly tools: McpTools;
}
