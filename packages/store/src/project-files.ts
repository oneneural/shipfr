import { existsSync, lstatSync, realpathSync } from "node:fs";
import { lutimes, mkdir, rmdir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { PortFailure } from "@shipfr/core";
import { checkedOps, type FileOps, withRetryOf } from "./file-ops.ts";
import { type LinkRules, linkOut, type ProjectLinks } from "./project-links.ts";

// The calls that change a project's files (SHIP-490). A repository can carry `.shipfr`, a record folder or a documents
// folder as a symbolic link, and Git checks it out as one. So each call here first has the links on the way judged by
// their text (`linkOut`), then takes the real path of the folder it changes, and is refused unless that is in the
// project and not in a Git folder. Every write, move and removal of the
// content store goes through one of these objects; it imports no call that changes a file itself.
//
// The check is synchronous and runs right before the call. Node has no call relative to an open folder (`openat`,
// `renameat`), so another program of this user that swaps a folder for a link in the microseconds between isn't seen.

/** The calls that change files under one project's root, each refused where its folder leads out of the project. */
export interface ProjectFiles extends FileOps, ProjectLinks {
	/**
	 * Throws `io.failure`, naming the link, when a write in `folder` (under the root) would land outside the project or
	 * in a Git folder, or when a link on the way leads nowhere. A folder that isn't there yet passes: making it is checked.
	 */
	check(folder: string): void;
	mkdir(folder: string): Promise<void>;
	/** Removes an empty folder. */
	rmdir(folder: string): Promise<void>;
	/** Sets the access and modification time, of a link itself rather than its target. */
	lutimes(path: string, accessed: Date, modified: Date): Promise<void>;
}

export function createProjectFiles(
	root: string,
	ops: FileOps,
	rules: LinkRules = {},
): ProjectFiles {
	const check = (folder: string): void => checkFolder(root, folder, rules);
	const checked = checkedOps(ops, (path) => check(dirname(path)));
	const files: ProjectFiles = {
		...checked,
		linkOut: (path) => linkOut(root, path, rules),
		check,
		async open(path, flags, mode) {
			// The one thing a write opens to read is a folder, to sync it.
			if (flags === "r") check(path);
			return checked.open(path, flags, mode);
		},
		async mkdir(folder) {
			check(dirname(folder));
			await mkdir(folder);
		},
		async rmdir(folder) {
			check(dirname(folder));
			await rmdir(folder);
		},
		async lutimes(path, accessed, modified) {
			check(dirname(path));
			await lutimes(path, accessed, modified);
		},
	};
	return withRetryOf(files, checked);
}

function checkFolder(root: string, folder: string, rules: LinkRules): void {
	const link = linkOut(root, folder, rules);
	if (link !== null) throw refused(join(root, link.path), "leads out of the project");
	const top = realOrNull(root);
	// The project's own folder is gone: the call says so.
	if (top === null) return;
	const real = realOrNull(folder);
	const plain = join(top, relative(root, folder));
	if (real !== null && (real === plain || problemOf(top, real) === null)) return;
	// Which link it is: the first folder from the root down that leads somewhere it may not.
	let at = root;
	for (const segment of relative(root, folder).split(sep)) {
		at = join(at, segment);
		const target = realOrNull(at);
		if (target === null) {
			if (!isLink(at)) return;
			throw refused(at, "leads nowhere");
		}
		const problem = problemOf(top, target);
		if (problem !== null) throw refused(at, problem);
	}
	// It led out a moment ago and doesn't now: something is changing it, so nothing is written.
	if (real !== null) throw refused(folder, problemOf(top, real) ?? "leads out of the project");
}

/** Why nothing may be written in the real folder `real` of the project at the real path `top`, or null. */
function problemOf(top: string, real: string): string | null {
	if (real === top) return null;
	if (!real.startsWith(top.endsWith(sep) ? top : `${top}${sep}`)) return "leads out of the project";
	let at = top;
	for (const segment of relative(top, real).split(sep)) {
		at = join(at, segment);
		if (segment.toLowerCase() === ".git" || isGitFolder(at)) return "leads into a Git folder";
	}
	return null;
}

/** A Git folder under another name: a bare repository, or one made with `--separate-git-dir`. */
function isGitFolder(folder: string): boolean {
	return ["HEAD", "objects", "refs"].every((name) => existsSync(join(folder, name)));
}

/** The system's own real path, as `documents.ts` takes it, so both sides of a comparison are spelled alike. */
function realOrNull(path: string): string | null {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
}

function isLink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

function refused(folder: string, why: string): PortFailure {
	return new PortFailure({
		code: "io.failure",
		message: `${folder} is a symbolic link that ${why}, so ShipFR changes nothing through it.`,
		hint: "Put a real folder in the link's place, or a link to a folder inside the project, then try again.",
		details: { path: folder },
	});
}
