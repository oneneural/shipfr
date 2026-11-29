import type { Outcome, ProjectDetail, Scope, ShipfrError } from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";
import { isInside } from "./paths.ts";
import { checkOldPath, folderProject, movedError } from "./placement.ts";
import type { ContentReader } from "./ports.ts";

const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ANY_CASE = /^[A-Za-z][A-Za-z0-9]{1,9}$/;

/**
 * Finds the project a command works on (SHIP-44).
 *
 * - `--project` names a UID, a key (case-insensitive) or a path. A key that matches no project is tried as a path.
 * - Without it, the project the current directory is in: the nearest folder at or above it holding
 *   `.shipfr/project.md`, when that folder is registered. A project registered at another path (moved or copied) is
 *   `conflict.project_moved`.
 */
export async function resolveProject(
	scope: Scope,
	projects: readonly ProjectDetail[],
	content: ContentReader,
): Promise<Outcome<ProjectDetail>> {
	const { cwd, project: ref } = scope;
	if (ref !== undefined) {
		if (UID_ANY_CASE.test(ref)) {
			const found = projects.find((p) => p.uid === ref.toLowerCase());
			return found === undefined
				? failure("not_found.project", `No registered project has the UID ${ref}.`, {
						hint: "Run `shipfr project list` to see the registered projects.",
					})
				: success(found);
		}
		if (KEY_ANY_CASE.test(ref)) {
			const matches = projects.filter((p) => p.key?.toUpperCase() === ref.toUpperCase());
			if (matches.length === 1 && matches[0] !== undefined) return success(matches[0]);
			if (matches.length > 1) {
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
		}
		const folder = await content.resolveDirectory(cwd, ref);
		const found = folder === null ? null : await inFolder(projects, folder, content);
		if (found?.kind === "project") return success(found.project);
		if (found?.kind === "moved") return { ok: false, error: found.error };
		return failure(
			"not_found.project",
			`No registered project matches "${ref}" (a key, a UID or a path).`,
			{
				hint:
					found?.kind === "unregistered"
						? `${found.root} holds a project that is not registered: run \`shipfr project add\` there.`
						: "Run `shipfr project list` to see the registered projects.",
				details: { ref },
			},
		);
	}

	const folder = await content.resolveDirectory(cwd, ".");
	const found = folder === null ? null : await inFolder(projects, folder, content);
	if (found?.kind === "project") return success(found.project);
	if (found?.kind === "moved") return { ok: false, error: found.error };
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

/** What a folder is in: a registered project, a project registered elsewhere, an unregistered project, or none (null). */
type InFolder =
	| { readonly kind: "project"; readonly project: ProjectDetail }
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
 * a copy, or can't tell); otherwise it is unregistered, even inside another registered project's folder.
 */
async function inFolder(
	projects: readonly ProjectDetail[],
	folder: string,
	content: ContentReader,
): Promise<InFolder | null> {
	const registered = deepestContaining(projects, folder);
	const root = await content.findProjectRoot(folder);
	// A registered root at or below the nearest descriptor is the project, also when its own descriptor is missing or
	// broken now (it is shown with its problems).
	if (registered !== undefined && (root === null || isInside(root, registered.path))) {
		return { kind: "project", project: registered };
	}
	if (root === null) return null;
	const project = await folderProject(content, root);
	const entry = project === null ? undefined : projects.find((p) => p.uid === project.uid);
	if (project !== null && entry !== undefined) {
		const old = await checkOldPath(content, entry, root);
		return { kind: "moved", error: movedError(project, entry, root, old) };
	}
	return registered === undefined
		? { kind: "unregistered", root }
		: { kind: "unregistered", root, inside: registered };
}

function deepestContaining(
	projects: readonly ProjectDetail[],
	folder: string,
): ProjectDetail | undefined {
	return projects
		.filter((p) => isInside(p.path, folder))
		.sort((a, b) => b.path.length - a.path.length)[0];
}
