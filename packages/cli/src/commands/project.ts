import type { Command } from "commander";
import * as human from "../human.ts";
import { type ClaimOptions, NO_ACTOR, type Runner, scopeOf } from "../runner.ts";

// `project`: register, list and inspect projects, and end every claim in one; and `workspace`.
export function registerProject(cli: Runner, program: Command): void {
	const project = program.command("project").description("register, list and inspect projects");

	project
		.command("add [path]")
		.description(
			"register the project at or above a folder (default: here); with --init, start a new one there",
		)
		.option("--init", "write a new .shipfr/project.md first, only where none exists")
		.option("--key <key>", "with --init: the project key, such as ATL")
		.option("--name <name>", "with --init: the project name (default: the folder name)")
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.add";
			const options = command.optsWithGlobals<{
				init?: true;
				key?: string;
				name?: string;
				project?: string;
			}>();
			if (options.project !== undefined) {
				return cli.usage("project add takes a path, not --project.");
			}
			if (options.init !== true && (options.key !== undefined || options.name !== undefined)) {
				return cli.usage("--key and --name go with --init.");
			}
			if (options.init === true && options.key === undefined) {
				return cli.usage("--init needs --key KEY, such as --key ATL.");
			}
			const init =
				options.init === true && options.key !== undefined
					? { key: options.key, ...(options.name === undefined ? {} : { name: options.name }) }
					: undefined;
			const outcome = await cli.io.api.addProject({
				cwd: cli.io.cwd,
				...(path === undefined ? {} : { path }),
				...(init === undefined ? {} : { init }),
			});
			cli.report("project.add", outcome, (value, here) => human.addResult(value, here));
		});

	project
		.command("relocate [path]")
		.description(
			"after moving or renaming a project's folder: point its registration at the folder (default: here)",
		)
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.relocate";
			const { project: flag } = command.optsWithGlobals<{ project?: string }>();
			if (flag !== undefined) {
				return cli.usage("project relocate takes a path, not --project.");
			}
			const outcome = await cli.io.api.relocateProject({
				cwd: cli.io.cwd,
				...(path === undefined ? {} : { path }),
			});
			cli.report("project.relocate", outcome, (value, here) => human.relocateResult(value, here));
		});

	project
		.command("list")
		.description("every registered project with its key, name and path")
		.action(async () => {
			cli.report("project.list", await cli.io.api.listProjects(), (value, here) =>
				human.projectList(value, here),
			);
		});

	project
		.command("show [ref]")
		.description("one project: the one you are in, or a key, UID or path")
		.action(async (ref: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.show";
			const { project: flag } = command.optsWithGlobals<{ project?: string }>();
			if (ref !== undefined && flag !== undefined && ref !== flag) {
				return cli.usage("Name the project once: as an argument or with --project.");
			}
			const chosen = ref ?? flag;
			const outcome = await cli.io.api.showProject({
				cwd: cli.io.cwd,
				...(chosen === undefined ? {} : { project: chosen }),
			});
			cli.report("project.show", outcome, (value, here) => human.projectDetail(value, here));
		});

	project
		.command("reset-claims")
		.description(
			"end every claim in the project at once (a new claim epoch): agents that held one must claim again",
		)
		.option(
			"--actor <name>",
			"who resets them, as recorded (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "project.reset-claims";
			const options = command.optsWithGlobals<ClaimOptions>();
			const actor = cli.actorOf(options);
			if (actor === null) return cli.usage(NO_ACTOR);
			const outcome = await cli.io.api.resetClaims({
				scope: scopeOf(cli.io.cwd, options.project),
				actor,
			});
			cli.report("project.reset-claims", outcome, (value, here) => human.claimsReset(value, here));
		});
}

export function registerWorkspace(cli: Runner, program: Command): void {
	program
		.command("workspace")
		.description("the data folder, the registry and how many projects it holds")
		.action(async () => {
			cli.report("workspace", await cli.io.api.workspace(), (value, here) =>
				human.workspace(value, here),
			);
		});
}
