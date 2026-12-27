import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { platform as osPlatform } from "node:os";
import { join, relative, win32 } from "node:path";
import type { LinkOut } from "@shipfr/core";

// Links that lead out of a project (SHIP-709, SHIP-712). A repository can carry a symbolic link in place of any folder
// or file, and Git checks it out as one. Whatever ShipFR reads, lists, stats, watches or writes in a project comes past
// `linkOut` first. It judges each link by its own text, before anything resolves it: looking at a target is already too
// much, since a look at `\\computer\share` makes Windows sign in to that computer.

/** What a link's text is judged by, besides the project's root. */
export interface LinkRules {
	/** The system whose paths a link's text is written in; this one by default. */
	readonly platform?: NodeJS.Platform;
	/**
	 * Folders of the person's own that a project may be reached through (the home folder, the ShipFR home), as they are
	 * spelled: an absolute text under one is read as under its real path. Never a path a repository gives.
	 */
	readonly places?: readonly string[];
}

/** The links of one project: what a read asks before it looks at `path`, which is under the root. */
export interface ProjectLinks {
	/** The first link on the way to `path` that leads out of the project (`linkOut`), or null. */
	linkOut(path: string): LinkOut | null;
}

/** What is said of one folder for a run of reads: at its start, and again once every read of the run is done. */
export interface FolderRun {
	readonly before: LinkOut | null;
	readonly after: Promise<LinkOut | null>;
}

/**
 * Judges a record folder once for all the files read from it in one synchronous run (SHIP-709): a list starts its reads
 * together, and each reads its file at once, so the folder is asked for the first and the answer goes when the run
 * ends, before anything else happens. The folder is judged again then, so a link put in its place meanwhile gives
 * nothing. No answer outlives the run: a pull can turn a folder into a link at any time, and the next read must see it.
 */
export function createFolderRuns(
	rules: LinkRules = {},
): (root: string, folder: string) => FolderRun {
	const runs = new Map<string, FolderRun>();
	return (root, folder) => {
		const key = `${root}\0${folder}`;
		const known = runs.get(key);
		if (known !== undefined) return known;
		const before = linkOut(root, folder, rules);
		const after = Promise.resolve().then(() => {
			runs.delete(key);
			return before ?? linkOut(root, folder, rules);
		});
		const run = { before, after };
		runs.set(key, run);
		return run;
	};
}

/** More links than this on one way are left out unread: every system gives up near here, Windows at 63. */
const MOST_LINKS = 40;

/**
 * The first link on the way from `root` to `path` (under it, the last name included) whose text leads out of the
 * project, or null when none does: then the system resolves `path` inside the project, or finds nothing there. Only
 * names inside the project are looked at, each with `lstat`. A name that isn't there ends the way.
 *
 * Synchronous, to run right before the call it guards. Node has no call relative to an open folder, so another program
 * that swaps a folder for a link in the microseconds between isn't seen.
 */
export function linkOut(root: string, path: string, rules: LinkRules = {}): LinkOut | null {
	const { platform = osPlatform() } = rules;
	/** The names still to go, each with the link whose text gave it, and the folder they start in, with no link above it. */
	let names = namesOf(relative(root, path), platform).map((name): Step => ({ name, from: null }));
	let at: readonly string[] = [];
	let top: string | null = null;
	let links = 0;
	while (names.length > 0) {
		const [{ name, from }, ...rest] = names as [Step, ...Step[]];
		names = rest;
		if (name === "..") {
			if (at.length === 0) {
				// Only a link's text climbs: the caller's own path is under the root.
				if (from === null) throw new Error(`${path} is not under ${root}`);
				return from;
			}
			at = at.slice(0, -1);
			continue;
		}
		const here = [...at, name];
		const location = join(root, ...here);
		let target: string;
		try {
			if (!lstatSync(location).isSymbolicLink()) {
				at = here;
				continue;
			}
			target = readlinkSync(location);
		} catch {
			// Nothing there, or nothing this user may look at: the call that follows finds the same.
			return null;
		}
		const link: LinkOut = { path: here.join("/"), target };
		links += 1;
		top ??= realOrNull(root);
		if (top === null) return null;
		const next = links > MOST_LINKS ? null : insideOf(target, at, top, root, rules);
		if (next === null) return link;
		at = next.at;
		names = [...next.names.map((each): Step => ({ name: each, from: link })), ...rest];
	}
	return null;
}

interface Step {
	readonly name: string;
	readonly from: LinkOut | null;
}

