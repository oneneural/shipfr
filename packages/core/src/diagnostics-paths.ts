import { WORKFLOW_PRESETS } from "@shipfr/contracts";

// The paths a diagnostics bundle shows (ADR 0033, SHIP-346.6 review r3). A path is found by where it starts, never by
// guessing its name's characters, and rebuilt from what ShipFR knows of it: a project's folder is `<KEY>`, and under it
// only `.shipfr/`, its folders, a record's ID and the fixed names ShipFR or the person's tools give stay readable; every
// other folder is `<folder>` and every other file `<file>.<ext>`. A path under the home that isn't a project's is
// `~/<path>`, the data folder keeps its place and its own files' names, and any other path is `<path>`.

/** A place a path can be under, with how it is shown and how what follows it is rebuilt. */
interface Place {
	readonly path: string;
	readonly label: string;
	readonly rest: (segments: readonly string[]) => string;
}

/** What the bundle knows of this machine's places. */
export interface PathPlaces {
	/** The home, as given and as its real path. */
	readonly homes: readonly string[];
	/** Each registered project's folder and its label (`<ATL>`). */
	readonly projects: readonly { readonly path: string; readonly label: string }[];
	/** The data folder, shown where it is (ShipFR's own place), with its own files' names. */
	readonly dataFolder: string | null;
	/** The registered projects' keys: an issue's ID must use one. */
	readonly keys: readonly string[];
}

/** ShipFR's own folders under `.shipfr/`, shown as they are. */
export const SHIPFR_FOLDERS: ReadonlySet<string> = new Set([
	"comments",
	"controls",
	"cycles",
	"epics",
	"evidence",
	"executions",
	"git-links",
	"imports",
	"issues",
	"milestones",
	"releases",
	"requests",
	"reviews",
	"views",
	"workflows",
]);
/** File names at a project's root that tools give, never a title: shown as they are. */
const ROOT_NAMES = new Set(["AGENTS.md", "CHANGELOG.md", "README.md"]);
/** The workflows ShipFR names (its presets), shown as they are under `.shipfr/workflows/`. */
const WORKFLOW_NAMES = new Set(Object.keys(WORKFLOW_PRESETS).map((name) => `${name}.md`));
/** The data folder's own names (ADR 0033's known files, with SQLite's journals beside them). */
const DATA_NAMES = new Set([
	"config.json",
	"agents.json",
	...["runtime", "index", "activity"].flatMap((name) =>
		["", "-wal", "-shm", "-journal"].map((end) => `${name}.sqlite${end}`),
	),
	"review.key",
	"browser.key",
	"holders",
	"service",
	"service.json",
	"service.lock",
	"service.log",
	"locks",
	"stale-locks.sqlite",
	"review-keys",
	"backups",
]);

const ISSUE_ID = /^([A-Z][A-Z0-9]*)-\d+(?:\.\d+)*(?=$|-|\.[A-Za-z0-9])/;
const RECORD_ID = /^([a-z][a-z0-9]*)-\d+(?=$|-|\.[A-Za-z0-9])/;
/**
 * What follows an issue's ID in the name of a record about it, an ID itself, never a title: a comment's `-c1`, a piece
 * of evidence's `-ev3`, an execution's `-e3`, a review's `-r1`, a request's `-q1` and its `-q1-resolution`, each only
 * in its own folder (an issue titled "R2 launch" is `ATL-42-….md`).
 */
const RECORD_SUFFIX: Readonly<Record<string, RegExp>> = {
	comments: /^-c[1-9][0-9]*(?=$|-|\.[A-Za-z0-9])/,
	evidence: /^-ev[1-9][0-9]*(?=$|-|\.[A-Za-z0-9])/,
	executions: /^-e[1-9][0-9]*(?=$|-|\.[A-Za-z0-9])/,
	reviews: /^-r[1-9][0-9]*(?=$|-|\.[A-Za-z0-9])/,
	requests: /^-q[1-9][0-9]*(?:-resolution)?(?=$|-|\.[A-Za-z0-9])/,
};
/** A record named inside a folder of its issue's ID (`comments/ATL-7/c-3.md`): its own short ID. */
const NESTED_ID = /^[a-z]{1,3}-?[1-9][0-9]*(?=$|-|\.[A-Za-z0-9])/;
/** The series of each folder whose records have their own IDs (ADR 0017, ADR 0031). */
const SERIES: Readonly<Record<string, string>> = {
	milestones: "m",
	epics: "epic",
	cycles: "cycle",
	releases: "release",
	views: "view",
	requests: "req",
};

