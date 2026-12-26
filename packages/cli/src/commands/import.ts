import {
	type BacklogImportResult,
	type BundleCheck,
	type BundleImportMode,
	type BundleImportResult,
	IMPORT_BUNDLE_SCHEMA,
	type ImportMode,
} from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import { byActor, type Runner, scopeOf } from "../runner.ts";

// `import backlog-md` (alias `backlog`): the Backlog.md import (ADR 0017), on ADR 0019's pipeline. The dry run and the
// check read the source and the project and write nothing; the import writes the dry run's plan into an empty project,
// once. `import schema` prints the import bundle's JSON Schema, and `import check` checks a bundle against it (ADR
// 0019), writing nothing. `import bundle` imports a checked bundle through the config file `.shipfr/imports/<name>.md`
// that `--init` writes pre-filled.
export function registerImport(cli: Runner, program: Command): void {
	const group = program
		.command("import")
		.description("bring another tracker's records into a project");

	group
		.command("backlog-md <folder>")
		.alias("backlog")
		.description(
			"map a Backlog.md folder (the one holding tasks/, with config.yml inside or backlog.config.yml beside it), or the project holding backlog.config.yml, into a project, adding records only: --dry-run reports every file it would write, --apply writes them, --verify proves nothing was lost (`backlog` is the same command, its name in v0.10)",
		)
		.option("--dry-run", "report the plan and write nothing")
		.option(
			"--apply",
			"import, once, all or nothing, adding records only (needs --source-revision from the dry run, and --plan-revision in a project in use)",
		)
		.option("--verify", "compare every imported record with the source and list each difference")
		.option(
			"--completed",
			"with --dry-run or --apply: add only the tasks of completed/ that an import by ShipFR 0.13.0-beta.6 or earlier left out; no file that is there is written",
		)
		.option(
			"--source-revision <revision>",
			"with --apply: the source revision the dry run printed; a source changed since is refused",
		)
		.option(
			"--plan-revision <revision>",
			"with --apply into a project in use: the plan revision the dry run printed; a project changed since is refused",
		)
		.action(async (folder: string, _options: unknown, command: Command) => {
			cli.ran = "import.backlog-md";
			const options = command.optsWithGlobals<{
				project?: string;
				dryRun?: true;
				apply?: true;
				verify?: true;
				completed?: true;
				sourceRevision?: string;
				planRevision?: string;
			}>();
			const modes: ImportMode[] = [
				...(options.dryRun === true ? (["dry_run"] as const) : []),
				...(options.apply === true ? (["apply"] as const) : []),
				...(options.verify === true ? (["verify"] as const) : []),
			];
			const mode = modes[0];
			if (modes.length !== 1 || mode === undefined) {
				return cli.usage(
					"import backlog-md needs one of --dry-run (report the plan), --apply (import) or --verify (check the import).",
				);
			}
			if (
				(options.sourceRevision !== undefined || options.planRevision !== undefined) &&
				mode !== "apply"
			) {
				return cli.usage("--source-revision and --plan-revision go with --apply only.");
			}
			if (mode === "apply" && options.sourceRevision === undefined) {
				return cli.usage(
					"--apply needs --source-revision: run import backlog-md --dry-run first and give the revision it prints.",
				);
			}
			if (options.completed === true && mode === "verify") {
				return cli.usage(
					"--completed goes with --dry-run or --apply; --verify always checks the whole import.",
				);
			}
			if (options.completed === true && mode === "apply" && options.planRevision === undefined) {
				return cli.usage(
					"--completed --apply needs --plan-revision too: run --completed --dry-run first and run the command it prints.",
				);
			}
			const outcome = await cli.io.api.importBacklog({
				scope: scopeOf(cli.io.cwd, options.project),
				folder,
				mode,
				...(options.sourceRevision === undefined
					? {}
					: { source_revision: options.sourceRevision }),
				...(options.planRevision === undefined ? {} : { plan_revision: options.planRevision }),
				...(options.completed === true ? { completed: true } : {}),
				...(mode === "apply" ? byActor(cli) : {}),
			});
			// A refused plan or a failed check still prints the whole report, then the error; --json carries it in
			// details.report.
			if (!outcome.ok && !wantsJson(cli.io.argv)) {
				const report = outcome.error.details?.report as BacklogImportResult | undefined;
				if (report !== undefined) cli.io.stdout.write(human.importResult(report, cli.ctx));
			}
			cli.report("import.backlog-md", outcome, (value, here) => human.importResult(value, here));
		});

	group
		.command("bundle <bundle>")
		.description(
			"import a converter's bundle (a .jsonl file, or a folder holding bundle.jsonl) into a project through .shipfr/imports/<name>.md, adding records only: --init writes that file pre-filled, --dry-run reports every file it would write, --apply writes them, --verify proves nothing was lost",
		)
		.option(
			"--init",
			"write .shipfr/imports/<name>.md pre-filled from the bundle and the project; never overwrites it",
		)
		.option("--dry-run", "report the plan and write nothing")
		.option(
			"--apply",
			"import, once, all or nothing, adding records only (needs --source-revision and --config-revision from the dry run, and --plan-revision in a project in use)",
		)
		.option("--verify", "compare every imported record with the bundle and list each difference")
		.option("--name <name>", "the config file's name (default: the bundle's source.name)")
		.option(
			"--source-revision <revision>",
			"with --apply: the bundle revision the dry run printed; a bundle changed since is refused",
		)
		.option(
			"--config-revision <revision>",
			"with --apply: the config file revision the dry run printed; a file changed since is refused",
		)
		.option(
			"--plan-revision <revision>",
			"with --apply into a project in use: the plan revision the dry run printed; a project changed since is refused",
		)
		.action(async (bundle: string, _options: unknown, command: Command) => {
			cli.ran = "import.bundle";
			const options = command.optsWithGlobals<{
				project?: string;
				init?: true;
				dryRun?: true;
				apply?: true;
				verify?: true;
				name?: string;
				sourceRevision?: string;
				configRevision?: string;
				planRevision?: string;
			}>();
			const modes: BundleImportMode[] = [
				...(options.init === true ? (["init"] as const) : []),
				...(options.dryRun === true ? (["dry_run"] as const) : []),
				...(options.apply === true ? (["apply"] as const) : []),
				...(options.verify === true ? (["verify"] as const) : []),
			];
			const mode = modes[0];
			if (modes.length !== 1 || mode === undefined) {
				return cli.usage(
					"import bundle needs one of --init (write the config file), --dry-run (report the plan), --apply (import) or --verify (check the import).",
				);
			}
			if (
				(options.sourceRevision !== undefined ||
					options.configRevision !== undefined ||
					options.planRevision !== undefined) &&
				mode !== "apply"
			) {
				return cli.usage(
					"--source-revision, --config-revision and --plan-revision go with --apply only.",
				);
			}
			if (
				mode === "apply" &&
				(options.sourceRevision === undefined || options.configRevision === undefined)
			) {
				return cli.usage(
					"--apply needs --source-revision and --config-revision: run import bundle --dry-run first and give the revisions it prints.",
				);
			}
			const outcome = await cli.io.api.importBundle({
				scope: scopeOf(cli.io.cwd, options.project),
				bundle,
				mode,
				...(options.name === undefined ? {} : { name: options.name }),
				...(options.sourceRevision === undefined
					? {}
					: { source_revision: options.sourceRevision }),
				...(options.configRevision === undefined
					? {}
					: { config_revision: options.configRevision }),
				...(options.planRevision === undefined ? {} : { plan_revision: options.planRevision }),
			});
			// A refused plan or a failed check still prints the whole report, then the error; --json carries it in
			// details.report.
			if (!outcome.ok && !wantsJson(cli.io.argv)) {
				const report = outcome.error.details?.report as
					| BundleImportResult
					| BundleCheck
					| undefined;
				// A bundle that fails its check is refused with the check itself, printed as `import check` prints it.
				if (report !== undefined) {
					cli.io.stdout.write(
						"mode" in report
							? human.bundleImportResult(report, cli.ctx)
							: human.bundleCheck(report, cli.ctx),
					);
				}
			}
			cli.report("import.bundle", outcome, (value, here) => human.bundleImportResult(value, here));
		});

	// `import csv` and `import json` (ADR 0019 section 3, SHIP-293.4): a file through the config's columns or paths, with
	// the bundle's modes, revisions and output; `import markdown` (ADR 0034): a folder of Markdown files, or one, through
	// its keys.
	for (const reader of ["csv", "json", "markdown"] as const) {
		const what = reader === "csv" ? "columns" : reader === "json" ? "paths" : "keys";
		const source = {
			csv: "a spreadsheet saved as CSV (a header row, then one issue per row)",
			json: "a JSON export (an array of objects, or an object holding one)",
			markdown:
				"a folder of Markdown files (an issue per file), or one file (an issue per heading, or per task item)",
		}[reader];
		const which = {
			csv: "which column is which key",
			json: "which path is which key",
			markdown: "how it splits and which frontmatter key or key line is which",
		}[reader];
		group
			.command(`${reader} <${reader === "markdown" ? "path" : "file"}>`)
			.description(
				`import ${source} into a project through .shipfr/imports/<name>.md, whose ${what} say ${which}, adding records only and never changing the source: --init writes that file pre-filled, --dry-run reports every file it would write, --apply writes them, --verify proves nothing was lost`,
			)
			.option(
				"--init",
				`write .shipfr/imports/<name>.md pre-filled from the ${reader === "markdown" ? "source's" : "file's"} ${what} and the project; never overwrites it`,
			)
			.option("--dry-run", "report the plan and write nothing")
			.option(
				"--apply",
				"import, once, all or nothing, adding records only (needs --source-revision and --config-revision from the dry run, and --plan-revision in a project in use)",
			)
			.option(
				"--verify",
				`compare every imported record with the ${reader === "markdown" ? "source" : "file"} and list each difference`,
			)
			.option("--name <name>", `the config file's name (default: ${reader})`)
			.option(
				"--source-revision <revision>",
				reader === "markdown"
					? "with --apply: the source revision the dry run printed; a source changed since is refused"
					: "with --apply: the file revision the dry run printed; a file changed since is refused",
			)
			.option(
				"--config-revision <revision>",
				"with --apply: the config file revision the dry run printed; a file changed since is refused",
			)
			.option(
				"--plan-revision <revision>",
				"with --apply into a project in use: the plan revision the dry run printed; a project changed since is refused",
			)
			.action(async (file: string, _options: unknown, command: Command) => {
				cli.ran = `import.${reader}`;
				const options = command.optsWithGlobals<{
					project?: string;
					init?: true;
					dryRun?: true;
					apply?: true;
					verify?: true;
					name?: string;
					sourceRevision?: string;
					configRevision?: string;
					planRevision?: string;
				}>();
				const modes: BundleImportMode[] = [
					...(options.init === true ? (["init"] as const) : []),
					...(options.dryRun === true ? (["dry_run"] as const) : []),
					...(options.apply === true ? (["apply"] as const) : []),
					...(options.verify === true ? (["verify"] as const) : []),
				];
				const mode = modes[0];
				if (modes.length !== 1 || mode === undefined) {
					return cli.usage(
						`import ${reader} needs one of --init (write the config file), --dry-run (report the plan), --apply (import) or --verify (check the import).`,
					);
				}
				if (
					(options.sourceRevision !== undefined ||
						options.configRevision !== undefined ||
						options.planRevision !== undefined) &&
					mode !== "apply"
				) {
					return cli.usage(
						"--source-revision, --config-revision and --plan-revision go with --apply only.",
					);
				}
				if (
					mode === "apply" &&
					(options.sourceRevision === undefined || options.configRevision === undefined)
				) {
					return cli.usage(
						`--apply needs --source-revision and --config-revision: run import ${reader} --dry-run first and give the revisions it prints.`,
					);
				}
				const outcome = await cli.io.api.importFile({
					scope: scopeOf(cli.io.cwd, options.project),
					reader,
					file,
					mode,
					...(options.name === undefined ? {} : { name: options.name }),
					...(options.sourceRevision === undefined
						? {}
						: { source_revision: options.sourceRevision }),
					...(options.configRevision === undefined
						? {}
						: { config_revision: options.configRevision }),
					...(options.planRevision === undefined ? {} : { plan_revision: options.planRevision }),
				});
				// A refused plan or a failed check still prints the whole report, then the error.
				if (!outcome.ok && !wantsJson(cli.io.argv)) {
					const report = outcome.error.details?.report as BundleImportResult | undefined;
					if (report !== undefined && "mode" in report) {
						cli.io.stdout.write(human.bundleImportResult(report, cli.ctx, reader));
					}
				}
				cli.report(`import.${reader}`, outcome, (value, here) =>
					human.bundleImportResult(value, here, reader),
				);
			});
	}

	group
		.command("schema")
		.description(
			"print the JSON Schema every line of an import bundle (bundle.jsonl) matches, for a converter to write to",
		)
		.action(() => {
			cli.ran = "import.schema";
			if (wantsJson(cli.io.argv)) {
				cli.report(
					"import.schema",
					{ ok: true, value: { schema: IMPORT_BUNDLE_SCHEMA }, warnings: [] },
					() => "",
				);
				return;
			}
			// The schema alone, so `shipfr import schema > schema.json` writes a schema file.
			cli.io.stdout.write(`${JSON.stringify(IMPORT_BUNDLE_SCHEMA, null, 2)}\n`);
		});

	group
		.command("check <bundle>")
		.description(
			"check an import bundle (a .jsonl file, or a folder holding bundle.jsonl) against the schema and list each problem by line; writes nothing",
		)
		.action(async (bundle: string, _options: unknown, command: Command) => {
			cli.ran = "import.check";
			const options = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.checkImportBundle({
				scope: scopeOf(cli.io.cwd, options.project),
				bundle,
			});
			// An invalid bundle still prints the whole check, then the error; --json carries it in details.report.
			if (!outcome.ok && !wantsJson(cli.io.argv)) {
				const report = outcome.error.details?.report as BundleCheck | undefined;
				if (report !== undefined) cli.io.stdout.write(human.bundleCheck(report, cli.ctx));
			}
			cli.report("import.check", outcome, (value, here) => human.bundleCheck(value, here));
		});
}
