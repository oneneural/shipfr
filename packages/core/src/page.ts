import { LIST_PAGE_MAX, type Outcome } from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";

/** One page of a list and the cursor for the next one (null on the last). */
export interface Page<T> {
	readonly rows: readonly T[];
	readonly next_cursor: string | null;
}

/** What a list was asked for: how many rows, and where to resume. */
export interface PageAsk {
	readonly limit?: number | undefined;
	readonly cursor?: string | undefined;
}

/**
 * Checks a page request before the list is read: `limit` is a whole number from 1 to `LIST_PAGE_MAX`. The cursor is
 * checked against the list by `pageOf`.
 */
export function checkPage(ask: PageAsk): Outcome<null> {
	const { limit, cursor } = ask;
	if (
		limit !== undefined &&
		!(Number.isSafeInteger(limit) && limit >= 1 && limit <= LIST_PAGE_MAX)
	) {
		return failure(
			"invalid_input",
			`The limit must be a whole number from 1 to ${LIST_PAGE_MAX}.`,
			{
				details: { field: "limit", value: limit },
			},
		);
	}
	if (cursor !== undefined && typeof cursor !== "string") {
		return failure("invalid_input", "The cursor must be the next_cursor text of an earlier page.", {
			details: { field: "cursor" },
		});
	}
	return success(null);
}

/**
 * One page of a whole, sorted list (SHIP-26, SHIP-273.2). The cursor is opaque: the offset to resume at and a tag of
 * the list it was made for (`list`: what was listed and its filters, canonical), so a cursor from another list is
 * refused instead of misread. Without a limit the page holds every row from the cursor on.
 */
export function pageOf<T>(rows: readonly T[], list: string, ask: PageAsk): Outcome<Page<T>> {
	const checked = checkPage(ask);
	if (!checked.ok) return checked;
	let offset = 0;
	if (ask.cursor !== undefined) {
		const at = decode(ask.cursor, list);
		if (at === null || at > rows.length) {
			return failure(
				"invalid_input",
				"The cursor isn't one this list gave, or the list has changed so much that it points past the end.",
				{ hint: "Leave out the cursor to start the list again.", details: { field: "cursor" } },
			);
		}
		offset = at;
	}
	const end = ask.limit === undefined ? rows.length : offset + ask.limit;
	return success({
		rows: rows.slice(offset, end),
		next_cursor: end < rows.length ? encode(end, list) : null,
	});
}

function encode(offset: number, list: string): string {
	const bytes = new TextEncoder().encode(JSON.stringify({ o: offset, l: listTag(list) }));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

/** The offset a cursor resumes at, or null when it isn't one this list gave. */
function decode(cursor: string, list: string): number | null {
	if (!/^[A-Za-z0-9_-]{1,4096}$/.test(cursor)) return null;
	try {
		const binary = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
		const text = new TextDecoder("utf-8", { fatal: true }).decode(
			Uint8Array.from(binary, (c) => c.charCodeAt(0)),
		);
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return null;
		const { o, l } = parsed as { o?: unknown; l?: unknown };
		return l === listTag(list) && typeof o === "number" && Number.isSafeInteger(o) && o >= 0
			? o
			: null;
	} catch {
		return null;
	}
}

/**
 * A short tag of the list a cursor belongs to (FNV-1a, 32 bits, in hex), so the cursor stays short to type. It only
 * tells lists apart; nothing secret is in it.
 */
function listTag(list: string): string {
	let hash = 0x811c9dc5;
	for (const byte of new TextEncoder().encode(list)) {
		hash ^= byte;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}
