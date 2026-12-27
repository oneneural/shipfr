import type { Diagnostic, TitleSource } from "@shipfr/contracts";
import { visitText } from "./blocks.ts";
import { decodeUtf8, isUtf8Text } from "./decode.ts";
import { headingReader, isTopHeading } from "./heading-text.ts";
import { readIssueSource } from "./issue-source.ts";
import { bodyOf } from "./plan-body.ts";
import { revisionOf } from "./revision.ts";

/**
 * A document read without changing it (ADR 0010): its revision, its frontmatter if it has a readable one, its body,
 * and its title. A file that is not UTF-8 text (a NUL byte, invalid UTF-8) is not a document.
 */
export type ParsedDocument =
	| {
			readonly ok: true;
			readonly revision: string;
			/** Null when the file has no frontmatter, or one that can't be read. */
			readonly frontmatter: Readonly<Record<string, unknown>> | null;
			/** The text after the frontmatter, or the whole text (without a byte order mark) when there is none to use. */
			readonly body: string;
			/**
			 * The frontmatter as it is in the file, from the opening `---` to the end of the closing line, without a byte
			 * order mark; null when there is none to use. With the body it is the whole text: the document's source.
			 */
			readonly frontmatterSource: string | null;
			readonly title: string;
			readonly titleFrom: TitleSource;
			/** `document.malformed_frontmatter` when the frontmatter can't be read. Warnings only. */
			readonly diagnostics: readonly Diagnostic[];
	  }
	| { readonly ok: false; readonly revision: string; readonly reason: "not_markdown" };

const MARKDOWN_EXTENSION = /\.(?:md|markdown)$/i;
const LINE_BREAK = /[\r\n\u2028\u2029]/;

/**
 * Reads a Markdown document. Frontmatter is optional: a file without it is an ordinary document with no
 * diagnostics, and one whose frontmatter can't be read keeps its whole text as the body with a warning. The title is
 * the frontmatter `title` (a non-empty single line), else the first top-level H1 outside code as plain text, else
 * `fileName` without its Markdown extension.
 */
export function parseDocument(bytes: Uint8Array, fileName: string): ParsedDocument {
	const revision = revisionOf(bytes);
	const decoded = decodeUtf8(bytes);
	if (!decoded.ok) return { ok: false, revision, reason: "not_markdown" };
	const whole = decoded.text.slice(decoded.bomLength);

	let frontmatter: Readonly<Record<string, unknown>> | null = null;
	let body = whole;
	let frontmatterSource: string | null = null;
	const diagnostics: Diagnostic[] = [];
	const read = readIssueSource(bytes);
	if (read.ok) {
		frontmatter = read.source.data;
		body = bodyOf(read.source);
		frontmatterSource = whole.slice(0, whole.length - body.length);
	} else {
		const problem = read.diagnostics[0];
		if (problem !== undefined && problem.code !== "refused.no_frontmatter") {
			diagnostics.push({
				code: "document.malformed_frontmatter",
				severity: "warning",
				message: `The frontmatter can't be read, so it is shown as text and not used: ${problem.message}`,
				line: problem.line,
			});
		}
	}

	const fromFrontmatter = frontmatterTitle(frontmatter);
	if (fromFrontmatter !== null) {
		return {
			ok: true,
			revision,
			frontmatter,
			body,
			frontmatterSource,
			title: fromFrontmatter,
			titleFrom: "frontmatter",
			diagnostics,
		};
	}
	const heading = firstHeading(body);
	if (heading !== null) {
		return {
			ok: true,
			revision,
			frontmatter,
			body,
			frontmatterSource,
			title: heading,
			titleFrom: "heading",
			diagnostics,
		};
	}
	const title = fileName.replace(MARKDOWN_EXTENSION, "") || fileName;
	return {
		ok: true,
		revision,
		frontmatter,
		body,
		frontmatterSource,
		title,
		titleFrom: "file_name",
		diagnostics,
	};
}

/**
 * The revision `parseDocument` gives the bytes, or null when they are not a document (not UTF-8 text), without parsing
 * them: for comparing a document with what was seen of it, which needs no title (SHIP-148.2).
 */
export function documentRevision(bytes: Uint8Array): string | null {
	return isUtf8Text(bytes) ? revisionOf(bytes) : null;
}

function frontmatterTitle(data: Readonly<Record<string, unknown>> | null): string | null {
	const value = data?.title;
	if (typeof value !== "string" || LINE_BREAK.test(value)) return null;
	const title = value.trim();
	return title === "" ? null : title;
}

/** After so many headings without text, the next are read by `plainText`, whose time stays in proportion. */
const PARSED_HEADINGS_MAX = 50;

/** The text of the first level-one heading at the top level of the body (ATX or setext) that has any, or null. */
function firstHeading(body: string): string | null {
	// No `#` and no `=`: there can't be a level-one heading.
	if (!body.includes("#") && !body.includes("=")) return null;
	let title: string | null = null;
	const read = headingReader(body);
	let without = 0;
	visitText(body, (block) => {
		if (!isTopHeading(block) || block.level !== 1) return false;
		const [found = ""] = read([block], without >= PARSED_HEADINGS_MAX);
		const text = found.replace(/\s+/g, " ").trim();
		without += 1;
		if (text === "") return false;
		title = text;
		return true;
	});
	return title;
}
