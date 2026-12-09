import type { Diagnostic, ProjectRef } from "@shipfr/contracts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import { locate } from "./frontmatter-rules.ts";
import { fileNameId, keyOfId } from "./issue-ids.ts";
import { type IssueFile, withDiagnostics } from "./issue-view.ts";
import { isProjectKey } from "./values.ts";

/**
 * The rules of ADR 0001 that compare files: each issue against its project, identity across files, the
 * `blocked_by` links, and the parents (ADR 0017). Values that broke their own rule are null in the views, so they are not compared again.
 */
export function checkIssueSet(
	project: Pick<ProjectRef, "uid" | "key"> & ProjectOwner,
	files: readonly IssueFile[],
): IssueFile[] {
	const found = new Map<IssueFile, Diagnostic[]>(files.map((file) => [file, []]));
	const add = (file: IssueFile, diagnostic: Diagnostic): void => {
		found.get(file)?.push(diagnostic);
	};
	const projectKey = project.key !== null && isProjectKey(project.key) ? project.key : null;

	for (const file of files) {
		const { detail } = file;
		const at = locate(file);
		if (detail.project_uid !== null && !ownsProjectUid(project, detail.project_uid)) {
			add(file, {
				code: "validation.project_mismatch",
				severity: "error",
				message: `\`project_uid\` is ${detail.project_uid}, but this project's uid is ${ownedText(project)}; the file may have been copied from another project.`,
				...at("project_uid"),
			});
		}
		if (detail.id !== null) {
			const key = keyOfId(detail.id);
			if (projectKey !== null && key !== projectKey) {
				add(file, {
					code: "validation.project_mismatch",
					severity: "error",
					message: `\`id\` ${detail.id} uses the key ${key}, but this project's key is ${projectKey}.`,
					...at("id"),
				});
			}
			const fromName = fileNameId(file.name);
			if (fromName !== detail.id) {
				add(file, {
					code: "identity.file_name_mismatch",
					severity: "warning",
					message:
						fromName === null
							? `The file name doesn't start with the issue's id, ${detail.id}; the name is only a hint.`
							: `The file name starts with ${fromName}, but \`id\` is ${detail.id}; the name is only a hint.`,
					...at("id"),
				});
			}
		}
		if (detail.uid !== null && detail.blocked_by.includes(detail.uid)) {
			add(file, {
				code: "validation.bad_value",
				severity: "error",
				message: "`blocked_by` lists the issue itself.",
				...at("blocked_by"),
			});
		}
	}

	for (const group of groupBy(files, (file) => file.detail.uid)) {
		for (const file of group) {
			add(file, {
				code: "identity.duplicate_uid",
				severity: "error",
				message: `${others(group, file)} the same uid, ${file.detail.uid}. None of these files is written until each has its own uid.`,
				...locate(file)("uid"),
			});
		}
	}
	for (const group of groupBy(files, (file) => file.detail.id)) {
		for (const file of group) {
			add(file, {
				code: "identity.duplicate_id",
				severity: "warning",
				message: `${others(group, file)} the same id, ${file.detail.id}. Look these issues up by UID until one has a new id.`,
				...locate(file)("id"),
			});
		}
	}

	const uids = new Set(
		files.flatMap((file) => (file.detail.uid === null ? [] : [file.detail.uid])),
	);
	for (const file of files) {
		for (const entry of new Set(file.detail.blocked_by)) {
			if (uids.has(entry)) continue;
			add(file, {
				code: "link.unresolved",
				severity: "warning",
				message: `\`blocked_by\` lists ${entry}, which matches no issue in this project.`,
				...locate(file)("blocked_by"),
			});
		}
	}

	for (const cycle of cycles(files)) {
		const names = [...cycle].map((uid) => readable(files, uid)).sort();
		for (const file of files) {
			if (file.detail.uid === null || !cycle.has(file.detail.uid)) continue;
			add(file, {
				code: "link.cycle",
				severity: "warning",
				message: `\`blocked_by\` forms a cycle: ${names.join(", ")} wait on each other.`,
				...locate(file)("blocked_by"),
			});
		}
	}

	// Parents (ADR 0017): a parent that matches no issue, or a chain of parents that comes back, is a warning; the
	// issues stay usable.
	for (const file of files) {
		const parent = file.detail.parent_uid ?? null;
		if (parent === null || uids.has(parent)) continue;
		add(file, {
			code: "link.parent_unresolved",
			severity: "warning",
			message: `\`parent_uid\` is ${parent}, which matches no issue in this project.`,
			...locate(file)("parent_uid"),
		});
	}
	for (const cycle of parentCycles(files)) {
		const names = cycle.map((uid) => readable(files, uid));
		for (const file of files) {
			if (file.detail.uid === null || !cycle.includes(file.detail.uid)) continue;
			add(file, {
				code: "link.parent_cycle",
				severity: "warning",
				message:
					cycle.length === 1
						? "`parent_uid` names the issue itself."
						: `\`parent_uid\` forms a cycle: ${names.join(", ")} are each other's parents.`,
				...locate(file)("parent_uid"),
			});
		}
	}

	return files.map((file) => withDiagnostics(file, found.get(file) ?? []));
}

