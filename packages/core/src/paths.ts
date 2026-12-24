import type { MachinePaths } from "./ports.ts";

// Core never touches the filesystem: paths arrive as absolute real paths from the content store, so comparing
// them is string work. Both separators count, so Windows paths compare correctly too.

const isSeparator = (char: string | undefined): boolean => char === "/" || char === "\\";

/** True when `path` is `root` or inside it. */
export function isInside(root: string, path: string): boolean {
	if (!path.startsWith(root)) return false;
	return path.length === root.length || isSeparator(root.at(-1)) || isSeparator(path[root.length]);
}

/** The last segment of a path, such as `atlas` for `/home/dana/atlas`; empty for a root. */
export function baseName(path: string): string {
	const segments = path.split(/[/\\]/).filter((segment) => segment !== "");
	const last = segments.at(-1) ?? "";
	return /^[A-Za-z]:$/.test(last) && segments.length === 1 ? "" : last;
}

/**
 * The machine path rules without a port (tests): a path resolved and joined as text with `/` (as on macOS and Linux),
 * compared exactly, and inside another with either separator after it.
 */
const TEXT_PATHS: MachinePaths = {
	resolve(cwd, ref) {
		const parts: string[] = [];
		for (const part of (ref.startsWith("/") ? ref : `${cwd}/${ref}`).split("/")) {
			if (part === "" || part === ".") continue;
			if (part === "..") parts.pop();
			else parts.push(part);
		}
		return `/${parts.join("/")}`;
	},
	absolute: (path) => path.startsWith("/"),
	same: (a, b) => a === b,
	inside: isInside,
	join: (folder, ...parts) => [folder.replace(/[/\\]+$/, ""), ...parts].join("/"),
};

/** The machine path rules a content reader carries (ADR 0036, call 7), else `TEXT_PATHS`. */
export function pathsOf(content: { readonly paths?: MachinePaths }): MachinePaths {
	return content.paths ?? TEXT_PATHS;
}
