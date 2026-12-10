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

/** The names Windows keeps for devices, with or without an extension, in any case (ADR 0036): `¹²³` are superscripts. */
const DEVICE =
	/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
/** The characters a Windows name can't hold, beside `/`, `\` and control characters. */
const WINDOWS_FORBIDDEN = /[<>:"|?*]/;

/**
 * Why Windows can't hold a file or folder by this name, or null when it can (ADR 0036, names Windows refuses): a
 * device name (`CON`, `PRN`, `AUX`, `NUL`, `CONIN$`, `CONOUT$`, `COM1` to `COM9`, `LPT1` to `LPT9`, and `COM`/`LPT` with `¹`, `²` or `³`) with or without an extension, a name
 * ending in a dot or a space, one of `<>:"|?*`, or a control character. ShipFR refuses to make one on every system, so
 * a project made on macOS or Linux can be checked out on Windows; files already there are read as they are.
 */
export function windowsNameProblem(name: string): string | null {
	if (DEVICE.test(name)) {
		return `\`${name}\` is a name Windows keeps for a device (CON, PRN, AUX, NUL, CONIN$, CONOUT$, COM1 to COM9, LPT1 to LPT9, COM¹ to COM³, LPT¹ to LPT³), with any extension`;
	}
	if (name.endsWith(".") || name.endsWith(" ")) {
		return `\`${name}\` ends in a ${name.endsWith(".") ? "dot" : "space"}, which Windows drops from a name`;
	}
	const forbidden = WINDOWS_FORBIDDEN.exec(name)?.[0];
	if (forbidden !== undefined)
		return `\`${name}\` holds \`${forbidden}\`, which Windows doesn't allow in a name`;
	if (UNSAFE.test(name)) return `\`${name}\` holds a control character`;
	return null;
}

/**
 * Why Windows can't hold a file or folder a write makes at the relative `/`-separated `path`, or null
 * (`windowsNameProblem`): the file's own name, and each folder on its way that `exists` says isn't there yet. A folder
 * already there is the person's, used as it is, whatever its name (ADR 0036 refuses only what ShipFR makes).
 */
export async function windowsMadeProblem(
	path: string,
	exists: (folder: string) => Promise<boolean>,
): Promise<string | null> {
	const segments = segmentsOf(path);
	let made = false;
	for (let i = 0; i < segments.length - 1; i++) {
		made = made || !(await exists(segments.slice(0, i + 1).join("/")));
		const problem = made ? windowsNameProblem(segments[i] ?? "") : null;
		if (problem !== null) return problem;
	}
	return windowsNameProblem(segments.at(-1) ?? "");
}
