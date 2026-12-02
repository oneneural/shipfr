// The path rules every client shares (ADR 0010, SHIP-60): a path's form is checked here, as text, before anything
// touches the disk. Paths are relative to the project root (or to a mount), `/`-separated and NFC.

/** Control characters, and the Unicode line and paragraph separators. */
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const DRIVE = /^[A-Za-z]:/;

/** A path whose form is accepted, normalized to NFC; or why its form is refused. */
export type PathForm =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly why: string };

/**
 * Checks a path's form (ADR 0010, path rules step 1). Refused: empty, absolute, a drive letter or UNC prefix, a
 * backslash, a `%`, a NUL, control character or line break, an empty segment (so a leading, trailing or doubled
 * `/`), and a `..` or `.` segment, except a mount path that is exactly `.` (`root`). The path is normalized to NFC
 * first and never refused for its normalization.
 */
export function checkPathForm(value: string, options: { readonly root?: boolean } = {}): PathForm {
	if (typeof value !== "string" || value === "") return refused("it is empty");
	const path = value.normalize("NFC");
	if (UNSAFE.test(path)) return refused("it holds a control character or a line break");
	if (path.includes("\\")) return refused("it holds a backslash; use `/` between folders");
	if (path.includes("%")) return refused("it holds a `%`; ShipFR doesn't decode escaped paths");
	if (path.startsWith("/")) return refused("it is absolute; give it relative to the project root");
	if (DRIVE.test(path)) return refused("it starts with a drive letter");
	if (path === "." && options.root === true) return { ok: true, path };
	for (const segment of path.split("/")) {
		if (segment === "")
			return refused("it has an empty segment (a leading, trailing or doubled `/`)");
		if (segment === "." || segment === "..") return refused(`it has a \`${segment}\` segment`);
	}
	return { ok: true, path };
}

function refused(why: string): PathForm {
	return { ok: false, why };
}

/** The segments of a relative path; none for `.`. */
export function segmentsOf(path: string): string[] {
	return path === "." ? [] : path.split("/");
}

/** True when `path` is `folder` or inside it; every path is inside `.`. Both relative, `/`-separated. */
export function isWithin(folder: string, path: string): boolean {
	return folder === "." || path === folder || path.startsWith(`${folder}/`);
}

/** `path` relative to `folder`, which holds it (`isWithin`); `.` when they are the same. */
export function relativeTo(folder: string, path: string): string {
	if (folder === ".") return path;
	return path === folder ? "." : path.slice(folder.length + 1);
}

/** A path inside `folder`, given relative to it. */
export function joinPath(folder: string, path: string): string {
	if (folder === ".") return path;
	return path === "." ? folder : `${folder}/${path}`;
}

const MARKDOWN = /\.(?:md|markdown)$/i;

/** True for a `.md` or `.markdown` name, the extension in any case. */
export function isMarkdownName(name: string): boolean {
	return MARKDOWN.test(name) && !/^\.(?:md|markdown)$/i.test(name);
}
