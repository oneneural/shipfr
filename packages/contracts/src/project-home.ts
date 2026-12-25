import type { Scope } from "./api.ts";
import type { ShipfrError } from "./errors.ts";
import type { ExecutionSummary } from "./execution.ts";
import type { IssueListItem, ProjectRef } from "./issue.ts";
import type { ReadyIssue } from "./ready.ts";
import type { WorkflowState } from "./workflow.ts";

/** How many of a project's last changes and ready issues `projectHome` gives: as many as a Home section shows. */
export const PROJECT_HOME_ROWS = 10;

export interface ProjectHomeInput {
	readonly scope: Scope;
}

/**
 * What the web app's Home shows of one project (SHIP-410.2), in one read of its issue files: the issues that may need
 * someone, the last changes, the next ready work, and how the open issues' executions ended. Home asks it of every
 * project, so its size follows the open work, not the work ever done.
 *
 * The issues must be read, or the read fails. The other two parts say on their own when they can't be.
 */
export interface ProjectHome {
	readonly project: ProjectRef;
	/** The project's workflow states, in workflow order; empty while its workflow is invalid. */
	readonly states: readonly WorkflowState[];
	/**
	 * Every issue in no done or canceled state, every blocked one, and the `PROJECT_HOME_ROWS` whose files changed last,
	 * as `listIssues` gives them and in its order (the manual order, ADR 0018).
	 */
	readonly issues: readonly IssueListItem[];
	/** How many of the project's issues have a last change, those not in `issues` included. */
	readonly changed_total: number;
	/** The first `PROJECT_HOME_ROWS` ready issues, as `readyIssues` gives them; null when `ready_error` says why not. */
	readonly ready: readonly ReadyIssue[] | null;
	/** How many issues are ready in all; null with `ready`. */
	readonly ready_total: number | null;
	readonly ready_error: ShipfrError | null;
	/**
	 * The ended executions of the issues in no done or canceled state, newest first, as `listExecutions` gives them, so a
	 * claim that ran out shows however long ago; null when `ended_error` says why not.
	 */
	readonly ended: readonly ExecutionSummary[] | null;
	readonly ended_error: ShipfrError | null;
}
