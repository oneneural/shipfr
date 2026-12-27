import {
	NO_CALLER_FOLDER,
	type Outcome,
	type ProjectDetail,
	type Scope,
	type ShipfrError,
} from "@shipfr/contracts";
import { bindHint, inBinding } from "./bound-folder.ts";
import { descriptorLinkedOut } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import { pathsOf } from "./paths.ts";
import { checkOldPath, folderProject, movedError } from "./placement.ts";
import type { ContentReader, GitReader, MachinePaths } from "./ports.ts";
import { copyIn, otherWorktree } from "./worktree.ts";

const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ANY_CASE = /^[A-Za-z][A-Za-z0-9]{1,9}$/;

/**
 * Finds the project a command works on (SHIP-44).
 *
 * - `--project` names a UID, a key (case-insensitive) or a path. A key that matches no project is tried as a path.
 * - Without it, the project the current directory is in: the nearest folder at or above it holding
 *   `.shipfr/project.md`, when that folder is registered. A project registered at another path (moved or copied) is
 *   `conflict.project_moved`.
 * - A folder in another Git worktree of a registered checkout's repository is that project (ADR 0008); the outcome's
 *   `worktree` is the root of the worktree it ran in.
 * - A folder in a checkout attached to a registered project, whose descriptor still has that project's UID, is that
 *   project (ADR 0034); the outcome's `checkout` is the attached folder.
 * - Otherwise a folder in a repository a project binds, inside its `path_base`, is that project (ADR 0016); the
 *   outcome's `binding` names the binding and the work tree. A folder in Git that reaches none is told to bind it.
 * - A caller with no folder here (`NO_CALLER_FOLDER`) finds a project by its UID or key only. Anything else gets one
 *   answer, made without touching the disk, so it never tells which folders this machine has.
 */
export async function resolveProject(
	scope: Scope,
	projects: readonly ProjectDetail[],
	content: ContentReader,
	git: GitReader,
): Promise<Outcome<ProjectDetail>> {
	const { cwd, project: ref } = scope;
	const named = ref === undefined ? null : byName(projects, ref);
	if (named !== null) return named;
	if (cwd === NO_CALLER_FOLDER) {
		return failure("not_found.project", "No registered project has that key or UID.", {
			hint: "From another machine, name a registered project by its key or its UID.",
		});
	}
	if (ref !== undefined) {
		if (UID_ANY_CASE.test(ref)) {
			return failure("not_found.project", `No registered project has the UID ${ref}.`, {
				hint: "Run `shipfr project list` to see the registered projects.",
			});
		}
		const folder = await content.resolveDirectory(cwd, ref);
		const found = folder === null ? null : await inFolder(projects, folder, content, git);
		if (found?.kind === "project") return reached(found);
		if (found?.kind === "moved") return { ok: false, error: found.error };
		// A path names an unavailable project as registered, though its folder is gone (ADR 0013).
		// On Windows `c:\dev\atlas` names the project registered at `C:\dev\atlas` (ADR 0036, call 7).
		const paths = pathsOf(content);
		const gone =
			folder === null
				? projects.find((p) => p.state === "missing" && paths.same(p.path, paths.resolve(cwd, ref)))
				: undefined;
		if (gone !== undefined) return success(gone);
		// A key can't name an unavailable project (its key is in the descriptor): list them, so a person sees the
		// likely one (ADR 0013, call 3).
		const unavailable = projects
			.filter((p) => p.state === "missing")
			.map(({ uid, path }) => ({ uid, path }));
		return failure(
			"not_found.project",
			`No registered project matches "${ref}" (a key, a UID or a path).`,
			{
				hint:
					found?.kind === "unregistered"
						? `${found.root} holds a project that is not registered: run \`shipfr project add\` there.`
						: unavailable.length > 0
							? unavailable.length === 1
								? `The registered project at ${unavailable[0]?.path} is unavailable, so its key can't be read: name it by its UID or path (\`shipfr project list\` shows it).`
								: `${unavailable.length} registered projects are unavailable, so their keys can't be read: ${unavailable.map((p) => p.path).join(", ")}. Name one by its UID or path (\`shipfr project list\` shows them).`
							: "Run `shipfr project list` to see the registered projects.",
				details: unavailable.length > 0 ? { ref, unavailable } : { ref },
			},
		);
	}

	const folder = await content.resolveDirectory(cwd, ".");
	const found = folder === null ? null : await inFolder(projects, folder, content, git);
	if (found?.kind === "project") return reached(found);
	if (found?.kind === "moved") return { ok: false, error: found.error };
	// A nearer descriptor, registered or not, always decides (ADR 0016, call 3): bindings only for a folder in none.
	if (found === null && folder !== null) {
		const bound = await inBinding(projects, folder, git, pathsOf(content));
		if (bound?.kind === "ambiguous") return bound.outcome;
		if (bound?.kind === "project") {
			return { ok: true, value: bound.project, warnings: [], binding: bound.binding };
		}
		const linked = await descriptorLinkedOut<ProjectDetail>(content, folder, "scope.no_project");
		if (linked !== null) return linked;
		const bind = await bindHint(projects, folder, git);
		if (bind !== null) {
			return failure("scope.no_project", `No registered project contains ${cwd}.`, {
				hint: bind.hint,
				details: { cwd, ...(bind.bind === undefined ? {} : { bind: bind.bind }) },
			});
		}
	}
	if (found?.kind === "unregistered" && found.inside !== undefined) {
		return failure(
			"scope.no_project",
			`${cwd} is in the project folder ${found.root}, which is not registered (it is inside ${found.inside.key ?? found.inside.path}'s folder).`,
			{
				hint: `Run \`shipfr project add\` in ${found.root} to register it.`,
				details: { cwd, path: found.root },
			},
		);
	}
	return failure("scope.no_project", `No registered project contains ${cwd}.`, {
		hint:
			found?.kind === "unregistered"
				? `${found.root} holds a project that is not registered: run \`shipfr project add\` there.`
				: "Run the command inside a project folder, pass --project, or register one with `shipfr project add`.",
		details: { cwd },
	});
}

