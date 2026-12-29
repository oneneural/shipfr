import type { BundleExport } from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import { outputExists } from "../read-only.ts";
import { collect, type Runner, scopeOf } from "../runner.ts";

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
			"write the bundle to this file (replacing one there; under --read-only, a new file only) instead of standard output",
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
				cli.io.stderr.write(human.bundleExport(human.readable(summary), null, cli.ctx));
				if (outcome.warnings.length > 0)
					cli.io.stderr.write(human.warnings(outcome.warnings, cli.ctx));
				return;
			}
			let output: string | null;
			try {
				// Read-only (ADR 0035, call 4-A), a new file only: never over a file there, a ShipFR record or any other.
				output =
					cli.readOnly === null
						? await cli.io.writeFile(options.output, encoder.encode(bundle))
						: await cli.io.writeNewFile(options.output, encoder.encode(bundle), { shared: true });
			} catch (error) {
				return cli.fail("export.bundle", {
					code: "io.failure",
					message: `${options.output} can't be written: ${error instanceof Error ? error.message : String(error)}.`,
					hint: "Give --output a file in a folder you can write to.",
					details: { path: options.output },
				});
			}
			if (output === null)
				return cli.fail("export.bundle", outputExists("export bundle", options.output));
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

	// `export site` (SHIP-357.8, ADR 0034): the selected issues, documents and decisions as a folder of static pages.
	// Written by this process, never the service; nothing is selected unless asked, and nothing there is replaced.
	group
		.command("site")
		.description(
			"write the selected issues, documents and decisions as a read-only static site: a folder of HTML pages with local search that opens from file:// with no server and makes no request, and the manifest shipfr-site.json; a link outside the selection is plain text; writes nothing in the project and never replaces anything",
		)
		.option("--output <folder>", "the folder to write (default: <project folder name>-site here)")
		.option("--title <text>", "the site's title (default: the project's name)")
		.option(
			"--issues <ref...>",
			"these issues, by readable ID or UID; repeat or separate with commas",
		)
		.option(
			"--status <status>",
			"every issue with these statuses (slugs or labels); repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--label <label>",
			"every issue with any of these labels; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--milestone <ref>",
			"every issue filed under these milestones; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--epic <ref>",
			"every issue in these epics; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--cycle <ref>",
			"every issue in these cycles; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--release <ref>",
			"every issue planned for these releases; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--view <ref>",
			"the issues of this saved view (view-1, or its UID), narrowed by any filter given",
		)
		.option("--all-issues", "every issue of the project")
		.option(
			"--docs <mount-or-path...>",
			"the documents of these mounts (by key) or at these paths from the project root",
		)
		.option("--decisions", "the documents of the decision series")
		.option("--comments", "show each issue's comments on its page")
		.option(
			"--allow-secret",
			"write the pages that hold a secret (a token or key the detector finds), naming each secret by its file, kind and line",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "export.site";
			const options = command.optsWithGlobals<{
				project?: string;
				output?: string;
				title?: string;
				issues?: string[];
				status: string[];
				label: string[];
				milestone: string[];
				epic: string[];
				cycle: string[];
				release: string[];
				view?: string;
				allIssues?: true;
				docs?: string[];
				decisions?: true;
				comments?: true;
				allowSecret?: true;
			}>();
			const lists = (["status", "label", "milestone", "epic", "cycle", "release"] as const).filter(
				(name) => options[name].length > 0,
			);
			const outcome = await cli.io.exportSite({
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.output === undefined ? {} : { output: options.output }),
				...(options.title === undefined ? {} : { title: options.title }),
				...(options.issues === undefined ? {} : { issues: options.issues }),
				...Object.fromEntries(lists.map((name) => [name, options[name]])),
				...(options.view === undefined ? {} : { view: options.view }),
				...(options.allIssues === true ? { all_issues: true } : {}),
				...(options.docs === undefined ? {} : { docs: options.docs }),
				...(options.decisions === true ? { decisions: true } : {}),
				...(options.comments === true ? { comments: true } : {}),
				...(options.allowSecret === true ? { allow_secret: true } : {}),
			});
			if (!outcome.ok) return cli.fail("export.site", outcome.error);
			const said = cli.json
				? outcome
				: { ...outcome, warnings: human.siteWarnings(outcome.warnings) };
			cli.report("export.site", said, (value, here) => human.siteExport(value, here));
		});
}
