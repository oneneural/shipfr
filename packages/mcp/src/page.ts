import { LIST_PAGE_DEFAULT, type Outcome } from "@shipfr/contracts";

/** One page of rows and the cursor for the next one, or why the cursor can't be used. */
export type Page<T> = Outcome<{ readonly rows: readonly T[]; readonly next_cursor: string | null }>;

/**
 * Slices one page out of a whole list, for `project_list` (the API pages issue and doc lists itself). The cursor is
 * opaque to agents: the offset to resume at and the list it was made for (`list`: the tool and its filter), so a
 * cursor from another list is refused instead of misread.
 */
export function pageOf<T>(
	rows: readonly T[],
	list: string,
	limit: number | undefined,
	cursor: string | undefined,
): Page<T> {
	let offset = 0;
	if (cursor !== undefined) {
		const at = decode(cursor, list);
		if (at === null || at > rows.length) {
			return {
				ok: false,
				error: {
					code: "invalid_input",
					message:
						"The cursor isn't one this list gave, or the list has changed so much that it points past the end.",
					hint: "Leave out cursor to start the list again.",
					details: { field: "cursor" },
				},
			};
		}
		offset = at;
	}
	const end = offset + (limit ?? LIST_PAGE_DEFAULT);
	return {
		ok: true,
		value: {
			rows: rows.slice(offset, end),
			next_cursor: end < rows.length ? encode(end, list) : null,
		},
		warnings: [],
	};
}

/** A cursor for the list `list` that resumes at `offset`: for a list the service pages itself, such as search. */
export function encode(offset: number, list: string): string {
	return Buffer.from(JSON.stringify({ o: offset, l: list }), "utf8").toString("base64url");
}

/** The offset a cursor resumes at, or null when it isn't one this list gave. */
export function decode(cursor: string, list: string): number | null {
	try {
		const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
		if (typeof parsed !== "object" || parsed === null) return null;
		const { o, l } = parsed as { o?: unknown; l?: unknown };
		return l === list && typeof o === "number" && Number.isSafeInteger(o) && o >= 0 ? o : null;
	} catch {
		return null;
	}
}
