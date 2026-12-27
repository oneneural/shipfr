import type { Diagnostic, TitleSource } from "@shipfr/contracts";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as textOf } from "mdast-util-to-string";
import { definitionsAt, visitText } from "./blocks.ts";
import { decodeUtf8, isUtf8Text } from "./decode.ts";
import { readIssueSource } from "./issue-source.ts";
import { plainText } from "./plain-text.ts";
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

/** A longer heading, and any after so many without text, is read by `plainText`, whose time stays in proportion. */
const PARSED_HEADING_MAX = 1000;
const PARSED_HEADINGS_MAX = 50;
/** A `#` heading of nothing but its marks. */
const NO_TEXT = /^#[ \t]*(?:#+[ \t]*)?$/;

/**
 * The text of the first level-one heading at the top level of the body (ATX or setext) that has any, or null. The
 * body's blocks are found line by line, and only a heading's own text goes to the Markdown library: its time for a
 * whole body grows faster than the body.
 */
function firstHeading(body: string): string | null {
	// No `#` and no `=`: there can't be a level-one heading.
	if (!body.includes("#") && !body.includes("=")) return null;
	let title: string | null = null;
	let parsed = 0;
	let defined: Map<string, string> | undefined;
	visitText(body, (block) => {
		if (block.kind !== "heading" || block.level !== 1 || block.depth > 0) return false;
		const source = block.text();
		const underlined = !/^#(?:[ \t]|$)/.test(source);
		const written = underlined ? source.slice(definitionsAt(source).end) : source;
		if (!underlined && NO_TEXT.test(source)) return false;
		let text: string;
		if (written.length > PARSED_HEADING_MAX || parsed >= PARSED_HEADINGS_MAX) {
			const line = `${underlined ? "# " : ""}${written.replace(/\s+/g, " ")}`;
			text = plainText(line).headings[0]?.text ?? "";
		} else {
			parsed += 1;
			defined ??= written.includes("]") && body.includes("]:") ? definitionsOf(body) : undefined;
			text = parsedHeading(written, underlined, labelsIn(written, defined));
		}
		if (text === "") return false;
		title = text;
		return true;
	});
	return title;
}

/** A heading's text as the Markdown library reads it, where the given labels are defined. */
function parsedHeading(written: string, underlined: boolean, labels: readonly string[]): string {
	// After a definition its first line is text whatever it starts with, as it was in the body.
	const heading = underlined ? `[\uE000]: _ "_"\n${written}\n===` : written;
	const definitions = labels.map((label) => `[${label}]: _`).join("\n");
	const found = fromMarkdown(`${heading}\n\n${definitions}`).children.find(
		(node) => node.type === "heading",
	);
	return found === undefined ? "" : textOf(found).replace(/\s+/g, " ").trim();
}

/** The labels of the body's link definitions, by the form labels are compared in. */
function definitionsOf(body: string): Map<string, string> {
	const labels = new Map<string, string>();
	visitText(body, (block) => {
		const text = block.kind === "heading" && block.text().startsWith("#") ? "" : block.text();
		for (const label of definitionsAt(text).labels) labels.set(labelKey(label), label);
		return false;
	});
	return labels;
}

/** The labels a heading names that the body defines: `[text]` is a link only when `text` is one. */
function labelsIn(written: string, defined: ReadonlyMap<string, string> | undefined): string[] {
	if (defined === undefined) return [];
	const named = new Set<string>();
	for (const [, label = ""] of written.matchAll(/\[((?:[^[\]\\]|\\[\s\S])*)\]/g)) {
		const known = defined.get(labelKey(label));
		if (known !== undefined) named.add(known);
	}
	return [...named];
}

/** How CommonMark compares labels: white space collapsed, in any case. */
function labelKey(label: string): string {
	return label
		.replace(/[\t\n\r ]+/g, " ")
		.replace(/^ | $/g, "")
		.toLowerCase()
		.toUpperCase();
}
