import type { IssueSource } from "./issue-source.ts";
import type { Splice } from "./plan.ts";

export type PlannedBody =
	| { readonly kind: "unchanged" }
	| { readonly kind: "replace"; readonly splice: Splice; readonly body: string };

/**
 * Replaces the body: the text after the closing `---` line. Its line breaks become the newline that ends the closing
 * line, so a CRLF file stays CRLF. When the closing line is the end of the file, a non-empty body is put on the next
 * line, after the file's newline: the only byte outside the body this can add.
 */
export function planBody({ text, block }: IssueSource, body: string): PlannedBody {
	const newlineAt = text.indexOf("\n", block.end);
	const atEof = newlineAt === -1;
	const newline = atEof ? block.newlineBeforeEnd : text[newlineAt - 1] === "\r" ? "\r\n" : "\n";
	const start = atEof ? text.length : newlineAt + 1;
	const next = body.replace(/\r?\n/g, newline);
	if (next === text.slice(start)) return { kind: "unchanged" };
	const insert = atEof && next !== "" ? `${newline}${next}` : next;
	return { kind: "replace", splice: { start, end: text.length, insert }, body: next };
}

/** The text after the closing delimiter line (and its newline, if it has one). */
export function bodyOf({ text, block }: Pick<IssueSource, "text" | "block">): string {
	const newline = text.indexOf("\n", block.end);
	return newline === -1 ? "" : text.slice(newline + 1);
}
