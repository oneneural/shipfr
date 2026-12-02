import type { Outcome } from "./api.ts";
import type { DocList } from "./docs.ts";
import type { IssueList } from "./issue.ts";
import type { ProjectList } from "./records.ts";
import type { SearchResult } from "./search.ts";

/** One page of a list an MCP tool returns: the page's rows, and the cursor for the next page (null on the last). */
export interface ProjectPage extends ProjectList {
	/** Every registered project, before paging. */
	readonly total: number;
	readonly next_cursor: string | null;
}

/** `IssueList` with only this page's issues; `total` still counts every issue file in the project. */
export interface IssuePage extends IssueList {
	readonly next_cursor: string | null;
}

/** `DocList` with only this page's documents. */
export interface DocPage extends DocList {
	/** Every document listed, before paging. */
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
	serve(input: { readonly actor: string }): Promise<Outcome<null>>;
}
