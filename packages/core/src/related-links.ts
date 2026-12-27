import type {
	Blocker,
	CrossProjectEntry,
	Diagnostic,
	LinkEntry,
	Outcome,
	ProjectDetail,
	RelatedEdit,
	UnreadProject,
} from "@shipfr/contracts";
import {
	type CrossReader,
	crossBlocker,
	crossBlocks,
	type LinkedSet,
	resolveCrossPrerequisite,
} from "./cross-projects.ts";
import {
	blockerOf,
	type LinkHolder,
	type LinkWords,
	resolveTarget,
	same,
	type Target,
	targetOf,
} from "./dependencies.ts";
import type { BlockedByEdit } from "./edit-values.ts";
import type { IssueFile } from "./issue-view.ts";
import type { IssueRef } from "./issues.ts";
import { failure, success } from "./outcome.ts";

// ADR 0031: related and duplicate links. Each is stored once, on the issue where it was made, in ADR 0013's entry
// forms; the other side is derived on read. A target must be readable to add; removing always works.

const RELATED: LinkWords = { verb: "be related to", noun: "the link" };
const DUPLICATE: LinkWords = { verb: "duplicate", noun: "the link" };

/** An entry for the file: a UID for an issue of the home project, else a mapping of its two UIDs (ADR 0013). */
function entryOf(target: Target, home: string): LinkEntry {
	return target.project === home
		? target.issue
		: { project_uid: target.project, issue_uid: target.issue };
}

/** A target as a `Blocker`: the issue it names, in this project or another, with its disclosure. */
export function linkBlocker(
	target: Target,
	home: string,
	files: readonly IssueFile[],
	linked: LinkedSet,
): Blocker {
	if (target.project === home) return blockerOf(files, target.issue);
	const { done: _done, ...shown } = crossBlocker(
		resolveCrossPrerequisite({ project_uid: target.project, issue_uid: target.issue }, linked),
	);
	return shown;
}

/** The files of the project a target is in: the home project's, or another readable one's (read once). */
async function filesOf(
	target: Target,
	home: string,
	files: readonly IssueFile[],
	cross: CrossReader,
): Promise<readonly IssueFile[] | null> {
	if (target.project === home) return files;
	const linked = await cross.linked(target.project);
	return linked.kind === "read" ? linked.files : null;
}

/** Whether `holder`'s file has an entry naming `target`, read in the holder's own project. */
function names(
	holder: IssueFile,
	holderProject: string,
	list: "related" | "duplicate",
	target: Target,
): boolean {
	const entries =
		list === "related"
			? (holder.related ?? [])
			: holder.duplicate == null
				? []
				: [holder.duplicate];
	return entries.some((entry) => same(targetOf(entry, holderProject), target));
}

/** An issue's `related` after an edit, and what happened to each issue the edit named. */
export interface NextRelated {
	/** As it will be written, in file order: entries kept as written, new ones appended. */
	readonly list: readonly LinkEntry[];
	readonly related: RelatedEdit;
	/** The other issues that hold an entry naming this one, for a removal (written separately, ADR 0031). */
	readonly elsewhere: readonly Target[];
}

/**
 * The issue's `related` after adding or removing issues (ADR 0031), from the files core read under the project lock.
 * An added reference is resolved as a dependency's is (ADR 0013), so its project must be readable and not archived;
 * the issue itself is `invalid_input`, and one already related on either side is left as it is. A removed UID is
 * matched as written; an issue whose own `related` names this one is reported in `elsewhere`, for its own write.
 */
