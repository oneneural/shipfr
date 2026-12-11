import { posix, win32 } from "node:path";
import type { MachinePaths } from "@shipfr/core";

/**
 * This system's rules for machine paths (ADR 0036, call 7), for the platform `bin.ts` reads. On Windows a path is
 * native, and two paths name the same place when they match after Node's normalizing (either separator, `.` and `..`)
 * and case folding, so `c:\dev\atlas` and `C:/dev/Atlas` are `C:\dev\atlas`. On macOS and Linux a path is compared as
 * it is: the paths ShipFR compares are real paths, which the system already gives in one spelling.
 */
export function createMachinePaths(platform: NodeJS.Platform): MachinePaths {
	if (platform !== "win32") {
		return {
			resolve: (cwd, ref) => posix.resolve(cwd, ref),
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

/** A Windows path in one spelling: normalized, without a trailing separator but a root's, case folded. */
function folded(path: string): string {
	return trimmed(win32.normalize(path)).toLowerCase();
}

/** A Windows path without its trailing separator, unless it is a root (`C:\`, `\\server\share\`). */
function trimmed(path: string): string {
	if (path === win32.parse(path).root) return path;
	return path.replace(/\\+$/, "");
}
