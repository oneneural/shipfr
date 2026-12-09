import type { Command } from "commander";
import { EXIT_SOME_FAILED } from "../exit-codes.ts";
import * as human from "../human.ts";
import { byActor, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

// `cycle` (ADR 0031, "Cycles"): create, list, show and edit a project's optional cycles, files in .shipfr/cycles/,
// and move a cycle's unfinished issues on. Issues are put in one with `issue create --cycle` or `issue edit --cycle`.
export function registerCycle(cli: Runner, program: Command): void {
	const cycle = program
		.command("cycle")
		.description("plan a project's issues in time-boxed cycles, if you use them");

	cycle
		.command("list")
		.description("the project's cycles by start date: upcoming, current or past, with progress")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "cycle.list";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.listCycles({ scope: scopeOf(cli.io.cwd, project) });
			cli.report("cycle.list", outcome, (value, here) => human.cycleList(value, here));
		});

	cycle
		.command("show <ref>")
		.description("one cycle by ID (cycle-1), UID, current or next, with its issues by state")
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "cycle.show";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showCycle({ scope: scopeOf(cli.io.cwd, project), ref });
			cli.report("cycle.show", outcome, (value, here) => human.cycleShow(value, here));
		});

	cycle
		.command("create")
		.description(
			"create a cycle with the next ID; dates left out follow the latest cycle (the first needs both)",
		)
		.option("--starts <date>", "its first day, YYYY-MM-DD")
		.option("--ends <date>", "its last day, YYYY-MM-DD")
		.option("--title <title>", 'a name; without one it shows as "Cycle <n>"')
		.option("--body-file <path>", "the body: this file's text, or standard input with -")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "cycle.create";
			const options = command.optsWithGlobals<{
				project?: string;
				starts?: string;
				ends?: string;
				title?: string;
				bodyFile?: string;
				idempotencyKey?: string;
			}>();
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, "cycle create", options.bodyFile);
				if (!read.ok) return cli.fail("cycle.create", read.error);
				body = read.body;
			}
			const outcome = await cli.io.api.createCycle({
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.starts === undefined ? {} : { starts: options.starts }),
				...(options.ends === undefined ? {} : { ends: options.ends }),
				...(options.title === undefined ? {} : { title: options.title }),
				...(body === undefined ? {} : { body }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("cycle.create", keyedHint(outcome, options), (value, here) =>
				human.cycleCreate(value, here),
			);
		});

	cycle
		.command("edit <ref>")
		.description("change a cycle's title, dates or body in one write")
		.option("--title <title>", "the new title")
		.option("--no-title", "remove the title, so it shows as Cycle <n>")
		.option("--starts <date>", "its first day, YYYY-MM-DD")
		.option("--ends <date>", "its last day, YYYY-MM-DD")
		.option(
			"--body-file <path>",
			"replace the body with this file's text, or standard input with -; needs --expected-revision",
		)
		.option(
			"--expected-revision <revision>",
			"edit only if the file still has this revision (as cycle show prints it); alone, only check it",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "cycle.edit";
			const options = command.optsWithGlobals<{
				project?: string;
				title?: string | false;
				starts?: string;
				ends?: string;
				bodyFile?: string;
				expectedRevision?: string;
				idempotencyKey?: string;
			}>();
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `cycle edit ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("cycle.edit", read.error);
				body = read.body;
			}
			const none =
				options.title === undefined &&
				options.starts === undefined &&
				options.ends === undefined &&
				body === undefined;
			if (none && options.expectedRevision === undefined) {
				return cli.usage(
					"cycle edit needs a change: --title, --no-title, --starts, --ends or --body-file, such as --ends 2026-12-20; or only --expected-revision to check it.",
				);
			}
			const outcome = await cli.io.api.editCycle({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(options.title === undefined
					? {}
					: { title: options.title === false ? null : options.title }),
				...(options.starts === undefined ? {} : { starts: options.starts }),
				...(options.ends === undefined ? {} : { ends: options.ends }),
				...(body === undefined ? {} : { body }),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("cycle.edit", keyedHint(outcome, options), (value, here) =>
				human.cycleEdit(value, here),
			);
		});

	cycle
		.command("move-unfinished <ref>")
		.description(
			"move a cycle's issues not done or canceled to the next cycle, each its own issue edit, reported one by one",
		)
		.option(
			"--to <ref>",
			"the cycle to move them to: an ID, UID or current (default: the next one)",
		)
		.option("--dry-run", "say what would move, and write nothing")
		.option(
			"--idempotency-key <key>",
			"apply each issue's move at most once: running it again with the same key moves none twice",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			cli.ran = "cycle.move-unfinished";
			const options = command.optsWithGlobals<{
				project?: string;
				to?: string;
				dryRun?: boolean;
				idempotencyKey?: string;
			}>();
			const outcome = await cli.io.api.moveUnfinished({
				scope: scopeOf(cli.io.cwd, options.project),
				ref,
				...(options.to === undefined ? {} : { to: options.to }),
				...(options.dryRun === true ? { dry_run: true } : {}),
				...keyOf(options),
				...byActor(cli),
			});
			cli.report("cycle.move-unfinished", keyedHint(outcome, options), (value, here) =>
				human.cycleMoveUnfinished(value, here),
			);
			// ADR 0031's bulk rule: any issue that failed makes the run fail, with every result still printed.
			if (outcome.ok && outcome.value.counts.failed > 0) cli.exitCode = EXIT_SOME_FAILED;
		});
}
