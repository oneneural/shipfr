import type { Command } from "commander";
import * as human from "../human.ts";
import { byActor, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

// `epic` (ADR 0031, calls 1 to 3): create, list, show and edit a project's epics, files in .shipfr/epics/. Issues are
// put in one with `issue create --epic` or `issue edit --epic`; a new sub-issue gets its parent's.
export function registerEpic(cli: Runner, program: Command): void {
	const epic = program
		.command("epic")
		.description("group a project's issues into epics and see how far each has come");

	epic
		.command("list")
		.description(
			"the project's epics by ID, each with its status and done out of the issues not canceled",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "epic.list";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.listEpics({ scope: scopeOf(cli.io.cwd, project) });
			cli.report("epic.list", outcome, (value, here) => human.epicList(value, here));
		});

	epic
		.command("show <ref>")
		.description("one epic by ID (epic-1) or UID, with its issues by state")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "epic.show";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showEpic({ scope: scopeOf(cli.io.cwd, project), ref });
			cli.report("epic.show", outcome, (value, here) => human.epicShow(value, here));
		});

	epic
		.command("create")
		.description(
			"create an epic with the next ID: .shipfr/epics/epic-<n>-<slug>.md, open unless given",
		)
		.option("--title <title>", "the title (required)")
		.option("--status <status>", "open (the default), done or canceled")
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option("--body-file <path>", "the body: this file's text, or standard input with -")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "epic.create";
			const options = command.optsWithGlobals<{
				project?: string;
				title?: string;
				status?: string;
				due?: string;
				bodyFile?: string;
				idempotencyKey?: string;
			}>();
			if (options.title === undefined) {
				return cli.usage('epic create needs --title, such as --title "Sign in".');
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, "epic create --title T", options.bodyFile);
				if (!read.ok) return cli.fail("epic.create", read.error);
				body = read.body;
			}
			const outcome = await cli.io.api.createEpic({
				scope: scopeOf(cli.io.cwd, options.project),
				title: options.title,
				...(options.status === undefined ? {} : { status: options.status }),
				...(options.due === undefined ? {} : { due: options.due }),
				...(body === undefined ? {} : { body }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("epic.create", keyedHint(outcome, options), (value, here) =>
				human.epicCreate(value, here),
			);
		});

	epic
		.command("edit <ref>")
		.description(
			"change an epic's title, status, due date or body in one write; done and canceled are your call",
		)
		.option("--title <title>", "the new title")
		.option("--status <status>", "open, done or canceled")
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option("--no-due", "clear the due date")
		.option(
			"--body-file <path>",
			"replace the body with this file's text, or standard input with -; needs --expected-revision",
		)
		.option(
			"--expected-revision <revision>",
			"edit only if the file still has this revision (as epic show prints it); alone, only check it",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "epic.edit";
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
				const read = await readBody(cli.io, `epic edit ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("epic.edit", read.error);
				body = read.body;
			}
			const none =
				options.title === undefined &&
				options.status === undefined &&
				options.due === undefined &&
				body === undefined;
			if (none && options.expectedRevision === undefined) {
				return cli.usage(
					"epic edit needs a change: --title, --status, --due, --no-due or --body-file, such as --status done; or only --expected-revision to check it.",
				);
			}
			const outcome = await cli.io.api.editEpic({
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
			cli.report("epic.edit", keyedHint(outcome, options), (value, here) =>
				human.epicEdit(value, here),
			);
		});
}
