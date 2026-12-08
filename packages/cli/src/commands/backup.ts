import type { Command } from "commander";
import * as human from "../human.ts";
import { type Runner, scopeOf } from "../runner.ts";

// `backup create` and `backup list` (ADR 0032, SHIP-345.3): a project and its runtime state in one zip. Without
// --output it goes through the service (or this process) into the data folder's backups/; --output is written by this
// process only, as `export archive` is. Neither replaces a file; the review key is shown only by its key ID.
export function registerBackup(cli: Runner, program: Command): void {
	const group = program
		.command("backup")
		.description("back up a project with its runtime state, and list the backups");

	group
		.command("create")
		.description(
			"back up the project's files (as export archive writes them, with a manifest) and its runtime state (claims, the claim epoch, executions, the agent profiles they name) and the review key, to one zip in the data folder's backups/ (mode 0700, the file 0600); writes nothing in the project and never replaces a file",
		)
		.option("--output <file>", "write the backup to this new file instead of backups/")
		.option(
			"--no-review-key",
			"leave out the review key that seals approvals (a restored project's approvals then show as unverified)",
		)
		.option(
			"--dry-run",
			"list what the backup would hold, what it leaves out and every link leaving it; write nothing",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "backup.create";
			const options = command.optsWithGlobals<{
				project?: string;
				output?: string;
				reviewKey?: boolean;
				dryRun?: boolean;
			}>();
			const input = {
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.reviewKey === false ? { review_key: false } : {}),
				...(options.dryRun === true ? { dry_run: true } : {}),
			};
			const outcome =
				options.output === undefined
					? await cli.io.api.createBackup(input)
					: await cli.io.writeBackup({ ...input, output: options.output });
			if (!outcome.ok) return cli.fail("backup.create", outcome.error);
			cli.report("backup.create", outcome, (value, here) => human.backupCreated(value, here));
		});

	group
		.command("list")
		.description(
			"list the backups in the data folder's backups/, newest first, each read from its backup.json; reads only",
		)
		.action(async () => {
			cli.ran = "backup.list";
			const outcome = await cli.io.api.listBackups();
			if (!outcome.ok) return cli.fail("backup.list", outcome.error);
			cli.report("backup.list", outcome, (value, here) => human.backupList(value, here));
		});
}
