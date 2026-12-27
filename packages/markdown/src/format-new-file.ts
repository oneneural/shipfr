import { isDeepStrictEqual } from "node:util";
import { parseSource } from "./parse-issue.ts";
import { renderFlowList, renderNumber, renderScalar } from "./scalar.ts";

/**
 * A value inside a nested mapping (an `extensions` namespace): a string, number or boolean, a list of strings, or
 * another mapping of plain keys.
 */
export type NestedValue = string | number | boolean | readonly string[] | NestedMapping;

/** A mapping of plain keys, written as a block mapping in the given key order. */
export interface NestedMapping {
	readonly [key: string]: NestedValue;
}

/**
 * A value of a new file's key: a scalar, a list of strings, a mapping (of plain keys to strings, numbers, booleans,
 * lists of strings or further mappings), or a list with mappings of plain keys to strings (a descriptor's mounts, or
 * link entries, some of them strings).
 */
export type FileValue =
	| string
	| number
	| boolean
	| null
	| readonly string[]
	| readonly (string | Readonly<Record<string, string>>)[]
	| NestedMapping;

/** One top-level frontmatter key of a new file. */
export interface FileEntry {
	/** Lowercase letters, digits and underscores, starting with a letter. */
	readonly key: string;
	readonly value: FileValue;
	/**
	 * Double-quote a string even when it would read back the same unquoted (ShipFR quotes UIDs and timestamps). On a
	 * list or a mapping, every string inside it is double-quoted (ADR 0017's `blocked_by` and `extensions.backlog`).
	 */
	readonly quote?: boolean;
	/**
	 * Inside a mapping, write each list on one line (`type: [bug, chore]`), as a saved view's `query` is written and
	 * edited (ADR 0031); left out, a list inside a mapping is a block list.
	 */
	readonly flowLists?: boolean;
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
	for (const { key, value, quote, flowLists } of entries) {
		checkKey(key);
		lines.push(...renderEntry(key, value, quote === true, flowLists === true));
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

function renderEntry(key: string, value: FileValue, quote: boolean, flowLists: boolean): string[] {
	if (Array.isArray(value)) {
		const items = value as readonly (string | Readonly<Record<string, string>>)[];
		if (items.length === 0) throw new Error(`formatNewFile: the list "${key}" is empty`);
		if (items.some((item) => typeof item !== "string")) {
			return [`${key}:`, ...items.flatMap((item) => renderItem(key, item, quote))];
		}
		return [`${key}:`, ...renderList(key, items as readonly string[], quote, 1)];
	}
	if (value !== null && typeof value === "object") {
		return [`${key}:`, ...renderMapping(key, value as NestedMapping, quote, 1, flowLists)];
	}
	return [`${key}: ${renderScalarValue(value as string | number | boolean | null, quote)}`];
}

/** A list of strings as block lines at `depth` levels of indentation, each item quoted when `quote` says. */
function renderList(
	key: string,
	items: readonly string[],
	quote: boolean,
	depth: number,
): string[] {
	if (items.length === 0) throw new Error(`formatNewFile: the list "${key}" is empty`);
	if (items.some((item) => typeof item !== "string")) {
		throw new Error(`formatNewFile: an item of "${key}" is not a string`);
	}
	const indent = INDENT.repeat(depth);
	return items.map(
		(item) => `${indent}- ${quote ? JSON.stringify(item) : renderScalar(item, undefined, "list")}`,
	);
}

/** A mapping as block lines at `depth` levels of indentation, nesting lists and mappings one level deeper. */
function renderMapping(
	key: string,
	value: NestedMapping,
	quote: boolean,
	depth: number,
	flowLists = false,
): string[] {
	const pairs = Object.entries(value);
	if (pairs.length === 0) throw new Error(`formatNewFile: the mapping "${key}" is empty`);
	const indent = INDENT.repeat(depth);
	return pairs.flatMap(([inner, item]) => {
		checkKey(inner);
		if (Array.isArray(item) && flowLists) {
			const items = item as readonly string[];
			if (items.length === 0) throw new Error(`formatNewFile: the list "${inner}" is empty`);
			return [
				`${indent}${inner}: ${quote ? `[${items.map((each) => JSON.stringify(each)).join(", ")}]` : renderFlowList(items)}`,
			];
		}
		if (Array.isArray(item)) {
			return [
				`${indent}${inner}:`,
				...renderList(inner, item as readonly string[], quote, depth + 1),
			];
		}
		if (item !== null && typeof item === "object") {
			return [
				`${indent}${inner}:`,
				...renderMapping(inner, item as NestedMapping, quote, depth + 1, flowLists),
			];
		}
		return [`${indent}${inner}: ${renderScalarValue(item as string | number | boolean, quote)}`];
	});
}

/**
 * One item of a list that holds mappings, as block lines: a mapping in the layout `doc mount` appends, `  - key: docs`,
 * then `    path: docs`; a string beside one as in any list. With `quote`, every value is double-quoted (an evidence
 * record's criteria).
 */
function renderItem(
	key: string,
	item: string | Readonly<Record<string, string>>,
	quote: boolean,
): string[] {
	if (typeof item === "string") return renderList(key, [item], quote, 1);
	if (Object.keys(item).length === 0) {
		throw new Error(`formatNewFile: an item of "${key}" is an empty mapping`);
	}
	return Object.entries(item).map(([inner, value], i) => {
		checkKey(inner);
		const shown = quote ? JSON.stringify(value) : renderScalar(value, undefined, "map");
		return `${i === 0 ? `${INDENT}- ` : `${INDENT}${INDENT}`}${inner}: ${shown}`;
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
