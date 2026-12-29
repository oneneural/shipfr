import {
	endRunStart,
	parseDocument,
	readHeadings,
	readTaskItems,
	withoutEnding,
} from "@shipfr/markdown";
import type { MarkdownSplit } from "./import-config.ts";
import {
	type FileRecord,
	type FileTable,
	knownKey,
	leaves,
	type MarkdownGiven,
	type Preamble,
	segment,
} from "./import-file.ts";
import { overLimitReason } from "./limits.ts";
import type { MarkdownFile } from "./ports.ts";

/**
 * The `markdown` reader (ADR 0034): a folder of Markdown files, or one file, split into records by file, heading or
 * task item, as the table the `csv` and `json` readers make. Each record's keys are its columns (`file`: the
 * frontmatter's, nested ones joined with `.`; `heading`: the known `key: value` lines that open its section; `task`:
 * none),
 * and what it gives without a key (its title, body, source ID and status word) rides along, so `fileBundle`, the
 * planner, apply and the check run unchanged. Pure: the files' bytes in, a table out. Bodies are kept byte for byte,
 * apart from the heading or item marker taken off, the indentation a task item's lines lose, and blank lines at a
 * body's start and end.
 */

export interface MarkdownOptions {
	readonly split: MarkdownSplit;
	readonly headingLevel: number;
	/** `limits.document_bytes`: a larger file is refused on its own, as `limit.exceeded`. */
	readonly documentBytes: number;
	/**
	 * The keys the config's `keys` names, lowercased: with the names ShipFR knows, the only key lines a section's first
	 * paragraph gives (a prose line such as `Note: see the docs.` is not a key).
	 */
	readonly keys?: ReadonlySet<string>;
}

/** The split a source takes when the config names none: `file` for a folder, `heading` for one file. */
export function defaultSplit(folder: boolean): MarkdownSplit {
	return folder ? "file" : "heading";
}

/**
 * A `key: value` line without the blanks at its end, as a heading's section opens with them: a name, a colon, then a space
 * and the value or nothing. The value starts at the first character that is no blank, so a run of them is read once.
 */
const KEY_LINE = /^([A-Za-z][A-Za-z0-9 _.-]{0,63}?)[ \t]*:(?:[ \t]+(?![ \t])(.*))?$/;

/** Every file's records, in path order, then each file's in order. */
export function markdownTable(files: readonly MarkdownFile[], options: MarkdownOptions): FileTable {
	const records: FileRecord[] = [];
	const columns: string[] = [];
	const seen = new Set<string>();
	const preamble: Preamble[] = [];
	let lines = 0;
	const add = (record: Omit<FileRecord, "n">): void => {
		records.push({ ...record, n: records.length + 1 });
		for (const column of record.values.keys()) {
			if (seen.has(column)) continue;
			seen.add(column);
			columns.push(column);
		}
	};
	for (const file of files) {
		if (file.bytes.length > options.documentBytes) {
			add({
				line: null,
				values: new Map(),
				raw: null,
				problem: `${file.path} can't be imported: ${overLimitReason("document_bytes", options.documentBytes)}. Split it, or raise the limit with shipfr settings set limits.document_bytes <size>.`,
				problemCode: "limit.exceeded",
				given: problemGiven(file.path),
			});
			continue;
		}
		const parsed = parseDocument(file.bytes, file.path.slice(file.path.lastIndexOf("/") + 1));
		if (!parsed.ok) {
			add({
				line: null,
				values: new Map(),
				raw: null,
				problem: `${file.path} is not UTF-8 text.`,
				problemCode: "import.source_invalid",
				given: problemGiven(file.path),
			});
			continue;
		}
		const front = parsed.frontmatterSource ?? "";
		const frontLines = lineCount(front);
		lines += frontLines + lineCount(parsed.body);
		if (options.split === "file") {
			// A frontmatter that can't be read would lose its keys: the file is refused, not read as all body.
			const problem = parsed.diagnostics[0];
			if (problem !== undefined && parsed.frontmatter === null) {
				add({
					line: 1,
					values: new Map(),
					raw: null,
					problem: `${file.path}: its frontmatter can't be read: ${problem.message}`,
					problemCode: "import.source_invalid",
					given: problemGiven(file.path),
				});
				continue;
			}
			const values = new Map<string, unknown>();
			if (parsed.frontmatter !== null) leaves({ ...parsed.frontmatter }, "", values);
			const heading = readHeadings(parsed.body)[0];
			const whole = tidy(parsed.body);
			add({
				line: 1,
				values,
				raw: parsed.frontmatter,
				problem: null,
				given: {
					label: file.path,
					file: file.path,
					title:
						heading === undefined || heading.text === ""
							? file.path.slice(file.path.lastIndexOf("/") + 1).replace(/\.(?:md|markdown)$/i, "")
							: heading.text,
					body:
						heading === undefined || heading.text === ""
							? whole
							: tidy(parsed.body.slice(0, heading.start) + parsed.body.slice(heading.end)),
					keyedBody: whole,
					status: "open",
				},
			});
			continue;
		}
		// `heading` and `task`: the parts of the body that are records; the rest (and any frontmatter) is preamble.
		const parts =
			options.split === "heading"
				? sections(
						parsed.body,
						options.headingLevel,
						(name) => knownKey(name) || (options.keys?.has(name.toLowerCase()) ?? false),
					)
				: readTaskItems(parsed.body).map((item) => ({
						start: item.start,
						end: item.end,
						line: item.line,
						title: item.text,
						body: item.nested,
						keys: new Map<string, string>(),
						status: item.checked ? "checked" : "unchecked",
					}));
		let outside = nonBlankLines(front);
		let at = 0;
		for (const part of parts) {
			outside += nonBlankLines(parsed.body.slice(at, part.start));
			at = part.end;
		}
		outside += nonBlankLines(parsed.body.slice(at));
		if (outside > 0) preamble.push({ file: file.path, lines: outside });
		parts.forEach((part, i) => {
			const label = `${file.path}#${i + 1}`;
			const body = tidy(part.body);
			add({
				line: frontLines + part.line,
				values: part.keys,
				raw: Object.fromEntries(part.keys),
				problem: null,
				given: {
					label,
					file: file.path,
					title: part.title,
					body,
					keyedBody: body,
					status: part.status,
				},
			});
		});
	}
	return { reader: "markdown", columns, records, lines, preamble };
}

