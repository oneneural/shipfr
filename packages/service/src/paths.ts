/**
 * What a page off loopback is told (ADR 0034, 2026-12-09): no place on the machine ShipFR runs on. With the network
 * setting on (ADR 0022), a page on another machine, or on this machine's network address, may read the board, but a
 * project's folder, its Git directory, its attached checkouts, the home and the data folder are no business of it: a
 * project is named by its UID, key and name.
 *
 * The rule is by field, so it reaches every answer, a new one included: a field that names a place (`PLACE_KEY`)
 * whose value is an absolute path answers `""`, and an absolute path in ShipFR's own words (`SAID_KEYS`: an error's, a
 * diagnostic's or an unreadable project's message, a hint, and the undo command, `COMMAND_KEYS`) reads as words, or as `<folder>` in a
 * command. A path relative to a project root (a document's, an issue file's) is not absolute and is kept. What a
 * person or an agent wrote (`CONTENT_KEYS`, every string not in a place field, and every field holding no absolute
 * path) is never changed, so nothing a page reads and saves back loses a byte.
 */

/** The field names that name a place: `path`, `previous_path`, `folder`, `data_folder`, `common_dir`, `root`, ... */
const PLACE_KEY = /^(?:path|folder|dir|root|checkout|cwd|worktree|.+_(?:path|folder|dir|root))$/;

/** The objects that hold what a person or an agent wrote, by their own keys: never walked. */
const CONTENT_KEYS: ReadonlySet<string> = new Set(["frontmatter", "facts", "fields"]);

/** ShipFR's own words, never a person's or an agent's: a sentence, or a command to run, that may name a folder. */
const SAID_KEYS: ReadonlySet<string> = new Set(["message", "hint", "fix"]);

/** ShipFR's words that are a whole command (`shipfr project add <path>`), where a folder reads as `<folder>`. */
const COMMAND_KEYS: ReadonlySet<string> = new Set(["undo"]);

/** A whole value that is an absolute path: POSIX (`/x`), a home (`~`, `~/x`, `~dana/x`), a Windows drive or UNC. */
const ABSOLUTE = /^(?:\/|~[\w.-]*(?:[/\\]|$)|[A-Za-z]:[\\/]|\\\\)/;

/** Where an absolute path starts in text. A lone `/` between words ("open / closed") isn't one. */
const STARTS =
	String.raw`(?:\/(?=[^\s"'` + "`" + String.raw`)\]}>,;])|~[\w.-]*[/\\]|[A-Za-z]:[\\/]|\\\\)`;

/** What may come before a path in text, and what ends one: a space, a quote, a bracket or a comma. */
const BEFORE = String.raw`(^|[\s"'` + "`" + String.raw`([{<,;=])`;
const ENDS = String.raw`(?=[.:!?]?(?:$|[\s"'` + "`" + String.raw`)\]}>,;]))`;
const RUN = String.raw`[^\s"'` + "`" + String.raw`)\]}>,;]`;

/** An absolute path in double or single quotes, spaces and all. */
const QUOTED = new RegExp(String.raw`(["'])${STARTS}[^"'` + "`" + String.raw`\n]*\1`, "g");

/**
 * An absolute path inside a sentence, when the answer doesn't name it as a place: from a start, a space, a quote, a
 * bracket or a comma, up to the next space, quote, bracket or comma, with a full stop left off its end. A URL's `//`
 * follows a `:` and isn't one. It can't see a space inside a path: the places an answer names come first for that.
 */
const IN_TEXT = new RegExp(`${BEFORE}(${STARTS}${RUN}*?)${ENDS}`, "g");

/** Whether text names an absolute path at all. */
const SAYS_A_PATH = new RegExp(`${BEFORE}${STARTS}`);