/**
 * The cycles of `parent_uid` entries, each as its UIDs in the order the parents are followed. Each issue has at most
 * one parent, so following them from any issue either ends or comes back to an issue already on the way.
 */
function parentCycles(files: readonly IssueFile[]): string[][] {
	const parentOf = new Map<string, string>();
	for (const { detail } of files) {
		if (detail.uid !== null && (detail.parent_uid ?? null) !== null && !parentOf.has(detail.uid)) {
			parentOf.set(detail.uid, detail.parent_uid as string);
		}
	}
	const done = new Set<string>();
	const found: string[][] = [];
	for (const start of parentOf.keys()) {
		const path: string[] = [];
		const onPath = new Map<string, number>();
		let node: string | undefined = start;
		while (node !== undefined && !done.has(node) && !onPath.has(node)) {
			onPath.set(node, path.length);
			path.push(node);
			node = parentOf.get(node);
		}
		if (node !== undefined && onPath.has(node)) found.push(path.slice(onPath.get(node)));
		for (const visited of path) done.add(visited);
	}
	return found;
}

/** The groups of two or more files that share a non-null value. */
function groupBy(
	files: readonly IssueFile[],
	value: (file: IssueFile) => string | null,
): IssueFile[][] {
	const groups = new Map<string, IssueFile[]>();
	for (const file of files) {
		const key = value(file);
		if (key !== null) groups.set(key, [...(groups.get(key) ?? []), file]);
	}
	return [...groups.values()].filter((group) => group.length > 1);
}

function others(group: readonly IssueFile[], file: IssueFile): string {
	const paths = group.filter((other) => other !== file).map((other) => other.detail.file);
	return `${paths.join(", ")} ${paths.length === 1 ? "has" : "have"}`;
}

function readable(files: readonly IssueFile[], uid: string): string {
	return files.find((file) => file.detail.uid === uid)?.detail.id ?? uid;
}

/**
 * The sets of issues whose `blocked_by` entries lead back to themselves (strongly connected components of two or
 * more, by Tarjan's algorithm). Entries that name the issue itself are invalid and reported elsewhere.
 */
function cycles(files: readonly IssueFile[]): Set<string>[] {
	const edges = new Map<string, Set<string>>();
	for (const { detail } of files) {
		if (detail.uid === null) continue;
		const targets = edges.get(detail.uid) ?? new Set<string>();
		for (const entry of detail.blocked_by) if (entry !== detail.uid) targets.add(entry);
		edges.set(detail.uid, targets);
	}

	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const stack: string[] = [];
	const onStack = new Set<string>();
	const found: Set<string>[] = [];
	let next = 0;

	const visit = (node: string): void => {
		index.set(node, next);
		low.set(node, next);
		next += 1;
		stack.push(node);
		onStack.add(node);
		for (const target of edges.get(node) ?? []) {
			if (!edges.has(target)) continue;
			if (!index.has(target)) {
				visit(target);
				low.set(node, Math.min(low.get(node) ?? 0, low.get(target) ?? 0));
			} else if (onStack.has(target)) {
				low.set(node, Math.min(low.get(node) ?? 0, index.get(target) ?? 0));
			}
		}
		if (low.get(node) !== index.get(node)) return;
		const component = new Set<string>();
		for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
			onStack.delete(member);
			component.add(member);
			if (member === node) break;
		}
		if (component.size > 1) found.push(component);
	};

	for (const node of edges.keys()) if (!index.has(node)) visit(node);
	return found;
}