/** The given part of a file refused whole: its path names it. */
function problemGiven(path: string): MarkdownGiven {
	return { label: path, file: path, title: "", body: null, keyedBody: null, status: "open" };
}

interface Part {
	readonly start: number;
	readonly end: number;
	readonly line: number;
	readonly title: string;
	readonly body: string;
	readonly keys: Map<string, string>;
	readonly status: string;
}

/**
 * Each heading of `level` with its section: the text under it up to the next heading of that level or higher. A
 * heading above the level ends a section and starts none, so what follows it is outside every record.
 */
function sections(body: string, level: number, known: (name: string) => boolean): Part[] {
	const headings = readHeadings(body).filter((h) => h.level <= level);
	const parts: Part[] = [];
	headings.forEach((heading, i) => {
		if (heading.level !== level) return;
		const end = headings[i + 1]?.start ?? body.length;
		const text = body.slice(heading.end, end);
		parts.push({
			start: heading.start,
			end,
			line: heading.line,
			title: heading.text,
			body: text,
			keys: keyLines(text, known),
			status: "open",
		});
	});
	return parts;
}

/**
 * The `key: value` lines that open a section, before its first blank line (blank lines after the heading skipped):
 * every line of that first block must be one, or the section has no keys. Of those, only the `known` names are keys
 * (ADR 0034, as built): an unknown one, such as a prose line `Note: see the docs.`, is body text only. Every line stays in the
 * body either way. A name is a path segment (`.` escaped).
 */
function keyLines(section: string, known: (name: string) => boolean): Map<string, string> {
	const keys = new Map<string, string>();
	const block: string[] = [];
	for (const line of section.split(/\r\n|\r|\n/)) {
		if (line.trim() === "") {
			if (block.length > 0) break;
			continue;
		}
		block.push(line);
	}
	for (const line of block) {
		const match = KEY_LINE.exec(withoutEnding(line, " \t"));
		if (match === null) return new Map();
		const name = segment((match[1] ?? "").trim());
		if (known(name)) keys.set(name, match[2] ?? "");
	}
	return keys;
}

/** A body without the blank lines at its start and end, and without the line break that ends it; null when empty. */
function tidy(text: string): string | null {
	const kept = text.replace(/^(?:[ \t]*(?:\r\n|\r|\n))+/, "");
	const blanks = endRunStart(kept, " \t\r\n");
	const end = kept.slice(blanks).search(/[\r\n]/);
	const out = end === -1 ? kept : kept.slice(0, blanks + end);
	return out.trim() === "" ? null : out;
}

function lineCount(text: string): number {
	if (text === "") return 0;
	const breaks = text.match(/\r\n|\r|\n/g)?.length ?? 0;
	return /[\r\n]$/.test(text) ? breaks : breaks + 1;
}

function nonBlankLines(text: string): number {
	return text.split(/\r\n|\r|\n/).filter((line) => line.trim() !== "").length;
}