/** A code span in ShipFR's words: a command, where a folder reads as `<folder>`. */
const CODE_SPAN = /(`[^`\n]*`)/;

/** What an absolute path in a message or hint reads as for a page off loopback. */
export const HIDDEN_PATH = "a folder on the machine ShipFR runs on";

/** What a folder reads as in a command, as the web's own commands name it. */
export const FOLDER = "<folder>";

/** Whether a string is an absolute path on some machine: POSIX, `~`, a Windows drive or a UNC share. */
export function isAbsolutePath(value: string): boolean {
	return ABSOLUTE.test(value);
}

/**
 * A message or hint with every absolute path in it replaced: by `HIDDEN_PATH` in a sentence, by `<folder>` in a
 * command (a code span). `places` are the paths the answer names in its place fields: each is replaced whole, spaces
 * and all, with a file under it, before the fallback that finds the rest by their shape.
 */
export function withoutPaths(text: string, places: readonly string[] = []): string {
	return text
		.split(CODE_SPAN)
		.map((part, index) =>
			index % 2 === 1 ? hide(part, FOLDER, places) : hide(part, HIDDEN_PATH, places),
		)
		.join("");
}

/** A code span that is one path and nothing else, `/home/dana/My Notes` with its spaces. */
const WHOLE_SPAN = new RegExp(`^\`${STARTS}[^\`\n]*\`$`);

function hide(text: string, words: string, places: readonly string[]): string {
	if (words === FOLDER && WHOLE_SPAN.test(text)) return `\`${FOLDER}\``;
	let out = words === FOLDER ? text : text.replace(QUOTED, words);
	for (const place of places) {
		out = out.replace(
			new RegExp(`${BEFORE}${escaped(place)}(?:[/\\\\]${RUN}*?)?${ENDS}`, "g"),
			(_match, before: string) => `${before}${words}`,
		);
	}
	if (words === FOLDER) {
		out = out.replace(QUOTED, (_match, quote: string) => `${quote}${words}${quote}`);
	}
	return out.replace(IN_TEXT, (_match, before: string) => `${before}${words}`);
}

function escaped(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * An answer as a page off loopback is told it: a copy with every place on this machine blanked, and the rest, user
 * content included, as it was. Only JSON values reach here (an answer is sent as JSON), so a walk of plain objects and
 * arrays is all of it. The places the answer names are gathered first, longest first, so a message naming one with a
 * space in it loses all of it.
 */
export function forOffLoopback<T>(value: T, also: readonly string[] = []): T {
	const found = new Set<string>(also);
	gather(value, found);
	const places = [...found].filter((place) => place.length > 1).sort((a, b) => b.length - a.length);
	return walk(value, places) as T;
}

/**
 * The places a value names in its place fields: the projects' folders, Git directories, checkouts and the home, from
 * `listProjects`, for an answer whose words name a place it doesn't name itself (a search's warning about another
 * project, paused in a folder with a space in it).
 */
export function placesIn(value: unknown): string[] {
	const found = new Set<string>();
	gather(value, found);
	return [...found];
}

/** Whether ShipFR's words in a value name an absolute path anywhere: only then are more places worth asking for. */
export function saysAPath(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(saysAPath);
	if (typeof value !== "object" || value === null) return false;
	for (const [key, item] of Object.entries(value)) {
		if (typeof item === "string") {
			if ((SAID_KEYS.has(key) || COMMAND_KEYS.has(key)) && SAYS_A_PATH.test(item)) return true;
		} else if (!(CONTENT_KEYS.has(key) && !Array.isArray(item)) && saysAPath(item)) {
			return true;
		}
	}
	return false;
}

function gather(value: unknown, found: Set<string>): void {
	if (Array.isArray(value)) {
		for (const item of value) gather(item, found);
		return;
	}
	if (typeof value !== "object" || value === null) return;
	for (const [key, item] of Object.entries(value)) {
		if (typeof item === "string") {
			if (PLACE_KEY.test(key) && isAbsolutePath(item)) found.add(item.replace(/(?<=.)[/\\]+$/, ""));
		} else if (!(CONTENT_KEYS.has(key) && !Array.isArray(item))) {
			gather(item, found);
		}
	}
}

function walk(value: unknown, places: readonly string[]): unknown {
	if (Array.isArray(value)) return value.map((item) => walk(item, places));
	if (typeof value !== "object" || value === null) return value;
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (typeof item === "string") {
			if (PLACE_KEY.test(key) && isAbsolutePath(item)) out[key] = "";
			else if (COMMAND_KEYS.has(key)) out[key] = hide(item, FOLDER, places);
			else if (SAID_KEYS.has(key)) out[key] = withoutPaths(item, places);
			else out[key] = item;
		} else if (CONTENT_KEYS.has(key) && !Array.isArray(item)) {
			out[key] = item;
		} else {
			out[key] = walk(item, places);
		}
	}
	return out;
}
