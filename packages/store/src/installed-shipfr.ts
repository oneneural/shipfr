import { readFile, realpath, stat } from "node:fs/promises";
import { basename, delimiter, dirname, extname, join, resolve } from "node:path";
import {
	cmdShimPaths,
	firstProgram,
	isInside,
	isPersonsFolder,
	namesOf,
	onPath,
} from "./health-files.ts";
import { errorCode } from "./io-failure.ts";

// The ShipFR installed now, for a process whose own files an upgrade removed (SHIP-685). A session runs in a
// repository's folder, and a repository can hold a program called `shipfr` or `node`, so what is found is the person's
// `shipfr` by the rule that judges a client's entry (SHIP-678), and nothing is run to find out.

/** The installed ShipFR: how to start it, its arguments going after `args`. */
export interface InstalledShipfr {
	readonly kind: "found";
	/** The `shipfr` found on the PATH, to name it. */
	readonly shipfr: string;
	readonly program: string;
	readonly args: readonly string[];
	/** The PATH to start it with: it finds its Node there, so it holds only the folders `shipfr` was looked for in. */
	readonly path: string;
}

/** A `shipfr` that is on the PATH and isn't started, and why: so that nobody is told that there is none. */
export interface RefusedShipfr {
	readonly kind: "refused";
	readonly shipfr: string;
	readonly why: /** It is in this folder, or a link into it: the repository or the working folder of this process. */
		| { readonly kind: "project"; readonly folder: string }
		/** A `node_modules/.bin`. */
		| { readonly kind: "package_bin" }
		/** A folder the PATH names relative to wherever a program starts. */
		| { readonly kind: "relative" }
		/** On Windows, a shim that doesn't name its script. */
		| { readonly kind: "shim" }
		/** On Windows, npm's or pnpm's shim, with no Node to run its script. */
		| { readonly kind: "no_node" };
}

export interface InstalledShipfrInput {
	/** This process's PATH. */
	readonly path: string;
	/** The folder this process runs in: a repository's, often. */
	readonly cwd: string;
	/** The person's home. */
	readonly home: string;
	readonly platform?: NodeJS.Platform;
	/** PATHEXT on Windows; cmd's own default when unset. */
	readonly pathext?: string;
}

/**
 * The first `shipfr` on the PATH's folders that are the person's: each absolute, none in the repository the process runs
 * in, and none a `node_modules/.bin`, which a project's package manager adds while it runs a script. Refused when it is a
 * link into that repository, when it can't be started without a shell, and when only a folder left out has one. Null
 * when no folder has any.
 */
export async function installedShipfr(
	input: InstalledShipfrInput,
): Promise<InstalledShipfr | RefusedShipfr | null> {
	const { platform = process.platform } = input;
	const projects = await projectsAround(input.cwd, input.home);
	const folders: string[] = [];
	const leftOut: string[] = [];
	for (const folder of input.path.split(delimiter)) {
		const persons = !isPackageBin(folder) && (await isPersonsFolder(folder, projects));
		(persons ? folders : leftOut).push(folder);
	}
	const path = folders.join(delimiter);
	const ours = {
		platform,
		...(input.pathext === undefined ? {} : { pathext: input.pathext }),
	};
	const names = namesOf("shipfr", ours);
	const shipfr = await onPath(names, path);
	if (shipfr === null) return refusedIn(leftOut, names, input.cwd, projects);
	const refused = (why: RefusedShipfr["why"]): RefusedShipfr => ({ kind: "refused", shipfr, why });
	const into = await folderAround(shipfr, projects);
	if (into !== null) return refused({ kind: "project", folder: into });
	if (platform !== "win32") return { kind: "found", shipfr, program: shipfr, args: [], path };
	const script = await scriptOfShim(shipfr);
	if (script === null) return refused({ kind: "shim" });
	const holds = await folderAround(script, projects);
	if (holds !== null) return refused({ kind: "project", folder: holds });
	const node =
		(await firstProgram([join(dirname(shipfr), "node.exe")])) ?? (await onPath(["node.exe"], path));
	if (node === null) return refused({ kind: "no_node" });
	return { kind: "found", shipfr, program: node, args: [script], path };
}

