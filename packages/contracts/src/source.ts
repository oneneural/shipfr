import type { Diagnostic } from "./diagnostic.ts";

/**
 * A Markdown file with YAML frontmatter, read without changing it: the revision of its exact bytes, and either the
 * frontmatter as data with each top-level key's line and the body, or the diagnostics that stopped the read.
 */
export type ParsedSource =
	| {
			readonly ok: true;
			readonly revision: string;
			readonly data: Readonly<Record<string, unknown>>;
			/** The 1-based line of each top-level key. */
			readonly keyLines: ReadonlyMap<string, number>;
			/** The text after the closing `---` line. */
			readonly body: string;
			/** The 1-based line the body starts on: the line after the closing `---` line. */
			readonly bodyLine: number;
	  }
	| { readonly ok: false; readonly revision: string; readonly diagnostics: readonly Diagnostic[] };
