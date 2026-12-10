import type { ProjectRepository } from "./bindings.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { DocMount } from "./docs.ts";
import type { HomeLocation } from "./home.ts";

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
	/**
	 * The Git repository and home branch the registry records for the project's checkout (ADR 0008); null when it
	 * records none (outside Git, or registered before ShipFR recorded it).
	 */
	readonly git: ProjectGit | null;
	/**
	 * When the project was archived on this machine (ADR 0013): a UTC timestamp from its registry entry; null when it
	 * isn't. A field, not a state: an archived project can also be invalid or missing.
	 */
	readonly archived_at: string | null;
	/**
	 * The other folders attached as checkouts of this project on this machine (ADR 0034), from its registry entry,
	 * sorted by path. Absent when there are none.
	 */
	readonly checkouts?: readonly ProjectCheckout[];
}

/** A folder attached as another checkout of a registered project (ADR 0034): it shares the registered checkout's queue. */
export interface ProjectCheckout {
	/** The real absolute path of the attached folder. */
	readonly path: string;
	/** When it was attached, a UTC timestamp. */
	readonly added_at: string;
}

/** One project this one was forked from (ADR 0034): its UID then, and when the fork was made. */
export interface ForkedFrom {
	readonly uid: string;
	/** A UTC timestamp. */
	readonly at: string;
}

/** What the registry records about a project's checkout in Git (ADR 0008). */
export interface ProjectGit {
	/** The real absolute path of the repository's common Git directory. */
	readonly common_dir: string;
	/** The full ref of the branch the registered checkout works on, such as `refs/heads/main`. */
	readonly home_branch: string;
}

export interface ProjectDetail extends ProjectSummary {
	readonly description: string | null;
	readonly created_at: string | null;
	/** The descriptor's body: free Markdown, shown as written. */
	readonly overview: string | null;
	/** The descriptor's valid documentation mounts, in file order (ADR 0010); a bad one is skipped with a warning. */
	readonly documentation: readonly DocMount[];
	/**
	 * The descriptor's valid `repositories`, in file order, each with this machine's binding when it has one (ADR
	 * 0016). Always set by this version; absent from older ones.
	 */
	readonly repositories?: readonly ProjectRepository[];
	/**
	 * The descriptor's valid `forked_from`, newest first (ADR 0034): the UIDs this project was forked from, whose
	 * records it carries as its own. Absent when the project is no fork (or `forked_from` breaks its rule).
	 */
	readonly forked_from?: readonly ForkedFrom[];
	readonly descriptor: {
		/** Relative to the project root, with `/` separators. */
		readonly file: string;
		readonly revision: string | null;
	};
}

/**
 * Where a registered project lives (ADR 0016): `home`, a folder directly in the home (made by `project create`, or
 * added there), or `folder`, anywhere else (a repository with its own `.shipfr/`, registered with `project add`).
 */
export type ProjectLocation = "home" | "folder";

export interface ProjectListItem extends ProjectSummary {
	readonly location: ProjectLocation;
}

export interface ProjectList {
	readonly projects: readonly ProjectListItem[];
	/** The home the locations were judged against. */
	readonly home: HomeLocation;
}

/** What bare `shipfr` reports (ADR 0034): the registered projects, and the one this folder resolves to. */
export interface StartInfo {
	readonly projects: readonly ProjectListItem[];
	/** The project the folder `shipfr` ran in resolves to; null when it resolves to none. */
	readonly current: Pick<ProjectSummary, "uid" | "key" | "name" | "path"> | null;
}

/** The shells `shipfr completion` writes a script for (ADR 0034; PowerShell, ADR 0036). */
export const COMPLETION_SHELLS = ["bash", "zsh", "fish", "powershell"] as const;

export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

/** What `shipfr completion <shell> --json` reports (ADR 0034): the script, and the ShipFR it came from. */
export interface CompletionScript {
	readonly shell: CompletionShell;
	/** The ShipFR version the script was made from, also named in its first line. */
	readonly version: string;
	readonly script: string;
}

export interface WorkspaceInfo {
	readonly data_folder: string;
	readonly registry_path: string;
	/** False until the first `project add`: read commands never create the registry. */
	readonly registry_exists: boolean;
	readonly project_count: number;
	/** The home (ADR 0016): where `project create` makes projects. */
	readonly home: HomeLocation;
}

