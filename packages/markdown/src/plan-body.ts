import { applyBodyLines, type BodyLineEdit } from "./body-lines.ts";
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

/**
 * Makes line edits in the body (ADR 0012): only the edited ranges and the inserted lines change, and every line break
 * the body already has stays as it is. A new line ends in its neighbour's line break, else the file's newline (the
 * one ending the closing line). When the closing line is the end of the file, the body gets that newline first.
 */
export function planBodyLines(
	{ text, block }: IssueSource,
	edits: readonly BodyLineEdit[],
):
	| { readonly ok: true; readonly planned: PlannedBody }
	| { readonly ok: false; readonly message: string } {
	const newlineAt = text.indexOf("\n", block.end);
	const atEof = newlineAt === -1;
	const newline = atEof ? block.newlineBeforeEnd : text[newlineAt - 1] === "\r" ? "\r\n" : "\n";
	const start = atEof ? text.length : newlineAt + 1;
	const applied = applyBodyLines(text.slice(start), edits, newline === "\r\n" ? "\r\n" : "\n");
	if (!applied.ok) return applied;
	const next = applied.body;
	if (next === text.slice(start)) return { ok: true, planned: { kind: "unchanged" } };
	const insert = atEof && next !== "" ? `${newline}${next}` : next;
	return {
		ok: true,
		planned: { kind: "replace", splice: { start, end: text.length, insert }, body: next },
	};
}

/** The text after the closing delimiter line (and its newline, if it has one). */
export function bodyOf({ text, block }: Pick<IssueSource, "text" | "block">): string {
	const newline = text.indexOf("\n", block.end);
	return newline === -1 ? "" : text.slice(newline + 1);
}
