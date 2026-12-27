import type { Outcome, ProjectDetail, ProjectSummary, ShipfrError } from "@shipfr/contracts";
import { saysLinkOut } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";

/**
 * Writes need a project that is available, not archived (ADR 0013), and whose descriptor is valid v1: not newer, not
 * invalid (ADR 0001).
 */
export function checkProjectWritable(project: ProjectDetail): Outcome<null> {
	const shown = project.key ?? project.path;
	if (project.state === "missing") return { ok: false, error: unavailableError(project) };
	if (project.archived_at !== null) return { ok: false, error: archivedError(project) };
	switch (project.state) {
		case "ok":
			return success(null);
		case "read_only":
			return failure(
				"schema.unsupported",
				`${shown} uses a newer file format than this ShipFR supports, so its files are never written.`,
				{
					hint: "Update ShipFR to edit it.",
					details: { file: DESCRIPTOR_FILE, diagnostics: project.diagnostics },
				},
			);
		case "invalid":
			return failure(
				"validation.failed",
				`${DESCRIPTOR_FILE} of ${shown} has problems, so ShipFR won't write the project's files until they are fixed.`,
				{
					hint: "Run `shipfr project show` to see them.",
					details: { file: DESCRIPTOR_FILE, diagnostics: project.diagnostics },
				},
			);
	}
}

/**
 * Reads need a project whose folder still holds it; a newer or invalid descriptor is shown as far as v1 allows, and
 * an archived project is read as any other (ADR 0013).
 */
export function checkProjectReadable(project: ProjectDetail): Outcome<null> {
	return project.state === "missing"
		? { ok: false, error: unavailableError(project) }
		: success(null);
}

/** The project's folder can't be read as that project (ADR 0013): gone, not mounted, unreadable or another's. */
export function unavailableError(
	project: Pick<ProjectSummary, "uid" | "path" | "diagnostics">,
): ShipfrError {
	const why = project.diagnostics[0]?.message ?? "Its folder can't be read.";
	return {
		code: "project.unavailable",
		message: `The project at ${project.path} is unavailable. ${why}`,
		// A link out of the project says what to do itself, and its folder is where it was.
		hint: saysLinkOut(why)
			? `To forget the project here, run \`shipfr project unregister ${project.uid}\` (its files are never deleted).`
			: `Mount or restore the folder, run \`shipfr project relocate\` in its new folder, or forget it with \`shipfr project unregister ${project.uid}\` (its files are never deleted).`,
		details: { uid: project.uid, path: project.path },
	};
}

/** The project is archived on this machine (ADR 0013): it is read, never written or claimed. */
export function archivedError(
	project: Pick<ProjectSummary, "uid" | "key" | "path" | "archived_at">,
): ShipfrError {
	const shown = project.key ?? project.path;
	return {
		code: "project.archived",
		message: `${shown} is archived (since ${project.archived_at}), so its files are never written and its issues never claimed.`,
		hint: `Run \`shipfr project unarchive ${project.key ?? project.uid}\` to work in it again.`,
		details: { uid: project.uid, path: project.path, archived_at: project.archived_at },
	};
}