/** Where to go on from: the names to go, `..` among them, and the folder they start in, as names below the root. */
export interface Inside {
	readonly at: readonly string[];
	readonly names: readonly string[];
}

/**
 * Where the text of a link in the folder `at` goes on inside the project, or null when the text leads out: to another
 * computer, a device or another drive, to an absolute path not under the root, or up above the root and not back by
 * the root's own names. `top` is the root's real path. Only text is compared, and nothing the text names is looked at.
 *
 * A `..` after a name stays among the names, since on macOS and Linux it is the parent of wherever that name leads.
 * Windows settles each `..` in the text itself first, so here too.
 */
export function insideOf(
	target: string,
	at: readonly string[],
	top: string,
	root: string,
	{ platform = osPlatform(), places = [] }: LinkRules = {},
): Inside | null {
	const text = platform === "win32" ? plainWindows(target, top) : target;
	if (text === null || text === "") return null;
	if (!isWhole(text, platform)) {
		const names = namesOf(text, platform);
		const climbs = names.findIndex((name) => name !== "..");
		const up = climbs === -1 ? names.length : climbs;
		if (up <= at.length) return { at, names };
		const from = [...wholeNames(top, platform), ...at].slice(0, -up);
		return below(wholeNames(top, platform), [...from, ...names.slice(up)], platform);
	}
	const whole = wholeNames(text, platform);
	for (const folder of [top, root]) {
		const found = below(wholeNames(folder, platform), whole, platform);
		if (found !== null) return found;
	}
	for (const place of places) {
		const under = below(wholeNames(place, platform), whole, platform);
		const real = under === null ? null : realOrNull(place);
		if (under === null || real === null) continue;
		const names = [...wholeNames(real, platform), ...under.names];
		const found = below(wholeNames(top, platform), names, platform);
		if (found !== null) return found;
	}
	return null;
}

/** The names of `path` after those of `folder`, compared as text (without case on Windows); null when it isn't under it. */
function below(
	folder: readonly string[],
	path: readonly string[],
	platform: NodeJS.Platform,
): Inside | null {
	const fold = (name: string): string => (platform === "win32" ? name.toLowerCase() : name);
	const same = folder.every((name, i) => fold(name) === fold(path[i] ?? ""));
	return same ? { at: [], names: path.slice(folder.length) } : null;
}

function isWhole(text: string, platform: NodeJS.Platform): boolean {
	return platform === "win32" ? /^(?:[A-Za-z]:)?\\/.test(text) : text.startsWith("/");
}

/** An absolute path's names. On Windows its drive is the first; a share's first is `\\\\`, then its computer. */
function wholeNames(path: string, platform: NodeJS.Platform): string[] {
	if (platform === "win32" && /^[\\/]{2}/.test(path)) return ["\\\\", ...namesOf(path, platform)];
	// macOS keeps `/tmp`, `/var` and `/etc` in `/private`: one folder under two names.
	const real =
		platform === "darwin" ? path.replace(/^\/+(?=(?:tmp|var|etc)(?:\/|$))/, "/private/") : path;
	return namesOf(real, platform);
}

/**
 * A Windows link's text as a plain path, each `..` settled as Windows does: without the prefix that turns path rules
 * off (`\\?\C:\x`, `\??\C:\x`, `\\?\UNC\computer\share`), and with the project's drive where it names none (`\x`).
 * Null for a device, a volume, a path in a drive's current folder (`C:x`) or a file's second stream (`x:y`).
 */
function plainWindows(target: string, top: string): string | null {
	const text = target.replaceAll("/", "\\");
	const bare = /^\\(?:\\\?|\?\?|\\\.)\\(.*)$/s.exec(text)?.[1];
	let plain = text;
	if (bare !== undefined) {
		if (/^UNC\\/i.test(bare)) plain = `\\\\${bare.slice(4)}`;
		else if (/^[A-Za-z]:\\/.test(bare)) plain = bare;
		else return null;
	}
	if (plain.replace(/^[A-Za-z]:(?=\\)/, "").includes(":")) return null;
	if (/^\\(?!\\)/.test(plain)) plain = `${win32.parse(top).root.replace(/\\$/, "")}${plain}`;
	return win32.normalize(plain);
}

function namesOf(path: string, platform: NodeJS.Platform): string[] {
	return path
		.split(platform === "win32" ? /[\\/]/ : "/")
		.filter((name) => name !== "" && name !== ".");
}

function realOrNull(path: string): string | null {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
}
