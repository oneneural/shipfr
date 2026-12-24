import { posix, win32 } from "node:path";
import type { MachinePaths } from "@shipfr/core";

/**
 * This system's rules for machine paths (ADR 0036, call 7), for the platform `bin.ts` reads. On Windows a path is
 * native, and two paths name the same place when they match after Node's normalizing (either separator, `.` and `..`)
 * and case folding, so `c:\dev\atlas` and `C:/dev/Atlas` are `C:\dev\atlas`, and a drive's administrative share on this
 * machine is the drive, so `\\localhost\C$\dev\atlas` is too (SHIP-388): Windows' realpath keeps that UNC form. On
 * macOS and Linux a path is compared as it is: the paths ShipFR compares are real paths, which the system already
 * gives in one spelling.
 */
export function createMachinePaths(platform: NodeJS.Platform): MachinePaths {
	if (platform !== "win32") {
		return {
			resolve: (cwd, ref) => posix.resolve(cwd, ref),
			absolute: (path) => posix.isAbsolute(path),
			same: (a, b) => a === b,
			inside: (root, path) => {
				if (path === root) return true;
				return path.startsWith(root.endsWith("/") ? root : `${root}/`);
			},
			join: (folder, ...parts) => posix.join(folder, ...parts),
		};
	}
	return {
		resolve: (cwd, ref) => trimmed(win32.resolve(cwd, ref)),
		absolute: (path) => win32.isAbsolute(path),
		same: (a, b) => folded(a) === folded(b),
		inside: (root, path) => {
			const top = folded(root);
			const here = folded(path);
			if (here === top) return true;
			return here.startsWith(top.endsWith("\\") ? top : `${top}\\`);
		},
		// `win32.join` takes `/` as a separator too, so a project path's `/` comes out as `\`.
		join: (folder, ...parts) => win32.join(folder, ...parts),
	};
}

/**
 * This machine's administrative share of a drive, by the names that are always this machine: `\\localhost\C$` and
 * `\\127.0.0.1\C$`, any case. Another host, even this machine's own name, or another share is left as it is.
 */
const OWN_DRIVE_SHARE = /^\\\\(?:localhost|127\.0\.0\.1)\\([a-z])\$(?=\\|$)\\?/i;

/**
 * A Windows path in one spelling: normalized, this machine's share of a drive as the drive, without a trailing
 * separator but a root's, case folded.
 */
function folded(path: string): string {
	const normal = win32.normalize(path).replace(OWN_DRIVE_SHARE, "$1:\\");
	return trimmed(normal).toLowerCase();
}

/** A Windows path without its trailing separator, unless it is a root (`C:\`, `\\server\share\`). */
function trimmed(path: string): string {
	if (path === win32.parse(path).root) return path;
	return path.replace(/\\+$/, "");
}
