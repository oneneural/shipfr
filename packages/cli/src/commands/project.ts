import type { ShipfrError } from "@shipfr/contracts";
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
			"register the project at or above a folder (default: here); with --init, start a new one there; in a copy of a registered project, --attach or --fork",
		)
		.option("--init", "write a new .shipfr/project.md first, only where none exists")
		.option("--key <key>", "with --init: the project key, such as ATL")
		.option(
			"--name <name>",
			"with --init: the project name (default: the folder name); with --fork: the fork's new name",
		)
		.option(
			"--attach",
			"in a copy of a registered project: another checkout of it, sharing its issues (nothing in the folder changes)",
		)
		.option(
			"--fork",
			"in a copy of a registered project: a new project with its own issues (its .shipfr/project.md gets a new uid)",
		)
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.add";
			const options = command.optsWithGlobals<{
				init?: true;
				key?: string;
				name?: string;
				attach?: true;
				fork?: true;
				project?: string;
			}>();
			if (options.project !== undefined) {
				return cli.usage("project add takes a path, not --project.");
			}
			if (options.attach === true && options.fork === true) {
				return cli.usage("Give one of --attach (another checkout) or --fork (a new project).");
			}
			const copy = options.attach === true ? "attach" : options.fork === true ? "fork" : undefined;
			if (copy !== undefined && options.init === true) {
				return cli.usage(`--${copy} is for a copy of a registered project, not with --init.`);
			}
			if (options.init !== true && options.key !== undefined) {
				return cli.usage("--key goes with --init.");
			}
			// `--name` alone is a fork's name, given before the question: only a person at a terminal answers it.
			const named = options.init !== true && copy === undefined && options.name !== undefined;
			if (options.name !== undefined && (copy === "attach" || (named && !terminal(cli)))) {
				return cli.usage("--name goes with --init or --fork.");
			}
			if (options.init === true && options.key === undefined) {
				return cli.usage("--init needs --key KEY, such as --key ATL.");
			}
			const init =
				options.init === true && options.key !== undefined
					? { key: options.key, ...(options.name === undefined ? {} : { name: options.name }) }
					: undefined;
			const base = {
				cwd: cli.io.cwd,
				...(path === undefined ? {} : { path }),
				...byActor(cli),
			};
			const fork = async (revision: unknown) =>
				cli.io.api.addProject({
					...base,
					copy: "fork",
					...(typeof revision === "string" ? { expected_revision: revision } : {}),
					...(options.name === undefined ? {} : { name: options.name }),
				});
			let outcome = await cli.io.api.addProject({
				...base,
				...(init === undefined ? {} : { init }),
				// With `--name` alone, ask as a fork without a revision: a copy answers project.copy_found, and nothing
				// else is registered under a name it doesn't take.
				...(copy === undefined && !named ? {} : { copy: copy ?? "fork" }),
				...((copy === "fork" || named) && options.name !== undefined ? { name: options.name } : {}),
			});
			// A folder that isn't a copy at all: --name alone was a mistake of flags. Every other refusal (a moved
			// folder, an attached one, a bad name) keeps core's message and next step.
			if (
				named &&
				!outcome.ok &&
				outcome.error.code === "invalid_input" &&
				outcome.error.details?.["reason"] === "none"
			) {
				return cli.usage(
					"--name goes with --init, or with a fork in a copy of a registered project.",
				);
			}
			// A copy (ADR 0034): --fork reads the copy's revision first; with neither flag, a person is asked.
			if (!outcome.ok && outcome.error.code === "project.copy_found") {
				const { details } = outcome.error;
				if (copy === "fork") outcome = await fork(details?.revision);
				else if ((copy === undefined || named) && terminal(cli)) {
					const answer = await askCopy(cli, outcome.error);
					if (answer === "attach" && named) {
						return cli.usage(
							"--name is a fork's new name, so it doesn't go with attaching. Nothing was changed.",
						);
					}
					if (answer === "attach")
						outcome = await cli.io.api.addProject({ ...base, copy: "attach" });
					else if (answer === "fork") outcome = await fork(details?.revision);
				}
			}
			cli.report("project.add", outcome, (value, here) => human.addResult(value, here));
		});

	project
		.command("detach [path]")
		.description(
			"stop a folder attached as another checkout from reaching its project's queue (default: here); no file changes",
		)
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.detach";
			const { project: flag } = command.optsWithGlobals<{ project?: string }>();
			if (flag !== undefined) {
				return cli.usage("project detach takes a checkout's path, not --project.");
			}
			const outcome = await cli.io.api.detachCheckout({
				cwd: cli.io.cwd,
				...(path === undefined ? {} : { path }),
				...byActor(cli),
			});
			cli.report("project.detach", outcome, (value, here) => human.detachResult(value, here));
		});

	registerCreate(cli, project);

	project
		.command("relocate [path]")
		.description(
			"after moving or renaming a project's folder: point its registration at the folder (default: here)",
		)
		.option(
			"--accept-differences",
			"in an attached checkout whose .shipfr/ differs: make this checkout's files the queue",
		)
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.relocate";
			const { project: flag, acceptDifferences } = command.optsWithGlobals<{
				project?: string;
				acceptDifferences?: true;
			}>();
			if (flag !== undefined) {
				return cli.usage("project relocate takes a path, not --project.");
			}
			const input = {
				cwd: cli.io.cwd,
				...(path === undefined ? {} : { path }),
				...byActor(cli),
			};
			let outcome = await cli.io.api.relocateProject({
				...input,
				...(acceptDifferences === true ? { accept_differences: true } : {}),
			});
			// Moving the queue into an attached checkout that differs needs a person's yes (ADR 0034).
			if (
				!outcome.ok &&
				outcome.error.code === "conflict.checkout_differs" &&
				terminal(cli) &&
				(await confirmDifferences(cli, outcome.error))
			) {
				outcome = await cli.io.api.relocateProject({ ...input, accept_differences: true });
			}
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
				human.projectList(human.readable(value), here),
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

	// `project check` (ADR 0037, call 3): every file of a folder judged against the file format, for a tool's author as
	// much as for a person. It runs in this process and reads only: no registration, index, service or lock, and
	// nothing changes in the project or the data folder.
	project
		.command("check [folder]")
		.description(
			"check every file of a project folder against the file format, registered or not (default: the project here); reads only, and changes nothing in the project or the data folder",
		)
		.action(async (folder: string | undefined, _options: unknown, command: Command) => {
			cli.ran = "project.check";
			const { project: flag } = command.optsWithGlobals<{ project?: string }>();
			if (flag !== undefined) {
				return cli.usage("project check takes a folder, not --project.");
			}
			const outcome = await cli.io.checkProject({
				cwd: cli.io.cwd,
				...(folder === undefined ? {} : { path: folder }),
			});
			if (!outcome.ok) return cli.fail("project.check", outcome.error);
			const check = outcome.value;
			if (check.counts.errors === 0) {
				return cli.report("project.check", outcome, (value, here) =>
					human.projectCheck(value, here),
				);
			}
			// Any error is validation.failed (exit 5), with the whole check in its details, as `data` would hold it.
			if (!cli.json) cli.io.stdout.write(human.projectCheck(check, cli.ctx));
			const { invalid, errors } = check.counts;
			cli.fail("project.check", {
				code: "validation.failed",
				message:
					invalid > 0
						? `${invalid} ${invalid === 1 ? "file is" : "files are"} invalid; nothing was changed.`
						: `${errors} ${errors === 1 ? "error" : "errors"} found; nothing was changed.`,
				hint: cli.json
					? "Each file and its diagnostics are in error.details.files: fix each error, then run `shipfr project check` again."
					: "Fix each error listed above, then run `shipfr project check` again.",
				details: { ...check },
			});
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

/** Standard input and output are a terminal, and the output isn't JSON: a person is there to answer. */
function terminal(cli: Runner): boolean {
	const { io } = cli;
	return (
		!cli.json &&
		io.stdin.isTTY === true &&
		io.stdout.isTTY === true &&
		io.stdin.readLine !== undefined
	);
}

/** Asks whether a copy is another checkout or a fork (ADR 0034); null when the person answers neither. */
async function askCopy(cli: Runner, error: ShipfrError): Promise<"attach" | "fork" | null> {
	cli.io.stdout.write(human.copyQuestion(error, cli.ctx));
	const answer = ((await cli.io.stdin.readLine?.()) ?? "").trim().toLowerCase();
	if (answer === "1" || answer === "attach") return "attach";
	if (answer === "2" || answer === "fork") return "fork";
	return null;
}

/** Asks whether to make an attached checkout's differing files the queue (ADR 0034). */
async function confirmDifferences(cli: Runner, error: ShipfrError): Promise<boolean> {
	cli.io.stdout.write(human.differencesQuestion(error, cli.ctx));
	const answer = (await cli.io.stdin.readLine?.()) ?? null;
	return answer !== null && /^\s*y(es)?\s*$/i.test(answer);
}