/** The first `shipfr` in the PATH's folders that were left out, and why its folder was; null when none has one. */
async function refusedIn(
	folders: readonly string[],
	names: readonly string[],
	cwd: string,
	projects: readonly string[],
): Promise<RefusedShipfr | null> {
	for (const folder of folders) {
		const shipfr = await firstProgram(names.map((name) => resolve(cwd, folder, name)));
		if (shipfr === null) continue;
		const project = await folderAround(shipfr, projects);
		const why: RefusedShipfr["why"] =
			project !== null
				? { kind: "project", folder: project }
				: isPackageBin(folder)
					? { kind: "package_bin" }
					: { kind: "relative" };
		return { kind: "refused", shipfr, why };
	}
	return null;
}

/** Whether nothing is at `path` any more, links followed. A file that can't be looked at counts as there. */
export async function isGone(path: string): Promise<boolean> {
	try {
		await stat(path);
		return false;
	} catch (error) {
		return isAbsent(error);
	}
}

/**
 * The script that npm's or pnpm's `shipfr.cmd` runs. A `.cmd` file starts only through cmd, whose window would stay open
 * as long as the service runs, so Node is given the script itself. Null for any other shim: it doesn't say what it runs.
 */
async function scriptOfShim(shim: string): Promise<string | null> {
	if (!/\.(cmd|bat)$/i.test(shim)) return null;
	const text = await readFile(shim, "utf8").catch(() => "");
	const scripts = cmdShimPaths(text, dirname(shim)).filter((path) =>
		[".js", ".mjs", ".cjs"].includes(extname(path).toLowerCase()),
	);
	for (const script of scripts) if (!(await isGone(script))) return script;
	return null;
}

function isPackageBin(folder: string): boolean {
	return basename(folder) === ".bin" && basename(dirname(folder)) === "node_modules";
}

/** The first of `folders` that `path` is in, links followed; null when it is in none. */
async function folderAround(path: string, folders: readonly string[]): Promise<string | null> {
	for (const folder of folders) if (await isInside(path, folder)) return folder;
	return null;
}

/**
 * The folders whose files belong to the repository a process in `cwd` runs in: its work tree, each one around that (a
 * submodule's, or a worktree kept in another repository), and the main checkout of a linked worktree. With no
 * repository, it is `cwd` itself. A folder that holds the person's home is theirs, not a project's, unless it is the
 * nearest work tree.
 */
async function projectsAround(cwd: string, home: string): Promise<string[]> {
	const found: string[] = [];
	const add = async (root: string): Promise<void> => {
		if (found.length === 0 || !(await isInside(home, root))) found.push(root);
	};
	let at = await realpath(cwd).catch(() => resolve(cwd));
	for (;;) {
		const dot = join(at, ".git");
		if (!(await isGone(dot))) {
			await add(at);
			const main = await mainCheckout(dot);
			if (main !== null) await add(main);
		}
		if (dirname(at) === at) break;
		at = dirname(at);
	}
	if (found.length > 0) return found;
	return (await isInside(home, cwd)) ? [] : [cwd];
}

/** The main checkout of the linked worktree whose `.git` file this is; null for any other `.git`. */
async function mainCheckout(dot: string): Promise<string | null> {
	try {
		const named = /^gitdir: ([^\r\n]+)/.exec(await readFile(dot, "utf8"))?.[1];
		if (named === undefined) return null;
		const folder = resolve(dirname(dot), named);
		const common = resolve(folder, (await readFile(join(folder, "commondir"), "utf8")).trim());
		return basename(common) === ".git" ? dirname(common) : null;
	} catch {
		return null;
	}
}

function isAbsent(error: unknown): boolean {
	const code = errorCode(error);
	return code === "ENOENT" || code === "ENOTDIR";
}
