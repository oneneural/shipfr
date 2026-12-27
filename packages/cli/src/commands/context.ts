import { type ClaimHolder, CONTEXT_FORMATS, type ContextFormat } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { type Runner, scopeOf } from "../runner.ts";

/**
 * `issue context <ref>` and its shortcut `context <ref>` (ADR 0015): the context pack. Without `--json` it prints the
 * Markdown form as it is; `--format` chooses the form `--json` carries.
 */
export function registerContext(cli: Runner, parent: Command, name: string): void {
	parent
		.command(`${name} <ref>`)
		.description(
			"everything an agent needs for an issue in one bounded read: the issue, the project's AGENTS.md, criteria, completion policy, last handoff, prerequisites and linked documents, each with its source",
		)
		.option(
			"--budget <bytes>",
			"the most bytes the pack's content may take (1024 to 1048576; default 49152)",
		)
		.option(
			"--format <format>",
			"with --json: markdown (the pack in data.markdown, the default) or json (data.sections)",
		)
		.option(
			"--actor <name>",
			"whose claim counts as yours (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.context";
			const options = command.optsWithGlobals<{
				project?: string;
				budget?: string;
				format?: string;
				actor?: string;
				json?: boolean;
			}>();
			const budget = cli.wholeNumber(options.budget, "--budget");
			if (budget === null) return;
			if (
				options.format !== undefined &&
				!(CONTEXT_FORMATS as readonly string[]).includes(options.format)
			) {
				return cli.usage(`--format takes markdown or json, not "${options.format}".`);
			}
			// The pack only says whether the claim is the actor's: it creates no token for an actor that never claimed.
			let holder: ClaimHolder | undefined;
			const actor = cli.actorOf(options);
			if (actor !== null) {
				const token = await cli.io.holders.existingToken(actor);
				if (!token.ok) return cli.fail("issue.context", token.error);
				if (token.value !== null) holder = { token: token.value, actor, via: "cli" };
			}
			const format: ContextFormat =
				options.json === true
					? ((options.format as ContextFormat | undefined) ?? "markdown")
					: "markdown";
			const outcome = await cli.io.api.issueContext({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(budget === undefined ? {} : { budget_bytes: budget }),
				format,
				...(holder === undefined ? {} : { holder }),
			});
			cli.report("issue.context", outcome, (value) => human.issueContext(value), "written");
		});
}
