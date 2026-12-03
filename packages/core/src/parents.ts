import type {
	Blocker,
	ChildrenProgress,
	Outcome,
	ProjectDetail,
	WorkflowState,
} from "@shipfr/contracts";
import { fileNameId, keyOfId } from "./issue-ids.ts";
import type { IssueFile } from "./issue-view.ts";
import { findIssue, type IssueRef } from "./issues.ts";
import { failure, success } from "./outcome.ts";

// Parents and children (ADR 0017): a child names its parent with `parent_uid`; the parent's children are derived
// from the same scan of the project's issue files, never stored on the parent.

/**
 * The one issue of this project a parent reference names, with a UID and a readable ID: an ID with another project's
 * key is `invalid_input` (a parent is in the same project), and a file without a UID or ID can't be a parent until it
 * is fixed (`validation.failed`).
 */
export function resolveParent(
	files: readonly IssueFile[],
	ref: IssueRef,
	project: ProjectDetail,
): Outcome<{ readonly file: IssueFile; readonly uid: string; readonly id: string }> {
	if (ref.kind === "id" && project.key !== null && keyOfId(ref.id) !== project.key) {
		return failure(
			"invalid_input",
			`${ref.id} can't be a parent here: ${keyOfId(ref.id)} is not this project's key (${project.key}). A parent is an issue of the same project.`,
			{ details: { field: "parent", ref: ref.ref, reason: "cross_project" } },
		);
	}
	const found = findIssue(files, ref, project, "Name");
	if (!found.ok) return found;
	const { name, detail } = found.value;
	const id = detail.id ?? fileNameId(name);
	if (detail.uid === null || id === null) {
		return failure(
			"validation.failed",
			`${id ?? ref.ref} (${detail.file}) has no readable ${detail.uid === null ? "uid" : "id"}, so it can't be a parent until the file is fixed.`,
			{ details: { file: detail.file, diagnostics: detail.diagnostics } },
		);
	}
	return success({ file: found.value, uid: detail.uid, id });
}

/**
 * The issues from `issue` down to `parent` when `parent` is the issue itself or one of its descendants, so making it
 * the parent would close a cycle; null when it is neither. Follows the parents up from `parent`, as the files hold
 * them, and stops at a hand-made cycle.
 */
export function parentCyclePath(
	files: readonly IssueFile[],
	issue: string,
	parent: string,
): string[] | null {
	const parentOf = new Map<string, string>();
	for (const { detail } of files) {
		const up = detail.parent_uid ?? null;
		if (detail.uid !== null && up !== null && !parentOf.has(detail.uid)) {
			parentOf.set(detail.uid, up);
		}
	}
	const up: string[] = [];
	const seen = new Set<string>();
	for (let node: string | undefined = parent; node !== undefined; node = parentOf.get(node)) {
		if (seen.has(node)) return null;
		seen.add(node);
		up.push(node);
		if (node === issue) return up.reverse();
	}
	return null;
}

/** The issue a `parent_uid` names, as a link with its ID, title and status; null for a top-level issue. */
export function parentOf(files: readonly IssueFile[], uid: string | null): Blocker | null {
	if (uid === null) return null;
	const parent = files.find(({ detail }) => detail.uid === uid)?.detail;
	return parent === undefined
		? { uid, resolved: false, id: null, title: null, status: null }
		: { uid, resolved: true, id: parent.id, title: parent.title, status: parent.status };
}

/** The issues whose `parent_uid` is `uid`, in the files' order (by readable ID), itself excluded. */
export function childrenOf(files: readonly IssueFile[], uid: string | null): Blocker[] {
	if (uid === null) return [];
	return files
		.filter(({ detail }) => detail.uid !== uid && detail.parent_uid === uid)
		.map(({ detail }) => ({
			uid: detail.uid ?? "",
			resolved: true,
			id: detail.id,
			title: detail.title,
			status: detail.status,
		}));
}

/**
 * How far the children are (ADR 0017): those in a state of the `done` category, out of every child not in the
 * `canceled` category. A child whose status isn't one of the workflow's states counts as not done.
 */
export function childrenProgress(
	children: readonly Blocker[],
	states: readonly WorkflowState[],
): ChildrenProgress {
	let done = 0;
	let total = 0;
	for (const child of children) {
		const category = states.find((state) => state.slug === child.status)?.category;
		if (category === "canceled") continue;
		total += 1;
		if (category === "done") done += 1;
	}
	return { done, total };
}
