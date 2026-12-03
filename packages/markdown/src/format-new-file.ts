import { isDeepStrictEqual } from "node:util";
import { parseSource } from "./parse-issue.ts";
import { renderNumber, renderScalar } from "./scalar.ts";

/**
 * A value of a new file's key: a scalar, a list of strings, a mapping of plain keys to strings or numbers, or a list
 * of mappings of plain keys to strings (a descriptor's mounts).
 */
export type FileValue =
	| string
	| number
	| boolean
	| null
	| readonly string[]
	| readonly Readonly<Record<string, string>>[]
	| Readonly<Record<string, string | number>>;

/** One top-level frontmatter key of a new file. */
export interface FileEntry {
	/** Lowercase letters, digits and underscores, starting with a letter. */
	readonly key: string;
	readonly value: FileValue;
	/** Double-quote a string even when it would read back the same unquoted (ShipFR quotes UIDs and timestamps). */
	readonly quote?: boolean;
}

const KEY = /^[a-z][a-z0-9_]*$/;
const INDENT = "  ";
const encoder = new TextEncoder();

/**
 * Writes a new file that nobody has edited yet: UTF-8 without a byte order mark, LF newlines and a final newline,
 * the entries in order, then the body. Strings are plain when they read back as the same string, otherwise
 * double-quoted. A list is a block list (`  - item` lines) and a mapping a block mapping (`  key: value` lines), as
 * in ADR 0001's example. The body's CRLF line breaks become LF. This never re-serialises an existing file; edits
 * to a person's file splice instead.
 */
export function formatNewFile(entries: readonly FileEntry[], body = ""): Uint8Array {
	const lines = ["---"];
	for (const { key, value, quote } of entries) {
		checkKey(key);
		lines.push(...renderEntry(key, value, quote === true));
	}
	lines.push("---");
	const lf = body.replaceAll("\r\n", "\n");
	const tail = lf === "" || lf.endsWith("\n") ? lf : `${lf}\n`;
	const bytes = encoder.encode(`${lines.join("\n")}\n${tail}`);

	// A new file must read back as exactly the data and the body it was given.
	const read = parseSource(bytes);
	const expected = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
	if (!read.ok || !isDeepStrictEqual({ ...read.data }, expected) || read.body !== tail) {
		throw new Error("formatNewFile: the new file does not read back as its entries and body");
	}
	return bytes;
}

function checkKey(key: string): void {
	if (!KEY.test(key)) throw new Error(`formatNewFile: "${key}" is not a plain key`);
}

function renderEntry(key: string, value: FileValue, quote: boolean): string[] {
	if (Array.isArray(value)) {
		const items = value as readonly (string | Readonly<Record<string, string>>)[];
		if (items.length === 0) throw new Error(`formatNewFile: the list "${key}" is empty`);
		if (items.some((item) => typeof item !== "string")) {
			return [`${key}:`, ...items.flatMap((item) => renderItem(key, item))];
		}
		return [
			`${key}:`,
			...(items as readonly string[]).map(
				(item) => `${INDENT}- ${renderScalar(item, undefined, "list")}`,
			),
		];
	}
	if (value !== null && typeof value === "object") {
		const pairs = Object.entries(value as Readonly<Record<string, string | number>>);
		if (pairs.length === 0) throw new Error(`formatNewFile: the mapping "${key}" is empty`);
		return [
			`${key}:`,
			...pairs.map(([inner, item]) => {
				checkKey(inner);
				return `${INDENT}${inner}: ${renderScalarValue(item, false)}`;
			}),
		];
	}
	return [`${key}: ${renderScalarValue(value as string | number | boolean | null, quote)}`];
}

/** One mapping of a list as block lines, the layout `doc mount` appends: `  - key: docs`, then `    path: docs`. */
function renderItem(key: string, item: string | Readonly<Record<string, string>>): string[] {
	if (typeof item === "string" || Object.keys(item).length === 0) {
		throw new Error(`formatNewFile: an item of "${key}" is empty or not a mapping`);
	}
	return Object.entries(item).map(([inner, value], i) => {
		checkKey(inner);
		return `${i === 0 ? `${INDENT}- ` : `${INDENT}${INDENT}`}${inner}: ${renderScalar(value, undefined, "map")}`;
	});
}

function renderScalarValue(value: string | number | boolean | null, quote: boolean): string {
	if (typeof value === "string") {
		return quote ? JSON.stringify(value) : renderScalar(value, undefined);
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new Error("formatNewFile: numbers must be finite");
		return renderNumber(value);
	}
	return String(value);
}
