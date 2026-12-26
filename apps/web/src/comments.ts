import type { CommentView, IssueComments } from "@shipfr/contracts";

/**
 * An issue's comments as the browser shows them (ADR 0021, SHIP-300.5): read-only, oldest first. `showIssue` carries
 * the latest `COMMENTS_SHOWN` and the count; the earlier ones are read with `listComments` when asked for.
 */

/** Who wrote a comment: its `actor`, a label, not proof. */
export function commentAuthor(comment: Pick<CommentView, "actor">): string {
	return comment.actor ?? "Unknown author";
}

/** How a comment came (`cli`, `mcp claude-code`), with the agent profile when there is one; null when unknown. */
export function commentVia(comment: Pick<CommentView, "via" | "agent">): string | null {
	if (comment.via === null) return null;
	return comment.agent === null ? comment.via : `${comment.via}, agent ${comment.agent}`;
}

/** Whether an agent wrote it, as far as its record says: it names an agent, or came through the MCP server. */
export function commentByAgent(comment: Pick<CommentView, "via" | "agent">): boolean {
	return comment.agent !== null || (comment.via !== null && /^mcp\b/.test(comment.via));
}

/** The comments to show: every one once they were read (`all`), else the latest the issue's read carries. */
export function shownComments(
	latest: readonly CommentView[],
	all: readonly CommentView[] | undefined,
): readonly CommentView[] {
	return all ?? latest;
}

/** How many earlier comments aren't shown yet. */
export function earlierCount(
	comments: IssueComments,
	all: readonly CommentView[] | undefined,
): number {
	return all === undefined ? Math.max(0, comments.total - comments.latest.length) : 0;
}

/** Why a comment's text can't be shown (its file can't be read or parsed), naming the file; null when it can. */
export function commentNotice(comment: CommentView): string | null {
	if (comment.body !== null) return null;
	const why = comment.diagnostics.find((d) => d.severity === "error") ?? comment.diagnostics[0];
	return why === undefined
		? `ShipFR couldn't read ${comment.file}.`
		: `ShipFR couldn't read ${comment.file}: ${why.message}`;
}

/** The command that adds a comment, since the browser doesn't write one. */
export function addCommentCommand(issueId: string): string {
	return `shipfr issue comment ${issueId} "…"`;
}

/** The element ID a comment's link (search, a reply) points at. */
export function commentAnchor(id: string): string {
	return `comment-${id}`;
}