export async function nextRelated(
	files: readonly IssueFile[],
	issue: LinkHolder,
	project: ProjectDetail,
	edit: BlockedByEdit,
	shown: string,
	cross: CrossReader,
): Promise<Outcome<NextRelated>> {
	const self = issue.detail.uid;
	if (self === null) {
		return failure(
			"validation.failed",
			`${shown} (${issue.detail.file}) has no readable uid, so its related issues can't be changed.`,
			{ details: { file: issue.detail.file } },
		);
	}
	const home = project.uid;
	const me: Target = { project: home, issue: self };
	const current: readonly LinkEntry[] = issue.related ?? [];
	const changed: Target[] = [];
	const already: Target[] = [];
	const listed = (list: readonly LinkEntry[], target: Target): boolean =>
		list.some((entry) => same(targetOf(entry, home), target));
	/** The target's own file, when its project can be read and it is found there. */
	const fileOf = async (target: Target): Promise<IssueFile | null> =>
		(await filesOf(target, home, files, cross))?.find(
			({ detail }) => detail.uid === target.issue,
		) ?? null;

	if (edit.kind === "add") {
		let list = [...current];
		for (const ref of edit.refs) {
			const resolved = await resolveTarget(files, ref, project, shown, cross, "add", RELATED);
			if (!resolved.ok) return resolved;
			const target = resolved.value;
			if (same(target, me)) {
				return failure(
					"invalid_input",
					`${shown} can't be related to itself. Nothing was written.`,
					{
						details: { field: "related", ref: ref.ref },
					},
				);
			}
			const other = await fileOf(target);
			const held = other !== null && names(other, target.project, "related", me);
			if (listed(list, target) || held) {
				if (!already.some((t) => same(t, target))) already.push(target);
			} else {
				list = [...list, entryOf(target, home)];
				changed.push(target);
			}
		}
		return success(await relatedResult(files, project, list, changed, already, [], cross));
	}

	const remove: Target[] = [];
	const elsewhere: Target[] = [];
	for (const ref of edit.refs) {
		const found = await removedTargets(files, issue, project, ref, shown, cross);
		if (!found.ok) return found;
		let any = false;
		for (const target of found.value) {
			if (listed(current, target)) {
				if (!remove.some((t) => same(t, target))) remove.push(target);
				any = true;
			}
			const other = await fileOf(target);
			if (other !== null && names(other, target.project, "related", me)) {
				if (!elsewhere.some((t) => same(t, target))) elsewhere.push(target);
				any = true;
			}
			if (any && !changed.some((t) => same(t, target))) changed.push(target);
		}
		if (!any) {
			const first = found.value[0] ?? {
				project: home,
				issue: ref.kind === "uid" ? ref.uid : ref.ref,
			};
			if (!already.some((t) => same(t, first))) already.push(first);
		}
	}
	const list = current.filter(
		(entry) => !remove.some((target) => same(targetOf(entry, home), target)),
	);
	return success(await relatedResult(files, project, list, changed, already, elsewhere, cross));
}

/**
 * The targets a removed reference may mean: a readable ID resolved (in this project or by its key in another); a UID
 * matched as written against this issue's entries, else an issue of this project with that UID, else an issue of
 * another project whose `related` names this one (found as `issue show` finds that side), else as an issue of this
 * project, so an entry that names no issue, or one in a project that can't be read, can always go.
 */
async function removedTargets(
	files: readonly IssueFile[],
	issue: LinkHolder,
	project: ProjectDetail,
	ref: IssueRef,
	shown: string,
	cross: CrossReader,
): Promise<Outcome<Target[]>> {
	const home = project.uid;
	if (ref.kind === "uid") {
		const uid = ref.uid.toLowerCase();
		const written = (issue.related ?? [])
			.map((entry) => targetOf(entry, home))
			.filter((t) => t.issue === uid);
		if (written.length > 0) return success(written);
		const plain: Target = { project: home, issue: uid };
		if (issue.detail.uid === null || files.some(({ detail }) => detail.uid === uid)) {
			return success([plain]);
		}
		const { related } = await crossBlocks(cross, project, issue.detail.uid);
		const holder = related.find((blocker) => blocker.uid === uid && blocker.project_uid != null);
		return success(
			holder?.project_uid == null ? [plain] : [{ project: holder.project_uid, issue: uid }],
		);
	}
	const resolved = await resolveTarget(files, ref, project, shown, cross, "remove", RELATED);
	return resolved.ok ? success([resolved.value]) : resolved;
}

