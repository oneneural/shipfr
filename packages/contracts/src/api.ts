import type { Diagnostic } from "./diagnostic.ts";
import type { ShipfrError } from "./errors.ts";
import type { IssueEdit, IssueList, IssueShow } from "./issue.ts";
import type { AddProjectResult, ProjectDetail, ProjectList, WorkspaceInfo } from "./records.ts";

/** The result of every operation: a value with any warnings, or one typed error. */
export type Outcome<T> =
	| { readonly ok: true; readonly value: T; readonly warnings: readonly Diagnostic[] }
	| { readonly ok: false; readonly error: ShipfrError };

/** Where a command runs, and the project the caller named, if any (`--project`: a key, a UID or a path). */
export interface Scope {
	readonly cwd: string;
	readonly project?: string;
}

export interface AddProjectInput {
	readonly cwd: string;
	/** The folder to register, relative to `cwd`. Defaults to `cwd`. */
	readonly path?: string;
	/** Write a new descriptor first, at exactly `path`. */
	readonly init?: {
		readonly key: string;
		/** Defaults to the folder name. */
		readonly name?: string;
	};
}

export interface ListIssuesInput {
	readonly scope: Scope;
	/** Statuses to keep: slugs (`in_progress`) or labels (`In Progress`), any case; each may hold several, comma-separated. */
	readonly status?: readonly string[];
}

export interface ShowIssueInput {
	readonly scope: Scope;
	/** A readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
}

export interface EditIssueInput {
	readonly scope: Scope;
	/** A readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	/** The new status: a slug (`in_progress`) or a label (`In Progress`), any case. The file gets the slug. */
	readonly status: string;
	/**
	 * The revision the caller read: `sha256:` and the full hex digest, or at least its first 12 digits (as
	 * `issue show` prints it). The edit applies only to a file that still has it. Without it, the edit applies to
	 * the bytes ShipFR reads under the project lock.
	 */
	readonly expected_revision?: string;
}

/**
 * Everything a client can ask of ShipFR. Core implements it in-process; the service client implements the same
 * interface later (SHIP-10), so the CLI does not change.
 */
export interface ShipfrApi {
	addProject(input: AddProjectInput): Promise<Outcome<AddProjectResult>>;
	listProjects(): Promise<Outcome<ProjectList>>;
	showProject(scope: Scope): Promise<Outcome<ProjectDetail>>;
	workspace(): Promise<Outcome<WorkspaceInfo>>;
	listIssues(input: ListIssuesInput): Promise<Outcome<IssueList>>;
	showIssue(input: ShowIssueInput): Promise<Outcome<IssueShow>>;
	editIssue(input: EditIssueInput): Promise<Outcome<IssueEdit>>;
}
