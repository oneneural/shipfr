import type { Command } from "commander";
import * as human from "../human.ts";
import { byActor, type Runner } from "../runner.ts";

// The ShipFR home (ADR 0016): `home`, `home set` and `project create`.
export function registerHome(cli: Runner, program: Command): void {
	const home = program
		.command("home")
		.description("the home, where projects live (~/ShipFR): its path, Git state and projects")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "home.show";
			if (command.args.length > 0) {
				return cli.usage(`Unknown command 'home ${command.args[0]}'. Did you mean home set?`);
			}
			const { project } = command.optsWithGlobals<{ project?: string }>();
			if (project !== undefined) return cli.usage("home takes no --project.");
			cli.report("home.show", await cli.io.api.home(), (value, here) =>
				human.homeInfo(value, here),
			);
		});

	home
		.command("set <path>")
		.description(
			"move the home setting to a folder; projects already registered stay where they are",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "home.set";
			const { project } = command.optsWithGlobals<{ project?: string }>();
			if (project !== undefined) return cli.usage("home set takes a path, not --project.");
			const outcome = await cli.io.api.setHome({ cwd: cli.io.cwd, path });
			cli.report("home.set", outcome, (value, here) => human.homeSet(value, here));
		});
}

/** `project create`, under the `project` command. */
export function registerCreate(cli: Runner, project: Command): void {
	project
		.command("create <key>")
		.description("make a new project in the home (~/ShipFR/<folder>) and register it")
		.option("--name <name>", "the project name (default: the key)")
		.option(
			"--folder <folder>",
			"its folder in the home (default: the name in lowercase, hyphenated)",
		)
		.option("--description <text>", "one line on what the project is")
		.action(async (key: string, _options: unknown, command: Command) => {
			cli.ran = "project.create";
			const options = command.optsWithGlobals<{
				name?: string;
				folder?: string;
				description?: string;
				project?: string;
			}>();
			if (options.project !== undefined) {
				return cli.usage("project create takes a key, not --project.");
			}
			const outcome = await cli.io.api.createProject({
				key,
				...(options.name === undefined ? {} : { name: options.name }),
				...(options.folder === undefined ? {} : { folder: options.folder }),
				...(options.description === undefined ? {} : { description: options.description }),
				...byActor(cli),
			});
			cli.report("project.create", outcome, (value, here) => human.createResult(value, here));
		});
}
