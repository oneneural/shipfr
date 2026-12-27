import type { ParsedSource } from "@shipfr/contracts";
import { isScalar } from "yaml";
import { type IssueSource, readIssueSource } from "./issue-source.ts";
import { lineMap, positionAt } from "./lines.ts";
import { bodyOf } from "./plan-body.ts";
import { revisionOf } from "./revision.ts";

export type ParseIssueResult =
	| (Extract<ParsedSource, { ok: true }> & {
			/** The top-level `status` value, or undefined when the key is missing. */
			readonly status: unknown;
	  })
	| Extract<ParsedSource, { ok: false }>;

/**
 * Reads a file of YAML frontmatter and a Markdown body (a project descriptor or an issue) without changing it:
 * the frontmatter as data, the line of each top-level key, and the body after the closing `---` line.
 */
export function parseSource(bytes: Uint8Array): ParsedSource {
	const revision = revisionOf(bytes);
	const read = readIssueSource(bytes);
	if (!read.ok) return { ok: false, revision, diagnostics: read.diagnostics };
	const { source } = read;
	return {
		ok: true,
		revision,
		data: source.data,
		keyLines: keyLines(source),
		body: bodyOf(source),
		bodyLine: bodyLine(source),
	};
}

/** Reads an issue file without changing it; the same as `parseSource`, plus the top-level `status`. */
export function parseIssue(bytes: Uint8Array): ParseIssueResult {
	const parsed = parseSource(bytes);
	return parsed.ok ? { ...parsed, status: parsed.data.status } : parsed;
}

/** The 1-based line the body starts on: the line after the closing `---` line. */
function bodyLine({ text, block }: IssueSource): number {
	return positionAt(text, block.end).line + 1;
}

function keyLines({ text, block, root }: IssueSource): ReadonlyMap<string, number> {
	const lines = new Map<string, number>();
	const places = lineMap(text.slice(0, block.end));
	for (const pair of root?.items ?? []) {
		const key = pair.key;
		if (!isScalar(key) || typeof key.value !== "string" || key.range == null) continue;
		lines.set(key.value, places.at(block.start + key.range[0]).line);
	}
	return lines;
}
