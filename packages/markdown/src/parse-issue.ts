import type { Diagnostic } from "./diagnostic.ts";
import { readIssueSource } from "./issue-source.ts";
import { revisionOf } from "./revision.ts";

export type ParseIssueResult =
	| {
			readonly ok: true;
			readonly revision: string;
			/** The frontmatter as plain data. */
			readonly data: Readonly<Record<string, unknown>>;
			/** The top-level `status` value, or undefined when the key is missing. */
			readonly status: unknown;
	  }
	| { readonly ok: false; readonly revision: string; readonly diagnostics: readonly Diagnostic[] };

/** Reads an issue file (YAML frontmatter and a Markdown body) without changing it. */
export function parseIssue(bytes: Uint8Array): ParseIssueResult {
	const revision = revisionOf(bytes);
	const read = readIssueSource(bytes);
	if (!read.ok) return { ok: false, revision, diagnostics: read.diagnostics };
	const { data } = read.source;
	return { ok: true, revision, data, status: data.status };
}
