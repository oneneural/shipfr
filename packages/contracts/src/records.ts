import type { Diagnostic } from "./diagnostic.ts";

/**
 * - `ok`: the descriptor is valid v1.
 * - `read_only`: the descriptor has a newer schema; it is shown as far as v1 allows and never written.
 * - `invalid`: the descriptor breaks v1; it is shown with its diagnostics and never written.
 * - `missing`: the registered folder no longer holds this project.
 */
export type ProjectState = "ok" | "read_only" | "invalid" | "missing";

/** A registered project. Key and name come from its descriptor; uid, path and added_at from the registry. */
export interface ProjectSummary {
	readonly uid: string;
	readonly key: string | null;
	readonly name: string | null;
	/** The project root, an absolute path on this machine. */
	readonly path: string;
	readonly added_at: string;
	readonly state: ProjectState;
	readonly diagnostics: readonly Diagnostic[];
	/** The issue files in `.shipfr/issues/`, valid or not; null when the project or the folder can't be read. */
	readonly issue_count: number | null;
}

export interface ProjectDetail extends ProjectSummary {
	readonly description: string | null;
	readonly created_at: string | null;
	/** The descriptor's body: free Markdown, shown as written. */
	readonly overview: string | null;
	readonly descriptor: {
		/** Relative to the project root, with `/` separators. */
		readonly file: string;
		readonly revision: string | null;
	};
}

export interface ProjectList {
	readonly projects: readonly ProjectSummary[];
}

export interface WorkspaceInfo {
	readonly data_folder: string;
	readonly registry_path: string;
	/** False until the first `project add`: read commands never create the registry. */
	readonly registry_exists: boolean;
	readonly project_count: number;
}

/**
 * - `registered`: an existing project was added to the registry.
 * - `initialized`: a new descriptor was written, then the project was registered.
 * - `already_registered`: the same project at the same path; nothing changed.
 */
export type AddProjectOutcome = "registered" | "initialized" | "already_registered";

export interface AddProjectResult {
	readonly outcome: AddProjectOutcome;
	readonly project: ProjectDetail;
}

/**
 * What `project relocate` found at the registered (old) path, so a person sees what it checked:
 * - `missing`: no `.shipfr/project.md` there (the folder was moved, deleted or is not mounted).
 * - `other_project`: the descriptor there belongs to another project.
 * - `same_folder`: the old path now leads to the new folder (a symbolic link, or a case-only rename).
 */
export type PreviousPathState = "missing" | "other_project" | "same_folder";

/**
 * - `relocated`: the registered path now points to the new folder.
 * - `already_registered`: the project is already registered at this folder; nothing changed.
 */
export type RelocateOutcome = "relocated" | "already_registered";

export interface RelocateProjectResult {
	readonly outcome: RelocateOutcome;
	/** The path the project was registered at before; the same as `project.path` when nothing changed. */
	readonly previous_path: string;
	/** What the old path held; null when nothing changed. */
	readonly previous_state: PreviousPathState | null;
	/** The project at its new path. */
	readonly project: ProjectDetail;
}
