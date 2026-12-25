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
 * A copy of `value`, plain JSON data such as an error or a report, with every string in it through `plain`. A renderer
 * calls it first and then lays the copy out, so its columns fit what is printed and its own styles stay. Only for data
 * printed a value a line: a body's line breaks would be escaped too.
 */
export function printable<T>(value: T): T {
	return copy(value) as T;
}

function copy(value: unknown): unknown {
	if (typeof value === "string") return plain(value);
	if (Array.isArray(value)) return value.map(copy);
	if (typeof value !== "object" || value === null) return value;
	// `fromEntries` defines each key, so one named `__proto__` stays data.
	return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, copy(each)]));
}
