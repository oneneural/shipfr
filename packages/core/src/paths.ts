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
