/**
 * A named agent profile (ADR 0014, SHIP-89): a descriptive label a person gives an agent, kept per user in the data
 * folder (`agents.json`) and chosen with `shipfr mcp start --agent <name>`. It proves nothing: any process running as
 * the user can start a session with any profile (founder answer 6-A).
 */
export interface AgentProfile {
	/** 1 to 32 characters: a lowercase letter, then lowercase letters, digits and `-` (`agent-1`). Unique. */
	readonly name: string;
	/** What the agent runs in (`claude-code`, `codex`): shown, never checked. Null when none was given. */
	readonly client: string | null;
	/** Free text, at most 1,000 characters. Null when none was given. */
	readonly notes: string | null;
	/** When it was added, ISO 8601 in UTC. */
	readonly added_at: string;
}

/** Every profile, in the order they were added. */
export interface AgentList {
	readonly agents: readonly AgentProfile[];
	/** The file the profiles live in, `agents.json` in the data folder; it need not exist. */
	readonly path: string;
}

/** What `agent add` and `agent remove` did, with the profile as it was added or as it was before removal. */
export interface AgentChange {
	readonly change: "added" | "removed";
	readonly agent: AgentProfile;
}

export interface AddAgentInput {
	readonly name: string;
	/** Non-empty, one line, at most 64 characters. */
	readonly client?: string;
	/** At most 1,000 characters. */
	readonly notes?: string;
}

export interface ShowAgentInput {
	readonly name: string;
}

export interface RemoveAgentInput {
	readonly name: string;
}

/** The bounds of a profile's values (ADR 0014). */
export const AGENT_LIMITS = { name: 32, client: 64, notes: 1000 } as const;

/**
 * Who did something, as a write's result names it (`meta.attribution`, ADR 0014): the session's profile (null
 * without `--agent`), its actor, how it reaches ShipFR, and its session ID (a UUIDv7 per MCP process, not a secret).
 */
export interface Attribution {
	readonly agent: string | null;
	readonly actor: string;
	readonly via: string;
	readonly session: string | null;
}
