import type { CommentAdd, CommentList, CommentView, IssueComments } from "@shipfr/contracts";
import {
	count,
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	projectLine,
	shortRevision,
} from "./format.ts";

// Human output of comments (ADR 0021).

/** `issue comment`: the comment added, where it is, and its revision. */
export function commentAdd({ project, issue, comment }: CommentAdd, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		`${style.bold(`Added ${comment.id}`)} to ${issue.id ?? issue.uid}`,
		...labelled(
			[
				["By", authorText(comment)],
				["At", comment.created_at ?? "unknown"],
				[
					"File",
					`${comment.file}${comment.revision === null ? "" : `  ${shortRevision(comment.revision)}`}`,
				],
				["Project", projectLine(project, ctx)],
			],
			style,
		),
	];
	return `${lines.join("\n")}\n`;
}

/** `issue comments`: the issue, then each comment of the page, oldest first, and how to see more. */
export function commentList(list: CommentList, ctx: HumanContext): string {
	const { style } = ctx;
	const name = list.issue.id ?? list.issue.uid ?? "?";
	if (list.total === 0) return `${name} has no comments.\n`;
	const lines = [`${style.bold(name)}  ${count(list.total, "comment")}`];
	for (const comment of list.comments) lines.push("", ...commentLines(comment, ctx));
	const shown = list.offset + list.comments.length;
	if (shown < list.total) {
		lines.push(
			"",
			style.dim(
				`${list.offset + 1} to ${shown} of ${list.total} shown; --offset ${shown} for more.`,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** The Comments part of `issue show`: the latest comments, and how to read the earlier ones. */
export function issueCommentLines(
	comments: IssueComments,
	issueRef: string,
	ctx: HumanContext,
): string[] {
	const { style } = ctx;
	if (comments.total === 0) return [];
	const lines = [style.bold(`Comments  ${comments.total}`)];
	const earlier = comments.total - comments.latest.length;
	if (earlier > 0) {
		lines.push(
			style.dim(`${count(earlier, "earlier comment")}: shipfr issue comments ${issueRef}`),
		);
	}
	for (const comment of comments.latest) lines.push("", ...commentLines(comment, ctx));
	return lines;
}

/** One comment: its ID, who wrote it and when, its problems, then its text indented. */
function commentLines(comment: CommentView, ctx: HumanContext): string[] {
	const { style } = ctx;
	const reply =
		comment.reply_to === null ? "" : `  ${style.dim(`(in reply to ${comment.reply_to})`)}`;
	const lines = [
		`${style.bold(comment.id)}  ${authorText(comment)}  ${style.dim(comment.created_at ?? "")}${reply}`,
	];
	if (comment.diagnostics.length > 0) lines.push(diagnosticLines(comment.diagnostics, ctx));
	const body = comment.body?.trim() ?? "";
	if (body !== "") lines.push(indent(body));
	return lines;
}

/** `ship-cl (dana, mcp claude-code)`, or `dana (cli)` without a profile. */
function authorText(comment: Pick<CommentView, "actor" | "agent" | "via">): string {
	const actor = comment.actor ?? "unknown";
	const via = comment.via === null ? "" : comment.via;
	if (comment.agent !== null) return `${comment.agent} (${actor}${via === "" ? "" : `, ${via}`})`;
	return via === "" ? actor : `${actor} (${via})`;
}
