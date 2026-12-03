import { EXECUTION_ENTRIES_MAX, EXECUTION_LIST_MAX } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import {
	ACTOR_OPTION,
	type ClaimOptions,
	keyOf,
	LEASE_OPTION,
	type Runner,
	scopeOf,
} from "../runner.ts";

// `execution` (ADR 0014): a record of one claim's work on an issue, a file in .shipfr/executions/. `start` claims
// the issue and opens one; `resume` takes over a live one by its handle; `list` and `show` read them and write nothing.
export function registerExecution(cli: Runner, program: Command): void {
	const execution = program
		.command("execution")
		.description(
			"executions: the record of one claim's work on an issue, in .shipfr/executions/ (ADR 0014)",
		);

	execution
		.command("start <issue>")
		.description(
			"claim an issue and open an execution under the claim (your live one is shown as it is, and the claim renewed)",
		)
		.option(...LEASE_OPTION)
		.option(...ACTOR_OPTION)
		.option(
			"--idempotency-key <key>",
			"start at most once: running it again with the same key returns the same claim and execution",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "execution.start";
			const options = command.optsWithGlobals<ClaimOptions & { idempotencyKey?: string }>();
			const lease = cli.leaseOf(options);
			if (typeof lease === "string") return cli.usage(lease);
			const holder = await cli.holderOf("execution.start", options);
			if (holder === null) return;
			const outcome = await cli.io.api.startExecution({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
				...lease,
				...keyOf(options),
			});
			cli.report("execution.start", outcome, (value, here) => human.executionStart(value, here));
		});

	execution
		.command("list")
		.description("the project's executions, newest first, with their state")
		.option("--issue <ref>", "keep this issue's executions: its readable ID or UID")
		.option("--agent <name>", "keep executions started under this agent profile")
		.option("--live", "keep running and waiting ones")
		.option("--ended", "keep the others: ended or orphaned")
		.option("--limit <n>", `show at most this many (1 to ${EXECUTION_LIST_MAX}); default 20`)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same filters")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "execution.list";
			const { project, issue, agent, live, ended, ...paging } = command.optsWithGlobals<{
				project?: string;
				issue?: string;
				agent?: string;
				live?: true;
				ended?: true;
				limit?: string;
				cursor?: string;
			}>();
			if (live === true && ended === true) return cli.usage("Give --live or --ended, not both.");
			const page = cli.pageOf(paging);
			if (page === null) return;
			const outcome = await cli.io.api.listExecutions({
				scope: scopeOf(cli.io.cwd, project),
				...(issue === undefined ? {} : { issue }),
				...(agent === undefined ? {} : { agent }),
				...(live === true ? { live: true } : ended === true ? { live: false } : {}),
				...page,
			});
			cli.report("execution.list", outcome, (value, here) => human.executionList(value, here));
		});

	execution
		.command("show <ref>")
		.description(
			"one execution by its ID (ATL-44-e1) or UID, or an issue's live one (else its latest): its state, last handoff and entries, newest first",
		)
		.option(
			"--limit <n>",
			`show at most this many entries (1 to ${EXECUTION_ENTRIES_MAX}); default 10`,
		)
		.option("--cursor <c>", "go on from an earlier page of entries: its next cursor")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "execution.show";
			const { project, ...paging } = command.optsWithGlobals<{
				project?: string;
				limit?: string;
				cursor?: string;
			}>();
			const page = cli.pageOf(paging);
			if (page === null) return;
			const outcome = await cli.io.api.showExecution({
				scope: scopeOf(cli.io.cwd, project),
				ref,
				...page,
			});
			cli.report("execution.show", outcome, (value, here) => human.executionShow(value, here));
		});

	execution
		.command("resume <handle>")
		.description(
			"take over a live execution and its claim by its ID (ATL-44-e1) or UID, after a restart: you hold the claim at the next generation",
		)
		.option(...ACTOR_OPTION)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "execution.resume";
			const options = command.optsWithGlobals<ClaimOptions>();
			const holder = await cli.holderOf("execution.resume", options);
			if (holder === null) return;
			const outcome = await cli.io.api.resumeExecution({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
			});
			cli.report("execution.resume", outcome, (value, here) => human.executionResume(value, here));
		});
}
