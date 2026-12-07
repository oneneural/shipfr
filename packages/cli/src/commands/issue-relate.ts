import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { BLOCK_WRITE_OPTIONS } from "./issue-block.ts";
import type { EditFields } from "./issue-input.ts";

// `issue relate`, `unrelate` and `duplicate` (ADR 0031): only `related` or `duplicate_of`, through the same edit. A
// link is written on the issue named first and shows on both; marking a duplicate moves an open issue to the
// workflow's first canceled state in the same write, so it needs the claim a move needs.
export function registerRelate(cli: Runner, issue: Command): void {
	const write = async (
		name: "issue.relate" | "issue.unrelate" | "issue.duplicate",
		ref: string,
		fields: EditFields,
		options: RelateOptions,
		/** Whether the write may move the issue, so a held claim must come with it. */
		moves: boolean,
	): Promise<void> => {
		const holder = await cli.editHolder(fields, options, moves);
		if (holder !== null && !holder.ok) return cli.fail(name, holder.error);
		const outcome = await cli.io.api.editIssue({
			scope: scopeOf(cli.io.cwd, options.project),
			ref,
			...(holder === null ? {} : holder.value),
			...fields,
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
		});
		cli.report(name, keyedHint(outcome, options), (value, here) =>
			name === "issue.duplicate"
				? human.issueDuplicate(value, here)
				: human.issueRelate(value, name === "issue.relate", here),
		);
	};

	const relate = issue
		.command("relate <ref> <to...>")
		.description(
			"relate <ref> to each issue named (readable IDs, WEB-7 for another project's, or UIDs); written on <ref>, shown on both",
		);
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) relate.option(flags, text);
	relate.action(async (ref: string, to: string[], _options: unknown, command: Command) => {
		cli.ran = "issue.relate";
		await write(
			"issue.relate",
			ref,
			{ add_related: to },
			command.optsWithGlobals<RelateOptions>(),
			false,
		);
	});

	const unrelate = issue
		.command("unrelate <ref> <from...>")
		.description(
			"remove the link between <ref> and each issue named, on whichever side holds it (readable IDs, or UIDs as stored)",
		);
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) unrelate.option(flags, text);
	unrelate.action(async (ref: string, from: string[], _options: unknown, command: Command) => {
		cli.ran = "issue.unrelate";
		await write(
			"issue.unrelate",
			ref,
			{ remove_related: from },
			command.optsWithGlobals<RelateOptions>(),
			false,
		);
	});

	const duplicate = issue
		.command("duplicate <ref>")
		.description(
			"mark <ref> a duplicate of another issue (--of), moving it to the workflow's first canceled state unless --keep-status; --clear unmarks it",
		)
		.option(
			"--of <issue>",
			"the issue it duplicates: a readable ID, WEB-7 for another project's, or a UID",
		)
		.option("--keep-status", "mark it without moving it")
		.option("--clear", "it duplicates nothing any more; its status stays");
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) duplicate.option(flags, text);
	duplicate.action(async (ref: string, _options: unknown, command: Command) => {
		cli.ran = "issue.duplicate";
		const options = command.optsWithGlobals<DuplicateOptions>();
		if ((options.of === undefined) === (options.clear !== true)) {
			return cli.usage(
				"issue duplicate needs --of <issue> or --clear, not both: such as issue duplicate ATL-42 --of ATL-31.",
			);
		}
		if (options.clear === true && options.keepStatus === true) {
			return cli.usage("--keep-status goes with --of: clearing never moves the issue.");
		}
		const fields: EditFields = {
			duplicate_of: options.of ?? null,
			...(options.keepStatus === true ? { keep_status: true } : {}),
		};
		await write(
			"issue.duplicate",
			ref,
			fields,
			options,
			options.of !== undefined && options.keepStatus !== true,
		);
	});
}

interface RelateOptions {
	readonly project?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface DuplicateOptions extends RelateOptions {
	readonly of?: string;
	readonly keepStatus?: boolean;
	readonly clear?: boolean;
}
