import { lstatSync, statSync } from "node:fs";
import { win32 } from "node:path";
import { env as processEnv } from "node:process";
import { errorCode } from "./io-failure.ts";

/** What a Windows program started without a shell may be: a `.cmd` or `.bat` needs one. */
const WINDOWS_PROGRAM = [".exe", ".com"] as const;

/**
 * The program `name` (`git`) to start: on Windows its full path, found on the PATH `env` holds, or null when it isn't
 * there. Given a bare name, Windows looks in the working folder before the PATH, where anyone who may write to a
 * shared drive or a project could leave a program of that name (SHIP-497). Only the PATH's absolute folders count, and
 * a path with a drive is taken as it is; any other path is relative to a folder, so it is null. Elsewhere the system
 * looks only on the PATH, so the name is the answer.
 */
export function findProgram(
	name: string,
	env: Readonly<Record<string, string | undefined>>,
	platform: NodeJS.Platform,
	isProgram: (path: string) => boolean = isFile,
): string | null {
	if (platform !== "win32") return name;
	if (isFullPath(name)) return name;
	if (/[\\/:]/.test(name)) return null;
	const names = WINDOWS_PROGRAM.some((extension) => name.toLowerCase().endsWith(extension))
		? [name]
		: WINDOWS_PROGRAM.map((extension) => `${name}${extension}`);
	for (const listed of (pathOf(env) ?? pathOf(processEnv) ?? "").split(";")) {
		// A folder may be listed in quotes, for a `;` in its name.
		const folder = listed.trim().replace(/^"(.*)"$/, "$1");
		if (!isFullPath(folder)) continue;
		for (const file of names) {
			const path = win32.join(folder, file);
			if (isProgram(path)) return path;
		}
	}
	return null;
}

/** True for a path from a drive's root or a share: `\tools` is on the current drive, and `C:tools` in its folder. */
function isFullPath(path: string): boolean {
	return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(path);
}

/**
 * The PATH, whose name Windows spells in any case (`Path`); a copy of the environment keeps the one it had. An
 * environment with none is started with this process's, as Windows does.
 */
function pathOf(env: Readonly<Record<string, string | undefined>>): string | undefined {
	const name = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
	return name === undefined ? undefined : env[name];
}

function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch (error) {
		const code = errorCode(error);
		if (code === "ENOENT" || code === "ENOTDIR") return false;
		// An app execution alias (`WindowsApps`) starts, though its target can't be read.
		return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
	}
}
