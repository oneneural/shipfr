/** Where the YAML frontmatter sits in a file's text, as character indexes. */
export interface FrontmatterBlock {
	/** Index of the first character of the YAML text, just after the opening `---` line. */
	readonly start: number;
	/** Index where the closing `---` line begins; the YAML text ends here. */
	readonly end: number;
	/** The newline that ends the line just before the closing delimiter (`\n` or `\r\n`). */
	readonly newlineBeforeEnd: string;
}

export type FrontmatterResult =
	| { readonly kind: "found"; readonly block: FrontmatterBlock }
	| { readonly kind: "absent" }
	| { readonly kind: "unterminated" };

const OPENING = /^---[ \t]*(\r?\n)/;
const OPENING_AT_EOF = /^---[ \t]*$/;
const DELIMITER_LINE = /^---[ \t]*\r?$/;

/**
 * Finds frontmatter: an opening `---` line as the very first line (after `offset`, which skips a BOM), and the
 * next line that is exactly `---` (trailing spaces or tabs allowed), ending in LF, CRLF or the end of the file.
 */
export function findFrontmatter(text: string, offset: number): FrontmatterResult {
	const rest = text.slice(offset);
	const opening = OPENING.exec(rest);
	if (opening === null) {
		return OPENING_AT_EOF.test(rest) ? { kind: "unterminated" } : { kind: "absent" };
	}
	const start = offset + opening[0].length;
	let lineStart = start;
	while (lineStart <= text.length) {
		const newline = text.indexOf("\n", lineStart);
		const lineEnd = newline === -1 ? text.length : newline;
		if (DELIMITER_LINE.test(text.slice(lineStart, lineEnd))) {
			const newlineBeforeEnd = text.slice(lineStart - 2, lineStart) === "\r\n" ? "\r\n" : "\n";
			return { kind: "found", block: { start, end: lineStart, newlineBeforeEnd } };
		}
		if (newline === -1) break;
		lineStart = newline + 1;
	}
	return { kind: "unterminated" };
}
