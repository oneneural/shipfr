import { describe, expect, it } from "vitest";
import { detectDelimiter, parseCsv } from "../src/csv.ts";

// SHIP-293.4: the CSV reader's parser, RFC 4180 as spreadsheets write it.

const ok = (text: string, delimiter = ",") => {
	const parsed = parseCsv(text, delimiter);
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
	return parsed;
};

describe("parseCsv", () => {
	it("reads a header and rows, numbering rows as a spreadsheet does (the header is row 1)", () => {
		const parsed = ok("Ticket,Summary\nOPS-1,Rotate keys\nOPS-2,Renew cert\n");
		expect(parsed.header).toStrictEqual(["Ticket", "Summary"]);
		expect(parsed.rows).toStrictEqual([
			{ row: 2, line: 2, cells: ["OPS-1", "Rotate keys"] },
			{ row: 3, line: 3, cells: ["OPS-2", "Renew cert"] },
		]);
	});

	it("reads quoted commas, doubled quotes, and line breaks inside quotes, with CRLF line ends", () => {
		const parsed = ok(
			'Ticket,Summary,Notes\r\nOPS-1,"Keys, all of them","Say ""now"".\r\nThen wait."\r\nOPS-2,Cert,\r\n',
		);
		expect(parsed.rows).toStrictEqual([
			{ row: 2, line: 2, cells: ["OPS-1", "Keys, all of them", 'Say "now".\nThen wait.'] },
			{ row: 3, line: 4, cells: ["OPS-2", "Cert", ""] },
		]);
	});

	it("reads lone CR line ends, as old spreadsheet exports write them", () => {
		const parsed = ok("Ticket,Summary\rOPS-1,Rotate keys\rOPS-2,Renew cert\r");
		expect(parsed.header).toStrictEqual(["Ticket", "Summary"]);
		expect(parsed.rows).toStrictEqual([
			{ row: 2, line: 2, cells: ["OPS-1", "Rotate keys"] },
			{ row: 3, line: 3, cells: ["OPS-2", "Renew cert"] },
		]);
	});

	it("reads past a byte order mark, a last row without a line end, and trims header names", () => {
		const parsed = ok("﻿ Ticket ,Summary\nOPS-1,One");
		expect(parsed.header).toStrictEqual(["Ticket", "Summary"]);
		expect(parsed.rows).toStrictEqual([{ row: 2, line: 2, cells: ["OPS-1", "One"] }]);
	});

	it("skips blank lines and rows of empty cells but keeps counting them, and pads a short row", () => {
		const parsed = ok("A,B,C\n\n1,2\n,,\n3,4,5,,\n");
		expect(parsed.rows).toStrictEqual([
			{ row: 3, line: 3, cells: ["1", "2", ""] },
			{ row: 5, line: 5, cells: ["3", "4", "5"] },
		]);
	});

	it("reads another delimiter", () => {
		expect(ok("A;B\n1,5;2\n", ";").rows[0]?.cells).toStrictEqual(["1,5", "2"]);
		expect(ok("A\tB\n1\t2\n", "\t").rows[0]?.cells).toStrictEqual(["1", "2"]);
	});

	it("refuses what it can't read, naming the row and line", () => {
		const refused = (text: string) => {
			const parsed = parseCsv(text, ",");
			if (parsed.ok) throw new Error("expected a refusal");
			return parsed.diagnostics.map((d) => [d.line, d.message]);
		};
		expect(refused("")).toStrictEqual([
			[1, "The file has no header row: its first row names the columns."],
		]);
		expect(refused("A,,C\n")).toStrictEqual([[1, "Column 2 of the header has no name."]]);
		expect(refused("A,B,a\n")).toStrictEqual([
			[1, 'The header names "a" twice (columns 1 and 3).'],
		]);
		expect(refused('A,B\n1,"open\n2,3\n')).toStrictEqual([
			[2, "Row 2 opens a quoted cell that never closes."],
		]);
		expect(refused('A,B\n1,"x"y\n')).toStrictEqual([
			[
				2,
				'Row 2 has a quoted cell with text after its closing quote: write a quote inside a cell as "".',
			],
		]);
		expect(refused("A,B\n1,2,3\n")).toStrictEqual([
			[2, "Row 2 has 3 cells and the header 2: a cell beyond the header has no column."],
		]);
	});
});

describe("detectDelimiter", () => {
	it("picks the separator the header uses most, a comma by default", () => {
		expect(detectDelimiter("A,B,C\n1,2,3")).toBe(",");
		expect(detectDelimiter("A;B;C\n")).toBe(";");
		expect(detectDelimiter("A\tB\n")).toBe("\t");
		expect(detectDelimiter("A|B|C|D\n")).toBe("|");
		expect(detectDelimiter("Title\n")).toBe(",");
		expect(detectDelimiter('"A,B";C;D\n')).toBe(";");
	});
});
