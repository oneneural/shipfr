import { EXECUTION_ENTRIES_MAX, EXECUTION_LIST_MAX } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import {
	ACTOR_OPTION,
	type ClaimOptions,
	collect,
	keyedHint,
	keyOf,
	LEASE_OPTION,
	type Runner,
	scopeOf,
} from "../runner.ts";
import { registerExecutionControls } from "./control.ts";
import { readBody } from "./issue-input.ts";
import {
	type DispatchOptions,
	dispatchOf,
	dispatchOptions,
	type PlaceOptions,
	placeOf,
	placeOptions,
	type RunnerOptions,
	runnerOf,
	runnerOptions,
} from "./place.ts";

/** `--checkout`: record where the work is, read from Git, before the entry (ADR 0030). */
const CHECKOUT_OPTION = [
	"--checkout",
	"also record where the work is now, read from Git: branch, worktree and changed paths",
] as const;

const FOLDER_OPTION = [
	"--folder <path>",
	"record where the work is from the Git of this folder, an absolute path (default: the current folder)",
] as const;

const TOLD_OR_READ =
	"Give --checkout or tell the place (--isolation, --worktree-name, --repository, --path), not both.";

// `execution` (ADR 0014): a record of one claim's work on an issue, a file in .shipfr/executions/. `start` claims
// the issue and opens one; `progress` and `handoff` append to it under the claim; `resume` takes over a live one by
// its handle; `list` and `show` read them and write nothing.
export function registerExecution(cli: Runner, program: Command): void {
	const execution = program
		.command("execution")
		.description(
			"executions: the record of one claim's work on an issue, in .shipfr/executions/ (ADR 0014)",
		);
	registerExecutionControls(cli, execution);

	const start = execution
		.command("start <issue>")
		.description(
			"claim an issue and open an execution under the claim, recording what runs it and where it works (your live one is shown as it is, and the claim renewed)",
		)
		.option(...LEASE_OPTION)
		.option(...ACTOR_OPTION);
	placeOptions(dispatchOptions(runnerOptions(start)), "told")
		.option(
			"--idempotency-key <key>",
			"start at most once: running it again with the same key returns the same claim and execution",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "execution.start";
			const options = command.optsWithGlobals<
				ClaimOptions & RunnerOptions & DispatchOptions & PlaceOptions & { idempotencyKey?: string }
			>();
			const lease = cli.leaseOf(options);
			if (typeof lease === "string") return cli.usage(lease);
			const runner = runnerOf(cli, options);
			if (typeof runner === "string") return cli.usage(runner);
			const place = placeOf(options, "told");
			if (typeof place === "string") return cli.usage(place);
			const holder = await cli.holderOf("execution.start", options);
			if (holder === null) return;
			const outcome = await cli.io.api.startExecution({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
				...lease,
				...runner,
				...place,
				...dispatchOf(options),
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
			cli.report("execution.list", outcome, (value, here) =>
				human.executionList(human.readable(value), here),
			);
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
			cli.report("execution.show", outcome, (value, here) =>
				human.executionShow(human.readable(value), here),
			);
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
			cli.report("execution.resume", outcome, (value, here) =>
				human.executionResume(human.readable(value), here),
			);
		});

	const progress = execution
		.command("progress <ref>")
		.description(
			"post a progress report to your live execution (its ID, or the issue): needs your live claim and renews it; opens an execution if none is live",
		)
		.option("--phase <phase>", "where the work is: plan, build, test, or your own word")
		.option("--summary <text>", "what happened (or give it with --body-file)")
		.option(
			"--body-file <path>",
			"the summary from this file, or standard input with -; it may end with ### Links and ### Blocker",
		)
		.option("--link <link>", "a URL, issue ID or project path; repeat for more", collect, [])
		.option(
			"--blocker <text>",
			"a question you wait on: the execution is waiting until your next entry",
		)
		.option(...ACTOR_OPTION)
		.option(...CHECKOUT_OPTION);
	placeOptions(progress, "told")
		.option(
			"--idempotency-key <key>",
			"post at most once: running it again with the same key prints the first result",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "execution.progress";
			const options = command.optsWithGlobals<
				ClaimOptions & {
					phase?: string;
					summary?: string;
					bodyFile?: string;
					link: string[];
					blocker?: string;
					checkout?: true;
					idempotencyKey?: string;
				} & PlaceOptions
			>();
			if (options.summary !== undefined && options.bodyFile !== undefined) {
				return cli.usage("Give --summary or --body-file, not both.");
			}
			const place = placeOf(options, "told");
			if (typeof place === "string") return cli.usage(place);
			if (options.checkout === true && place.workspace !== undefined) {
				return cli.usage(TOLD_OR_READ);
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `execution progress ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("execution.progress", read.error);
				body = read.body;
			}
			const holder = await cli.holderOf("execution.progress", options);
			if (holder === null) return;
			const outcome = await cli.io.api.postProgress({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
				...(options.phase === undefined ? {} : { phase: options.phase }),
				...(options.summary === undefined ? {} : { summary: options.summary }),
				...(body === undefined ? {} : { body }),
				...(options.link.length === 0 ? {} : { links: options.link }),
				...(options.blocker === undefined ? {} : { blocker: options.blocker }),
				...(options.checkout === true ? { checkout: true } : {}),
				...place,
				...keyOf(options),
			});
			cli.report("execution.progress", keyedHint(outcome, options), (value, here) =>
				human.executionPost(value, here),
			);
		});

	const handoff = execution
		.command("handoff <ref>")
		.description(
			"hand off your live execution for the next session (its ID, or the issue): the summary and sections from --body-file; needs your live claim and renews it",
		)
		.option(
			"--body-file <path>",
			"the handoff from this file, or standard input with -: text, then ### Done, ### Remaining, ### Next step (required) and ### Files, ### Decisions, ### Checks run, ### Problems, ### Open input",
		)
		.option("--branch <name>", "the branch the work is on")
		.option("--revision <rev>", "the source revision it reached, such as a commit")
		.option(...ACTOR_OPTION)
		.option(...CHECKOUT_OPTION);
	placeOptions(handoff, "own")
		.option(
			"--idempotency-key <key>",
			"hand off at most once: running it again with the same key prints the first result",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "execution.handoff";
			const options = command.optsWithGlobals<
				ClaimOptions & {
					bodyFile?: string;
					branch?: string;
					revision?: string;
					checkout?: true;
					idempotencyKey?: string;
				} & PlaceOptions
			>();
			const place = placeOf(options, "own");
			if (typeof place === "string") return cli.usage(place);
			if (options.checkout === true && place.workspace !== undefined) {
				return cli.usage(TOLD_OR_READ);
			}
			if (options.bodyFile === undefined) {
				return cli.usage(
					`execution handoff needs --body-file: a file, or - for standard input, such as shipfr execution handoff ${ref} --body-file - < handoff.md`,
				);
			}
			const read = await readBody(cli.io, `execution handoff ${ref}`, options.bodyFile);
			if (!read.ok) return cli.fail("execution.handoff", read.error);
			const holder = await cli.holderOf("execution.handoff", options);
			if (holder === null) return;
			const outcome = await cli.io.api.postHandoff({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
				body: read.body,
				...(options.branch === undefined ? {} : { branch: options.branch }),
				...(options.revision === undefined ? {} : { revision: options.revision }),
				...(options.checkout === true ? { checkout: true } : {}),
				...place,
				...keyOf(options),
			});
			cli.report("execution.handoff", keyedHint(outcome, options), (value, here) =>
				human.executionPost(value, here),
			);
		});
}

/**
 * `issue submit` (ADR 0014, SHIP-93): the agent's last step, under its live claim. It moves the issue to review by the
 * workflow's rule, records the summary and source revision on the execution, ends it and releases the claim.
 */
export function registerSubmit(cli: Runner, issue: Command): void {
	issue
		.command("submit <ref>")
		.description(
			"submit an issue for review under your live claim: move it to review, record the summary and source revision on its execution, end the execution and release the claim; a refusal lists every reason and writes nothing",
		)
		.option("--summary <text>", "what was done, for the reviewer (or give it with --body-file)")
		.option("--body-file <path>", "the summary from this file, or standard input with -")
		.option("--revision <rev>", "the changed source revision, such as the commit")
		.option("--branch <name>", "the branch the change is on")
		.option(
			"--to <state>",
			"the review state to submit to, by slug or label (default: the first one the issue may move to)",
		)
		.option("--keep-claim", "keep your claim for review fixes; later work opens a new execution")
		.option("--check", "only check the submit and write nothing: the same reasons, or that it can")
		.option(
			"--expected-revision <revision>",
			"submit only if the issue's file still has this revision (as issue show prints it)",
		)
		.option(...FOLDER_OPTION)
		.option(...ACTOR_OPTION)
		.option(
			"--idempotency-key <key>",
			"submit at most once: running it again with the same key prints the first result",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.submit";
			const options = command.optsWithGlobals<
				ClaimOptions & {
					summary?: string;
					bodyFile?: string;
					revision?: string;
					branch?: string;
					to?: string;
					keepClaim?: true;
					check?: true;
					expectedRevision?: string;
					folder?: string;
					idempotencyKey?: string;
				}
			>();
			if (options.summary !== undefined && options.bodyFile !== undefined) {
				return cli.usage("Give --summary or --body-file, not both.");
			}
			if (options.summary === undefined && options.bodyFile === undefined) {
				return cli.usage(
					`issue submit needs a summary: --summary, or --body-file with a file or - for standard input, such as shipfr issue submit ${ref} --summary "Shared trips open by link" --revision 4f2a9c1`,
				);
			}
			if (options.check === true && options.idempotencyKey !== undefined) {
				return cli.usage("A check writes nothing, so it takes no --idempotency-key.");
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `issue submit ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("issue.submit", read.error);
				body = read.body;
			}
			const holder = await cli.holderOf("issue.submit", options);
			if (holder === null) return;
			const outcome = await cli.io.api.submitIssue({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
				...(options.summary === undefined ? {} : { summary: options.summary }),
				...(body === undefined ? {} : { body }),
				...(options.revision === undefined ? {} : { revision: options.revision }),
				...(options.branch === undefined ? {} : { branch: options.branch }),
				...(options.to === undefined ? {} : { to: options.to }),
				...(options.keepClaim === true ? { keep_claim: true } : {}),
				...(options.check === true ? { check: true } : {}),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...(options.folder === undefined ? {} : { folder: options.folder }),
				...keyOf(options),
			});
			cli.report("issue.submit", keyedHint(outcome, options), (value, here) =>
				human.issueSubmit(value, here),
			);
		});
}
