import type { ProjectDetail } from "./records.ts";
import type { SecretAllowance } from "./secrets.ts";

/**
 * Where the home's path came from (ADR 0016): `SHIPFR_PROJECTS_HOME`, `home` in the data folder's `config.json`
 * (written by `shipfr home set`), or the default, `~/ShipFR`.
 */
export type HomeSource = "env" | "config" | "default";

/** The home: the one folder of project folders (ADR 0016), and where its path came from. */
export interface HomeLocation {
	/** An absolute path, whether or not the folder exists. */
	readonly path: string;
	readonly source: HomeSource;
}

/**
 * The home's Git state, information only (ADR 0016): `none` (not in a Git repository, or no home yet),
 * `unavailable` (Git can't be run), or `repository`, with the branch checked out (null when detached) and the number
 * of uncommitted paths as `git status` lists them.
 */
export interface HomeGit {
	readonly state: "none" | "unavailable" | "repository";
	/** The full ref, such as `refs/heads/main`; null outside a repository or on a detached HEAD. */
	readonly branch: string | null;
	/** Null outside a repository. */
	readonly uncommitted: number | null;
}

/**
 * A project folder found in the home, or a registered project whose folder is gone from it:
 * - `registered`: registered at this folder;
 * - `unregistered`: nothing on this machine registers it (a fresh clone of the home, or a `project create` that
 *   stopped before registering); `hint` is its `shipfr project add` command;
 * - `registered_elsewhere`: its UID is registered at another path (a copy or a move); `hint` says what to run;
 * - `missing`: registered at a path in the home whose folder is gone.
 */
export type HomeProjectState = "registered" | "unregistered" | "registered_elsewhere" | "missing";

export interface HomeProject {
	/** The folder's name in the home. */
	readonly folder: string;
	readonly path: string;
	/** From the folder's descriptor; null when it can't be read. */
	readonly uid: string | null;
	readonly key: string | null;
	readonly name: string | null;
	readonly state: HomeProjectState;
	/** What to run, for `unregistered` and `registered_elsewhere`; else null. */
	readonly hint: string | null;
}

/** `shipfr home`: the home, its Git state and its projects. Reads only, and never creates the home. */
export interface HomeInfo extends HomeLocation {
	readonly exists: boolean;
	readonly git: HomeGit;
	/** The home's folders holding `.shipfr/project.md`, by folder name, then the missing registered ones. */
	readonly projects: readonly HomeProject[];
}

export interface SetHomeInput {
	readonly cwd: string;
	/** The new home, relative to `cwd` or absolute. */
	readonly path: string;
}

export interface SetHomeResult {
	/** The home the setting gave before: `home` in `config.json`, else the default. */
	readonly previous: string;
	/** The home the setting gives now, an absolute path. */
	readonly path: string;
}

/** `shipfr project create`: a new project folder in the home, registered (ADR 0016). */
export interface CreateProjectInput extends SecretAllowance {
	readonly key: string;
	/** One line; the key when left out. */
	readonly name?: string;
	/** The folder in the home: one path segment. Defaults to the name's slug, else the key in lowercase. */
	readonly folder?: string;
	readonly description?: string;
	/**
	 * Who creates it, named in the `project.added` event and never written to a file. For a signed-in browser the
	 * service sets it to the local user it runs as, replacing any the page sent (ADR 0020, SHIP-299.3).
	 */
	readonly actor?: string;
}

export interface CreateProjectResult {
	readonly change: "created";
	readonly project: ProjectDetail;
	/** The home it was made in, and its Git state after (ShipFR never commits). */
	readonly home: HomeLocation & { readonly git: HomeGit };
}
