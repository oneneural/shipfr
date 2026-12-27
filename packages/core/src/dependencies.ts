import type {
	Blocker,
	CrossProjectEntry,
	DependencyEdit,
	Diagnostic,
	LinkEntry,
	Outcome,
	ProjectDetail,
	UnreadProject,
} from "@shipfr/contracts";
import {
	type CrossReader,
	crossBlocker,
	type LinkedSet,
	resolveCrossPrerequisite,
} from "./cross-projects.ts";
import type { BlockedByEdit } from "./edit-values.ts";
import type { IssueFile } from "./issue-view.ts";
import { findIssue, type IssueRef } from "./issues.ts";
import { failure, success } from "./outcome.ts";

/**
 * What a link edit reads of the issue that holds the links: an issue file, or one still being created, which has its UID
 * and no link yet.
 */
export interface LinkHolder {
	readonly detail: Pick<IssueFile["detail"], "uid" | "file" | "blocked_by">;
	readonly links?: readonly LinkEntry[];
	readonly related?: readonly LinkEntry[];
}

/** An issue's `blocked_by` after an edit, and what happened to each issue the edit named. */
export interface NextBlockedBy {
	/** As it will be written, in file order: entries kept as written, new ones appended (ADR 0013). */
	readonly list: readonly LinkEntry[];
	readonly dependencies: DependencyEdit;
	/** The other projects the edit read, for showing their issues. */
	readonly linked: LinkedSet;
	/** The projects a cycle search couldn't read, for an added dependency's warning (ADR 0013); empty when none. */
	readonly unread: readonly UnreadProject[];
}

/** A link entry's target: the project and issue UIDs, a same-project entry under the home project's UID. */
export interface Target {
	readonly project: string;
	readonly issue: string;
}

export const same = (a: Target, b: Target): boolean =>
	a.project === b.project && a.issue === b.issue;

/** An entry as written, as the target it names; a mapping naming the home project is the plain UID (ADR 0013). */
export function targetOf(entry: LinkEntry, home: string | null): Target {
	return typeof entry === "string"
		? { project: home ?? "", issue: entry.toLowerCase() }
		: { project: entry.project_uid, issue: entry.issue_uid };
}

/** Splits entries as written into the plain UIDs of the home project and the other projects' entries, each once. */
export function splitLinks(
	list: readonly LinkEntry[],
	home: string | null,
): { readonly same: string[]; readonly cross: CrossProjectEntry[] } {
	const plain = new Set<string>();
	const cross = new Map<string, CrossProjectEntry>();
	for (const entry of list) {
		const target = targetOf(entry, home);
		if (typeof entry === "string" || target.project === home) {
			plain.add(typeof entry === "string" ? entry : target.issue);
		} else {
			// Neither UID holds a slash.
			const key = `${target.project}/${target.issue}`;
			if (!cross.has(key)) {
				cross.set(key, { project_uid: target.project, issue_uid: target.issue });
			}
		}
	}
	return { same: [...plain], cross: [...cross.values()] };
}

/**
 * The issue's `blocked_by` after adding or removing dependencies (ADR 0001, ADR 0013), from the files core read under
 * the project lock. An added reference names one issue with a UID: in this project, or, by a readable ID with another
 * key, in the registered project with that key, which must be readable and not archived; its files are read, never
 * written. One already listed is left where it is. An issue waiting on itself, or an entry that would close a cycle
 * through every readable project's `blocked_by` (hand-made entries included), is `dependency.cycle` with the path in
 * readable IDs. A key no registered project has is `dependency.cross_project`. A removed UID is matched as written,
 * so an entry that names no issue, or one in a project that can't be read, can always go; a removed readable ID is
 * looked up first.
 */
