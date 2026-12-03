import type { Outcome } from "./api.ts";
import type { ProjectList } from "./records.ts";
import type { SearchResult } from "./search.ts";

/** One page of a list an MCP tool returns: the page's rows, and the cursor for the next page (null on the last). */
export interface ProjectPage extends ProjectList {
	/** Every registered project, before paging. */
	readonly total: number;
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
	}): Promise<Outcome<null>>;
}