/** The registered project a UID or a key names, or that several have the key; null when none has it. */
function byName(projects: readonly ProjectDetail[], ref: string): Outcome<ProjectDetail> | null {
	if (UID_ANY_CASE.test(ref)) {
		const found = projects.find((p) => p.uid === ref.toLowerCase());
		return found === undefined ? null : success(found);
	}
	if (!KEY_ANY_CASE.test(ref)) return null;
	const matches = projects.filter((p) => p.key?.toUpperCase() === ref.toUpperCase());
	if (matches.length === 1 && matches[0] !== undefined) return success(matches[0]);
	if (matches.length === 0) return null;
	return failure(
		"scope.ambiguous",
		`${matches.length} registered projects use the key ${ref.toUpperCase()}: ${matches.map((p) => p.path).join(", ")}.`,
		{
			hint: "Pass the project's path or UID to --project instead.",
			details: {
				candidates: matches.map(({ uid, key, name, path }) => ({ uid, key, name, path })),
			},
		},
	);
}

function reached(found: Extract<InFolder, { kind: "project" }>): Outcome<ProjectDetail> {
	return {
		ok: true,
		value: found.project,
		warnings: [],
		...(found.worktree === undefined ? {} : { worktree: found.worktree }),
		...(found.checkout === undefined ? {} : { checkout: found.checkout }),
	};
}

/**
 * What a folder is in: a registered project (reached from another worktree when `worktree` is set), a project
 * registered elsewhere, an unregistered project, or none (null).
 */
type InFolder =
	| {
			readonly kind: "project";
			readonly project: ProjectDetail;
			readonly worktree?: string;
			/** The attached checkout the folder is in (ADR 0034). */
			readonly checkout?: string;
	  }
	| { readonly kind: "moved"; readonly error: ShipfrError }
	| {
			readonly kind: "unregistered";
			readonly root: string;
			/** The registered project whose folder holds this root, if any. */
			readonly inside?: ProjectDetail;
	  };