/** The extensions a bundle shows: kinds of file, never words. Any other is hidden with the name: `<file>`. */
const EXTENSIONS = new Set([
	"ts",
	"tsx",
	"js",
	"mjs",
	"cjs",
	"mdx",
	"css",
	"xml",
	"tar",
	"gz",
	"tgz",
	"7z",
	"rar",
	"doc",
	"docx",
	"xls",
	"xlsx",
	"ppt",
	"pptx",
	"odt",
	"rtf",
	"mp3",
	"mp4",
	"mov",
	"webm",
	"wav",
	"heic",
	"heif",
	"bmp",
	"ico",
	"tif",
	"tiff",
	"sql",
	"db",
	"bak",
	"wal",
	"shm",
	"md",
	"markdown",
	"txt",
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"svg",
	"pdf",
	"json",
	"jsonl",
	"yml",
	"yaml",
	"toml",
	"csv",
	"html",
	"sqlite",
	"log",
	"zip",
	"key",
	"lock",
	"tmp",
]);

/**
 * A file's extension as the bundle keeps it, lower-cased: the last `.ext` that ends a word and is a kind of file
 * (`EXTENSIONS`; `.tar.gz` whole), so text after another dot is never taken for one (`Bob.Smith notes.md` is `.md`,
 * `x.AcmeCorp` has none). It comes after the name's first character (`.gitignore` is a name), or anywhere in what
 * follows a record's ID.
 */
function extension(segment: string, afterId = false): string {
	let found = "";
	let before = "";
	for (const match of segment.matchAll(/\.([A-Za-z0-9]{1,10})(?![A-Za-z0-9])/g)) {
		const ext = (match[1] as string).toLowerCase();
		if ((afterId || match.index > 0) && EXTENSIONS.has(ext)) {
			found =
				before === "tar" &&
				ext === "gz" &&
				segment.slice(match.index - 4, match.index).toLowerCase() === ".tar"
					? ".tar.gz"
					: `.${ext}`;
		}
		before = ext;
	}
	return found;
}

/**
 * A segment that is not ShipFR's: `<file>.<ext>` when it has an extension the bundle shows, `<file>` when it has
 * another (a dot after its first character), else `<folder>`.
 */
function hidden(segment: string, last = true): string {
	if (!last) return "<folder>";
	const ext = extension(segment);
	if (ext !== "") return `<file>${ext}`;
	return /.\.[\p{L}\p{N}]/u.test(segment) ? "<file>" : "<folder>";
}

/** Each segment hidden: only the last can be a file. */
function allHidden(segments: readonly string[]): string[] {
	return segments.map((segment, i) => hidden(segment, i === segments.length - 1));
}

/** Path segments after a project's folder, rebuilt: only `.shipfr/`'s structure and the fixed names stay. */
function projectRest(keys: ReadonlySet<string>): (segments: readonly string[]) => string {
	return (segments) => {
		const [first, folder, name, ...deeper] = segments;
		if (first === undefined) return "";
		if (first !== ".shipfr") {
			if (segments.length === 1 && ROOT_NAMES.has(first)) return first;
			return allHidden(segments).join("/");
		}
		if (folder === undefined) return ".shipfr";
		if (name === undefined) {
			if (folder === "project.md" || SHIPFR_FOLDERS.has(folder)) return `.shipfr/${folder}`;
			return `.shipfr/${hidden(folder)}`;
		}
		if (!SHIPFR_FOLDERS.has(folder)) return [".shipfr", ...allHidden(segments.slice(1))].join("/");
		const [inner, ...deepest] = deeper;
		// A record in a folder of its issue's ID (`comments/ATL-7/c-3.md`): the folder is an ID, and so is its own name.
		const keyed = ISSUE_ID.exec(name);
		if (
			inner !== undefined &&
			deepest.length === 0 &&
			keyed !== null &&
			keyed[0] === name &&
			keys.has(keyed[1] as string)
		) {
			const own = NESTED_ID.exec(inner);
			if (own !== null) {
				const ext = extension(inner.slice(own[0].length), true);
				const whole = inner.length === own[0].length + ext.length;
				return `.shipfr/${folder}/${name}/${own[0]}${whole ? "" : "-…"}${ext}`;
			}
		}
		if (deeper.length > 0) return [".shipfr", folder, ...allHidden([name, ...deeper])].join("/");
		return `.shipfr/${folder}/${recordName(folder, name, keys)}`;
	};
}

/**
 * A record file's name: its ID, then `…` for the rest of the name, which is made from its title (`ATL-42-….md`). An
 * issue's ID uses a registered key, so a renamed `acme-2024-notes.md` isn't taken for one; a milestone's, an epic's,
 * a cycle's, a release's or a view's uses its folder's series (`m-4`, `epic-3`). A workflow ShipFR names keeps its
 * name; any other is `<file>.<ext>`.
 */
