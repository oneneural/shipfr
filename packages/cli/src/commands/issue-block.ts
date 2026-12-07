import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import type { EditFields } from "./issue-input.ts";

/** The options every block, dependency and criteria write takes. */
export const BLOCK_WRITE_OPTIONS = [
	[
		"--expected-revision <revision>",
		"write only if the file still has this revision (as issue show prints it)",
	],
	[
		"--idempotency-key <key>",
		"apply this write at most once: running it again with the same key returns the first result",
	],
	[
		"--actor <name>",
		"whose claim it is done under (default: SHIPFR_ACTOR, else your user name); on a claimed issue only the holder may",
	],
] as const;

// `issue block`, `unblock` and `dep`. Blocks (SHIP-83, ADR 0012): the blocked keys only, through the same edit, so the
// status is kept.
export function registerBlock(cli: Runner, issue: Command): void {
	const writeBlock = async (
		name: "issue.block" | "issue.unblock",
		ref: string,
		fields: EditFields,
		options: BlockOptions,
	): Promise<void> => {
		const holder = await cli.editHolder(fields, options);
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
			human.issueBlock(value, name === "issue.block", here),
		);
	};
	const blockCommand = issue
		.command("block <ref>")
		.description(
			"mark an issue blocked, keeping its status: why (--type), a note (--reason), what unblocks it (--next) and who acts (--owner)",
		)
		.option("--type <type>", "prerequisite, decision, environment, external or conflict (required)")
		.option("--reason <note>", "why it is blocked, one line (required)")
		.option("--next <action>", "what unblocks it, one line (required)")
		.option("--owner <name>", "who acts next, a person or an agent");
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) blockCommand.option(flags, text);
	blockCommand.action(async (ref: string, _options: unknown, command: Command) => {
		cli.ran = "issue.block";
		const options = command.optsWithGlobals<BlockOptions>();
		const missing = (
			[
				["--type", options.type],
				["--reason", options.reason],
				["--next", options.next],
			] as const
		)
			.filter(([, value]) => value === undefined)
			.map(([name]) => name);
		if (missing.length > 0) {
			return cli.usage(
				`issue block needs ${missing.join(", ")}: such as --type decision --reason "Which provider sends email?" --next "Dana picks one".`,
			);
		}
		const fields: EditFields = {
			blocked: true,
			blocked_type: options.type ?? null,
			blocked_reason: options.reason ?? null,
			blocked_next_action: options.next ?? null,
			...(options.owner === undefined ? {} : { blocked_owner: options.owner }),
		};
		await writeBlock("issue.block", ref, fields, options);
	});
	const unblockCommand = issue
		.command("unblock <ref>")
		.description(
			"clear an issue's block, keeping its status: blocked becomes false, its type, note, owner and next action null",
		);
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) unblockCommand.option(flags, text);
	unblockCommand.action(async (ref: string, _options: unknown, command: Command) => {
		cli.ran = "issue.unblock";
		const options = command.optsWithGlobals<BlockOptions>();
		await writeBlock("issue.unblock", ref, { blocked: false }, options);
	});
	// Dependencies (SHIP-76, SHIP-77, ADR 0001): only `blocked_by`, through the same edit; not claim-protected.
	const dep = issue
		.command("dep")
		.description("say which issues an issue waits on, in this project or another (blocked_by)");
	const writeDep = async (
		name: "issue.dep.add" | "issue.dep.remove",
		ref: string,
		on: readonly string[],
		options: DepOptions,
	): Promise<void> => {
		const actor = cli.actorOf({});
		const outcome = await cli.io.api.editIssue({
			scope: scopeOf(cli.io.cwd, options.project),
			ref,
			...(name === "issue.dep.add" ? { add_blocked_by: on } : { remove_blocked_by: on }),
			...(actor === null ? {} : { actor }),
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
		});
		cli.report(name, keyedHint(outcome, options), (value, here) =>
			human.issueDep(value, name === "issue.dep.add", here),
		);
	};
	const DEP_WRITE_OPTIONS = BLOCK_WRITE_OPTIONS.slice(0, 2);
	const depAdd = dep
		.command("add <ref> <on...>")
		.description(
			"record that <ref> waits on each issue named (readable IDs, WEB-7 for another project's, or UIDs); a cycle is refused",
		);
	for (const [flags, text] of DEP_WRITE_OPTIONS) depAdd.option(flags, text);
	depAdd.action(async (ref: string, on: string[], _options: unknown, command: Command) => {
		cli.ran = "issue.dep.add";
		await writeDep("issue.dep.add", ref, on, command.optsWithGlobals<DepOptions>());
	});
	const depRemove = dep
		.command("remove <ref> <on...>")
		.description(
			"<ref> no longer waits on each issue named (readable IDs, or UIDs as stored, so a broken entry can go)",
		);
	for (const [flags, text] of DEP_WRITE_OPTIONS) depRemove.option(flags, text);
	depRemove.action(async (ref: string, on: string[], _options: unknown, command: Command) => {
		cli.ran = "issue.dep.remove";
		await writeDep("issue.dep.remove", ref, on, command.optsWithGlobals<DepOptions>());
	});
}

export interface BlockOptions {
	readonly project?: string;
	readonly type?: string;
	readonly reason?: string;
	readonly next?: string;
	readonly owner?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface DepOptions {
	readonly project?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
}
