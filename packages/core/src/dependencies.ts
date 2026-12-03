import type { Blocker, DependencyEdit, Outcome, ProjectDetail } from "@shipfr/contracts";
import type { BlockedByEdit } from "./edit-values.ts";
import type { IssueFile } from "./issue-view.ts";
import { findIssue, type IssueRef } from "./issues.ts";
import { failure, success } from "./outcome.ts";

const LATER = "Dependencies on issues in other projects arrive in a later version.";

/** An issue's `blocked_by` after an edit, and what happened to each issue the edit named. */
export interface NextBlockedBy {
	readonly list: readonly string[];
	readonly dependencies: DependencyEdit;
}

/**
 * The issue's `blocked_by` after adding or removing dependencies (ADR 0001), from the files core read under the
 * project lock. Added references must name one issue of this project with a UID; one already listed is left where
 * it is. An issue waiting on itself, or an entry that would close a cycle through the others' `blocked_by` (hand-made
 * entries included), is `dependency.cycle` with the path in readable IDs. A readable ID with another project's key is
 * `dependency.cross_project`. A removed UID is matched as written, so an entry that names no issue can always go; a
 * removed readable ID is looked up first.
 */
export function nextBlockedBy(
	files: readonly IssueFile[],
	issue: IssueFile,
	project: ProjectDetail,
	edit: BlockedByEdit,
	/** How the issue is named in messages. */
	shown: string,
): Outcome<NextBlockedBy> {
	const self = issue.detail.uid;
	if (self === null) {
		return failure(
			"validation.failed",
			`${shown} (${issue.detail.file}) has no readable uid, so its dependencies can't be changed.`,
			{ details: { file: issue.detail.file } },
		);
	}
	const current = issue.detail.blocked_by;
	const changed: string[] = [];
	const already: string[] = [];

	if (edit.kind === "add") {
		let list = [...current];
		for (const ref of edit.refs) {
			const target = resolve(files, ref, project, shown);
			if (!target.ok) return target;
			const uid = target.value;
			const cycle = uid === self ? [self, self] : cyclePath(files, self, uid);
			if (cycle !== null) {
				const path = cycle.map((entry) => readableOf(files, entry));
				return failure(
					"dependency.cycle",
					`${shown} can't wait on ${readableOf(files, uid)}: that would make a cycle, ${path.join(" → ")}. Nothing was written.`,
					{
						hint:
							uid === self
								? "An issue can't wait on itself."
								: `Remove one of these dependencies first, with \`shipfr issue dep remove\`.`,
						details: {
							ref: ref.ref,
							cycle: cycle.map((entry) => ({ uid: entry, id: idOf(files, entry) })),
						},
					},
				);
			}
			if (list.includes(uid)) {
				already.push(uid);
			} else {
				list = [...list, uid];
				changed.push(uid);
			}
		}
		return success(result(files, list, changed, already));
	}

	const remove = new Set<string>();
	for (const ref of edit.refs) {
		let uid: string;
		if (ref.kind === "uid") {
			uid = ref.uid;
		} else {
			const target = resolve(files, ref, project, shown);
			if (!target.ok) return target;
			uid = target.value;
		}
		if (current.some((entry) => entry.toLowerCase() === uid)) {
			remove.add(uid);
			changed.push(uid);
		} else {
			already.push(uid);
		}
	}
	const list = current.filter((entry) => !remove.has(entry.toLowerCase()));
	return success(result(files, list, changed, already));
}

/** What the issue `uid` blocks: the issues whose `blocked_by` names it, in the files' order (by readable number). */
export function blocksOf(files: readonly IssueFile[], uid: string | null): Blocker[] {
	if (uid === null) return [];
	return files
		.filter(({ detail }) => detail.uid !== uid && detail.blocked_by.includes(uid))
		.map(({ detail }) => ({
			uid: detail.uid ?? "",
			resolved: true,
			id: detail.id,
			title: detail.title,
			status: detail.status,
		}));
}

/** A `blocked_by` entry with the issue it names, when one does. */
export function blockerOf(files: readonly IssueFile[], uid: string): Blocker {
	const blocker = files.find(({ detail }) => detail.uid === uid)?.detail;
	return blocker === undefined
		? { uid, resolved: false, id: null, title: null, status: null }
		: { uid, resolved: true, id: blocker.id, title: blocker.title, status: blocker.status };
}

function result(
	files: readonly IssueFile[],
	list: readonly string[],
	changed: readonly string[],
	already: readonly string[],
): NextBlockedBy {
	const of = (uids: readonly string[]): Blocker[] => uids.map((uid) => blockerOf(files, uid));
	return {
		list,
		dependencies: { changed: of(changed), already: of(already), blockers: of(list) },
	};
}

/** The UID of the one issue of this project a reference names. */
function resolve(
	files: readonly IssueFile[],
	ref: IssueRef,
	project: ProjectDetail,
	shown: string,
): Outcome<string> {
	if (ref.kind === "id") {
		const key = ref.id.slice(0, ref.id.lastIndexOf("-"));
		if (project.key !== null && key !== project.key) {
			return failure(
				"dependency.cross_project",
				`${shown} can't wait on ${ref.id}: ${key} is not this project's key (${project.key}). ${LATER}`,
				{ details: { ref: ref.ref, project_key: project.key } },
			);
		}
	}
	const found = findIssue(files, ref, project, "Name");
	if (!found.ok) {
		if (found.error.code !== "not_found.issue" || ref.kind !== "uid") return found;
		return failure(
			"not_found.issue",
			`No issue in ${project.key ?? project.path} has the uid ${ref.uid}. ${LATER}`,
			{
				hint: "Run `shipfr issue list` to see the project's issues.",
				details: { ref: ref.ref },
			},
		);
	}
	const { detail } = found.value;
	if (detail.uid === null) {
		return failure(
			"validation.failed",
			`${detail.id ?? ref.ref} (${detail.file}) has no readable uid, so nothing can wait on it until the file is fixed.`,
			{ details: { file: detail.file, diagnostics: detail.diagnostics } },
		);
	}
	return success(detail.uid);
}

/**
 * The cycle that `from` waiting on `to` would close: `from`, `to`, and the shortest chain of `blocked_by` entries
 * from `to` back to `from`; null when there is none. Searches breadth first, in file order, so the path is stable.
 */
function cyclePath(files: readonly IssueFile[], from: string, to: string): string[] | null {
	const edges = new Map<string, string[]>();
	for (const { detail } of files) {
		if (detail.uid === null || detail.uid === from) continue;
		edges.set(detail.uid, [...(edges.get(detail.uid) ?? []), ...detail.blocked_by]);
	}
	const previous = new Map<string, string>([[to, from]]);
	const queue = [to];
	for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
		for (const next of edges.get(node) ?? []) {
			if (next === from) {
				const chain = [node];
				for (let at = node; at !== to; ) {
					at = previous.get(at) as string;
					chain.unshift(at);
				}
				return [from, ...chain, from];
			}
			if (previous.has(next)) continue;
			previous.set(next, node);
			queue.push(next);
		}
	}
	return null;
}

function idOf(files: readonly IssueFile[], uid: string): string | null {
	return files.find(({ detail }) => detail.uid === uid)?.detail.id ?? null;
}

function readableOf(files: readonly IssueFile[], uid: string): string {
	return idOf(files, uid) ?? uid;
}
