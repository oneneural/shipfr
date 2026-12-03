import {
	type CommandName,
	CRITERIA_PREFIX,
	type CriteriaAction,
	type CriteriaSection,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { BLOCK_WRITE_OPTIONS, type BlockOptions } from "./issue-block.ts";

// `issue ac` and `issue dod`: acceptance criteria and Definition of Done items in the body, through the same edit.
export function registerCriteria(cli: Runner, issue: Command): void {
	// Acceptance criteria and Definition of Done (SHIP-84, ADR 0012): items in the body, through the same edit.
	const writeCriteria = async (
		name: CommandName,
		ref: string,
		criteria: {
			section: CriteriaSection;
			action: CriteriaAction;
			ids?: string[];
			texts?: string[];
		},
		options: BlockOptions,
	): Promise<void> => {
		// Checking and unchecking go under the actor's claim; adding and removing need none.
		const checks = criteria.action === "check" || criteria.action === "uncheck";
		const holder = await cli.editHolder({}, options, checks);
		if (holder !== null && !holder.ok) return cli.fail(name, holder.error);
		const outcome = await cli.io.api.editIssue({
			scope: scopeOf(cli.io.cwd, options.project),
			ref,
			...(holder === null ? {} : holder.value),
			criteria,
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
		});
		cli.report(name, keyedHint(outcome, options), (value, here) =>
			human.issueCriteria(value, here),
		);
	};
	for (const [kind, section, what] of [
		["ac", "acceptance_criteria", "acceptance criteria"],
		["dod", "definition_of_done", "Definition of Done items"],
	] as const) {
		const prefix = CRITERIA_PREFIX[section];
		const group = issue
			.command(kind)
			.description(
				`add, check, uncheck or remove an issue's ${what} (${prefix}-1, ${prefix}-2, ...); issue show lists them`,
			);
		const add = group
			.command("add <ref> <texts...>")
			.description(
				`add ${what}, one per argument, numbered after the highest ${prefix} ID (removed ones included)`,
			);
		for (const [flags, text] of BLOCK_WRITE_OPTIONS.slice(0, 2)) add.option(flags, text);
		add.action(async (ref: string, texts: string[], _options: unknown, command: Command) => {
			const name: CommandName = `issue.${kind}.add`;
			cli.ran = name;
			await writeCriteria(
				name,
				ref,
				{ section, action: "add", texts },
				command.optsWithGlobals<BlockOptions>(),
			);
		});
		for (const [action, description] of [
			["check", `check ${what} by ID (${prefix}-2, or 2): checked is self-reported, not evidence`],
			["uncheck", `uncheck ${what} by ID`],
			["remove", `remove ${what} by ID: the text is struck through and the ID is never reused`],
		] as const) {
			const sub = group.command(`${action} <ref> <ids...>`).description(description);
			const options = action === "remove" ? BLOCK_WRITE_OPTIONS.slice(0, 2) : BLOCK_WRITE_OPTIONS;
			for (const [flags, text] of options) sub.option(flags, text);
			sub.action(async (ref: string, ids: string[], _options: unknown, command: Command) => {
				const name: CommandName = `issue.${kind}.${action}`;
				cli.ran = name;
				// A bare number is the section's ID: `2` is AC-2 under `issue ac`.
				const named = ids.map((id) => (/^\d+$/.test(id.trim()) ? `${prefix}-${id.trim()}` : id));
				await writeCriteria(
					name,
					ref,
					{ section, action, ids: named },
					command.optsWithGlobals<BlockOptions>(),
				);
			});
		}
	}
}
