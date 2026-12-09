import type { Command } from "commander";
import type { CommandTable } from "../commands/table.ts";
import { examples as activity } from "./activity.ts";
import { examples as agent } from "./agent.ts";
import { examples as backup } from "./backup.ts";
import { examples as claim } from "./claim.ts";
import { examples as completion } from "./completion.ts";
import { examples as context } from "./context.ts";
import { examples as control } from "./control.ts";
import { examples as cycle } from "./cycle.ts";
import { examples as diagnostics } from "./diagnostics.ts";
import { examples as doc } from "./doc.ts";
import { examples as doctor } from "./doctor.ts";
import { examples as epic } from "./epic.ts";
import { examples as execution } from "./execution.ts";
import { examples as exportExamples } from "./export.ts";
import { examples as feedback } from "./feedback.ts";
import { examples as home } from "./home.ts";
import { examples as importExamples } from "./import.ts";
import { examples as inbox } from "./inbox.ts";
import { examples as index } from "./index.ts";
import { examples as issue } from "./issue.ts";
import { examples as mcp } from "./mcp.ts";
import { examples as milestone } from "./milestone.ts";
import { examples as next } from "./next.ts";
import { examples as open } from "./open.ts";
import { examples as project } from "./project.ts";
import { examples as prune } from "./prune.ts";
import { examples as release } from "./release.ts";
import { examples as request } from "./request.ts";
import { examples as search } from "./search.ts";
import { examples as service } from "./service.ts";
import { examples as settings } from "./settings.ts";
import { examples as view } from "./view.ts";
import { examples as workflow } from "./workflow.ts";
import { examples as workspace } from "./workspace.ts";

// Each noun's examples (ADR 0034), from one file per noun in this folder: printed after `shipfr <noun> --help`.

/** A noun's examples: its happy path, and one line for a script. */
export interface Examples {
	/** Two to six commands, each with what it does, in the order a person runs them. */
	readonly happy: readonly (readonly [command: string, what?: string])[];
	/** One command for a script: `--json`, read with `jq`. */
	readonly script: readonly [command: string, what: string];
}

/** Every visible noun's examples, by its word. */
export const EXAMPLES: Readonly<Record<string, Examples>> = {
	activity,
	agent,
	backup,
	claim,
	completion,
	context,
	control,
	cycle,
	diagnostics,
	doc,
	doctor,
	epic,
	execution,
	export: exportExamples,
	feedback,
	home,
	import: importExamples,
	inbox,
	index,
	issue,
	mcp,
	milestone,
	next,
	open,
	project,
	prune,
	release,
	request,
	search,
	service,
	settings,
	view,
	workflow,
	workspace,
};

/** The text after a noun's help. */
function examplesText(examples: Examples): string {
	// Comments line up after the short commands; a long one is followed by three spaces, as in `shipfr --help`.
	const width = Math.max(
		0,
		...examples.happy.map(([command]) => command.length).filter((length) => length <= 40),
	);
	const line = ([command, what]: readonly [string, string?]): string =>
		what === undefined ? `  ${command}` : `  ${command.padEnd(width)}   ${what}`;
	return [
		"",
		"Examples:",
		...examples.happy.map(line),
		"",
		`In a script (${examples.script[1]}):`,
		`  ${examples.script[0]}`,
	].join("\n");
}

/** Adds each visible noun's examples to the end of its help. */
export function addExamples(program: Command, table: CommandTable): void {
	for (const command of program.commands) {
		const name = command.name();
		const examples = Object.hasOwn(EXAMPLES, name) ? EXAMPLES[name] : undefined;
		if (examples !== undefined && table.entryOf(command)?.hidden !== true) {
			command.addHelpText("after", examplesText(examples));
		}
	}
}
