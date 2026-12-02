import type { Outcome, ProjectDetail } from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";

/** Writes need a project whose descriptor is valid v1: not missing, not newer, not invalid (ADR 0001). */
export function checkProjectWritable(project: ProjectDetail): Outcome<null> {
	const shown = project.key ?? project.path;
	switch (project.state) {
		case "ok":
			return success(null);
		case "missing":
			return failure(
				"not_found.project",
				project.diagnostics[0]?.message ?? `The project at ${project.path} can't be read.`,
				{
					hint: "Run `shipfr project list` to see the registered projects.",
					details: { uid: project.uid, path: project.path },
				},
			);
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

/** Reads need a project whose folder still holds it; a newer or invalid descriptor is shown as far as v1 allows. */
export function checkProjectReadable(project: ProjectDetail): Outcome<null> {
	return project.state === "missing" ? checkProjectWritable(project) : success(null);
}
