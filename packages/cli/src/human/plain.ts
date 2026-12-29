import { oneLine } from "@shipfr/contracts";

// Text ShipFR repeats (a path given, a file's title, a backup's or another program's words), safe for the terminal.

/**
 * Text from a person or a file, safe to print: every C0 and C1 control, DEL, bidi and invisible mark as `\uXXXX`, so
 * none can act on the terminal. Text already escaped stays as it is.
 */
export function plain(text: string): string {
	return text.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this escapes.
		/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/**
 * A copy of `value`, plain JSON data such as an error or a report, with every string and key in it through `plain`. A
 * renderer calls it first and then lays the copy out, so its columns fit what is printed and its own styles stay. Only
 * for data printed a value a line: a body's line breaks would be escaped too.
 */
export function printable<T>(value: T): T {
	return copy(value) as T;
}

function copy(value: unknown): unknown {
	if (typeof value === "string") return plain(value);
	if (Array.isArray(value)) return value.map(copy);
	if (typeof value !== "object" || value === null) return value;
	// A key may be a file's text too, such as a status word that is counted. `fromEntries` defines each key, so one named
	// `__proto__` stays data.
	return Object.fromEntries(Object.entries(value).map(([key, each]) => [plain(key), copy(each)]));
}

/**
 * The keys that hold a text of as many lines as it has: a file's own, which a renderer indents (`indent`) or counts
 * (`lineCount`), and the lines `mcp setup` writes (`snippet`).
 */
const TEXTS: ReadonlySet<string> = new Set([
	"body",
	"entry",
	"note",
	"notes",
	"overview",
	"plan_text",
	"snippet",
]);

/** Every way a terminal or a reader may see a line end. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters a line can end at.
const LINE_END = /\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/;

/**
 * A copy of a command's result to lay out as text, so what a file says can't stand as a line of ShipFR's own: each value is
 * one line (`oneLine`), and a file's own text keeps its lines, each ended by `\n`, and its tabs. Unlike `printable`, the
 * joiners and soft hyphens of ordinary text stay.
 */
export function readable<T>(value: T): T {
	return line(value, "") as T;
}

function line(value: unknown, key: string): unknown {
	if (typeof value === "string") return TEXTS.has(key) ? ownText(value) : oneLine(value);
	if (Array.isArray(value)) return value.map((each) => line(each, key));
	if (typeof value !== "object" || value === null) return value;
	// An execution's entry (it has `facts`) holds its own text in `text` and in each of its `fields`, and a body's change
	// its old and new body.
	const own = (name: string): boolean =>
		key === "fields" ||
		(name === "text" && Object.hasOwn(value, "facts")) ||
		("field" in value && value.field === "body");
	const ownKey = (name: string): string => (own(name) ? "body" : name);
	return Object.fromEntries(
		Object.entries(value).map(([name, each]) => [oneLine(name), line(each, ownKey(name))]),
	);
}

function ownText(text: string): string {
	return text
		.split(LINE_END)
		.map((each) => each.split("\t").map(oneLine).join("\t"))
		.join("\n");
}