async function relatedResult(
	files: readonly IssueFile[],
	project: ProjectDetail,
	list: readonly LinkEntry[],
	changed: readonly Target[],
	already: readonly Target[],
	elsewhere: readonly Target[],
	cross: CrossReader,
): Promise<NextRelated> {
	const home = project.uid;
	const targets = [...list.map((entry) => targetOf(entry, home)), ...changed, ...already];
	await Promise.all(
		[...new Set(targets.map((t) => t.project))]
			.filter((uid) => uid !== home)
			.map((uid) => cross.linked(uid)),
	);
	const of = (items: readonly Target[]): Blocker[] =>
		items.map((target) => linkBlocker(target, home, files, cross.loaded));
	return {
		list,
		related: {
			changed: of(changed),
			already: of(already),
			related: of(list.map((entry) => targetOf(entry, home))),
		},
		elsewhere,
	};
}

/** An issue's `duplicate_of` after an edit, the issue it names, and the projects the loop search couldn't read. */
export interface NextDuplicate {
	readonly entry: LinkEntry | null;
	readonly duplicate: Blocker | null;
	readonly unread: readonly UnreadProject[];
}

/**
 * The issue's `duplicate_of` after an edit (ADR 0031): null clears it; a reference is resolved as a dependency's is.
 * The issue itself, or a canonical issue whose own `duplicate_of` chain leads back here (in any readable project), is
 * `dependency.cycle` with `details.reason: "duplicate"` and the path.
 */
export async function nextDuplicate(
	files: readonly IssueFile[],
	issue: LinkHolder,
	project: ProjectDetail,
	ref: IssueRef | null,
	shown: string,
	cross: CrossReader,
): Promise<Outcome<NextDuplicate>> {
	if (ref === null) return success({ entry: null, duplicate: null, unread: [] });
	const self = issue.detail.uid;
	if (self === null) {
		return failure(
			"validation.failed",
			`${shown} (${issue.detail.file}) has no readable uid, so it can't be marked a duplicate.`,
			{ details: { file: issue.detail.file } },
		);
	}
	const home = project.uid;
	const resolved = await resolveTarget(files, ref, project, shown, cross, "add", DUPLICATE);
	if (!resolved.ok) return resolved;
	const target = resolved.value;
	const me: Target = { project: home, issue: self };
	// The chain from the target through each `duplicate_of`, until it ends, can't be read, or comes back here.
	const chain: Target[] = [me, target];
	const unread: UnreadProject[] = [];
	let at = target;
	const seen = new Set<string>([`${me.project}/${me.issue}`]);
	while (!same(at, me) && !seen.has(`${at.project}/${at.issue}`)) {
		seen.add(`${at.project}/${at.issue}`);
		const inProject = await filesOf(at, home, files, cross);
		if (inProject === null) {
			const linked = cross.loaded.get(at.project);
			if (linked?.kind === "unavailable" && !unread.some((u) => u.uid === at.project)) {
				unread.push({
					uid: at.project,
					key: linked.key,
					path: linked.path,
					reason: "unavailable",
					message: linked.message,
				});
			}
			break;
		}
		const file = inProject.find(({ detail }) => detail.uid === at.issue);
		const next = file?.duplicate == null ? null : targetOf(file.duplicate, at.project);
		if (next === null) break;
		chain.push(next);
		at = next;
	}
	const looped = same(chain[chain.length - 1] as Target, me);
	if (looped) {
		await Promise.all(
			[...new Set(chain.map((t) => t.project))]
				.filter((uid) => uid !== home)
				.map((uid) => cross.linked(uid)),
		);
		const nodes = chain.map((t) => {
			const blocker = linkBlocker(t, home, files, cross.loaded);
			return {
				project_uid: t.project,
				project_key: t.project === home ? project.key : (blocker.project_key ?? null),
				uid: t.issue,
				id: blocker.id,
			};
		});
		const path = nodes.map((node) => node.id ?? node.uid);
		return failure(
			"dependency.cycle",
			same(target, me)
				? `${shown} can't duplicate itself. Nothing was written.`
				: `${shown} can't duplicate ${path[1]}: its duplicates lead back, ${path.join(" → ")}. Nothing was written.`,
			{
				hint: same(target, me)
					? "Name the issue it duplicates."
					: `Clear one of these first, with \`shipfr issue duplicate <id> --clear\`.`,
				details: { ref: ref.ref, reason: "duplicate", path: nodes, unread },
			},
		);
	}
	await filesOf(target, home, files, cross);
	return success({
		entry: entryOf(target, home),
		duplicate: linkBlocker(target, home, files, cross.loaded),
		unread,
	});
}

