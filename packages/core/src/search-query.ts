import type { IndexQuery, QueryTerm } from "./ports.ts";

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Splits a query into words and phrases (ADR 0011): words are separated by white space, `"..."` is one phrase (an
 * unclosed quote runs to the end), and the last word also matches as the start of a longer word. A part with no
 * letter or digit can match nothing and is dropped. Nothing here is syntax for the index: each part is searched as
 * plain text.
 */
export function parseTerms(query: string): QueryTerm[] {
	const parts: { text: string; phrase: boolean }[] = [];
	for (const match of query.normalize("NFC").matchAll(/"([^"]*)"?|([^\s"]+)/gu)) {
		const phrase = match[1] !== undefined;
		const text = (phrase ? match[1] : match[2])?.trim() ?? "";
		if (/[\p{L}\p{N}]/u.test(text)) parts.push({ text, phrase });
	}
	return parts.map(({ text, phrase }, i) => ({
		text,
		prefix: !phrase && i === parts.length - 1,
	}));
}

/**
 * What a query names exactly: a readable ID (`ATL-42`, any case, leading zeros ignored), a UID, or a path, which is
 * compared folded (NFC, lower case) with the indexed document paths.
 */
export function exactOf(
	query: string,
	idKey: (text: string) => string | null,
): IndexQuery["exact"] {
	const trimmed = query.trim().normalize("NFC");
	return {
		idKey: idKey(trimmed),
		uid: UID.test(trimmed) ? trimmed.toLowerCase() : null,
		pathFold: trimmed.toLowerCase(),
	};
}
