import type { DiagnosticsWritten } from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import type { Runner } from "../runner.ts";

const encoder = new TextEncoder();

// `shipfr diagnostics` (ADR 0033, SHIP-346.6): the only thing that makes a diagnostics bundle. The service, or this
// process, assembles it (`collectDiagnostics`); this process writes it, to a new file readable only by the user, never
// over one, or to standard output. Nothing is sent anywhere.
export function registerDiagnostics(cli: Runner, program: Command): void {
	// On Windows the file's folder decides who can read it, so its help claims nothing (SHIP-364.29).
	const readable = cli.io.host?.platform === "win32" ? "" : ", readable only by you";
	program
		.command("diagnostics")
		.description(
			`write one JSON file about this machine's ShipFR for you to read before you share it: versions, settings, the data folder's files and modes, the service, each project by key with counts and diagnostic codes, and the service log's last 200 lines; secrets masked, and no titles, bodies, names or absolute paths. Made only when you run this, never over a file${readable}; nothing is sent`,
		)
		.option(
			"--output <file>",
			"the file to write (default: shipfr-diagnostics-<UTC time>.json in this folder); - writes it to standard output",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "diagnostics";
			const options = command.optsWithGlobals<{ output?: string }>();
			if (options.output === "-" && wantsJson(cli.io.argv)) {
				return cli.usage(
					"--json reports a file written to disk; with --output - the bundle itself is the output.",
				);
			}
			if (options.output === "")
				return cli.usage("--output needs a file name, or - for standard output.");
			const outcome = await cli.io.api.collectDiagnostics();
			if (!outcome.ok) return cli.fail("diagnostics", outcome.error);
			const bundle = outcome.value;
			const text = `${JSON.stringify(bundle, null, 2)}\n`;
			const sections = human.diagnosticsSections(bundle);
			if (options.output === "-") {
				cli.io.stdout.write(text);
				cli.io.stderr.write(
					human.diagnosticsWritten(
						{ path: "-", sections, redactions: bundle.redactions },
						bundle.shipfr.platform,
						cli.ctx,
					),
				);
				if (outcome.warnings.length > 0)
					cli.io.stderr.write(human.warnings(outcome.warnings, cli.ctx));
				return;
			}
			const target = options.output ?? defaultName(bundle.created_at);
			let path: string | null;
			try {
				path = await cli.io.writeNewFile(target, encoder.encode(text));
			} catch (error) {
				return cli.fail("diagnostics", {
					code: "io.failure",
					message: `${target} can't be written: ${error instanceof Error ? error.message : String(error)}.`,
					hint: "Run it in a folder you can write to, or give --output a file there.",
					details: { path: target },
				});
			}
			if (path === null) {
				return cli.fail("diagnostics", {
					code: "diagnostics.exists",
					message: `${target} is already there, so nothing was written and it was left as it was.`,
					hint: "Give --output another name, or move that file away first.",
					details: { path: target },
				});
			}
			const written: DiagnosticsWritten = { path, sections, redactions: bundle.redactions };
			cli.report("diagnostics", { ...outcome, value: written }, (value, here) =>
				human.diagnosticsWritten(value, bundle.shipfr.platform, here),
			);
		});
}

/** `shipfr-diagnostics-20261208T104500Z.json`: the bundle's `created_at`, to the second, in UTC. */
export function defaultName(createdAt: string): string {
	const stamp = createdAt.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
	return `shipfr-diagnostics-${stamp}.json`;
}
