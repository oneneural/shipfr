import type { Command } from "commander";
import { EXIT_SOME_FAILED } from "../exit-codes.ts";
import * as human from "../human.ts";
import { byActor, type Runner, scopeOf } from "../runner.ts";

// `shipfr prune` (ADR 0033): evidence and finished executions removed only when a person runs it. It lists what would
// go, asks at a terminal (--yes without one), then removes each listed file only if it is still the one listed.
export function registerPrune(cli: Runner, program: Command): void {
	program
		.command("prune")
		.description(
			"remove old evidence and finished executions of done or canceled issues: lists them, asks, then removes each only if unchanged since the list",
		)
		.option("--evidence", "evidence files (with --executions left out too: both)")
		.option("--executions", "execution files (with --evidence left out too: both)")
		.option(
			"--older-than <days>",
			"how old a file must be, in days (default: retention.evidence_days and retention.executions_days)",
		)
		.option("--dry-run", "only list what would go; remove nothing")
		.option("--yes", "remove without asking (needed without a terminal)")
		.option(
			"--actor <name>",
			"who prunes, as the activity log names them (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "prune";
			const options = command.optsWithGlobals<{
				project?: string;
				actor?: string;
				evidence?: true;
				executions?: true;
				olderThan?: string;
				dryRun?: true;
				yes?: true;
			}>();
			if (options.dryRun === true && options.yes === true) {
				return cli.usage("--dry-run only lists, so it takes no --yes.");
			}
			let days: number | undefined;
			if (options.olderThan !== undefined) {
				if (!/^\d+$/.test(options.olderThan.trim())) {
					return cli.usage(
						`--older-than takes a whole number of days, not "${options.olderThan}".`,
					);
				}
				days = Number(options.olderThan.trim());
			}
			const scope = scopeOf(cli.io.cwd, options.project);
			const asked = {
				scope,
				...(options.evidence === true ? { evidence: true } : {}),
				...(options.executions === true ? { executions: true } : {}),
				...(days === undefined ? {} : { older_than_days: days }),
			};
			const listed = await cli.io.api.pruneProject({ ...asked, dry_run: true });
			if (!listed.ok || options.dryRun === true || listed.value.files.length === 0) {
				return cli.report("prune", listed, (value, here) => human.prune(value, here));
			}
			const files = listed.value.files;
			if (options.yes !== true) {
				const { io } = cli;
				const terminal =
					!cli.json &&
					io.stdin.isTTY === true &&
					io.stdout.isTTY === true &&
					io.stdin.readLine !== undefined;
				if (!terminal) {
					return cli.usage(
						"prune removes project files, so without a terminal to confirm at it needs --yes (or --dry-run to only list them). Nothing was removed.",
					);
				}
				io.stdout.write(human.prune(human.readable(listed.value), cli.ctx));
				io.stdout.write(
					`Remove ${files.length === 1 ? "this file" : `these ${files.length} files`}? [y/N] `,
				);
				const answer = ((await io.stdin.readLine?.()) ?? "").trim().toLowerCase();
				if (answer !== "y" && answer !== "yes") {
					io.stdout.write("Nothing was removed.\n");
					return;
				}
			}
			const removed = await cli.io.api.pruneProject({
				...asked,
				expected: files.map(({ path, sha256 }) => ({ path, sha256 })),
				...byActor(cli, options),
			});
			cli.report("prune", removed, (value, here) => human.prune(value, here));
			// A file kept (changed since the list, or not named any more) makes the run fail, every result still printed.
			if (removed.ok && removed.value.skipped > 0) cli.exitCode = EXIT_SOME_FAILED;
		});
}
