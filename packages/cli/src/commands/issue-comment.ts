import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

interface CommentOptions {
	readonly project?: string;
	readonly bodyFile?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface CommentsOptions {
	readonly project?: string;
	readonly limit?: string;
	readonly offset?: string;
}

// `issue comment` and `issue comments` (ADR 0021): a comment is its own file in `.shipfr/comments/`, so adding one
// needs no claim and no revision. The text comes from the argument, a file or standard input, never two of them.
export function registerComment(cli: Runner, issue: Command): void {
	issue
		.command("comment <ref> [text]")
		.description(
			"add an attributed comment to an issue: the text as an argument, or from --body-file (- for standard input)",
		)
		.option("--body-file <path>", "the text: this file's, or standard input's with -")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who the comment names (default: SHIPFR_ACTOR, else your user name)")
		.action(async (ref: string, text: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "issue.comment";
			const options = command.optsWithGlobals<CommentOptions>();
			if (text !== undefined && options.bodyFile !== undefined) {
				return cli.usage("Give the text or --body-file, not both.");
			}
			let body: string;
			if (text !== undefined) body = text;
			else if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `issue comment ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("issue.comment", read.error);
				body = read.body;
			} else {
				return cli.usage(
					"Give the comment's text as an argument, with --body-file <path>, or with --body-file - to read it from standard input.",
				);
			}
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the comment: give --actor <name> or set SHIPFR_ACTOR, such as --actor dana.",
				);
			}
			const outcome = await cli.io.api.addComment({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				body,
				author: { actor, via: "cli" },
				...keyOf(options),
			});
			cli.report("issue.comment", keyedHint(outcome, options), (value, here) =>
				human.commentAdd(value, here),
			);
		});

	issue
		.command("comments <ref>")
		.description("list an issue's comments, oldest first")
		.option("--limit <n>", "how many comments to show (default 50, at most 200)")
		.option("--offset <n>", "how many comments to skip, for the next page")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.comments";
			const options = command.optsWithGlobals<CommentsOptions>();
			const limit = cli.wholeNumber(options.limit, "--limit");
			if (limit === null) return;
			const offset = cli.wholeNumber(options.offset, "--offset");
			if (offset === null) return;
			const outcome = await cli.io.api.listComments({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(limit === undefined ? {} : { limit }),
				...(offset === undefined ? {} : { offset }),
			});
			cli.report("issue.comments", outcome, (value, here) =>
				human.commentList(human.readable(value), here),
			);
		});
}
