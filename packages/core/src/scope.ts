import type { Outcome, ProjectDetail, Scope } from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";
import { isInside } from "./paths.ts";
import type { ContentReader } from "./ports.ts";

const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ANY_CASE = /^[A-Za-z][A-Za-z0-9]{1,9}$/;

/**
 * Finds the project a command works on (SHIP-44).
 *
 * - `--project` names a UID, a key (case-insensitive) or a path. A key that matches no project is tried as a path.
 * - Without it, the registered project whose root is the deepest folder containing the current directory.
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
		const found = folder === null ? undefined : deepestContaining(projects, folder);
		if (found !== undefined) return success(found);
		const unregistered = folder === null ? null : await content.findProjectRoot(folder);
		return failure(
			"not_found.project",
			`No registered project matches "${ref}" (a key, a UID or a path).`,
			{
				hint:
					unregistered === null
						? "Run `shipfr project list` to see the registered projects."
						: `${unregistered} holds a project that is not registered: run \`shipfr project add\` there.`,
				details: { ref },
			},
		);
	}

	const folder = await content.resolveDirectory(cwd, ".");
	const found = folder === null ? undefined : deepestContaining(projects, folder);
	if (found !== undefined) return success(found);
	const unregistered = folder === null ? null : await content.findProjectRoot(folder);
	return failure("scope.no_project", `No registered project contains ${cwd}.`, {
		hint:
			unregistered === null
				? "Run the command inside a project folder, pass --project, or register one with `shipfr project add`."
				: `${unregistered} holds a project that is not registered: run \`shipfr project add\` there.`,
		details: { cwd },
	});
}

function deepestContaining(
	projects: readonly ProjectDetail[],
	folder: string,
): ProjectDetail | undefined {
	return projects
		.filter((p) => isInside(p.path, folder))
		.sort((a, b) => b.path.length - a.path.length)[0];
}
