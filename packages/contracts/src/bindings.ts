import type { ProjectRef } from "./issue.ts";

/**
 * One repository a project binds (ADR 0016): the descriptor's shared item, joined with this machine's half from the
 * registry.
 */
export interface ProjectRepository {
	/** The item's key, unique in the project: 2 to 32 lowercase letters, digits and hyphens, starting with a letter. */
	readonly key: string;
	/** The normalized remote (`github.com/oneneural/shipfr`): host and path, no scheme, user or `.git`; null for none. */
	readonly remote: string | null;
	/** The folder of the repository the binding covers, relative to its root; null for the whole repository. */
	readonly path_base: string | null;
	/** Where the repository is on this machine; null when it is not bound on this machine. */
	readonly local: RepositoryLocal | null;
}

/** The machine-local half of a binding, as the registry records it. */
export interface RepositoryLocal {
	/** The real absolute path of the repository's common Git directory. */
	readonly common_dir: string;
	/** The real absolute path of the work tree root `project bind` ran in: the bound checkout. */
	readonly path: string;
	/**
	 * The folder of that checkout the binding covers (`path_base`, else its root), when it is on the disk now; null when
	 * it isn't, or the disk doesn't say in time (SHIP-418). Only `showProject` looks, so only its answer has it.
	 */
	readonly folder?: string | null;
}

/**
 * The route a command took to a repository binding (resolution rule 4): the binding's key and `path_base`, and the
 * root of the work tree the command ran in. Envelopes print it as `meta.binding`.
 */
export interface BindingRoute {
	readonly key: string;
	readonly path_base: string | null;
	readonly root: string;
}

/** How a command or server reached its project (ADR 0016): `--project`, its own descriptor, a worktree, a binding. */
export type ProjectRoute = "option" | "descriptor" | "worktree" | "binding";

/** Binds the repository holding `path` to the project: the descriptor's item, then this machine's half. */
export interface BindRepositoryInput {
	/** The folder the command runs in; also where the project is found when `project` is left out. */
	readonly cwd: string;
	/** A folder in the repository's work tree, relative to `cwd`. Defaults to `cwd`. */
	readonly path?: string;
	/** The project, as `--project` names one; else the one `cwd` resolves to. */
	readonly project?: string;
	/** The item's key; else from the remote's last path segment, or the work tree's folder name. */
	readonly key?: string;
	/** A folder inside the repository the binding covers, relative to the work tree's root; else the whole one. */
	readonly path_base?: string;
	/** The remote to record; else `origin`'s URL. Normalized before it is stored. */
	readonly remote?: string;
	/** Record no remote, even when the repository has an `origin`. */
	readonly no_remote?: boolean;
	/** Who binds it, named in its change event and the activity log, never written to a file (ADR 0024). */
	readonly actor?: string;
}

/** Removes a binding, by key: the descriptor's item and this machine's half, or with `local` only this machine's. */
export interface UnbindRepositoryInput {
	readonly cwd: string;
	readonly project?: string;
	readonly key: string;
	readonly local?: boolean;
	/** Who unbinds it, named in its change event and the activity log, never written to a file (ADR 0024). */
	readonly actor?: string;
}

/**
 * - `bound`: both halves were written.
 * - `bound_here`: the descriptor already listed the repository; only this machine's half was written.
 * - `unchanged`: both halves already said this.
 * - `unbound`: the descriptor's item and this machine's half were removed (or whichever existed).
 * - `unbound_here`: only this machine's half was removed (`--local`).
 */
export type BindingChange = "bound" | "bound_here" | "unchanged" | "unbound" | "unbound_here";

export interface BindingResult {
	readonly project: ProjectRef;
	readonly change: BindingChange;
	readonly repository: ProjectRepository;
	/** The descriptor's revision before and after; the same when it wasn't written. Null when it can't be read. */
	readonly previous_revision: string | null;
	readonly revision: string | null;
}