/**
 * The warnings `issue show` gives for an issue's own entries (ADR 0031): one per `related` entry, and one for
 * `duplicate_of`, that names no issue it can show, with the entry's disclosure; `link.duplicate_cycle` when its
 * `duplicate_of` chain leads back to it.
 */
export function linkWarnings(
	related: readonly Blocker[],
	relatedEntries: readonly LinkEntry[],
	duplicate: Blocker | null,
	duplicateEntry: LinkEntry | null,
	loop: readonly string[] | null,
	shown: string,
): Diagnostic[] {
	const warnings: Diagnostic[] = [];
	const why = (blocker: Blocker) => blocker.disclosure ?? (blocker.resolved ? null : "unresolved");
	// One warning per issue named: an issue written twice (its UID and a mapping of its own project) is shown once.
	const warned = new Set<string>();
	for (const [i, blocker] of related.entries()) {
		const disclosure = why(blocker);
		const entry = relatedEntries[i];
		if (disclosure === null || disclosure === "archived" || entry === undefined) continue;
		const named = `${blocker.project_uid ?? ""}/${blocker.uid}`;
		if (warned.has(named)) continue;
		warned.add(named);
		warnings.push({
			code: "link.related_unresolved",
			severity: "warning",
			message: `${shown}'s related ${describe(blocker)} ${because(disclosure)}.`,
			details: { entry, disclosure },
		});
	}
	if (duplicate !== null && duplicateEntry !== null) {
		const disclosure = why(duplicate);
		if (disclosure !== null && disclosure !== "archived") {
			warnings.push({
				code: "link.duplicate_unresolved",
				severity: "warning",
				message: `${shown} duplicates ${describe(duplicate)}, which ${because(disclosure)}.`,
				details: { entry: duplicateEntry, disclosure },
			});
		}
	}
	if (loop !== null) {
		warnings.push({
			code: "link.duplicate_cycle",
			severity: "warning",
			message: `${shown}'s duplicates lead back to it: ${loop.join(" → ")}. Clear one with \`shipfr issue duplicate <id> --clear\`.`,
		});
	}
	return warnings;
}

function describe(blocker: Blocker): string {
	const name = blocker.id ?? blocker.uid;
	return blocker.project_key == null ? name : `${name} (${blocker.project_key})`;
}

function because(disclosure: "unavailable" | "not_registered" | "unresolved"): string {
	switch (disclosure) {
		case "unavailable":
			return "is in a project that can't be read now";
		case "not_registered":
			return "is in a project that isn't registered";
		case "unresolved":
			return "names no issue";
	}
}

/** An issue's file, wherever it is: undefined when its project can't be read or it names no issue there. */
export type FileAt = (target: Target) => Promise<IssueFile | undefined>;

/**
 * The `duplicate_of` chain from an issue, as IDs, when it leads back to the issue; null otherwise. It is followed hop
 * by hop, each hop's issue read in its own project (`fileAt`), until it ends, comes back, or reaches an issue that
 * can't be read; a chain can't be longer than the issues it passes through.
 */
export async function duplicateLoop(start: Target, fileAt: FileAt): Promise<string[] | null> {
	const chain: string[] = [];
	const seen = new Set<string>();
	let at: Target = start;
	for (;;) {
		seen.add(`${at.project}/${at.issue}`);
		const file = await fileAt(at);
		chain.push(file?.detail.id ?? at.issue);
		if (file?.duplicate == null) return null;
		const next = targetOf(file.duplicate, at.project);
		if (same(next, start)) return [...chain, chain[0] as string];
		if (seen.has(`${next.project}/${next.issue}`)) return null;
		at = next;
	}
}

/** The cross-project entries an issue's links name, for loading those projects once. */
export function crossEntriesOf(entries: readonly LinkEntry[], home: string): CrossProjectEntry[] {
	const out: CrossProjectEntry[] = [];
	for (const entry of entries) {
		if (typeof entry === "string" || entry.project_uid === home) continue;
		if (!out.some((o) => o.project_uid === entry.project_uid && o.issue_uid === entry.issue_uid)) {
			out.push(entry);
		}
	}
	return out;
}