export async function nextBlockedBy(
	files: readonly IssueFile[],
	issue: LinkHolder,
	project: ProjectDetail,
	edit: BlockedByEdit,
	/** How the issue is named in messages. */
	shown: string,
	/** Reads other projects, each at most once. */
	cross: CrossReader,
): Promise<Outcome<NextBlockedBy>> {
	const self = issue.detail.uid;
	if (self === null) {
		return failure(
			"validation.failed",
			`${shown} (${issue.detail.file}) has no readable uid, so its dependencies can't be changed.`,
			{ details: { file: issue.detail.file } },
		);
	}
	const home = project.uid;
	const current: readonly LinkEntry[] = issue.links ?? issue.detail.blocked_by;
	const changed: Target[] = [];
	const already: Target[] = [];
	const listed = (list: readonly LinkEntry[], target: Target): boolean =>
		list.some((entry) => same(targetOf(entry, home), target));

	if (edit.kind === "add") {
		let list = [...current];
		const unread: UnreadProject[] = [];
		for (const ref of edit.refs) {
			const resolved = await resolveTarget(files, ref, project, shown, cross, "add");
			if (!resolved.ok) return resolved;
			const target = resolved.value;
			const searched = await cycleRefusal(files, project, self, target, shown, ref.ref, cross);
			if (searched.refusal !== null) return searched.refusal;
			for (const gone of searched.unread) {
				if (!unread.some((known) => known.uid === gone.uid)) unread.push(gone);
			}
			if (listed(list, target)) {
				already.push(target);
			} else {
				list = [
					...list,
					target.project === home
						? target.issue
						: { project_uid: target.project, issue_uid: target.issue },
				];
				changed.push(target);
			}
		}
		return success(await result(files, project, list, changed, already, cross, unread));
	}

	const remove: Target[] = [];
	for (const ref of edit.refs) {
		let found: Target[];
		if (ref.kind === "uid") {
			// Matched as written, in any project: an entry whose project can't be read can always go.
			const uid = ref.uid.toLowerCase();
			found = current.map((entry) => targetOf(entry, home)).filter((t) => t.issue === uid);
		} else {
			const resolved = await resolveTarget(files, ref, project, shown, cross, "remove");
			if (!resolved.ok) return resolved;
			found = [resolved.value];
		}
		const hits = found.filter((target) => listed(current, target));
		if (hits.length > 0) {
			for (const hit of hits) if (!remove.some((t) => same(t, hit))) remove.push(hit);
			changed.push(...hits.filter((hit) => !changed.some((t) => same(t, hit))));
		} else {
			already.push(found[0] ?? { project: home, issue: ref.kind === "uid" ? ref.uid : ref.ref });
		}
	}
	const list = current.filter(
		(entry) => !remove.some((target) => same(targetOf(entry, home), target)),
	);
	return success(await result(files, project, list, changed, already, cross, []));
}

/**
 * The warning for an added link whose search for a cycle couldn't read some registered projects (ADR 0013, ADR 0031):
 * a cycle through them isn't ruled out. Null when every project was read.
 */
