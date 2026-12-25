import type { Command } from "commander";
import * as human from "../human.ts";
import { byActor, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";
import { type PlaceOptions, placeOf, placeOptions, placeUsage } from "./rank.ts";

// `milestone` (ADR 0017, SHIP-282.6): create, list, show, edit and rank a project's milestones, files in
// .shipfr/milestones/. Issues are filed under one with `issue edit --milestone`.
export function registerMilestone(cli: Runner, program: Command): void {
	const milestone = program
		.command("milestone")
		.description("group a project's issues into milestones and see how far each has come");

	milestone
		.command("list")
		.description(
			"the project's milestones in its order (milestone rank; one never ranked sorts at the number in its ID), each with its status and done out of total",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "milestone.list";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.listMilestones({ scope: scopeOf(cli.io.cwd, project) });
			cli.report("milestone.list", outcome, (value, here) => human.milestoneList(value, here));
		});

	milestone
		.command("show <ref>")
		.description("one milestone by ID (m-1) or UID, with its issues by state")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "milestone.show";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showMilestone({ scope: scopeOf(cli.io.cwd, project), ref });
			cli.report("milestone.show", outcome, (value, here) => human.milestoneShow(value, here));
		});

	milestone
		.command("create")
		.description(
			"create a milestone with the next ID: .shipfr/milestones/m-<n>-<slug>.md, open unless given",
		)
		.option("--title <title>", "the title (required)")
		.option("--status <status>", "open (the default) or done")
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option("--body-file <path>", "the body: this file's text, or standard input with -")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "milestone.create";
			const options = command.optsWithGlobals<{
				project?: string;
				title?: string;
				status?: string;
				due?: string;
				bodyFile?: string;
				idempotencyKey?: string;
			}>();
			if (options.title === undefined) {
				return cli.usage('milestone create needs --title, such as --title "Email sign-in".');
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, "milestone create --title T", options.bodyFile);
				if (!read.ok) return cli.fail("milestone.create", read.error);
				body = read.body;
			}
			const outcome = await cli.io.api.createMilestone({
				scope: scopeOf(cli.io.cwd, options.project),
				title: options.title,
				...(options.status === undefined ? {} : { status: options.status }),
				...(options.due === undefined ? {} : { due: options.due }),
				...(body === undefined ? {} : { body }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("milestone.create", keyedHint(outcome, options), (value, here) =>
				human.milestoneCreate(value, here),
			);
		});

	milestone
		.command("edit <ref>")
		.description(
			"change a milestone's title, status, due date or body in one write; done is your call, even with open issues",
		)
		.option("--title <title>", "the new title")
		.option("--status <status>", "open or done")
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option("--no-due", "clear the due date")
		.option(
			"--body-file <path>",
			"replace the body with this file's text, or standard input with -; needs --expected-revision",
		)
		.option(
			"--expected-revision <revision>",
			"edit only if the file still has this revision (as milestone show prints it); alone, only check it",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "milestone.edit";
			const options = command.optsWithGlobals<{
				project?: string;
				title?: string;
				status?: string;
				due?: string | false;
				bodyFile?: string;
				expectedRevision?: string;
				idempotencyKey?: string;
			}>();
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `milestone edit ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("milestone.edit", read.error);
				body = read.body;
			}
			const none =
				options.title === undefined &&
				options.status === undefined &&
				options.due === undefined &&
				body === undefined;
			if (none && options.expectedRevision === undefined) {
				return cli.usage(
					"milestone edit needs a change: --title, --status, --due, --no-due or --body-file, such as --status done; or only --expected-revision to check it.",
				);
			}
			const outcome = await cli.io.api.editMilestone({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(options.title === undefined ? {} : { title: options.title }),
				...(options.status === undefined ? {} : { status: options.status }),
				...(options.due === undefined ? {} : { due: options.due === false ? null : options.due }),
				...(body === undefined ? {} : { body }),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("milestone.edit", keyedHint(outcome, options), (value, here) =>
				human.milestoneEdit(value, here),
			);
		});

	// The order of milestones (ADR 0018): one rank per milestone, written only by this command.
	placeOptions(
		milestone
			.command("rank <ref>")
			.description(
				"put a milestone in the project's order: at the top or bottom, or before or after another milestone; writes only its rank",
			),
		"milestone",
		"the number in its ID",
	).action(async (ref: string, _options: unknown, command: Command) => {
		cli.ran = "milestone.rank";
		const options = command.optsWithGlobals<PlaceOptions & { readonly project?: string }>();
		const place = placeOf(options);
		if (place === null) return cli.usage(placeUsage("milestone rank", "m-2"));
		const actor = cli.actorOf(options);
		const outcome = await cli.io.api.rankMilestone({
			scope: scopeOf(cli.io.cwd, options.project),
			ref,
			...place,
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
			...(actor === null ? {} : { actor }),
		});
		cli.report("milestone.rank", keyedHint(outcome, options), (value, here) =>
			human.milestoneRank(value, here),
		);
	});
}
