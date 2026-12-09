/**
 * What a page off loopback is told (ADR 0034, 2026-12-09): no place on the machine ShipFR runs on. With the network
 * setting on (ADR 0022), a page on another machine, or on this machine's network address, may read the board, but a
 * project's folder, its Git directory, its attached checkouts, the home and the data folder are no business of it: a
 * project is named by its UID, key and name.
 *
 * The rule is by field, so it reaches every answer, a new one included: a field that names a place (`PLACE_KEY`)
 * whose value is an absolute path answers `""`, and an absolute path in ShipFR's own words (`SAID_KEYS`: an error's, a
 * diagnostic's or an unreadable project's message, a hint, an undo command) reads as words. A path relative to a
 * project root (a document's, an issue file's) is not absolute and is kept. What a person or an agent wrote
 * (`CONTENT_KEYS`, and every other field) is never changed, so nothing a page reads and saves back loses a byte.
 */

/** The field names that name a place: `path`, `previous_path`, `folder`, `data_folder`, `common_dir`, `root`, ... */
const PLACE_KEY = /^(?:path|folder|dir|root|checkout|cwd|worktree|.+_(?:path|folder|dir|root))$/;

/** The objects that hold what a person or an agent wrote, by their own keys: never walked. */
const CONTENT_KEYS: ReadonlySet<string> = new Set(["frontmatter", "facts", "fields"]);

/** ShipFR's own words, never a person's or an agent's: a sentence, or a command to run, that may name a folder. */
const SAID_KEYS: ReadonlySet<string> = new Set(["message", "hint", "undo", "fix"]);

/** A whole value that is an absolute path: POSIX (`/x`), home-relative (`~`, `~/x`), a Windows drive or a UNC share. */
const ABSOLUTE = /^(?:\/|~(?:[/\\]|$)|[A-Za-z]:[\\/]|\\\\)/;

/** An absolute path in quotes or backticks, spaces and all: the words replace it, quotes and all. */
const QUOTED = /(["'`])(?:\/|~\/|[A-Za-z]:[\\/]|\\\\)[^"'`\n]*\1/g;

/**
 * An absolute path inside a sentence: from a start, a space or an opening quote or bracket, up to the next space or
 * closing quote, bracket or comma, with a full stop left off its end. A URL's `//` follows a `:` and isn't one.
 */
const IN_TEXT =
	/(^|[\s"'`([{<])((?:\/|~\/|[A-Za-z]:[\\/]|\\\\)[^\s"'`)\]}>,;]*?)(?=[.:!?]?(?:$|[\s"'`)\]}>,;]))/g;

/** What an absolute path in a message or hint reads as for a page off loopback. */
export const HIDDEN_PATH = "a folder on the machine ShipFR runs on";

/** Whether a string is an absolute path on some machine: POSIX, `~`, a Windows drive or a UNC share. */
export function isAbsolutePath(value: string): boolean {
	return ABSOLUTE.test(value);
}

/** A message or hint with every absolute path in it replaced by `HIDDEN_PATH`. */
export function withoutPaths(text: string): string {
	return text
		.replace(QUOTED, HIDDEN_PATH)
		.replace(IN_TEXT, (_match, before: string) => `${before}${HIDDEN_PATH}`);
}

/**
 * An answer as a page off loopback is told it: a copy with every place on this machine blanked, and the rest, user
 * content included, as it was. Only JSON values reach here (an answer is sent as JSON), so a walk of plain objects and
 * arrays is all of it.
 */
export function forOffLoopback<T>(value: T): T {
	return walk(value) as T;
}

function walk(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(walk);
	if (typeof value !== "object" || value === null) return value;
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (typeof item === "string") {
			if (PLACE_KEY.test(key) && isAbsolutePath(item)) out[key] = "";
			else if (SAID_KEYS.has(key)) out[key] = withoutPaths(item);
			else out[key] = item;
		} else if (CONTENT_KEYS.has(key) && !Array.isArray(item)) {
			out[key] = item;
		} else {
			out[key] = walk(item);
		}
	}
	return out;
}
