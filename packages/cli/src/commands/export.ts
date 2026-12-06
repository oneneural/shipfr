import type { BundleExport } from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import { type Runner, scopeOf } from "../runner.ts";

const encoder = new TextEncoder();

/** What `export bundle --output` reports: the export without the bundle's text, and the file it went to. */
type BundleExportWritten = Omit<BundleExport, "bundle"> & { readonly output: string };

// `export bundle` (SHIP-315.1): the project as an import bundle (ADR 0019). The bundle alone goes to standard output,
// so `shipfr export bundle > bundle.jsonl` writes the file, with the summary on standard error; `--output` writes the
// file itself and prints the summary (`--json`: as data). Nothing in the project is written.
export function registerExport(cli: Runner, program: Command): void {
	const group = program
		.command("export")
		.description("write a project's records or files in a form other tools read");

	group
		.command("bundle")
		.description(
			"write the project as an import bundle (JSON Lines) that shipfr import check accepts and another ShipFR imports: workflow states, people, milestones, documents, issues and comments, with what the bundle can't hold listed; writes nothing in the project",
		)
		.option(
			"--output <file>",
			"write the bundle to this file (replacing one there) instead of standard output",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "export.bundle";
			const options = command.optsWithGlobals<{ project?: string; output?: string }>();
			const json = wantsJson(cli.io.argv);
			if (json && options.output === undefined) {
				return cli.usage(
					"--json reports a bundle written with --output; without --output the bundle itself is the output, such as shipfr export bundle > bundle.jsonl.",
				);
			}
			const outcome = await cli.io.api.exportBundle({
				scope: scopeOf(cli.io.cwd, options.project),
			});
			if (!outcome.ok) return cli.fail("export.bundle", outcome.error);
			const { bundle, ...summary } = outcome.value;
			if (options.output === undefined) {
				cli.io.stdout.write(bundle);
				cli.io.stderr.write(human.bundleExport(summary, null, cli.ctx));
				if (outcome.warnings.length > 0)
					cli.io.stderr.write(human.warnings(outcome.warnings, cli.ctx));
				return;
			}
			let output: string;
			try {
				output = await cli.io.writeFile(options.output, encoder.encode(bundle));
			} catch (error) {
				return cli.fail("export.bundle", {
					code: "io.failure",
					message: `${options.output} can't be written: ${error instanceof Error ? error.message : String(error)}.`,
					hint: "Give --output a file in a folder you can write to.",
					details: { path: options.output },
				});
			}
			const written: BundleExportWritten = { ...summary, output };
			cli.report("export.bundle", { ...outcome, value: written }, (value, here) =>
				human.bundleExport(value, value.output, here),
			);
		});

	// `export archive` (SHIP-315.2, ADR 0025): the project's files as they are, in one zip with a manifest. Written by
	// this process, never the service; an existing file is never replaced.
	group
		.command("archive")
		.description(
			"write the project's files as they are on disk (everything under .shipfr/, the mounts' documents and their images) to one zip archive with a manifest, shipfr-export.json; unpack it anywhere and run shipfr project add; writes nothing in the project and never replaces a file",
		)
		.option("--output <file>", "the archive to write (default: <project folder name>.zip here)")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "export.archive";
			const options = command.optsWithGlobals<{ project?: string; output?: string }>();
			const outcome = await cli.io.exportArchive({
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.output === undefined ? {} : { output: options.output }),
			});
			if (!outcome.ok) return cli.fail("export.archive", outcome.error);
			cli.report("export.archive", outcome, (value, here) => human.archiveExport(value, here));
		});
}
