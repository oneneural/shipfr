import type { ParsedSource } from "@shipfr/contracts";
import { parseSource, revisionOf } from "@shipfr/markdown";

/** The most bytes of files whose parses are kept: the 10,000 issues of the 19.7 fixture are about 11.6 MB. */
const PARSE_CACHE_BYTES = 16 * 1024 * 1024;

interface Entry {
	readonly revision: string;
	readonly size: number;
	readonly source: ParsedSource;
}

/**
 * Parses a file's bytes, reusing the parse of the same path's earlier read when its bytes have the same revision
 * (SHIP-148.1). The revision is a hash of the exact bytes, so a reused parse is always the parse of the bytes just
 * read: an edit outside ShipFR, whatever its size and times, gives a new revision and a new parse. Least recently used
 * entries go first once the files kept total more than `maxBytes`. A kept parse is frozen, so a caller can't change
 * what a later read returns.
 */
export interface ParseCache {
	parse(path: string, bytes: Uint8Array): ParsedSource;
	/** The number of parses and bytes kept, for tests. */
	size(): { readonly entries: number; readonly bytes: number };
}

export function createParseCache(maxBytes: number = PARSE_CACHE_BYTES): ParseCache {
	// A Map iterates in insertion order: an entry is moved to the end when used, so the first is the least recent.
	const entries = new Map<string, Entry>();
	let total = 0;

	function forget(path: string, entry: Entry): void {
		entries.delete(path);
		total -= entry.size;
	}

	return {
		parse(path, bytes) {
			const revision = revisionOf(bytes);
			const kept = entries.get(path);
			if (kept !== undefined) {
				forget(path, kept);
				if (kept.revision === revision) {
					entries.set(path, kept);
					total += kept.size;
					return kept.source;
				}
			}
			const source = freeze(parseSource(bytes));
			if (bytes.length > maxBytes) return source;
			entries.set(path, { revision, size: bytes.length, source });
			total += bytes.length;
			for (const [oldest, entry] of entries) {
				if (total <= maxBytes) break;
				forget(oldest, entry);
			}
			return source;
		},
		size() {
			return { entries: entries.size, bytes: total };
		},
	};
}

/** Freezes a parse and every object and array in its data. The key-lines map is read-only by its type. */
function freeze(source: ParsedSource): ParsedSource {
	if (source.ok) deepFreeze(source.data);
	else for (const diagnostic of source.diagnostics) deepFreeze(diagnostic);
	return Object.freeze(source);
}

function deepFreeze(value: unknown): void {
	if (typeof value !== "object" || value === null || Object.isFrozen(value)) return;
	Object.freeze(value);
	for (const item of Object.values(value)) deepFreeze(item);
}
