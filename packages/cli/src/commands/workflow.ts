import type { Command } from "commander";
import * as human from "../human.ts";
import { byActor, collect, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";

// `workflow`. Workflows (SHIP-79 to SHIP-81, ADR 0012): the project's states, from a preset or a file in
// .shipfr/workflows/.
export function registerWorkflow(cli: Runner, program: Command): void {
	// A workflow file is read as data; nothing it names is ever run (SHIP-106).
	const workflow = program
		.command("workflow")
		.description("the project's workflow: its states, categories, transitions and gates");

	workflow
		.command("show")
		.description("the project's workflow and its states, in workflow order")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "workflow.show";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showWorkflow({ scope: scopeOf(cli.io.cwd, chosen) });
			cli.report("workflow.show", outcome, (value, here) => human.workflowShow(value, here));
		});

	workflow
		.command("validate [workflow]")
		.description(
			"check the project's workflow, or simple, software or a file in .shipfr/workflows/ (such as delivery.md), without choosing it",
		)
		.action(async (name: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "workflow.validate";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.validateWorkflow({
				scope: scopeOf(cli.io.cwd, chosen),
				...(name === undefined ? {} : { workflow: name }),
			});
			cli.report("workflow.validate", outcome, (value, here) =>
				human.workflowValidate(value, here),
			);
		});

	workflow
		.command("use <workflow>")
		.description(
			"choose the project's workflow: simple, software or a file in .shipfr/workflows/ (such as delivery.md); writes only .shipfr/project.md",
		)
		.option(
			"--map <old=new>",
			"move issues in a status the new workflow lacks to one of its states, such as --map todo=ready; repeat for more",
			collect,
			[] as string[],
		)
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.option(
			"--actor <name>",
			"whose claims moving issues with --map is done under (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (name: string, _options: unknown, command: Command) => {
			cli.ran = "workflow.use";
			const options = command.optsWithGlobals<WorkflowUseOptions>();
			const map: Record<string, string> = {};
			for (const pair of options.map) {
				const at = pair.indexOf("=");
				const from = at === -1 ? "" : pair.slice(0, at).trim();
				const to = at === -1 ? "" : pair.slice(at + 1).trim();
				if (from === "" || to === "") {
					return cli.usage(
						`--map ${pair}: give the old status and a new state, such as --map todo=ready.`,
					);
				}
				if (Object.hasOwn(map, from)) return cli.usage(`--map names ${from} twice.`);
				map[from] = to;
			}
			const mapped = Object.keys(map).length > 0;
			const holder = mapped ? await cli.editHolder({ status: "" }, options) : null;
			if (holder !== null && !holder.ok) return cli.fail("workflow.use", holder.error);
			const outcome = await cli.io.api.useWorkflow({
				scope: scopeOf(cli.io.cwd, options.project),
				workflow: name,
				...(mapped ? { map } : {}),
				...(holder === null ? byActor(cli, options) : holder.value),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			cli.report("workflow.use", keyedHint(outcome, options), (value, here) =>
				human.workflowUse(value, here),
			);
		});
}

interface WorkflowUseOptions {
	readonly project?: string;
	readonly map: string[];
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}
