import type { ParsedSource } from "@shipfr/contracts";
import { parseSource, revisionOf } from "@shipfr/markdown";

/** The most bytes of files whose parses are kept: the 10,000 issues of the 19.7 fixture are about 11.6 MB. */
const PARSE_CACHE_BYTES = 16 * 1024 * 1024;

/**
 * The most memory the kept parses of execution files, and core's views of them, may take: about 1,800 executions of
 * 5 kB (SHIP-410.2).
 */
export const EXECUTION_CACHE_BYTES = 32 * 1024 * 1024;

/**
 * About the memory one kept execution takes, its parse and core's view of it: many small entries, so 3 to 5 times its
 * file. Measured on 1,020 files of 2 to 5 kB as 1.6 bytes a byte and 7 kB a file, and rounded up.
 */
export function executionMemory(bytes: number): number {
	return 8 * 1024 + 2 * bytes;
}

interface Entry {
	readonly revision: string;
	readonly size: number;
	readonly source: ParsedSource;
}

/**
 * Parses a file's bytes, reusing the parse of the same path's earlier read when its bytes have the same revision
 * (SHIP-148.1). The revision is a hash of the exact bytes, so a reused parse is always the parse of the bytes just
 * read: an edit outside ShipFR, whatever its size and times, gives a new revision and a new parse. Least recently used
 * entries go first once the files kept weigh more than `maxBytes`: their own bytes, unless `weigh` says otherwise. A kept parse is frozen, so a caller can't change
 * what a later read returns.
 */
export interface ParseCache {
	parse(path: string, bytes: Uint8Array): ParsedSource;
	/** The number of parses kept and what they weigh, for tests. */
	size(): { readonly entries: number; readonly bytes: number };
}

export function createParseCache(
	maxBytes: number = PARSE_CACHE_BYTES,
	weigh: (bytes: number) => number = (bytes) => bytes,
): ParseCache {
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
			const source = freeze(ownCopy(parseSource(bytes)));
			const size = weigh(bytes.length);
			if (size > maxBytes) return source;
			entries.set(path, { revision, size, source });
			total += size;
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

/**
 * The parse with every string its own (SHIP-148.6). V8 makes a long enough string cut from a file's text a slice of it,
 * which keeps the whole text in memory for as long as the slice is kept, so one such field in a kept parse keeps its
 * file's text. Slicing or trimming the field again gives another slice; `structuredClone` writes the characters out and
 * reads new strings back (a heap snapshot shows it). It takes the whole parse, so a field added later is copied too.
 */
function ownCopy(source: ParsedSource): ParsedSource {
	return structuredClone(source);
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
