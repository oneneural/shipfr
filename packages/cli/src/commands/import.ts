import {
	type BacklogImportResult,
	type BundleCheck,
	IMPORT_BUNDLE_SCHEMA,
	type ImportMode,
} from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import { type Runner, scopeOf } from "../runner.ts";

// `import backlog-md` (alias `backlog`): the Backlog.md import (ADR 0017), on ADR 0019's pipeline. The dry run and the
// check read the source and the project and write nothing; the import writes the dry run's plan into an empty project,
// once. `import schema` prints the import bundle's JSON Schema, and `import check` checks a bundle against it (ADR
// 0019), writing nothing.
export function registerImport(cli: Runner, program: Command): void {
	const group = program
		.command("import")
		.description("bring another tracker's records into a project");

	group
		.command("backlog-md <folder>")
		.alias("backlog")
		.description(
			"map a Backlog.md folder (the one holding tasks/, with config.yml inside or backlog.config.yml beside it), or the project holding backlog.config.yml, into an empty project: --dry-run reports every file it would write, --apply writes them, --verify proves nothing was lost (`backlog` is the same command, its name in v0.10)",
		)
		.option("--dry-run", "report the plan and write nothing")
		.option(
			"--apply",
			"import, once, into an empty project, all or nothing (needs --source-revision from the dry run)",
		)
		.option("--verify", "compare every imported record with the source and list each difference")
		.option(
			"--source-revision <revision>",
			"with --apply: the source revision the dry run printed; a source changed since is refused",
		)
		.action(async (folder: string, _options: unknown, command: Command) => {
			cli.ran = "import.backlog-md";
			const options = command.optsWithGlobals<{
				project?: string;
				dryRun?: true;
				apply?: true;
				verify?: true;
				sourceRevision?: string;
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
			if (options.sourceRevision !== undefined && mode !== "apply") {
				return cli.usage("--source-revision goes with --apply only.");
			}
			if (mode === "apply" && options.sourceRevision === undefined) {
				return cli.usage(
					"--apply needs --source-revision: run import backlog-md --dry-run first and give the revision it prints.",
				);
			}
			const outcome = await cli.io.api.importBacklog({
				scope: scopeOf(cli.io.cwd, options.project),
				folder,
				mode,
				...(options.sourceRevision === undefined
					? {}
					: { source_revision: options.sourceRevision }),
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
