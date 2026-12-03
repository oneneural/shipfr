import type { BacklogImportReport } from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import { type Runner, scopeOf } from "../runner.ts";

// `import backlog`: the Backlog.md import (ADR 0017). Its dry run reads the source and the project and writes nothing.
export function registerImport(cli: Runner, program: Command): void {
	const group = program
		.command("import")
		.description("bring another tracker's records into a project");

	group
		.command("backlog <folder>")
		.description(
			"map a Backlog.md folder (the one holding config.yml) into the project; --dry-run reports every file it would write and what doesn't map, writing nothing",
		)
		.option(
			"--dry-run",
			"report the plan and write nothing (required: the import itself comes later)",
		)
		.action(async (folder: string, _options: unknown, command: Command) => {
			cli.ran = "import.backlog";
			const options = command.optsWithGlobals<{ project?: string; dryRun?: true }>();
			if (options.dryRun !== true) {
				return cli.usage(
					"import backlog runs as a dry run only so far: add --dry-run. The import itself comes in a later version.",
				);
			}
			const outcome = await cli.io.api.importBacklog({
				scope: scopeOf(cli.io.cwd, options.project),
				folder,
				mode: "dry_run",
			});
			// A refused plan still prints the whole report, then the error; --json carries it in details.report.
			if (!outcome.ok && !wantsJson(cli.io.argv)) {
				const report = outcome.error.details?.report as BacklogImportReport | undefined;
				if (report !== undefined) cli.io.stdout.write(human.importReport(report, cli.ctx));
			}
			cli.report("import.backlog", outcome, (value, here) => human.importReport(value, here));
		});
}
