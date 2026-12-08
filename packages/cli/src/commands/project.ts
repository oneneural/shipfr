import type { Command } from "commander";
import * as human from "../human.ts";
import { byActor, type ClaimOptions, NO_ACTOR, type Runner, scopeOf } from "../runner.ts";
import { registerCreate } from "./home.ts";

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
				...byActor(cli),
			});
			cli.report("project.add", outcome, (value, here) => human.addResult(value, here));
		});

	registerCreate(cli, project);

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
				...byActor(cli),
			});
			cli.report("project.relocate", outcome, (value, here) => human.relocateResult(value, here));
		});

	// Archive, unarchive and unregister change only this machine's registry, never a project file (ADR 0013).
	const registration = (
		name: "archive" | "unarchive" | "unregister",
		description: string,
		call: (input: { cwd: string; ref: string; actor?: string }) => Promise<void>,
	): void => {
		project
			.command(`${name} [ref]`)
			.description(description)
			.action(async (ref: string | undefined, _options: unknown, command: Command) => {
				cli.ran = `project.${name}`;
				const { project: flag } = command.optsWithGlobals<{ project?: string }>();
				if (ref !== undefined && flag !== undefined && ref !== flag) {
					return cli.usage("Name the project once: as an argument or with --project.");
				}
				const chosen = ref ?? flag;
				if (chosen === undefined) {
					return cli.usage(
						`project ${name} needs the project: its key, UID or path, such as \`shipfr project ${name} ATL\`.`,
					);
				}
				await call({ cwd: cli.io.cwd, ref: chosen, ...byActor(cli) });
			});
	};
	registration(
		"archive",
		"hide a project on this machine: still readable, but left out of ready work and workspace search, and never written or claimed; no file changes",
		async (input) =>
			cli.report("project.archive", await cli.io.api.archiveProject(input), (value, here) =>
				human.archiveResult(value, here),
			),
	);
	registration(
		"unarchive",
		"bring an archived project back: offered as ready work and writable again",
		async (input) =>
			cli.report("project.unarchive", await cli.io.api.unarchiveProject(input), (value, here) =>
				human.archiveResult(value, here),
			),
	);
	registration(
		"unregister",
		"forget a project on this machine without deleting a file; `project add` in its folder brings it back",
		async (input) =>
			cli.report("project.unregister", await cli.io.api.unregisterProject(input), (value, here) =>
				human.unregisterResult(value, here),
			),
	);

	project
		.command("bind [path]")
		.description(
			"bind the Git repository holding a folder (default: here) to a project, so commands in it and its worktrees reach the project",
		)
		.option("--key <key>", "the repository's key (default: from the remote or the folder name)")
		.option(
			"--path-base <folder>",
			"bind only this folder of the repository, relative to its root (default: the whole repository)",
		)
		.option("--remote <url>", "the remote to record (default: origin's URL), stored normalized")
		.option("--no-remote", "record no remote")
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.bind";
			const options = command.optsWithGlobals<{
				project?: string;
				key?: string;
				pathBase?: string;
				remote?: string | false;
			}>();
			const outcome = await cli.io.api.bindRepository({
				cwd: cli.io.cwd,
				...(path === undefined ? {} : { path }),
				...(options.project === undefined ? {} : { project: options.project }),
				...(options.key === undefined ? {} : { key: options.key }),
				...(options.pathBase === undefined ? {} : { path_base: options.pathBase }),
				...(typeof options.remote === "string" ? { remote: options.remote } : {}),
				...(options.remote === false ? { no_remote: true } : {}),
				...byActor(cli),
			});
			cli.report("project.bind", outcome, (value, here) => human.bindingResult(value, here));
		});

	project
		.command("unbind <key>")
		.description(
			"remove a repository binding: from .shipfr/project.md and this machine, or with --local only this machine's",
		)
		.option("--local", "remove only this machine's half; the descriptor keeps the repository")
		.action(async (key: string, _options: unknown, command: Command) => {
			cli.ran = "project.unbind";
			const options = command.optsWithGlobals<{ project?: string; local?: true }>();
			const outcome = await cli.io.api.unbindRepository({
				cwd: cli.io.cwd,
				key,
				...(options.project === undefined ? {} : { project: options.project }),
				...(options.local === true ? { local: true } : {}),
				...byActor(cli),
			});
			cli.report("project.unbind", outcome, (value, here) => human.bindingResult(value, here));
		});

	project
		.command("list")
		.description(
			"every registered project with its key, name, path and where it lives (home or folder), archived ones marked",
		)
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

	project
		.command("upgrade")
		.description(
			"move the project's files to the newest file format this ShipFR knows: --dry-run shows each file's diff and a plan revision, --apply takes a snapshot in backups/ and writes that plan",
		)
		.option("--dry-run", "show what would change, file by file, and write nothing")
		.option(
			"--apply",
			"upgrade: take a snapshot, then write each file (needs --plan-revision from the dry run)",
		)
		.option(
			"--plan-revision <revision>",
			"with --apply: the plan revision the dry run printed; a project changed since is refused",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "project.upgrade";
			const options = command.optsWithGlobals<{
				project?: string;
				dryRun?: true;
				apply?: true;
				planRevision?: string;
			}>();
			if ((options.dryRun === true) === (options.apply === true)) {
				return cli.usage(
					"project upgrade needs one of --dry-run (show what would change) or --apply (upgrade).",
				);
			}
			const mode = options.apply === true ? "apply" : "dry_run";
			if (options.planRevision !== undefined && mode !== "apply") {
				return cli.usage("--plan-revision goes with --apply only.");
			}
			if (mode === "apply" && options.planRevision === undefined) {
				return cli.usage(
					"--apply needs --plan-revision: run project upgrade --dry-run first and give the revision it prints.",
				);
			}
			const outcome = await cli.io.api.upgradeProject({
				scope: scopeOf(cli.io.cwd, options.project),
				mode,
				...(options.planRevision === undefined ? {} : { plan_revision: options.planRevision }),
				...(mode === "apply" ? byActor(cli) : {}),
			});
			cli.report("project.upgrade", outcome, (value, here) => human.projectUpgrade(value, here));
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
