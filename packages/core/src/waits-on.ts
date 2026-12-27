import type { IssueDetail, IssueWait, WorkflowState } from "@shipfr/contracts";
import { type LinkedSet, resolveCrossPrerequisite } from "./cross-projects.ts";
import { type IssuesByUid, isFinished, resolvePrerequisite } from "./prerequisites.ts";

/** What judging an issue's prerequisites needs: its project's issues and states, and the other projects they name. */
export interface PrerequisiteContext {
	readonly issues: IssuesByUid;
	readonly states: readonly WorkflowState[];
	readonly linked: LinkedSet;
}

type Waiting = Pick<IssueDetail, "status" | "blocked_by" | "cross_project_blocked_by">;

const NONE: readonly IssueWait[] = [];

/**
 * An issue's prerequisites that are still open (ADR 0013's rule, the one the move gate has), each once: this project's
 * in file order, then other projects'. Ready work is what has none, and a list's row names them (SHIP-433.3).
 *
 * An issue of another project is named only when its project is open to read here and not archived. Otherwise the entry
 * still counts, with no ID.
 */
export function openPrerequisites(
	detail: Waiting,
	{ issues, states, linked }: PrerequisiteContext,
): readonly IssueWait[] {
	const cross = detail.cross_project_blocked_by ?? [];
	if (detail.blocked_by.length === 0 && cross.length === 0) return NONE;
	const open = new Map<string, IssueWait>();
	for (const entry of detail.blocked_by) {
		const judged = resolvePrerequisite(entry, issues, states);
		if (judged.done || open.has(entry)) continue;
		open.set(entry, { uid: entry, id: judged.file?.detail.id ?? null });
	}
	for (const entry of cross) {
		const key = `${entry.project_uid}/${entry.issue_uid}`;
		if (open.has(key)) continue;
		const judged = resolveCrossPrerequisite(entry, linked);
		if (judged.done) continue;
		open.set(key, {
			uid: entry.issue_uid,
			id: judged.disclosure === null ? (judged.file?.detail.id ?? null) : null,
			project_uid: entry.project_uid,
		});
	}
	return [...open.values()];
}

/** Whether a row can wait: its own state is known and not finished. With an invalid workflow nothing is judged. */
export function canWait(
	detail: Pick<IssueDetail, "status">,
	states: readonly WorkflowState[],
): boolean {
	return states.length > 0 && !isFinished(detail.status, states);
}
