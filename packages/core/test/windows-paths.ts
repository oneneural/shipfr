import { win32 } from "node:path";
import type { MachinePaths } from "../src/ports.ts";

// Windows' machine path rules (ADR 0036, call 7) as the store gives them on win32, for core's tests on any system:
// native paths, compared in any case and with either separator, this machine's share of a drive (`\\localhost\C$`) as
// the drive, joined with `\`.

const fold = (path: string): string =>
	win32
		.normalize(path)
		.replace(/^\\\\(?:localhost|127\.0\.0\.1)\\([a-z])\$(?=\\|$)\\?/i, "$1:\\")
		.replace(/\\+$/, "")
		.toLowerCase();

export const WINDOWS_PATHS: MachinePaths = {
	resolve: (cwd, ref) => win32.resolve(cwd, ref),
	absolute: (path) => win32.isAbsolute(path),
	same: (a, b) => fold(a) === fold(b),
	inside: (root, path) => fold(path) === fold(root) || fold(path).startsWith(`${fold(root)}\\`),
	join: (folder, ...parts) => win32.join(folder, ...parts),
};