function recordName(folder: string, name: string, keys: ReadonlySet<string>): string {
	if (folder === "workflows" && WORKFLOW_NAMES.has(name)) return name;
	// A record's temporary file (what `shipfr prune` kept aside, ADR 0033): the record's name as shown, then the
	// process number and hex ShipFR gave it, which hold no words.
	const temp = RECORD_TEMP.exec(name);
	if (temp !== null) return `.${recordName(folder, temp[1] as string, keys)}${temp[2]}`;
	const keyed = ISSUE_ID.exec(name);
	const series = RECORD_ID.exec(name);
	const id =
		keyed !== null && keys.has(keyed[1] as string)
			? keyed[0]
			: series !== null && Object.hasOwn(SERIES, folder) && SERIES[folder] === series[1]
				? series[0]
				: null;
	if (id === null) return hidden(name);
	// A record about an issue keeps what follows its ID, an ID too (`ATL-7-c1`, `ATL-44-q1-resolution`).
	const suffix =
		keyed !== null && id === keyed[0]
			? ((Object.hasOwn(RECORD_SUFFIX, folder) ? RECORD_SUFFIX[folder] : undefined)?.exec(
					name.slice(id.length),
				)?.[0] ?? "")
			: "";
	const named = `${id}${suffix}`;
	const ext = extension(name.slice(named.length), true);
	return name.length === named.length + ext.length && name.toLowerCase().endsWith(ext)
		? `${named}${ext}`
		: `${named}-…${ext}`;
}

/** A record's temporary name: `.<record>.md.<pid>.<8 hex>.tmp`. */
const RECORD_TEMP = /^\.(.+\.md)(\.\d+\.[0-9a-f]{8}\.tmp)$/;

/** Path segments in the data folder: its own names stay, any other (a backup's name, a holder's) is hidden. */
function dataRest(segments: readonly string[]): string {
	return segments
		.map((segment, i) =>
			DATA_NAMES.has(segment) ? segment : hidden(segment, i === segments.length - 1),
		)
		.join("/");
}

/**
 * A path with `/` between its parts, whichever it was written with. A Windows path's separators read as one each, so
 * one in JSON's text (`C:\\Users\\dana`, each `\` doubled) is the same path.
 */
function slashed(path: string): string {
	const slashes = path.replaceAll("\\", "/");
	return /^[A-Za-z]:\//.test(slashes) ? slashes.replace(/\/{2,}/g, "/") : slashes;
}

