import {
	EXECUTION_CONTROLS,
	EXECUTION_ISOLATIONS,
	type ExecutionControl,
	type ExecutionIsolation,
	type ExecutionRunnerInput,
	type ExecutionWorkspaceInput,
	parseControls,
	runnerFromEnvironment,
} from "@shipfr/contracts";
import type { Command } from "commander";
import { collect, type Runner } from "../runner.ts";

// What runs an attempt and where it works (ADR 0030): the runner flags on the commands that start one, and the place
// flags on those that record where it is. Core checks every value; the CLI only refuses what it can't send.

export interface RunnerOptions {
	readonly runner?: string;
	readonly runnerInstance?: string;
	readonly controls?: string;
}

export interface DispatchOptions {
	readonly dispatchKey?: string;
	readonly retryOf?: string;
}

export interface PlaceOptions {
	readonly folder?: string;
	readonly isolation?: string;
	readonly worktreeName?: string;
	readonly repository?: string;
	readonly branch?: string;
	readonly path?: string[];
}

/** `--runner`, `--runner-instance` and `--controls`, on a command that starts an attempt. */
export function runnerOptions(command: Command): Command {
	return command
		.option(
			"--runner <name>",
			"what runs the attempt, recorded on it (with --start; default: SHIPFR_RUNNER, else none)",
		)
		.option(
			"--runner-instance <id>",
			"which of the runner's instances, such as its job or pane (default: SHIPFR_RUNNER_INSTANCE)",
		)
		.option(
			"--controls <list>",
			`the controls the runner acts on: ${EXECUTION_CONTROLS.join(", ")} or none, comma-separated (default: SHIPFR_RUNNER_CONTROLS, else none)`,
		);
}

/** `--dispatch-key` and `--retry-of`, on a command that starts an attempt (ADR 0030). */
export function dispatchOptions(command: Command): Command {
	return command
		.option(
			"--dispatch-key <key>",
			"name the attempt for good: a start with a key an attempt has returns that attempt and starts nothing (with --start)",
		)
		.option(
			"--retry-of <execution>",
			"the attempt this one retries, such as ATL-44-e1: an earlier attempt at the same issue (with --start)",
		);
}

/** The dispatch key and `retry_of` to send; core checks them. */
export function dispatchOf(options: DispatchOptions): { dispatch_key?: string; retry_of?: string } {
	return {
		...(options.dispatchKey === undefined ? {} : { dispatch_key: options.dispatchKey }),
		...(options.retryOf === undefined ? {} : { retry_of: options.retryOf }),
	};
}

/**
 * The told place: `--isolation`, `--worktree-name`, `--repository` and `--path`, and `--branch` ("told"), unless the
 * command has a `--branch` of its own ("own"): that one joins a told place only beside another of these flags.
 * `--folder` names the folder whose Git is read, when it isn't the one the command runs in.
 */
export function placeOptions(command: Command, branch: "own" | "told"): Command {
	command
		.option(
			"--folder <path>",
			"read where the work is from the Git of this folder, an absolute path (default: the current folder)",
		)
		.option(
			"--isolation <kind>",
			`tell how the work is kept apart, for a sandbox ShipFR can't read: ${EXECUTION_ISOLATIONS.join(", ")}`,
		)
		.option("--worktree-name <name>", "tell the worktree's name (never a path)")
		.option("--repository <key>", "tell the repository: a key of the project's repositories")
		.option(
			"--path <path>",
			"tell a changed path, relative to the repository; repeat for more",
			collect,
			[],
		);
	if (branch === "told") command.option("--branch <name>", "tell the branch the work is on");
	return command;
}

/**
 * The runner to send: the flags, else the environment (checked as `mcp start` checks it, naming the variable), else
 * none. A string is a usage error.
 */
export function runnerOf(
	cli: Runner,
	options: RunnerOptions,
): { runner?: ExecutionRunnerInput } | string {
	if (options.runner === undefined) {
		if (options.runnerInstance !== undefined || options.controls !== undefined) {
			return "--runner-instance and --controls go with --runner.";
		}
		const named = runnerFromEnvironment(cli.io.env);
		if (!named.ok) return named.message;
		return named.runner === null ? {} : { runner: named.runner };
	}
	let controls: ExecutionControl[] | undefined;
	if (options.controls !== undefined) {
		const parsed = parseControls(options.controls);
		if (parsed === null) {
			return `--controls takes ${EXECUTION_CONTROLS.join(", ")} or none, comma-separated, such as --controls cancel,retry.`;
		}
		controls = parsed;
	}
	return {
		runner: {
			name: options.runner,
			...(options.runnerInstance === undefined ? {} : { instance: options.runnerInstance }),
			...(controls === undefined ? {} : { controls }),
		},
	};
}

/**
 * The place to send: a told workspace from the place flags, and the folder. `branch` says whether the command's
 * `--branch` tells the place by itself ("told") or only beside another place flag ("own"). A string is a usage error.
 */
export function placeOf(
	options: PlaceOptions,
	branch: "own" | "told",
): { workspace?: ExecutionWorkspaceInput; folder?: string } | string {
	const paths = options.path ?? [];
	const told =
		options.isolation !== undefined ||
		options.worktreeName !== undefined ||
		options.repository !== undefined ||
		paths.length > 0 ||
		(branch === "told" && options.branch !== undefined);
	if (
		options.isolation !== undefined &&
		!EXECUTION_ISOLATIONS.includes(options.isolation as ExecutionIsolation)
	) {
		return `--isolation takes ${EXECUTION_ISOLATIONS.join(", ")}, such as --isolation container.`;
	}
	const workspace: ExecutionWorkspaceInput = {
		...(options.repository === undefined ? {} : { repository: options.repository }),
		...(options.branch === undefined ? {} : { branch: options.branch }),
		...(options.worktreeName === undefined ? {} : { worktree: options.worktreeName }),
		...(options.isolation === undefined
			? {}
			: { isolation: options.isolation as ExecutionIsolation }),
		...(paths.length === 0 ? {} : { paths }),
	};
	return {
		...(told ? { workspace } : {}),
		...(options.folder === undefined ? {} : { folder: options.folder }),
	};
}
