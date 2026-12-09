import type { Command } from "commander";
import * as human from "../human.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { BLOCK_WRITE_OPTIONS } from "./issue-block.ts";
import { readBody } from "./issue-input.ts";

interface NoteOptions {
	readonly project?: string;
	readonly section: string;
	readonly bodyFile?: string;
	readonly set?: true;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

// `issue note`: plans, notes and summaries as `##` sections of the body (ADR 0017), through the same edit. The text
// comes from a file or standard input only, so a long plan never goes through a command-line argument.
export function registerNote(cli: Runner, issue: Command): void {
	const note = issue
		.command("note <ref>")
		.description(
			"append a dated, attributed entry to a section of the body (notes unless --section), or replace its text with --set; the text comes from --body-file",
		)
		.option(
			"--section <name>",
			"the section's heading, any case: plan, notes and summary also match Implementation Plan, Implementation Notes and Final Summary",
			"notes",
		)
		.option("--body-file <path>", "the text: this file's, or standard input's with - (required)")
		.option(
			"--set",
			"replace the section's whole text instead of appending an entry; needs --expected-revision",
		);
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) {
		note.option(
			flags,
			flags.startsWith("--actor")
				? "who the entry names (default: SHIPFR_ACTOR, else your user name)"
				: text,
		);
	}
	note.action(async (ref: string, _options: unknown, command: Command) => {
		cli.ran = "issue.note";
		const options = command.optsWithGlobals<NoteOptions>();
		if (options.bodyFile === undefined) {
			return cli.usage(
				"Give the text with --body-file <path>, or --body-file - to read it from standard input.",
			);
		}
		const read = await readBody(cli.io, `issue note ${ref}`, options.bodyFile);
		if (!read.ok) return cli.fail("issue.note", read.error);
		const actor = cli.actorOf(options);
		const outcome = await cli.io.api.editIssue({
			scope: scopeOf(cli.io.cwd, options.project),
			ref,
			section: {
				name: options.section,
				mode: options.set === true ? "set" : "append",
				text: read.body,
			},
			...(actor === null ? {} : { actor }),
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
		});
		cli.report("issue.note", keyedHint(outcome, options), (value, here) =>
			human.issueNote(value, here),
		);
	});
}
