import type { CommandName, PlanDecision } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";

interface ReviewOptions {
	readonly project?: string;
	readonly reason?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface PlanOptions {
	readonly project?: string;
	readonly diff?: boolean;
}

/** What `issue approve --help` and `issue request-changes --help` say a review can and can't promise (ADR 0026). */
const PERSON_ONLY = `
Only a person reviews a plan: this command works only with a terminal on standard input and output, and without
--json, after you have seen the plan and its revision and typed yes. MCP has no such tool, and a coding agent's call
is refused (review.person_required). The review is a new file in .shipfr/reviews/, sealed with a key in ShipFR's data
folder, so a review written or edited by hand shows as unverified and never counts.

What this can't promise: anything that runs as you on this machine can fake a terminal or read the key. The seal tells
ShipFR's own reviews from files written by hand; it doesn't stop a process that sets out to act as you.`;

// `issue approve`, `issue request-changes`, `issue plan` and `issue reviews` (ADR 0026): a person's review of the
// exact plan revision shown, written as its own sealed file; the issue file never changes.
export function registerReview(cli: Runner, issue: Command): void {
	issue
		.command("approve <ref>")
		.description(
			"approve an issue's plan as it stands: shows the plan and its revision, then asks you to confirm",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who approves (default: SHIPFR_ACTOR, else your user name)")
		.addHelpText("after", PERSON_ONLY)
		.action(async (ref: string, _options: unknown, command: Command) => {
			await review(cli, "issue.approve", ref, "approved", command.optsWithGlobals<ReviewOptions>());
		});

	issue
		.command("request-changes <ref>")
		.description(
			"ask for changes to an issue's plan as it stands, saying what to change: shows the plan, then asks you to confirm",
		)
		.requiredOption("--reason <text>", "what to change, on one line")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who asks (default: SHIPFR_ACTOR, else your user name)")
		.addHelpText("after", PERSON_ONLY)
		.action(async (ref: string, _options: unknown, command: Command) => {
			await review(
				cli,
				"issue.request-changes",
				ref,
				"changes_requested",
				command.optsWithGlobals<ReviewOptions>(),
			);
		});

	issue
		.command("plan <ref>")
		.description("show an issue's plan, its revision and its review state")
		.option("--diff", "show what changed since the last approved revision instead of the text")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.plan";
			const options = command.optsWithGlobals<PlanOptions>();
			const outcome = await cli.io.api.listReviews({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
			});
			cli.report("issue.plan", outcome, (value, here) =>
				human.planShow(value, options.diff === true, here),
			);
		});

	issue
		.command("reviews <ref>")
		.description(
			"list an issue's plan reviews, oldest first, each verified, unverified (with why) or stale",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.reviews";
			const options = command.optsWithGlobals<{ readonly project?: string }>();
			const outcome = await cli.io.api.listReviews({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
			});
			cli.report("issue.reviews", outcome, (value, here) => human.reviewList(value, here));
		});
}

/**
 * A person's review from a terminal (ADR 0026): refused at once without a terminal on standard input and output, or
 * with `--json`; otherwise the plan and its revision are shown, the person types yes, and the review names exactly
 * that revision, which the service checks again under the lock.
 */
async function review(
	cli: Runner,
	command: CommandName,
	ref: string,
	decision: PlanDecision,
	options: ReviewOptions,
): Promise<void> {
	cli.ran = command;
	const { io } = cli;
	const terminal =
		io.stdin.isTTY === true && io.stdout.isTTY === true && io.stdin.readLine !== undefined;
	if (cli.json || !terminal) {
		return cli.fail(command, {
			code: "review.person_required",
			message: cli.json
				? "Only a person reviews a plan, in a terminal: --json is for programs, so it is refused. Nothing was written."
				: "Only a person reviews a plan: this needs a terminal on standard input and output, and there is none. Nothing was written.",
			hint: "Run it yourself in a terminal without --json, or use the issue page in the web app (`shipfr open`).",
			details: { reason: cli.json ? "json" : "no_terminal" },
		});
	}
	if (decision === "changes_requested" && (options.reason ?? "").trim() === "") {
		return cli.usage("Say what to change with --reason <text>.");
	}
	const actor = cli.actorOf(options);
	if (actor === null) {
		return cli.usage(
			"No actor for the review: give --actor <name> or set SHIPFR_ACTOR, such as --actor dana.",
		);
	}
	const scope = scopeOf(io.cwd, options.project);
	const read = await io.api.listReviews({ scope, ref });
	if (!read.ok) return cli.fail(command, read.error);
	const list = read.value;
	const shown = human.readable(list);
	const name = shown.issue.id ?? shown.issue.uid ?? human.plain(ref);
	if (list.plan === null) {
		return cli.fail(command, {
			code: "invalid_input",
			message: `${name} has no plan to review. Nothing was written.`,
			hint: `Write one with \`shipfr issue note ${name} --section plan --body-file -\`.`,
			details: { field: "plan" },
		});
	}
	io.stdout.write(human.planShow(shown, false, cli.ctx));
	if (shown.diff?.lines.some((line) => line.op !== " ")) {
		io.stdout.write(`\n${human.planDiffText(shown.diff, cli.ctx)}`);
	}
	const missing = human.missingText(shown);
	if (missing !== "") io.stdout.write(`\n${missing}`);
	const verb = decision === "approved" ? "Approve" : "Request changes to";
	io.stdout.write(
		`\n${verb} ${name}'s plan, revision ${list.plan.revision}, as shown above? Type yes to confirm: `,
	);
	const answer = (await io.stdin.readLine?.()) ?? null;
	if (answer === null || !/^\s*y(es)?\s*$/i.test(answer)) {
		return cli.fail(command, {
			code: "invalid_input",
			message: "Not confirmed, so nothing was written.",
			hint: "Run it again and type yes to confirm.",
			details: { field: "confirmation" },
		});
	}
	const outcome = await io.api.reviewPlan({
		scope,
		ref,
		decision,
		plan_revision: list.plan.revision,
		...(decision === "changes_requested" ? { reason: (options.reason ?? "").trim() } : {}),
		author: { actor, via: "terminal" },
		...keyOf(options),
	});
	cli.report(command, keyedHint(outcome, options), (value, here) => human.reviewAdd(value, here));
}