export function unreadWarning(unread: readonly UnreadProject[], what: string): Diagnostic | null {
	if (unread.length === 0) return null;
	const named = unread.map((project) => project.key ?? project.path).join(", ");
	return {
		code: "dependency.unread_projects",
		severity: "warning",
		message: `${what} was added, but ${named} couldn't be read, so a cycle through ${unread.length === 1 ? "it" : "them"} isn't ruled out.`,
		details: { unread },
	};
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

/** Each set of files' issues by UID, made at the first question: a list may name thousands of them. */
const byUid = new WeakMap<readonly IssueFile[], ReadonlyMap<string, IssueFile["detail"]>>();

function issuesByUid(files: readonly IssueFile[]): ReadonlyMap<string, IssueFile["detail"]> {
	const known = byUid.get(files);
	if (known !== undefined) return known;
	const made = new Map<string, IssueFile["detail"]>();
	for (const { detail } of files) {
		if (detail.uid !== null && !made.has(detail.uid)) made.set(detail.uid, detail);
	}
	byUid.set(files, made);
	return made;
}

/** A `blocked_by` entry with the issue it names, when one does. */
export function blockerOf(files: readonly IssueFile[], uid: string): Blocker {
	const blocker = issuesByUid(files).get(uid);
	return blocker === undefined
		? { uid, resolved: false, id: null, title: null, status: null }
		: { uid, resolved: true, id: blocker.id, title: blocker.title, status: blocker.status };
}

async function result(
	files: readonly IssueFile[],
	project: ProjectDetail,
	list: readonly LinkEntry[],
	changed: readonly Target[],
	already: readonly Target[],
	cross: CrossReader,
	unread: readonly UnreadProject[],
): Promise<NextBlockedBy> {
	const home = project.uid;
	const targets = [...list.map((entry) => targetOf(entry, home)), ...changed, ...already];
	await Promise.all(
		[...new Set(targets.map((t) => t.project))]
			.filter((uid) => uid !== home)
			.map((uid) => cross.linked(uid)),
	);
	const of = (items: readonly Target[]): Blocker[] =>
		items.map((target) =>
			target.project === home
				? blockerOf(files, target.issue)
				: crossBlocker(
						resolveCrossPrerequisite(
							{ project_uid: target.project, issue_uid: target.issue },
							cross.loaded,
						),
					),
		);
	const blockers = of(list.map((entry) => targetOf(entry, home)));
	return {
		list,
		dependencies: { changed: of(changed), already: of(already), blockers },
		linked: cross.loaded,
		unread,
	};
}

/** How a link is named in `resolveTarget`'s messages: a dependency (ADR 0013) or a related or duplicate link (ADR 0031). */
export interface LinkWords {
	/** `${shown} can't ${verb} ${ref}`: `wait on`, `be related to`, `duplicate`. */
	readonly verb: string;
	/** What is added again once fixed: `the dependency`, `the link`. */
	readonly noun: string;
}

const DEPENDENCY: LinkWords = { verb: "wait on", noun: "the dependency" };

/**
 * The issue a reference names: in this project, or, for a readable ID with another key, in the registered project
 * with that key. Adding needs that project readable and not archived, and the issue found there.
 */
export async function resolveTarget(
	files: readonly IssueFile[],
	ref: IssueRef,
	project: ProjectDetail,
	shown: string,
	cross: CrossReader,
	verb: "add" | "remove",
	words: LinkWords = DEPENDENCY,
): Promise<Outcome<Target>> {
	const key = ref.kind === "id" ? ref.id.slice(0, ref.id.lastIndexOf("-")) : null;
	if (ref.kind !== "id" || key === null || project.key === null || key === project.key) {
		const local = resolve(files, ref, project);
		return local.ok ? success({ project: project.uid, issue: local.value }) : local;
	}
	const registered = await cross.registered();
	const matches = registered.filter(({ project: other }) => other.key === key);
	if (matches.length > 1) {
		return failure(
			"scope.ambiguous",
			`${matches.length} registered projects use the key ${key}: ${matches.map((m) => m.entry.path).join(", ")}, so ${ref.ref} names no one issue.`,
			{
				hint: "Name the issue by its UID instead.",
				details: {
					ref: ref.ref,
					candidates: matches.map(({ project: p }) => ({
						uid: p.uid,
						key: p.key,
						name: p.name,
						path: p.path,
					})),
				},
			},
		);
	}
	const match = matches[0];
	if (match === undefined) {
		const unavailable = registered
			.filter(({ project: other }) => other.state === "missing")
			.map(({ entry }) => ({ uid: entry.uid, path: entry.path }));
		return failure(
			"dependency.cross_project",
			`${shown} can't ${words.verb} ${ref.id}: no registered project has the key ${key}.`,
			{
				hint:
					unavailable.length > 0
						? `An unavailable project's key can't be read (${unavailable.map((u) => u.path).join(", ")}); otherwise register the project with \`shipfr project add\` in its folder.`
						: `Register the project with \`shipfr project add\` in its folder, then add ${words.noun} again.`,
				details: {
					ref: ref.ref,
					project_key: project.key,
					...(unavailable.length > 0 ? { unavailable } : {}),
				},
			},
		);
	}
	const { entry } = match;
	if (verb === "add" && entry.archived_at !== undefined) {
		return failure(
			"project.archived",
			`${shown} can't ${words.verb} ${ref.id}: ${key} is archived, so nothing new can ${words.verb} its work.`,
			{
				hint: `Unarchive it first with \`shipfr project unarchive ${key}\`.`,
				details: { ref: ref.ref, uid: entry.uid, path: entry.path, archived_at: entry.archived_at },
			},
		);
	}
	const linked = await cross.linked(entry.uid);
	if (linked.kind !== "read") {
		const message = linked.kind === "unavailable" ? linked.message : "";
		return failure(
			"project.unavailable",
			`${ref.id} can't be read: ${key}'s folder ${entry.path} is unavailable${message === "" ? "" : ` (${message})`}.`,
			{
				hint:
					verb === "add"
						? `Make the folder readable again, then add ${words.noun}.`
						: "Remove the entry by the issue's UID instead: it is matched as written.",
				details: { ref: ref.ref, uid: entry.uid, path: entry.path },
			},
		);
	}
	const found = findIssue(linked.files, ref, linked.project, "Name");
	if (!found.ok) return found;
	const uid = found.value.detail.uid;
	if (uid === null) {
		return failure(
			"validation.failed",
			`${ref.id} (${found.value.detail.file} in ${key}) has no readable uid, so nothing can wait on it until the file is fixed.`,
			{ details: { file: found.value.detail.file, project_uid: entry.uid } },
		);
	}
	return success({ project: entry.uid, issue: uid });
}

/** The UID of the one issue of this project a reference names. */
function resolve(
	files: readonly IssueFile[],
	ref: IssueRef,
	project: ProjectDetail,
): Outcome<string> {
	const found = findIssue(files, ref, project, "Name");
	if (!found.ok) return found;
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

/** One node of the cycle search: an issue in a project, with its readable ID when found. */
interface Node extends Target {
	readonly id: string | null;
	readonly key: string | null;
}

/**
 * `dependency.cycle` when `self` waiting on `target` would close a cycle, else null, with the projects the search
 * couldn't read either way. Searches breadth first from the target through `blocked_by` entries, in file order, in
 * this project and every readable project an entry leads to (each read once). A cycle within this project is refused
 * as before; one whose path crosses a project also gives `details.path`, the IDs with their project keys, and
 * `details.unread`, the projects the search couldn't read.
 */
async function cycleRefusal(
	files: readonly IssueFile[],
	project: ProjectDetail,
	self: string,
	target: Target,
	shown: string,
	ref: string,
	cross: CrossReader,
): Promise<{ readonly refusal: Outcome<never> | null; readonly unread: readonly UnreadProject[] }> {
	const home = project.uid;
	const unread: UnreadProject[] = [];
	const filesOf = async (
		uid: string,
	): Promise<{ files: readonly IssueFile[]; key: string | null } | null> => {
		if (uid === home) return { files, key: project.key };
		const linked = await cross.linked(uid);
		if (linked.kind === "read") return { files: linked.files, key: linked.project.key };
		if (linked.kind === "unavailable" && !unread.some((u) => u.uid === uid)) {
			unread.push({
				uid,
				key: linked.key,
				path: linked.path,
				reason: "unavailable",
				message: linked.message,
			});
		}
		return null;
	};
	const nodeOf = async (t: Target): Promise<Node> => {
		const read = await filesOf(t.project);
		const id = read?.files.find(({ detail }) => detail.uid === t.issue)?.detail.id ?? null;
		return { ...t, id, key: read?.key ?? null };
	};
	const edgesOf = async (t: Target): Promise<Target[]> => {
		if (t.project === home && t.issue === self) return [];
		const read = await filesOf(t.project);
		if (read === null) return [];
		const out: Target[] = [];
		for (const { detail, links } of read.files) {
			if (detail.uid !== t.issue) continue;
			for (const entry of links ?? detail.blocked_by) out.push(targetOf(entry, t.project));
		}
		return out;
	};
	const start: Target = { project: home, issue: self };
	let cycle: Target[] | null = null;
	if (same(target, start)) cycle = [start, start];
	else {
		const keyOf = (t: Target): string => `${t.project}/${t.issue}`;
		const previous = new Map<string, Target>([[keyOf(target), start]]);
		const queue: Target[] = [target];
		search: for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
			for (const next of await edgesOf(node)) {
				if (same(next, start)) {
					const chain = [node];
					for (let at = node; !same(at, target); ) {
						at = previous.get(keyOf(at)) as Target;
						chain.unshift(at);
					}
					cycle = [start, ...chain, start];
					break search;
				}
				if (previous.has(keyOf(next))) continue;
				previous.set(keyOf(next), node);
				queue.push(next);
			}
		}
	}
	if (cycle === null) return { refusal: null, unread };
	// Only a cycle that crosses a project gives its path with project keys and the projects left unread.
	const crossed = cycle.some((node) => node.project !== home);
	const nodes = await Promise.all(cycle.map(nodeOf));
	const shownOf = (node: Node): string => node.id ?? node.issue;
	const path = nodes.map(shownOf);
	const targetNode = nodes[1] as Node;
	const refusal: Outcome<never> = failure(
		"dependency.cycle",
		`${shown} can't wait on ${shownOf(targetNode)}: that would make a cycle, ${path.join(" → ")}. Nothing was written.`,
		{
			hint: same(target, start)
				? "An issue can't wait on itself."
				: "Remove one of these dependencies first, with `shipfr issue dep remove`.",
			details: {
				ref,
				cycle: nodes.map((node) => ({ uid: node.issue, id: node.id })),
				...(crossed
					? {
							path: nodes.map((node) => ({
								project_uid: node.project,
								project_key: node.key,
								uid: node.issue,
								id: node.id,
							})),
							unread,
						}
					: {}),
			},
		},
	);
	return { refusal, unread };
}
