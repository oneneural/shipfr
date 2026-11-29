import { isDeepStrictEqual } from "node:util";
import { readIssueSource } from "./issue-source.ts";
import { renderScalar } from "./scalar.ts";

/** One top-level frontmatter key of a new file. */
export interface FileEntry {
	/** Lowercase letters, digits and underscores, starting with a letter. */
	readonly key: string;
	readonly value: string | number | boolean | null;
	/** Double-quote a string even when it would read back the same unquoted (ShipFR quotes UIDs and timestamps). */
	readonly quote?: boolean;
}

const KEY = /^[a-z][a-z0-9_]*$/;
const encoder = new TextEncoder();

/**
 * Writes a new file that nobody has edited yet: UTF-8 without a byte order mark, LF newlines and a final newline,
 * the entries in order, then the body. Strings are plain when they read back as the same string, otherwise
 * double-quoted. This never re-serialises an existing file; edits to a person's file splice instead.
 */
export function formatNewFile(entries: readonly FileEntry[], body = ""): Uint8Array {
	const lines = ["---"];
	for (const { key, value, quote } of entries) {
		if (!KEY.test(key)) throw new Error(`formatNewFile: "${key}" is not a plain key`);
		lines.push(`${key}: ${renderValue(value, quote === true)}`);
	}
	lines.push("---");
	const tail = body === "" || body.endsWith("\n") ? body : `${body}\n`;
	const bytes = encoder.encode(`${lines.join("\n")}\n${tail}`);

	// A new file must read back as exactly the data it was given.
	const read = readIssueSource(bytes);
	const expected = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
	if (!read.ok || !isDeepStrictEqual({ ...read.source.data }, expected)) {
		throw new Error("formatNewFile: the new file does not read back as its entries");
	}
	return bytes;
}

function renderValue(value: string | number | boolean | null, quote: boolean): string {
	if (typeof value === "string")
		return quote ? JSON.stringify(value) : renderScalar(value, undefined);
	if (typeof value === "number" && !Number.isFinite(value)) {
		throw new Error("formatNewFile: numbers must be finite");
	}
	return String(value);
}