/**
 * - `registered`: an existing project was added to the registry.
 * - `initialized`: a new descriptor was written, then the project was registered.
 * - `already_registered`: the same project at the same path; nothing changed.
 * - `attached`: a copy was attached as another checkout of the registered project (ADR 0034); only the registry changed.
 * - `forked`: a copy got a new UID in its descriptor, then was registered as a new project (ADR 0034).
 */
export type AddProjectOutcome =
	| "registered"
	| "initialized"
	| "already_registered"
	| "attached"
	| "forked";

export interface AddProjectResult {
	readonly outcome: AddProjectOutcome;
	readonly project: ProjectDetail;
	/** `attached`: the folder attached, a real absolute path. */
	readonly checkout?: string;
	/**
	 * `attached`: the files of the copy's `.shipfr/` that differ from the registered checkout's and are ignored. Absent
	 * when the two couldn't be compared (a folder that can't be listed), which the warning `project.checkout_differs`
	 * says.
	 */
	readonly differs?: CheckoutDifferences;
	/** `forked`: the UID the copy had before, which is now the first of its `forked_from`. */
	readonly forked_from?: ForkedFrom;
}

/**
 * The paths under `.shipfr/` whose bytes differ between an attached checkout and the registered checkout, or that only
 * one of them holds (ADR 0034): at most 50, sorted, and how many more there are.
 */
export interface CheckoutDifferences {
	/** Relative to the project root, with `/`, such as `.shipfr/issues/ATL-1-x.md`. */
	readonly paths: readonly string[];
	/** How many more differ beyond `paths`. */
	readonly more: number;
}

/** What `project detach` did (ADR 0034): the checkout left the registry entry; nothing was written in either folder. */
export interface DetachCheckoutResult {
	/** The project as it is now, its `checkouts` without the one detached. */
	readonly project: ProjectSummary;
	/** The folder detached, as the entry listed it. */
	readonly path: string;
}

/**
 * What `project relocate` found at the registered (old) path, so a person sees what it checked:
 * - `missing`: no `.shipfr/project.md` there (the folder was moved, deleted or is not mounted).
 * - `other_project`: the descriptor there belongs to another project.
 * - `same_folder`: the old path now leads to the new folder (a symbolic link, or a case-only rename).
 * - `other_worktree`: the old path still holds the project, in another Git worktree of the same repository; the queue
 *   moves here (ADR 0008).
 * - `attached_checkout`: the old path still holds the project, and this folder was attached as another checkout of it;
 *   the queue moves here and the old path is attached in its place (ADR 0034).
 */
export type PreviousPathState =
	| "missing"
	| "other_project"
	| "same_folder"
	| "other_worktree"
	| "attached_checkout";

/**
 * - `relocated`: the registered path now points to the new folder.
 * - `branch_accepted`: the project stays at this folder, and its home branch is now the one checked out here (or
 *   the registry's Git record changed: recorded for the first time, or removed when the folder left Git).
 * - `already_registered`: the project is already registered at this folder, as it is; nothing changed.
 */
export type RelocateOutcome = "relocated" | "branch_accepted" | "already_registered";

/**
 * What `project archive` or `project unarchive` did (ADR 0013): the registry entry's `archived_at` was set or removed
 * (`changed`), or it already was as asked. No project file is written.
 */
export interface ProjectArchiveResult {
	readonly changed: boolean;
	/** The project as it is now, `archived_at` included. */
	readonly project: ProjectSummary;
	/** The command that undoes this, such as `shipfr project unarchive ATL`. */
	readonly undo: string;
}

/**
 * What `project unregister` did (ADR 0013): the registry entry is gone, and nothing else. The project's files and its
 * rows in the runtime store stay, so `project add` in its folder brings it back with the same UID.
 */
export interface ProjectUnregisterResult {
	/** The project as it was registered. */
	readonly project: ProjectSummary;
	/** The command that undoes this: `shipfr project add <path>`. */
	readonly undo: string;
}

export interface RelocateProjectResult {
	readonly outcome: RelocateOutcome;
	/** The path the project was registered at before; the same as `project.path` when nothing changed. */
	readonly previous_path: string;
	/** What the old path held; null when the path didn't change. */
	readonly previous_state: PreviousPathState | null;
	/** The home branch the registry recorded before, when it changed (null when there was none); else null. */
	readonly previous_home_branch: string | null;
	/** The project at its new path. */
	readonly project: ProjectDetail;
}
