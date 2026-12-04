import type { WorkflowCategory, WorkflowState } from "@shipfr/contracts";
import type { IssueFile } from "./issue-view.ts";

/** A prerequisite in one of these categories is no longer open (ADR 0012, Categories; ADR 0013). */
const FINISHED: readonly WorkflowCategory[] = ["done", "canceled"];

/** True for a status in the `done` or `canceled` category of `states`: no longer open. */
export function isFinished(status: string | null, states: readonly WorkflowState[]): boolean {
	const state = states.find((s) => s.slug === status);
	return state !== undefined && FINISHED.includes(state.category);
}

/** A `blocked_by` entry as the rule judged it: done, or open with what was found. */
export type Prerequisite =
	| { readonly done: true; readonly entry: string; readonly file: IssueFile }
	| {
			readonly done: false;
			readonly entry: string;
			/** The issue it names; null when it names none (`unresolved`). */
			readonly file: IssueFile | null;
			/** The state's category in the prerequisite's workflow; null when its status isn't one of its states. */
			readonly category: WorkflowCategory | null;
	  };

/**
 * The one rule for whether a prerequisite is done (ADR 0013, When a prerequisite is done), used by the In progress
 * gate and by ready work. Done only when an issue with the entry's UID is found and its state is in the `done` or
 * `canceled` category of its project's workflow; anything else is open. Today every entry is in the issue's own
 * project; the cross-project task extends this function with the other projects and their disclosures.
 */
export function resolvePrerequisite(
	entry: string,
	issues: IssuesByUid,
	states: readonly WorkflowState[],
): Prerequisite {
	const file = issues.get(entry.toLowerCase());
	if (file === undefined) return { done: false, entry, file: null, category: null };
	const state = states.find((s) => s.slug === file.detail.status);
	if (state !== undefined && FINISHED.includes(state.category)) return { done: true, entry, file };
	return { done: false, entry, file, category: state?.category ?? null };
}

/** A project's issues by lowercase UID; the first file in readable-number order wins a repeated UID. */
export type IssuesByUid = ReadonlyMap<string, IssueFile>;

export function issuesByUid(files: readonly IssueFile[]): IssuesByUid {
	const map = new Map<string, IssueFile>();
	for (const file of files) {
		const uid = file.detail.uid?.toLowerCase();
		if (uid !== undefined && !map.has(uid)) map.set(uid, file);
	}
	return map;
}
