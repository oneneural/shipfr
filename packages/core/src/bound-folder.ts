import type { BindingRoute, Outcome, ProjectDetail } from "@shipfr/contracts";
import { failure } from "./outcome.ts";
import type { GitReader, MachinePaths } from "./ports.ts";
import { normalizeRemote } from "./repositories.ts";

// Resolution rules 4 and 5 of ADR 0016: a folder no descriptor and no worktree rule places reaches the project that
// binds its repository; a folder that reaches none is told how to bind it.

/** A folder's project through a binding, with the route; or `scope.ambiguous` for two equal bindings. */
export type BoundFolder =
	| { readonly kind: "project"; readonly project: ProjectDetail; readonly binding: BindingRoute }
	| { readonly kind: "ambiguous"; readonly outcome: Outcome<never> };

/**
 * Rule 4: the folder is in a Git work tree whose common Git directory is a binding's, and inside that work tree's
 * `path_base`; the longest `path_base` wins. Only bindings the descriptor still lists count (a project's
 * `repositories` hold only those). Git is asked only when some project is bound on this machine.
 */
export async function inBinding(
	projects: readonly ProjectDetail[],
	folder: string,
	git: GitReader,
	paths: MachinePaths,
): Promise<BoundFolder | null> {
	const bound = projects.filter((project) =>
		(project.repositories ?? []).some((repository) => repository.local !== null),
	);
	if (bound.length === 0) return null;
	const here = await git.inspect(folder);
	if (here.kind !== "worktree") return null;

	const matches: { project: ProjectDetail; binding: BindingRoute; depth: number }[] = [];
	for (const project of bound) {
		for (const repository of project.repositories ?? []) {
			if (repository.local?.common_dir !== here.commonDir) continue;
			const base =
				repository.path_base === null ? here.root : paths.join(here.root, repository.path_base);
			if (!paths.inside(base, folder)) continue;
			matches.push({
				project,
				binding: { key: repository.key, path_base: repository.path_base, root: here.root },
				depth: repository.path_base === null ? 0 : repository.path_base.split("/").length,
			});
		}
	}
	if (matches.length === 0) return null;
	const deepest = Math.max(...matches.map((match) => match.depth));
	const best = matches.filter((match) => match.depth === deepest);
	const projectsOf = [...new Set(best.map((match) => match.project))];
	const first = best[0];
	if (projectsOf.length === 1 && first !== undefined) {
		return { kind: "project", project: first.project, binding: first.binding };
	}
	return {
		kind: "ambiguous",
		outcome: failure(
			"scope.ambiguous",
			`${folder} is in a repository ${projectsOf.length} projects bind with the same path_base: ${projectsOf.map((p) => p.key ?? p.path).join(", ")}.`,
			{
				hint: "Pass --project, and remove one of the bindings with `shipfr project unbind --local <key> --project <KEY>`.",
				details: {
					candidates: projectsOf.map(({ uid, key, name, path }) => ({ uid, key, name, path })),
				},
			},
		),
	};
}

/** What rule 5 adds to `scope.no_project` for a folder in a Git repository: the bind hint, and the exact command. */
export interface BindHint {
	readonly hint: string;
	/** The exact `project bind` command, when the folder's `origin` is a remote a descriptor lists unbound here. */
	readonly bind?: string;
}

/**
 * Rule 5's hint, for a folder in a Git work tree that reaches no project: its repository is bound by no project
 * here. `origin` is asked only when some project lists a repository with a remote; when it matches one, the hint is
 * that exact command (a clone on a new machine, or a second clone, whose bind replaces this machine's half). Null
 * outside Git.
 */
export async function bindHint(
	projects: readonly ProjectDetail[],
	folder: string,
	git: GitReader,
): Promise<BindHint | null> {
	const here = await git.inspect(folder);
	if (here.kind !== "worktree") return null;
	const listed = projects.flatMap((project) =>
		(project.repositories ?? [])
			.filter((repository) => repository.remote !== null)
			.map((repository) => ({ project, repository })),
	);
	if (listed.length > 0) {
		const url = await git.origin(folder);
		const remote = url === null ? null : normalizeRemote(url);
		const match = listed.find(({ repository }) => repository.remote === remote);
		if (match !== undefined) {
			const ref = match.project.key ?? match.project.path;
			const command = `shipfr project bind --project ${ref} --key ${match.repository.key}`;
			return {
				hint: `This repository's origin is ${remote}, which ${ref} lists as \`${match.repository.key}\`, but this clone isn't bound: run \`${command}\` here.`,
				bind: command,
			};
		}
	}
	return {
		hint: "To reach a project from this repository and its worktrees, bind it: `shipfr project bind --project <KEY>`. Or pass --project.",
	};
}
