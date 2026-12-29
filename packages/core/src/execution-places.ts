import {
	type Diagnostic,
	EXECUTION_CONTROLS,
	EXECUTION_ISOLATIONS,
	EXECUTION_RUNNER_INSTANCE_MAX,
	EXECUTION_RUNNER_NAME_MAX,
	EXECUTION_WORKSPACE_PATHS_MAX,
	type ExecutionControl,
	type ExecutionIsolation,
	type ExecutionRunner,
	type ExecutionWorkspaceInput,
	NO_CALLER_FOLDER,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import type { NestedMapping, NewExecutionEntry } from "@shipfr/markdown";
import { cloneGapText } from "./clone-gap.ts";
import { branchProblem, pathProblem } from "./git-links.ts";
import { failure, success } from "./outcome.ts";
import type { CheckoutRead, ExecutionMachinePlace, GitReader, MachinePaths } from "./ports.ts";
import { normalizeRemote } from "./repositories.ts";
import { isSingleLine, RUNNER_NAME } from "./values.ts";

/**
 * Where an attempt works and what runs it (ADR 0030). The runner is checked and written in the execution's
 * frontmatter when it starts; the workspace is read from local Git before the project lock, or taken as told, and
 * written under the lock as a `## Workspace <n>` entry, its repository and isolation matched against the project's
 * repository bindings. Nothing here reaches the network, and no machine path is ever written.
 */

/** A worktree's name as told: letters, digits, `.`, `_` and `-`, at most 100 characters. */
const WORKTREE_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** A repository key, as the descriptor's `repositories` have it (ADR 0016). */
const REPOSITORY_KEY = /^[a-z][a-z0-9-]{1,31}$/;

/** The runner a start names, checked (ADR 0030); null when none is given. */
export function parseRunner(given: unknown): Outcome<ExecutionRunner | null> {
	if (given === undefined || given === null) return success(null);
	if (typeof given !== "object" || Array.isArray(given)) {
		return invalid(
			"runner",
			"runner is a mapping with name, and optionally instance and controls.",
		);
	}
	const unknown = Object.keys(given).filter(
		(key) => key !== "name" && key !== "instance" && key !== "controls",
	);
	if (unknown.length > 0) {
		return invalid(
			"runner",
			`A runner has name, instance and controls, not ${unknown.map((key) => JSON.stringify(key)).join(", ")}.`,
		);
	}
	const { name, instance, controls } = given as Record<string, unknown>;
	if (typeof name !== "string" || !RUNNER_NAME.test(name)) {
		return invalid(
			"runner.name",
			`${JSON.stringify(name ?? null)} is not a runner name: a lowercase letter, then up to ${EXECUTION_RUNNER_NAME_MAX - 1} lowercase letters, digits and hyphens, such as herdr.`,
		);
	}
	if (
		instance !== undefined &&
		(typeof instance !== "string" ||
			!isSingleLine(instance) ||
			instance.length > EXECUTION_RUNNER_INSTANCE_MAX)
	) {
		return invalid(
			"runner.instance",
			`A runner's instance is one line of 1 to ${EXECUTION_RUNNER_INSTANCE_MAX} characters.`,
		);
	}
	const list: ExecutionControl[] = [];
	if (controls !== undefined) {
		if (!Array.isArray(controls)) {
			return invalid("runner.controls", "controls is a list of cancel and retry.");
		}
		for (const item of controls) {
			if (!(EXECUTION_CONTROLS as readonly unknown[]).includes(item)) {
				return invalid(
					"runner.controls",
					`${JSON.stringify(item)} is not a control: a runner acts on ${EXECUTION_CONTROLS.join(" and ")}.`,
				);
			}
			if (!list.includes(item as ExecutionControl)) list.push(item as ExecutionControl);
		}
	}
	// Written in ADR 0030's order, whatever order they were given in.
	const ordered = EXECUTION_CONTROLS.filter((control) => list.includes(control));
	return success({
		name,
		instance: typeof instance === "string" ? instance : null,
		controls: ordered,
	});
}

/** The `runner` frontmatter mapping (ADR 0030): `controls` is left out when the runner acts on none. */
export function runnerMapping(runner: ExecutionRunner): NestedMapping {
	return {
		name: runner.name,
		...(runner.instance === null ? {} : { instance: runner.instance }),
		...(runner.controls.length === 0 ? {} : { controls: [...runner.controls] }),
	};
}

/** A workspace as told, checked: every value but the repository, which is matched under the lock. */
interface ToldWorkspace {
	readonly repository: string | null;
	readonly branch: string | null;
	readonly worktree: string | null;
	readonly isolation: ExecutionIsolation | null;
	readonly paths: readonly string[];
}

/** What a start, post or submit knows of the workspace before the lock (ADR 0030). */
export type PlaceRead =
	/** Nothing to write: no checkout to read, and nothing told. */
	| { readonly kind: "none"; readonly warnings: readonly Diagnostic[] }
	| {
			readonly kind: "checkout";
			readonly read: Extract<CheckoutRead, { kind: "checkout" }>;
			/** Whether the caller named the folder (`folder`), rather than it being the caller's own. */
			readonly named: boolean;
			readonly warnings: readonly Diagnostic[];
	  }
	| {
			readonly kind: "told";
			readonly told: ToldWorkspace;
			readonly warnings: readonly Diagnostic[];
	  };

const NOTHING: PlaceRead = { kind: "none", warnings: [] };

/**
 * Reads or takes the attempt's workspace, before the project lock (ADR 0030). A told workspace is checked and kept;
 * otherwise, when `read` says so, the checkout holding the folder (`folder`, else the caller's) is read through the
 * store's Git reader. Outside a work tree or without Git there is nothing to write and nothing fails: only an
 * explicit `checkout` warns `execution.no_checkout`.
 */
export async function readPlace(
	git: GitReader,
	paths: MachinePaths,
	callerFolder: string,
	input: {
		readonly workspace?: ExecutionWorkspaceInput | undefined;
		readonly folder?: string | undefined;
		/** `start` and `submit` read the checkout unless told; a post reads it only with `checkout`. */
		readonly read: "always" | "checkout" | "never";
		readonly checkout?: boolean | undefined;
	},
): Promise<Outcome<PlaceRead>> {
	if (input.checkout !== undefined && typeof input.checkout !== "boolean") {
		return invalid("checkout", "checkout must be true or false.");
	}
	if (input.folder !== undefined) {
		if (
			typeof input.folder !== "string" ||
			!paths.absolute(input.folder) ||
			!isSingleLine(input.folder)
		) {
			return invalid("folder", "folder is an absolute path on this machine, one line.");
		}
	}
	if (input.workspace !== undefined) {
		if (input.checkout === true) {
			return invalid(
				"checkout",
				"A workspace is either told or read from the checkout, not both.",
				"Leave out checkout to record the workspace as told.",
			);
		}
		const told = parseWorkspace(input.workspace);
		if (!told.ok) return told;
		return success({ kind: "told", told: told.value, warnings: [] });
	}
	const explicit = input.checkout === true;
	if (input.read === "never" || (input.read === "checkout" && !explicit)) return success(NOTHING);
	const folder = input.folder ?? callerFolder;
	// A caller on another machine has no checkout here to read.
	if (folder === NO_CALLER_FOLDER) return success(NOTHING);
	const read = await git.checkout(folder, null);
	if (read.kind === "checkout") {
		// A diff that failed leaves the entry without Base and Paths: the caller hears why.
		const warnings: Diagnostic[] =
			read.diffFailed === undefined
				? []
				: [
						{
							code: "execution.diff_unavailable",
							severity: "warning",
							message: `Git couldn't compare ${read.root} with its base (${read.gap === undefined ? read.diffFailed : cloneGapText(read.gap, "git diff --name-only origin/HEAD...HEAD")}), so its Workspace entry has no Base and no changed paths.`,
						},
					];
		return success({ kind: "checkout", read, named: input.folder !== undefined, warnings });
	}
	if (!explicit) return success(NOTHING);
	return success({
		kind: "none",
		warnings: [
			{
				code: "execution.no_checkout",
				severity: "warning",
				message:
					read.kind === "unavailable"
						? `Git can't read the checkout at ${folder} (${read.message}), so no Workspace entry was written.`
						: `${folder} is not in a Git work tree, so no Workspace entry was written.`,
			},
		],
	});
}

/**
 * Where a place says the attempt works on this machine (ADR 0030), for the runtime store: the work tree's absolute
 * path and common Git directory when read from Git, null when told (it works somewhere this machine can't name).
 */
export function machinePlaceOf(place: PlaceRead): ExecutionMachinePlace | null {
	return place.kind === "checkout"
		? { worktreePath: place.read.root, commonDir: place.read.commonDir }
		: null;
}

/** A told workspace's values, each checked (ADR 0030). */
function parseWorkspace(given: unknown): Outcome<ToldWorkspace> {
	if (given === null || typeof given !== "object" || Array.isArray(given)) {
		return invalid(
			"workspace",
			"workspace is a mapping of repository, branch, worktree, isolation and paths.",
		);
	}
	const { repository, branch, worktree, isolation, paths } = given as Record<string, unknown>;
	if (
		repository !== undefined &&
		(typeof repository !== "string" || !REPOSITORY_KEY.test(repository))
	) {
		return invalid(
			"workspace.repository",
			"repository is a key of the project's repositories, such as shipfr.",
		);
	}
	if (branch !== undefined) {
		const problem = typeof branch === "string" ? branchProblem(branch) : "it is not a string";
		if (problem !== null) {
			return invalid(
				"workspace.branch",
				`${JSON.stringify(branch)} can't be a branch: ${problem}.`,
			);
		}
	}
	if (worktree !== undefined && (typeof worktree !== "string" || !WORKTREE_NAME.test(worktree))) {
		return invalid(
			"workspace.worktree",
			"worktree is a name, not a path: 1 to 100 letters, digits, ., _ and -.",
		);
	}
	if (
		isolation !== undefined &&
		!(EXECUTION_ISOLATIONS as readonly unknown[]).includes(isolation)
	) {
		return invalid(
			"workspace.isolation",
			`${JSON.stringify(isolation)} is not an isolation: one of ${EXECUTION_ISOLATIONS.join(", ")}.`,
		);
	}
	const kept: string[] = [];
	if (paths !== undefined) {
		if (!Array.isArray(paths)) return invalid("workspace.paths", "paths is a list of paths.");
		if (paths.length > EXECUTION_WORKSPACE_PATHS_MAX) {
			return invalid(
				"workspace.paths",
				`At most ${EXECUTION_WORKSPACE_PATHS_MAX} paths can be told; ${paths.length} were.`,
			);
		}
		for (const path of paths) {
			const problem = typeof path === "string" ? pathProblem(path) : "it is not a string";
			if (problem !== null) {
				return invalid("workspace.paths", `${JSON.stringify(path)} can't be recorded: ${problem}.`);
			}
			if (!kept.includes(path as string)) kept.push(path as string);
		}
	}
	const values = [repository, branch, worktree, isolation].filter((value) => value !== undefined);
	if (values.length === 0 && kept.length === 0) {
		return invalid(
			"workspace",
			"A told workspace names at least one of repository, branch, worktree, isolation or paths.",
		);
	}
	return success({
		repository: (repository as string | undefined) ?? null,
		branch: (branch as string | undefined) ?? null,
		worktree: (worktree as string | undefined) ?? null,
		isolation: (isolation as ExecutionIsolation | undefined) ?? null,
		paths: kept,
	});
}

/**
 * The Workspace entry a place gives (ADR 0030), numbered `n`, at `at`; null when there is nothing to write. Read
 * from Git, the repository is the binding whose common Git directory is the checkout's, else the one repository with
 * its `origin` remote; the isolation is `shared` in the bound checkout itself, `worktree` in another work tree of a
 * bound repository, `clone` in a clone known only by its remote. A told repository must be one of the project's.
 */
export function workspaceEntry(
	place: PlaceRead,
	project: ProjectDetail,
	n: number,
	at: string,
): Outcome<NewExecutionEntry | null> {
	if (place.kind === "none") return success(null);
	const repositories = project.repositories ?? [];
	const facts: [string, string][] = [["At", at]];
	const fact = (label: string, value: string | null): void => {
		if (value !== null && value !== "") facts.push([label, value]);
	};
	if (place.kind === "told") {
		const { told } = place;
		if (told.repository !== null && !repositories.some((item) => item.key === told.repository)) {
			const keys = repositories.map((item) => item.key);
			return invalid(
				"workspace.repository",
				`The project has no repository with the key ${told.repository}.`,
				keys.length === 0
					? "The project binds no repository: leave the repository out."
					: `Use one of: ${keys.join(", ")}.`,
			);
		}
		fact("Repository", told.repository);
		fact("Branch", told.branch);
		fact("Worktree", told.worktree);
		fact("Isolation", told.isolation);
		fact("Source", "told");
		return success(entryOf(n, facts, told.paths));
	}
	const { read } = place;
	const bound = repositories.find((item) => item.local?.common_dir === read.commonDir);
	const remote = read.origin === null ? null : normalizeRemote(read.origin);
	const byRemote =
		bound === undefined && remote !== null
			? repositories.filter((item) => item.remote === remote)
			: [];
	const repository = bound ?? (byRemote.length === 1 ? byRemote[0] : undefined);
	const isolation: ExecutionIsolation | null =
		bound !== undefined
			? bound.local?.path === read.root
				? "shared"
				: "worktree"
			: repository !== undefined
				? "clone"
				: null;
	// The name Git gives a linked worktree follows the told rule, or is left out (ADR 0030).
	const named = read.gitDir === read.commonDir ? "main" : lastPart(read.gitDir);
	const worktree = WORKTREE_NAME.test(named) ? named : null;
	const branch = read.branch !== null && branchProblem(read.branch) === null ? read.branch : null;
	fact("Repository", repository?.key ?? null);
	fact("Branch", branch);
	fact("Head", read.head);
	const kept = keepPaths(read.paths ?? []);
	fact("Base", read.paths === null ? null : read.base);
	fact("Worktree", worktree);
	fact("Isolation", isolation);
	fact("Source", "checkout");
	if (kept.truncated > 0) fact("Paths truncated", String(kept.truncated));
	return success(entryOf(n, facts, kept.paths));
}

function entryOf(
	n: number,
	facts: readonly (readonly [string, string])[],
	paths: readonly string[],
) {
	return {
		heading: `Workspace ${n}`,
		facts,
		...(paths.length === 0
			? {}
			: { fields: [["Paths", paths.map((path) => `- ${path}`).join("\n")] as const] }),
	};
}

/** Paths Git printed, as a Workspace entry keeps them: valid ones, each once, at most 500; the rest counted. */
function keepPaths(paths: readonly string[]): { paths: string[]; truncated: number } {
	const kept: string[] = [];
	const seen = new Set<string>();
	let truncated = 0;
	for (const path of paths) {
		if (pathProblem(path) !== null || seen.has(path)) continue;
		seen.add(path);
		if (kept.length < EXECUTION_WORKSPACE_PATHS_MAX) kept.push(path);
		else truncated++;
	}
	return { paths: kept, truncated };
}

/** The last part of a path, `wt17` for `/repo/.git/worktrees/wt17`. */
function lastPart(path: string): string {
	const parts = path.split(/[\\/]/).filter((part) => part !== "");
	return parts.at(-1) ?? path;
}

function invalid<T>(field: string, message: string, hint?: string): Outcome<T> {
	return failure("invalid_input", message, {
		...(hint === undefined ? {} : { hint }),
		details: { field },
	});
}
