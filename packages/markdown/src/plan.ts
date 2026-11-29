import type { RefusedCode } from "@shipfr/contracts";
import type { Pair } from "yaml";
import { isScalar } from "yaml";
import type { SourceDiagnostic } from "./diagnostic.ts";
import { sourceError } from "./diagnostic.ts";
import type { IssueSource } from "./issue-source.ts";
import { positionAt } from "./lines.ts";

/** A character range of the original text to replace. Splices of one edit never overlap. */
export interface Splice {
	readonly start: number;
	readonly end: number;
	readonly insert: string;
}

/** What one key's edit needs: nothing, some splices, one new line before the closing `---`, or a refusal. */
export type Planned =
	| { readonly kind: "unchanged" }
	| { readonly kind: "replace"; readonly splices: readonly Splice[] }
	| { readonly kind: "insert"; readonly line: string }
	| { readonly kind: "refuse"; readonly diagnostic: SourceDiagnostic };

export const UNCHANGED: Planned = { kind: "unchanged" };

/** One top-level key being planned, with helpers that locate its nodes in the file's text. */
export interface KeyPlan {
	readonly source: IssueSource;
	readonly key: string;
	readonly pair: Pair;
	/** The character index in the file's text of an offset in the frontmatter YAML. */
	at(offset: number): number;
	/** A refusal of this key, located on its line. */
	refuse(code: RefusedCode, message: string): Planned;
}

export function keyPlan(source: IssueSource, key: string, pair: Pair): KeyPlan {
	const at = (offset: number): number => source.block.start + offset;
	const keyStart = at(isScalar(pair.key) ? (pair.key.range?.[0] ?? 0) : 0);
	return {
		source,
		key,
		pair,
		at,
		refuse: (code, message) => ({
			kind: "refuse",
			diagnostic: refusal(source.text, keyStart, code, message, key),
		}),
	};
}

export function refusal(
	text: string,
	index: number,
	code: RefusedCode,
	message: string,
	key?: string,
): SourceDiagnostic {
	return sourceError(code, message, positionAt(text, index).line, undefined, key);
}

/**
 * The text to write in place of a value that reads as null. `key:` with no value gets the value where yaml places it,
 * kept apart from the colon and from a following comment (`key:   # note` becomes `key:   value # note`).
 */
export function inPlaceOfNull(text: string, start: number, end: number, rendered: string): Splice {
	if (start !== end) return { start, end, insert: rendered };
	const before = text[start - 1];
	const after = text[start];
	const lead = before === " " || before === "\t" ? "" : " ";
	const trail = after === "#" ? " " : "";
	return { start, end, insert: `${lead}${rendered}${trail}` };
}
