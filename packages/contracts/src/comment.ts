import type { Scope } from "./api.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

/** The folder of comment files, relative to the project root (ADR 0001 reserved it; ADR 0021). */
export const COMMENTS_FOLDER = ".shipfr/comments";

/** The most bytes a comment's text may have, in UTF-8 (ADR 0021): an execution entry's limit. */
export const COMMENT_BODY_MAX = 64 * 1024;

/** How many of an issue's comments `issue show` carries: the latest, in order (ADR 0021). */
export const COMMENTS_SHOWN = 20;

/** How many comments one `listComments` page holds when it isn't told, and the most it holds. */
export const COMMENTS_LIMIT_DEFAULT = 50;
export const COMMENTS_LIMIT_MAX = 200;

/**
 * Who writes a comment, as shown (ADR 0021, attribution as ADR 0014's): a label, not proof. The CLI sends its actor
 * and `cli`; an MCP session sends its actor, `mcp` and the client's name, its profile and its session ID. The service
 * writes a page's comment as the user it runs as, and `web`.
 */
export interface CommentAuthor {
	/** A non-empty single line: `SHIPFR_ACTOR`, `--actor`, or the OS user. */
	readonly actor: string;
	/** `cli`, `mcp` and the MCP client's name, or `web` for a page's, which only the service writes. */
	readonly via: string;
	/** The MCP session's agent profile (`mcp start --agent`); left out without one. */
	readonly agent?: string;
	/** The MCP session's ID; left out on the CLI. */
	readonly session?: string;
}

/** One comment, as read from its file (`.shipfr/comments/<issue ID>-c<n>.md`). */
export interface CommentView {
	/** `<issue ID>-c<n>` (`SHIP-9-c2`); from the file name when the frontmatter has no valid one. */
	readonly id: string;
	/** The comment's UID; null when its file has no valid one. */
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	/** The comment it answers (an imported thread), by ID when one of the issue's comments has that UID, else the UID. */
	readonly reply_to: string | null;
	/** The comment's Markdown, as the file holds it; null when the file can't be parsed. */
	readonly body: string | null;
	/** The SHA-256 of the file's bytes; null when it can't be read. */
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/** An issue's comments as `issue show` carries them: the latest `COMMENTS_SHOWN`, in order, and how many there are. */
export interface IssueComments {
	readonly total: number;
	/** The latest comments, oldest first. */
	readonly latest: readonly CommentView[];
}

/** Adds a comment to an issue (ADR 0021): a new file, never over another, numbered under the project lock. */
export interface AddCommentInput extends SecretAllowance {
	readonly scope: Scope;
	/** The issue: a readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	/** Markdown, at least one character that isn't white space, at most `COMMENT_BODY_MAX` bytes in UTF-8. */
	readonly body: string;
	/**
	 * Who writes it. Every caller but a page names one. A page leaves it out: the service writes the local user, via
	 * `web`, and refuses a page that sends one (SHIP-428). Not part of the idempotency comparison.
	 */
	readonly author?: CommentAuthor;
	/** Makes the write safe to send again, as for an edit (SHIP-36). */
	readonly idempotency_key?: string;
}

export interface CommentAdd {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	readonly comment: CommentView;
}

/** An issue's comments, oldest first, paged. */
export interface ListCommentsInput {
	readonly scope: Scope;
	/** The issue: a readable ID (any case) or a UID. */
	readonly ref: string;
	/** 1 to `COMMENTS_LIMIT_MAX`; `COMMENTS_LIMIT_DEFAULT` when left out. */
	readonly limit?: number;
	/** How many comments to skip, for the next page. */
	readonly offset?: number;
}

export interface CommentList {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly comments: readonly CommentView[];
	/** Every comment of the issue, before `offset` and `limit`. */
	readonly total: number;
	readonly offset: number;
	readonly limit: number;
}
