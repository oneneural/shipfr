import type { ClaimHolder, CommandName } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import {
	ACTOR_OPTION,
	type ClaimOptions,
	keyOf,
	LEASE_OPTION,
	NO_ACTOR,
	type Runner,
	scopeOf,
} from "../runner.ts";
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

/** `--start`: also open an execution under the claim (ADR 0014), as `execution start` does. */
const START_OPTION = [
	"--start",
	"also open an execution under the claim, as `execution start` does (with next: needs --claim)",
] as const;

// Claims: `issue claim`, `renew`, `release`, `revoke`, and `issue next` (also `shipfr next`).
export function registerClaims(cli: Runner, issue: Command): void {
	for (const asked of ["claim", "renew"] as const) {
		const command = issue
			.command(`${asked} <ref>`)
			.description(
				asked === "claim"
					? "claim an issue: a lease that tells others you are working on it (a claim you hold is renewed)"
					: "renew your claim on an issue before its lease ends",
			)
			.option(...LEASE_OPTION)
			.option(...ACTOR_OPTION);
		if (asked === "claim") {
			placeOptions(dispatchOptions(runnerOptions(command.option(...START_OPTION))), "told");
		}
		command.action(async (ref: string, _options: unknown, command: Command) => {
			const name: CommandName = asked === "claim" ? "issue.claim" : "issue.renew";
			cli.ran = name;
			const options = command.optsWithGlobals<
				ClaimOptions & RunnerOptions & DispatchOptions & PlaceOptions & { start?: true }
			>();
			const lease = cli.leaseOf(options);
			if (typeof lease === "string") return cli.usage(lease);
			const opening = openingOf(cli, options);
			if (typeof opening === "string") return cli.usage(opening);
			const holder = await cli.holderOf(name, options);
			if (holder === null) return;
			const input = {
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
				...lease,
				...(options.start === true ? { start: true } : {}),
				...opening,
			};
			const outcome =
				asked === "claim" ? await cli.io.api.claimIssue(input) : await cli.io.api.renewClaim(input);
			cli.report(name, outcome, (value, here) => human.issueClaim(value, asked, here));
		});
	}

	issue
		.command("release <ref>")
		.description("end your claim on an issue, so others can take it")
		.option(
			"--control <id>",
			"the cancel or retry this release answers (ATL-44-e1-c1): its ID goes in the attempt's Ended entry",
		)
		.option(...ACTOR_OPTION)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.release";
			const options = command.optsWithGlobals<ClaimOptions>();
			const holder = await cli.holderOf("issue.release", options);
			if (holder === null) return;
			const { control } = command.optsWithGlobals<{ control?: string }>();
			const outcome = await cli.io.api.releaseClaim({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				holder,
				...(control === undefined ? {} : { control }),
			});
			cli.report("issue.release", outcome, (value, here) =>
				human.issueClaim(value, "release", here),
			);
		});

	issue
		.command("revoke <ref>")
		.description(
			"end anyone's claim on an issue: take it back from an agent that stopped or is stuck",
		)
		.option(
			"--actor <name>",
			"who revokes it, as recorded (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "issue.revoke";
			const options = command.optsWithGlobals<ClaimOptions>();
			const actor = cli.actorOf(options);
			if (actor === null) return cli.usage(NO_ACTOR);
			const outcome = await cli.io.api.revokeClaim({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				actor,
			});
			cli.report("issue.revoke", outcome, (value, here) => human.issueClaim(value, "revoke", here));
		});
}

// Next (ADR 0013): the first ready issue; with --claim, picked and claimed in one step, so two agents never get
// the same one. `shipfr next` is the same command.
export function registerNext(cli: Runner, parent: Command, name: string): void {
	const next = parent
		.command(name)
		.description(
			"the next issue to start: the first of issue ready; with --claim, claim it in the same step so no one else gets it",
		)
		.option("--claim", "claim it for you in the same step (the status is unchanged)")
		.option(...START_OPTION);
	placeOptions(dispatchOptions(runnerOptions(next)), "told")
		.option(...LEASE_OPTION)
		.option(...ACTOR_OPTION)
		.option(
			"--idempotency-key <key>",
			"with --claim, claim at most once: running it again with the same key returns the same issue",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "issue.next";
			const options = command.optsWithGlobals<
				ClaimOptions &
					RunnerOptions &
					DispatchOptions &
					PlaceOptions & { claim?: boolean; start?: true; idempotencyKey?: string }
			>();
			const lease = cli.leaseOf(options);
			if (typeof lease === "string") return cli.usage(lease);
			const opening = openingOf(cli, options);
			if (typeof opening === "string") return cli.usage(opening);
			let holder: ClaimHolder | undefined;
			if (options.claim === true) {
				const made = await cli.holderOf("issue.next", options);
				if (made === null) return;
				holder = made;
			}
			const outcome = await cli.io.api.nextIssue({
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.claim === true ? { claim: true } : {}),
				...(options.start === true ? { start: true } : {}),
				...(holder === undefined ? {} : { holder }),
				...lease,
				...opening,
				...keyOf(options),
			});
			cli.report("issue.next", outcome, (value, here) => human.nextIssue(value, here));
		});
}

/**
 * The runner, place and dispatch of the attempt `--start` opens (ADR 0030). The flags without `--start` go to core,
 * which refuses them; the environment's runner is sent only with `--start`. A string is a usage error.
 */
function openingOf(
	cli: Runner,
	options: RunnerOptions & DispatchOptions & PlaceOptions & { start?: true },
): Record<string, unknown> | string {
	const place = placeOf(options, "told");
	if (typeof place === "string") return place;
	if (options.start !== true) {
		const given =
			options.runner !== undefined ||
			options.runnerInstance !== undefined ||
			options.controls !== undefined ||
			options.dispatchKey !== undefined ||
			options.retryOf !== undefined;
		if (given || place.workspace !== undefined || place.folder !== undefined) {
			return "--runner, --runner-instance, --controls, --dispatch-key, --retry-of and the place flags go with --start.";
		}
		return {};
	}
	const runner = runnerOf(cli, options);
	if (typeof runner === "string") return runner;
	return { ...runner, ...place, ...dispatchOf(options) };
}

/**
 * `claim list` (ADR 0031): the live claims of the project, or with `--all` of every registered project, from one read
 * of the runtime store and no issue file: who holds what, and how many agents are active.
 */
export function registerClaimList(cli: Runner, program: Command): void {
	const claim = program.command("claim").description("who holds which issues, across projects");
	claim
		.command("list")
		.description(
			"the project's live claims (--all: every registered project's), with holder, agent and lease end; reads no issue file",
		)
		.option("--all", "every registered project")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "claim.list";
			const { project, all } = command.optsWithGlobals<{ project?: string; all?: boolean }>();
			if (all === true && project !== undefined) {
				return cli.usage("Give either --all or --project, not both.");
			}
			const outcome = await cli.io.api.listLiveClaims(
				all === true ? {} : { scope: scopeOf(cli.io.cwd, project) },
			);
			cli.report("claim.list", outcome, (value, here) =>
				human.liveClaimList(value, all === true, here),
			);
		});
}
