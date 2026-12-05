import type { Diagnostic } from "@shipfr/contracts";

/**
 * CSV as spreadsheets write it (RFC 4180, ADR 0019 section 3's `csv` reader, SHIP-293.4): a header row naming the
 * columns, cells quoted with `"` when they hold the delimiter, a quote (doubled) or a line break, rows ended by CRLF or
 * LF. Pure: text in, rows out.
 */

/** A row of the file: its number as a spreadsheet shows it (the header is row 1), the line it starts on, its cells. */
interface CsvRow {
	readonly row: number;
	readonly line: number;
	/** One cell per header column: a short row is padded with empty cells. Line breaks inside a cell are LF. */
	readonly cells: readonly string[];
}

export type CsvParse =
	| { readonly ok: true; readonly header: readonly string[]; readonly rows: readonly CsvRow[] }
	| { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/** The delimiters a config may name. */
const CSV_DELIMITERS = [",", ";", "\t", "|"] as const;

/** One record of the file as written: its cells, and the line it starts on. */
interface RawRecord {
	readonly cells: string[];
	readonly line: number;
}

/**
 * Reads the text (a byte order mark is read past). Blank lines and rows whose cells are all empty are skipped but
 * counted, so row numbers match the spreadsheet's. A row with more cells than the header is refused unless the extra
 * cells are empty.
 */
export function parseCsv(input: string, delimiter: string): CsvParse {
	const text = (input.startsWith("﻿") ? input.slice(1) : input).replace(/\r\n?/g, "\n");
	const records: RawRecord[] = [];
	let cells: string[] = [];
	let cell = "";
	let line = 1;
	let start = 1;
	let i = 0;
	const refuse = (at: number, message: string): CsvParse => ({
		ok: false,
		diagnostics: [{ code: "import.source_invalid", severity: "error", message, line: at }],
	});
	while (i <= text.length) {
		if (i === text.length) {
			// The end: a last row without a line end, unless the file ended right after one.
			if (cell !== "" || cells.length > 0) {
				cells.push(cell);
				records.push({ cells, line: start });
			}
			break;
		}
		const char = text[i] as string;
		if (char === '"' && cell === "") {
			// A quoted cell: up to the quote not followed by another.
			const opened = line;
			let value = "";
			let j = i + 1;
			let closed = false;
			while (j < text.length) {
				const c = text[j] as string;
				if (c === '"') {
					if (text[j + 1] === '"') {
						value += '"';
						j += 2;
						continue;
					}
					closed = true;
					j++;
					break;
				}
				if (c === "\n") line++;
				value += c;
				j++;
			}
			if (!closed) {
				return refuse(opened, `Row ${records.length + 1} opens a quoted cell that never closes.`);
			}
			const next = text[j];
			if (next !== undefined && next !== delimiter && next !== "\n") {
				return refuse(
					start,
					`Row ${records.length + 1} has a quoted cell with text after its closing quote: write a quote inside a cell as "".`,
				);
			}
			cell = value;
			// The quoted cell is complete; mark it so a delimiter or line end takes it even when empty.
			i = j;
			if (next === undefined) {
				cells.push(cell);
				records.push({ cells, line: start });
				cells = [];
				cell = "";
				break;
			}
			continue;
		}
		if (char === delimiter) {
			cells.push(cell);
			cell = "";
			i++;
			continue;
		}
		if (char === "\n") {
			cells.push(cell);
			records.push({ cells, line: start });
			cells = [];
			cell = "";
			line++;
			start = line;
			i++;
			continue;
		}
		cell += char;
		i++;
	}

	const blank = (record: RawRecord): boolean => record.cells.every((c) => c.trim() === "");
	const headerAt = records.findIndex((r) => !blank(r));
	if (headerAt === -1) {
		return refuse(1, "The file has no header row: its first row names the columns.");
	}
	const headerRecord = records[headerAt] as RawRecord;
	const header = headerRecord.cells.map((c) => c.trim());
	for (let k = 0; k < header.length; k++) {
		if (header[k] === "") {
			return refuse(headerRecord.line, `Column ${k + 1} of the header has no name.`);
		}
		const first = header.findIndex((h) => h.toLowerCase() === (header[k] as string).toLowerCase());
		if (first !== k) {
			return refuse(
				headerRecord.line,
				`The header names ${JSON.stringify(header[k])} twice (columns ${first + 1} and ${k + 1}).`,
			);
		}
	}
	const rows: CsvRow[] = [];
	for (let n = headerAt + 1; n < records.length; n++) {
		const record = records[n] as RawRecord;
		if (blank(record)) continue;
		const row = n + 1;
		const extra = record.cells.slice(header.length);
		if (extra.some((c) => c.trim() !== "")) {
			return refuse(
				record.line,
				`Row ${row} has ${record.cells.length} cells and the header ${header.length}: a cell beyond the header has no column.`,
			);
		}
		const padded = record.cells.slice(0, header.length);
		while (padded.length < header.length) padded.push("");
		rows.push({ row, line: record.line, cells: padded });
	}
	return { ok: true, header, rows };
}

/** The delimiter the first row uses most, outside quotes; a comma when it uses none. */
export function detectDelimiter(input: string): string {
	const text = input.startsWith("﻿") ? input.slice(1) : input;
	const counts = new Map<string, number>(CSV_DELIMITERS.map((d) => [d, 0]));
	let quoted = false;
	for (const char of text) {
		if (char === '"') quoted = !quoted;
		else if (!quoted && (char === "\n" || char === "\r")) break;
		else if (!quoted && counts.has(char)) counts.set(char, (counts.get(char) ?? 0) + 1);
	}
	let best = ",";
	for (const [delimiter, count] of counts) {
		if (count > (counts.get(best) ?? 0)) best = delimiter;
	}
	return best;
}