function trimEnd(path: string): string {
	return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/** The home written as `~` or a variable of a shell: read as the home. */
const HOME_FORMS = String.raw`(?:~|\$HOME|\$\{HOME\}|\$USERPROFILE|\$\{USERPROFILE\}|\$env:USERPROFILE|\$env:HOME|%USERPROFILE%|%HOMEPATH%|%HOME%)[\\\/]`;
/**
 * Where a path starts: an absolute one (`//host` too), a Windows or UNC one, the home's forms, another user's home
 * (`~bob/`), a `file://` URL in any case, and `./` or `../`, relative to a folder the bundle can't name.
 */
const ABSOLUTE_START = String.raw`[Ff][Ii][Ll][Ee]:\/\/|\\\\|${HOME_FORMS}|~[\p{L}\p{N}._-]+[\\\/]|\/(?!v1\/)|[A-Za-z]:[\\\/]|\.\.?[\\\/](?=[^\s\/\\])`;
/**
 * Where a project-relative path starts, in a log line or a diagnostic's file: `.shipfr/`, `docs/`, any `word/` in
 * any script (`Dökümanlar/`, `日本語/`).
 */
const RELATIVE_START = String.raw`\.shipfr\/|[\p{L}\p{N}_][\p{L}\p{N}\p{M}._-]*\/(?=[^\s\/])`;
/** A document's name alone (`plan.md`), with no folder: it starts a path, but never ends the one before it. */
const DOCUMENT_NAME = String.raw`[^\s"'\x60()[\]{}<>:,;=|*!?&\/\\]+\.(?:md|markdown)(?![\p{L}\p{N}])`;
/**
 * What may come right before a path: the text's start, or any character that can't be part of one (not a letter, a
 * digit, `.`, `_`, `-`, `~`, `$`, `%`, `/` or `\`). A `>` counts, but not the end of the bundle's own `<ATL>` or
 * `<folder>`, so a path shown is never found again.
 */
const BEFORE = String.raw`(?<=^|[^\p{L}\p{N}\p{M}._~$%\/\\>-]|(?<!<[^<>\s]*)>)`;
const CLOSERS: Readonly<Record<string, string>> = {
	"'": "'",
	'"': '"',
	"`": "`",
	"(": ")",
	"[": "]",
	"{": "}",
	"<": ">",
};
/** A word's character: a closing mark followed by one is part of a name (`Bob's`), never its end. */
const WORD = /[\p{L}\p{N}\p{M}_]/u;
/** How long a scheme can be (`https`, `git+ssh`): longer, `://` is not an address's. */
const SCHEME_MAX = 32;

/**
 * The bundle's paths, shown as `PathPlaces` says. `absolute` cleans any text; `relative` also takes each
 * project-relative path (`.shipfr/…`, `docs/…`, the file after "Look at ") as a project's, for log lines and a
 * diagnostic's files, where a path is written relative to its project.
 */
export function pathCleaner(places: PathPlaces): {
	readonly absolute: (text: string) => string;
	readonly relative: (text: string) => string;
} {
	const keys = new Set(places.keys);
	const inProject = projectRest(keys);
	const known: Place[] = [
		...places.projects.map(({ path, label }) => ({ path, label, rest: inProject })),
		...(places.dataFolder === null ? [] : [{ path: places.dataFolder, label: "", rest: dataRest }]),
		...places.homes.map((path) => ({ path, label: "~", rest: () => "<path>" })),
	]
		.map((place) => ({ ...place, path: trimEnd(slashed(place.path)) }))
		.filter(({ path }) => path.length > 1)
		.sort((a, b) => b.path.length - a.path.length);
	const homes = known.filter((place) => place.label === "~");
	// The data folder keeps its place: under the home as `~/…`, written out, else `<path>`.
	const dataLabel = (path: string): string => {
		for (const home of homes) {
			if (path.startsWith(`${home.path}/`)) return `~${path.slice(home.path.length)}`;
		}
		return "<path>";
	};

	const absolutePath = (raw: string): string => {
		if (raw.slice(0, 7).toLowerCase() === "file://") {
			let path = raw.slice("file://".length);
			// Already shown (`file://~/<path>`, `file://<ATL>/…`): cleaning again changes nothing.
			if (path.startsWith("~") || path.startsWith("<")) return raw;
			// A Windows path starts at its drive, right after `file://` (a path written into one) or after its `/`
			// (`file:///C:/…`); any other is cut to its path, after a host.
			const drive = /^\/?(?=[A-Za-z]:[\\/])/.exec(path);
			if (drive !== null) path = path.slice(drive[0].length);
			else if (!path.startsWith("/")) path = path.slice(Math.max(0, path.indexOf("/")));
			try {
				path = decodeURIComponent(path);
			} catch {
				return "file://<path>";
			}
			return `file://${absolutePath(path)}`;
		}
		if (raw.startsWith("\\\\") || raw.startsWith(".")) return "<path>";
		// The home written as `~` or a variable is read as the home, so a path under it, the data folder's say, is shown
		// as any other: `~/.local/share/shipfr/runtime.sqlite-wal` keeps its place, cleaning it again included.
		const homeVariable = new RegExp(`^${HOME_FORMS}`).exec(raw);
		if (homeVariable !== null) {
			const rest = raw.slice(homeVariable[0].length);
			// Each home it may be (as given, as its real path): the first under which it is a known place.
			for (const home of homes) {
				const shown = absolutePath(`${home.path}/${rest}`);
				if (shown !== "~/<path>" && shown !== "~") return shown;
			}
			return rest === "" ? "~" : "~/<path>";
		}
		// Another user's home (`~bob/`) names them.
		if (raw.startsWith("~")) return "<path>";
		const path = slashed(raw);
		for (const place of known) {
			const label = place.label === "" ? dataLabel(place.path) : place.label;
			if (path === place.path || path === `${place.path}/`) return label;
			if (path.startsWith(`${place.path}/`)) {
				const segments = path
					.slice(place.path.length + 1)
					.split("/")
					.filter((s) => s !== "");
				return segments.length === 0 ? label : `${label}/${place.rest(segments)}`;
			}
		}
		return "<path>";
	};
	const relativePath = (raw: string): string =>
		inProject(
			slashed(raw)
				.split("/")
				.filter((s) => s !== ""),
		);

	const clean = (text: string, relative: boolean): string => {
		const start = new RegExp(
			relative
				? `${BEFORE}(?:${ABSOLUTE_START}|${RELATIVE_START}|${DOCUMENT_NAME})|(?<=\\bLook at )(?=\\S)`
				: `${BEFORE}(?:${ABSOLUTE_START})`,
			"gu",
		);
		const startsAbsolute = new RegExp(`(?:${ABSOLUTE_START})`, "yu");
		const nextAbsolute = new RegExp(`(?:${ABSOLUTE_START})`, "yu");
		// A relative path also ends where another starts (`… and docs/x.md`); an absolute one runs on through its folders.
		const nextAny = new RegExp(`(?:${ABSOLUTE_START}|${RELATIVE_START})`, "yu");
		let out = "";
		let at = 0;
		for (;;) {
			start.lastIndex = at;
			const found = start.exec(text);
			if (found === null) break;
			const from = found.index;
			startsAbsolute.lastIndex = from;
			const isAbsolute = startsAbsolute.test(text);
			const nextPath = isAbsolute ? nextAbsolute : nextAny;
			const opener = text[from - 1] ?? "";
			const closer = Object.hasOwn(CLOSERS, opener) ? CLOSERS[opener] : undefined;
			let end = from + 1;
			// A path ends only where nothing in a name can be: a line's end, a colon and a space, a line break, the
			// next path, or the closing mark of a quote or bracket it was opened in (escaped, `\"`, in JSON's text),
			// followed by a word's end. What a path takes past its real end is hidden with it, never shown. Each
			// character is looked at once: a run of spaces is crossed in one step, then the next path is looked for
			// where it ends, so a long text costs one pass.
			while (end < text.length) {
				const c = text[end] as string;
				const next = text[end + 1];
				if (c === "\n" || c === "\r" || c === "\t") break;
				if (c === ":" && (next === undefined || /\s/.test(next))) break;
				if (closer !== undefined && c === "\\" && next === closer) break;
				if (closer !== undefined && c === closer && (next === undefined || !WORD.test(next))) break;
				if (c === " " || c === "\u00a0" || c === "\f" || c === "\v") {
					let after = end + 1;
					while (after < text.length && /[ \u00a0\f\v]/.test(text[after] as string)) after += 1;
					nextPath.lastIndex = after;
					if (nextPath.test(text)) break;
					end = after;
					continue;
				}
				end += 1;
			}
			let cut = end;
			while (cut > from && /\s/.test(text[cut - 1] as string)) cut -= 1;
			const raw = text.slice(from, cut);
			const trailing = text.slice(cut, end);
			out += text.slice(at, from) + (isAbsolute ? absolutePath(raw) : relativePath(raw)) + trailing;
			at = end;
		}
		return out + text.slice(at);
	};

	/**
	 * Cleans the text between web addresses, each shown as its scheme and host only (`https://github.com/<path>`): its
	 * path and query can name a private repository or a person's folder. An API route (`/v1/…`) stays. Each `://` is
	 * found with `indexOf` and its scheme read back at most `SCHEME_MAX` characters, so a text costs one pass.
	 */
	const outsideAddresses = (text: string, relative: boolean): string => {
		let out = "";
		let at = 0;
		let look = 0;
		for (;;) {
			const mark = text.indexOf("://", look);
			if (mark === -1) break;
			let from = mark;
			while (
				from > at &&
				mark - from < SCHEME_MAX &&
				/[A-Za-z0-9+.-]/.test(text[from - 1] as string)
			) {
				from -= 1;
			}
			const scheme = text.slice(from, mark);
			const isAddress =
				/^[A-Za-z]/.test(scheme) &&
				scheme.toLowerCase() !== "file" &&
				(from === 0 || !/[A-Za-z0-9+.-]/.test(text[from - 1] as string));
			if (!isAddress) {
				look = mark + 3;
				continue;
			}
			let end = mark + 3;
			while (end < text.length && !/[\s"'`<>]/.test(text[end] as string)) end += 1;
			out += clean(text.slice(at, from), relative) + address(text.slice(from, end));
			at = end;
			look = end;
		}
		return out + clean(text.slice(at), relative);
	};

	/** An address as its scheme and host (without any user or password), then `<path>` for anything after them. */
	const address = (url: string): string => {
		const mark = url.indexOf("://");
		const rest = url.slice(mark + 3);
		const cut = rest.search(/[/?#]/);
		const authority = cut === -1 ? rest : rest.slice(0, cut);
		const host = authority.slice(authority.lastIndexOf("@") + 1);
		const after = cut === -1 ? "" : rest.slice(cut);
		const shown =
			after === "" || after === "/" ? after : /^\/v1\/[A-Za-z]+$/.test(after) ? after : "/<path>";
		return `${url.slice(0, mark)}://${host}${shown}`;
	};

	return {
		absolute: (text) => outsideAddresses(text, false),
		relative: (text) => outsideAddresses(text, true),
	};
}