/**
 * The project a folder is in. The nearest `.shipfr/project.md` at or above it wins, like Git: when that root is a
 * registered project's, that project; when its UID is registered at another path, `conflict.project_moved` (moved,
 * a copy, or can't tell); otherwise it is unregistered, even inside another registered project's folder. When none
 * of that finds a registered project, the worktree rules can (`inWorktree`).
 */
async function inFolder(
	projects: readonly ProjectDetail[],
	folder: string,
	content: ContentReader,
	git: GitReader,
): Promise<InFolder | null> {
	const paths = pathsOf(content);
	const registered = deepestContaining(projects, folder, paths);
	const root = await content.findProjectRoot(folder);
	// A registered root at or below the nearest descriptor is the project, also when its own descriptor is missing or
	// broken now (it is shown with its problems).
	if (registered !== undefined && (root === null || paths.inside(root, registered.path))) {
		// A linked worktree can be inside the registered folder and inherit its descriptor.
		if (!paths.same(folder, registered.path)) {
			const here = await git.inspect(folder);
			if (here.kind === "worktree" && (await otherWorktree(git, registered, here)) !== null) {
				return { kind: "project", project: registered, worktree: here.root };
			}
		}
		return { kind: "project", project: registered };
	}
	const project = root === null ? null : await folderProject(content, root);
	const entry = project === null ? undefined : projects.find((p) => p.uid === project.uid);
	// An attached checkout shares the registered checkout's queue (ADR 0034): its descriptor has the project's UID, so
	// one that no longer holds it is skipped and resolves as any folder does.
	if (root !== null && entry !== undefined && !paths.same(entry.path, root)) {
		if ((entry.checkouts ?? []).some((checkout) => paths.same(checkout.path, root))) {
			return { kind: "project", project: entry, checkout: root };
		}
	}
	const other = await inWorktree(projects, folder, root, entry, git, paths);
	if (other !== null) return other;
	if (root === null) return null;
	if (project !== null && entry !== undefined) {
		const old = await checkOldPath(content, entry, root);
		return { kind: "moved", error: movedError(project, entry, root, old) };
	}
	return registered === undefined
		? { kind: "unregistered", root }
		: { kind: "unregistered", root, inside: registered };
}

/**
 * ADR 0008's two rules, for a folder no registered path holds. The folder is a registered project's when it is in
 * another worktree of the same repository and either (1) inside that worktree's copy of the project folder, with no
 * other project's descriptor nearer, or (2) its nearest descriptor (`root`) has the project's UID (the project
 * folder moved within the repository on that branch). Rule 1 needs the repository the registry records; rule 2 also
 * works for an entry that records none, by asking Git about the registered path. Git is asked only when a rule can
 * apply.
 */
async function inWorktree(
	projects: readonly ProjectDetail[],
	folder: string,
	root: string | null,
	byUid: ProjectDetail | undefined,
	git: GitReader,
	paths: MachinePaths,
): Promise<InFolder | null> {
	const recorded = projects.filter((p) => p.git !== null);
	if (byUid === undefined && recorded.length === 0) return null;
	const here = await git.inspect(folder);
	if (here.kind !== "worktree") return null;

	if (byUid !== undefined) {
		const registered = await otherWorktree(git, byUid, here);
		return registered === null ? null : { kind: "project", project: byUid, worktree: here.root };
	}

	let best: { project: ProjectDetail; copy: string } | null = null;
	for (const project of recorded) {
		if (project.git?.common_dir !== here.commonDir) continue;
		const registered = await otherWorktree(git, project, here);
		const copy = registered === null ? null : copyIn(project, registered, here);
		if (copy === null || !paths.inside(copy, folder)) continue;
		if (best === null || copy.length > best.copy.length) best = { project, copy };
	}
	if (best === null) return null;
	// Another project's descriptor nearer the folder wins, as the nearest descriptor always does.
	if (root !== null && !paths.same(root, best.copy) && paths.inside(best.copy, root)) return null;
	return { kind: "project", project: best.project, worktree: here.root };
}

function deepestContaining(
	projects: readonly ProjectDetail[],
	folder: string,
	paths: MachinePaths,
): ProjectDetail | undefined {
	return projects
		.filter((p) => paths.inside(p.path, folder))
		.sort((a, b) => b.path.length - a.path.length)[0];
}
