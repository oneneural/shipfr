import type { Command } from "commander";
import * as human from "../human.ts";
import type { Runner } from "../runner.ts";

// `agent`. Agent profiles (ADR 0014, SHIP-89): named, descriptive labels a person keeps in the data folder, chosen
// with `shipfr mcp start --agent <name>`. A profile proves nothing; the CLI itself takes no --agent (call 12).
export function registerAgent(cli: Runner, program: Command): void {
	const agent = program
		.command("agent")
		.description(
			"agent profiles: names for the coding agents you run, chosen with `mcp start --agent`",
		);

	agent
		.command("add <name>")
		.description(
			"add a profile: a lowercase name of letters, digits and - (such as agent-1), unique",
		)
		.option("--client <client>", "what the agent runs in, such as claude-code or codex")
		.option("--notes <text>", "notes for people, at most 1,000 characters")
		.action(async (name: string, _options: unknown, command: Command) => {
			cli.ran = "agent.add";
			const options = command.optsWithGlobals<{
				project?: string;
				client?: string;
				notes?: string;
			}>();
			if (options.project !== undefined) return cli.usage(NO_PROJECT);
			const outcome = await cli.io.api.addAgent({
				name,
				...(options.client === undefined ? {} : { client: options.client }),
				...(options.notes === undefined ? {} : { notes: options.notes }),
			});
			cli.report("agent.add", outcome, (value, here) => human.agentChange(value, here));
		});

	agent
		.command("list")
		.description("list the profiles, in the order they were added")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "agent.list";
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return cli.usage(NO_PROJECT);
			}
			cli.report("agent.list", await cli.io.api.listAgents(), (value, here) =>
				human.agentList(value, here),
			);
		});

	agent
		.command("show <name>")
		.description("show one profile")
		.action(async (name: string, _options: unknown, command: Command) => {
			cli.ran = "agent.show";
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return cli.usage(NO_PROJECT);
			}
			cli.report("agent.show", await cli.io.api.showAgent({ name }), (value, here) =>
				human.agentShow(value, here),
			);
		});

	agent
		.command("remove <name>")
		.description("remove a profile; claims and executions keep its name as text")
		.action(async (name: string, _options: unknown, command: Command) => {
			cli.ran = "agent.remove";
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return cli.usage(NO_PROJECT);
			}
			cli.report("agent.remove", await cli.io.api.removeAgent({ name }), (value, here) =>
				human.agentChange(value, here),
			);
		});
}

const NO_PROJECT = "agent commands take no --project: profiles belong to you, not a project.";
