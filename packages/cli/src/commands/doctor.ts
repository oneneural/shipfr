import type { Command } from "commander";
import * as human from "../human.ts";
import type { Runner } from "../runner.ts";

// `shipfr doctor` (ADR 0034, SHIP-357.5): every check, with what is wrong and how to fix it. It runs in this process,
// never through the service, and changes nothing. A failed check is `doctor.problems_found`, exit 5, with the whole
// report in `details.report`; the CLI alone turns a report into that error.
export function registerDoctor(cli: Runner, program: Command): void {
	program
		.command("doctor")
		.description(
			"check the install, the data folder, the service, each project, its links and the index, and say how to fix each problem; changes nothing and starts nothing",
		)
		.option("--all", "check every registered project, wherever you run it")
		.option("--links", "also audit every record link, which reads every file of each project")
		.addHelpText(
			"after",
			"\nIn a project's folder, or with --project, it checks that project; elsewhere it checks every registered one.\n`shipfr mcp doctor` tests a live MCP connection, which this never starts.\n",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "doctor";
			if (command.args.length > 0) {
				return cli.usage(`doctor takes no argument: ${command.args[0]}.`);
			}
			const options = command.optsWithGlobals<{
				all?: boolean;
				links?: boolean;
				project?: string;
			}>();
			if (options.all === true && options.project !== undefined) {
				return cli.usage("Check one project or all of them: --all takes no --project.");
			}
			const outcome = await cli.io.api.checkHealth({
				scope: {
					cwd: cli.io.cwd,
					...(options.project === undefined ? {} : { project: options.project }),
				},
				...(options.all === true ? { all: true } : {}),
				...(options.links === true ? { links: true } : {}),
			});
			if (!outcome.ok) return cli.fail("doctor", outcome.error);
			const report = outcome.value;
			if (report.summary.fail === 0) {
				return cli.report("doctor", outcome, (value, here) => human.healthReport(value, here));
			}
			if (!cli.json) cli.io.stdout.write(human.healthReport(report, cli.ctx));
			const n = report.summary.fail;
			cli.fail("doctor", {
				code: "doctor.problems_found",
				message: `${n} ${n === 1 ? "problem" : "problems"} found; nothing was changed.`,
				hint: "Run each fix above, then `shipfr doctor` again.",
				details: { report },
			});
		});
}
