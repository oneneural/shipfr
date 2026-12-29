import type { Command } from "commander";
import * as human from "../human.ts";
import { personAt } from "../revision-read.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

interface EvidenceOptions {
	readonly project?: string;
	readonly ac?: string;
	readonly passed?: boolean;
	readonly failed?: boolean;
	readonly source?: string;
	readonly observed?: boolean;
	readonly artifact?: string;
	readonly commit?: string;
	readonly bodyFile?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

/** What `issue evidence --help` says provenance is and isn't (ADR 0026). */
const PROVENANCE = `
With --ac it records evidence: one new file in .shipfr/evidence/, naming the criteria, the plan revision and each
criterion's text as they are now, so it goes stale when any of them changes. Without --ac it lists the issue's
evidence by criterion. ShipFR never runs what --source names.

Provenance is derived, never taken: whoever holds or last held the issue's newest claim, or ran its newest attempt,
records self-reported evidence, and --observed is refused for it; anyone else records observed evidence. What you
record in a terminal (standard input and output, without --json) is yours, also on the issue of an agent that runs
under your user name. Anywhere else that name can be the agent's own shell, so it counts as the agent's. In local mode
"observed" means "not recorded by the issue's own worker": anything that runs the CLI can name another actor.`;

// `issue evidence` (ADR 0026): with --ac, a new evidence record in `.shipfr/evidence/`; without, the issue's evidence
// by criterion. The issue file never changes, and a checked box stays separate.
export function registerEvidence(cli: Runner, issue: Command): void {
	issue
		.command("evidence <ref>")
		.description(
			"record evidence on acceptance criteria (--ac with --passed or --failed and --source), or list an issue's evidence",
		)
		.option("--ac <ids>", "the acceptance criteria it covers, comma-separated: AC-1,AC-4 or 1,4")
		.option("--passed", "the evidence passed")
		.option("--failed", "the evidence failed")
		.option(
			"--source <text>",
			"what produced it, on one line: a command, a CI run, what you looked at",
		)
		.option("--observed", "say it is observed: refused when you are the issue's own worker")
		.option(
			"--artifact <path|url>",
			"what it rests on: a path in the project, or an http or https URL",
		)
		.option("--commit <sha>", "the Git commit it was produced on")
		.option(
			"--body-file <path>",
			"what was run and what it showed: this file's text, or standard input's with -",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who records it (default: SHIPFR_ACTOR, else your user name)")
		.addHelpText("after", PROVENANCE)
		.action(async (ref: string, _options: unknown, command: Command) => {
			const options = command.optsWithGlobals<EvidenceOptions>();
			const scope = scopeOf(cli.io.cwd, options.project);
			if (options.ac === undefined) {
				cli.ran = "issue.evidence-list";
				const recording = [
					options.passed,
					options.failed,
					options.source,
					options.observed,
					options.artifact,
					options.commit,
					options.bodyFile,
				].some((given) => given !== undefined);
				if (recording)
					return cli.usage("Name the criteria the evidence covers with --ac AC-1,AC-4.");
				const outcome = await cli.io.api.listEvidence({ scope, ref });
				return cli.report("issue.evidence-list", outcome, (value, here) =>
					human.evidenceList(value, here),
				);
			}
			cli.ran = "issue.evidence";
			if (options.passed === true && options.failed === true) {
				return cli.usage("Give --passed or --failed, not both.");
			}
			if (options.passed !== true && options.failed !== true) {
				return cli.usage("Say what the evidence showed with --passed or --failed.");
			}
			if (options.source === undefined || options.source.trim() === "") {
				return cli.usage(
					'Say what produced the evidence with --source, such as --source "pnpm test".',
				);
			}
			const criteria = options.ac
				.split(",")
				.map((id) => id.trim())
				.filter((id) => id !== "");
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `issue evidence ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("issue.evidence", read.error);
				body = read.body;
			}
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the evidence: give --actor <name> or set SHIPFR_ACTOR, such as --actor ci.",
				);
			}
			const outcome = await cli.io.api.addEvidence({
				scope,
				ref,
				criteria,
				outcome: options.passed === true ? "passed" : "failed",
				source: options.source,
				...(options.observed === true ? { observed: true } : {}),
				...(options.artifact === undefined ? {} : { artifact: options.artifact }),
				...(options.commit === undefined ? {} : { commit: options.commit }),
				...(body === undefined ? {} : { body }),
				author: { actor, via: personAt(cli) ? "terminal" : "cli" },
				...keyOf(options),
			});
			cli.report("issue.evidence", keyedHint(outcome, options), (value, here) =>
				human.evidenceAdd(value, here),
			);
		});
}
