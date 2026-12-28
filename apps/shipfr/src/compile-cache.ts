import fs from "node:fs";
import nodeModule from "node:module";
import os from "node:os";
import path from "node:path";

// Node's compile cache for everything the entry imports after it (SHIP-148.4, the data folder doc's "The compile
// cache"). This file is part of the entry, loaded before the rest of shipfr, so it imports Node's modules only, and
// by default import, as node-version.ts says.

export interface CompileCacheInput {
	/** The environment, passed in so nothing here reads `process.env`. */
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly platform: NodeJS.Platform;
	readonly home: string;
	/** ShipFR's version: each version's cache is a folder of its own. */
	readonly version: string;
}

/**
 * The platform's cache folder for shipfr's compiled code, none when Node's own variables decide: the person turned the
 * cache off (`NODE_DISABLE_COMPILE_CACHE`, set to anything) or chose its folder (`NODE_COMPILE_CACHE`). None either when
 * it would depend on the working folder, which can be a repository: with no home, or a relative one (SHIP-646).
 */
export function compileCacheFolder(input: Omit<CompileCacheInput, "version">): string | undefined {
	const folder = platformFolder(input);
	return folder !== undefined && isAbsolutePath(folder, input.platform) ? folder : undefined;
}

/** The store's rule of the same name (data-folder.ts), which this file can't import; one test holds both to a table. */
export function isAbsolutePath(path: string, platform: NodeJS.Platform): boolean {
	return platform === "win32"
		? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(path)
		: path.startsWith("/");
}

/**
 * The user's home folder: `os.homedir()`, but an empty HOME (USERPROFILE on Windows) counts as not set, so it is the
 * account's own (SHIP-646). Empty when the system knows none, as for a container's user with no passwd entry.
 */
export function homeFolder(
	env: CompileCacheInput["env"],
	platform: NodeJS.Platform,
	system: Pick<typeof os, "homedir" | "userInfo"> = os,
): string {
	try {
		return env[platform === "win32" ? "USERPROFILE" : "HOME"] === ""
			? system.userInfo().homedir
			: system.homedir();
	} catch {
		return "";
	}
}

function platformFolder({
	env,
	platform,
	home,
}: Omit<CompileCacheInput, "version">): string | undefined {
	if (
		env.NODE_DISABLE_COMPILE_CACHE !== undefined ||
		nonEmpty(env.NODE_COMPILE_CACHE) !== undefined
	)
		return undefined;
	if (platform === "darwin") return path.posix.join(home, "Library", "Caches", "shipfr", "compile");
	if (platform === "win32") {
		const local = nonEmpty(env.LOCALAPPDATA) ?? path.win32.join(home, "AppData", "Local");
		return path.win32.join(local, "shipfr-cache", "compile");
	}
	const xdg = nonEmpty(env.XDG_CACHE_HOME);
	// The XDG spec ignores a relative XDG_CACHE_HOME.
	return path.posix.join(
		xdg?.startsWith("/") === true ? xdg : path.posix.join(home, ".cache"),
		"shipfr",
		"compile",
	);
}

/**
 * Turns on Node's compile cache in this version's folder, and removes the other versions' folders when this one is
 * new. Never throws and never prints: when the folder can't be made or written, the command runs uncached.
 */
export function startCompileCache(input: CompileCacheInput): void {
	try {
		const root = compileCacheFolder(input);
		if (root === undefined || !safeName(input.version)) return;
		const folder = path.join(root, input.version);
		const isNew = !fs.existsSync(folder);
		fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
		if (
			nodeModule.enableCompileCache(folder).status !==
			nodeModule.constants.compileCacheStatus.ENABLED
		)
			return;
		if (isNew) removeOtherVersions(root, input.version);
	} catch {
		// No cache: the command is only slower to start.
	}
}

function removeOtherVersions(root: string, version: string): void {
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		if (entry.name === version || !entry.isDirectory()) continue;
		try {
			fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
		} catch {
			// Another process may be removing it, or it isn't ours to remove: it stays.
		}
	}
}

/** A version that names one folder: no separator, no `.` or `..`. */
function safeName(version: string): boolean {
	return /^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version);
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}
