import { existsSync, lstatSync, type Stats } from "node:fs";
import { posix, win32 } from "node:path";
import type { Outcome } from "@shipfr/contracts";

export interface DataFolderInput {
	/** The environment, passed in so nothing reads `process.env` directly. */
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly platform: NodeJS.Platform;
	/** The user's home folder; empty when the system knows none. */
	readonly home: string;
	/** The working folder, only to find and name the data that a relative path has led to until now. */
	readonly cwd?: string;
}

/**
 * The user data folder: `SHIPFR_HOME` when set, otherwise the platform's convention (doc-3): Application Support
 * on macOS, `%LOCALAPPDATA%` on Windows, and `$XDG_DATA_HOME` or `~/.local/share` elsewhere.
 *
 * It holds claim tokens and the review key, so it is an absolute path or `invalid_input`, never a folder that depends on
 * where a command runs: that one can be in a repository (SHIP-653, SHIP-646). A `~` is not expanded.
 */
export function resolveDataFolder(input: DataFolderInput): Outcome<string> {
	const { env, platform } = input;
	const named = nonEmpty(env.SHIPFR_HOME);
	if (named !== undefined) {
		return isAbsolutePath(named, platform)
			? found(named)
			: refused(input, "SHIPFR_HOME", named, named);
	}
	const folder = platformFolder(input);
	if (isAbsolutePath(folder, platform)) return found(folder);
	const local = platform === "win32" ? nonEmpty(env.LOCALAPPDATA) : undefined;
	return local === undefined
		? refused(input, homeVariable(platform), input.home, folder)
		: refused(input, "LOCALAPPDATA", local, folder);
}

/**
 * Whether a path names one place whatever folder, and on Windows whatever drive, a command runs in. On Windows that is
 * a drive's folder (`C:\x`) or a share's (`\\server\share`): `C:x`, `\x` and `/x` depend on the current one. Elsewhere,
 * WSL included, a Windows path is a relative one. `compile-cache.ts` in the app has its copy, held to the same table.
 */
export function isAbsolutePath(path: string, platform: NodeJS.Platform): boolean {
	return platform === "win32"
		? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(path)
		: path.startsWith("/");
}

/**
 * What an empty `HOME` left in the working folder, in words, or null: until it counted as not set, ShipFR kept its data
 * there (SHIP-646).
 */
export function leftByEmptyHome(input: DataFolderInput): string | null {
	const { env, platform, cwd } = input;
	const variable = homeVariable(platform);
	if (cwd === undefined || env[variable] !== "") return null;
	if (nonEmpty(env.SHIPFR_HOME) !== undefined) return null;
	const folder = platformFolder({ ...input, home: "" });
	const left = isAbsolutePath(folder, platform) ? null : usedFolder(input, folder);
	if (left === null) return null;
	return `${variable} is empty, so ShipFR uses your account's own home folder. What it wrote before with ${variable} empty is in ${left}, claims and keys included: set SHIPFR_HOME to that folder to go on with it, or delete it when you no longer need it.${inRepository(left, platform)}`;
}

/** The platform's own folder: relative when the home is. */
function platformFolder({ env, platform, home }: DataFolderInput): string {
	// Each platform's path joins with its own separator, whatever system works it out (SHIP-364.3).
	if (platform === "win32") {
		return win32.join(nonEmpty(env.LOCALAPPDATA) ?? win32.join(home, "AppData", "Local"), "shipfr");
	}
	if (platform === "darwin") return posix.join(home, "Library", "Application Support", "shipfr");
	const xdg = nonEmpty(env.XDG_DATA_HOME);
	// The XDG spec ignores a relative XDG_DATA_HOME.
	return posix.join(
		xdg?.startsWith("/") === true ? xdg : posix.join(home, ".local", "share"),
		"shipfr",
	);
}

/** The refusal, which names the data that `folder` has led to from here, so that nobody loses sight of it. */
function refused(
	input: DataFolderInput,
	variable: string,
	value: string,
	folder: string,
): Outcome<string> {
	const { env, platform, home } = input;
	const left = usedFolder(input, folder);
	const own = platformFolder({ ...input, env: { ...env, SHIPFR_HOME: undefined } });
	const instead =
		variable !== "SHIPFR_HOME"
			? ", or set SHIPFR_HOME to one"
			: isAbsolutePath(own, platform)
				? `, or unset it to use ${own}`
				: "";
	const tilde = /^~(?=[\\/]|$)/.test(value) && isAbsolutePath(home, platform);
	const written = tilde
		? ` ShipFR expands no ~: for the folder in your home, write ${pathOf(platform).join(home, value.slice(1))}.`
		: "";
	const kept =
		left === null
			? ""
			: ` Until now this value led to ${left}, where ShipFR's data is, claims and keys included: set SHIPFR_HOME to that path to go on with it.${inRepository(left, platform)}`;
	return {
		ok: false,
		error: {
			code: "invalid_input",
			message:
				value === ""
					? `ShipFR has no folder for its data: ${variable} is not set, and the system knows no home folder for this account.`
					: `${variable} is "${value}", which is not an absolute path.`,
			hint: `Set ${variable} to an absolute path${instead}.${written}${kept}`,
			details: { variable, value, ...(left === null ? {} : { data_folder: left }) },
		},
	};
}

function found(folder: string): Outcome<string> {
	return { ok: true, value: folder, warnings: [] };
}

/**
 * Where a relative folder leads from the working folder, when ShipFR's own files are there. It only looks, one entry at
 * a time until one isn't there, and through no link: a repository can bring one that leads anywhere.
 */
function usedFolder({ cwd, platform }: DataFolderInput, folder: string): string | null {
	if (cwd === undefined) return null;
	const path = pathOf(platform);
	let at = cwd;
	for (const part of path.relative(cwd, path.resolve(cwd, folder)).split(path.sep)) {
		at = path.join(at, part);
		if (part !== ".." && look(at)?.isDirectory() !== true) return null;
	}
	const files = ["activity.sqlite", "runtime.sqlite", "review.key"];
	return files.some((name) => look(path.join(at, name))?.isFile() === true) ? at : null;
}

/** What is at a path itself, a link not followed; undefined when nothing is, or it can't be told. */
function look(path: string): Stats | undefined {
	try {
		return lstatSync(path);
	} catch {
		return undefined;
	}
}

/** A sentence, with a space before it, when the folder is in a Git repository; empty otherwise. */
function inRepository(folder: string, platform: NodeJS.Platform): string {
	const path = pathOf(platform);
	for (let at = path.dirname(folder); ; at = path.dirname(at)) {
		if (existsSync(path.join(at, ".git"))) {
			return ` It is in the Git repository ${at}: don't commit it, and better move it out, since its tokens and keys are yours alone.`;
		}
		if (path.dirname(at) === at) return "";
	}
}

/** The variable the system's home folder comes from. */
function homeVariable(platform: NodeJS.Platform): "HOME" | "USERPROFILE" {
	return platform === "win32" ? "USERPROFILE" : "HOME";
}

function pathOf(platform: NodeJS.Platform): typeof posix {
	return platform === "win32" ? win32 : posix;
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}
