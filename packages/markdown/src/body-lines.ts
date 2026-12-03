/**
 * One line edit in an issue's body (ADR 0012, SHIP-84): a character range inside one line replaced, whole new lines
 * inserted before a line, or whole lines replaced by new ones (a section set, ADR 0017). Lines are counted from 0 in the body; a line is the text up to an LF (a CR just before it
 * belongs to its line break, never to its text). Columns count UTF-16 code units of the line's text.
 */
export type BodyLineEdit =
	| {
			readonly kind: "splice";
			readonly line: number;
			readonly start: number;
			readonly end: number;
			/** The new text of the range: no line breaks. */
			readonly text: string;
	  }
	| {
			readonly kind: "insert";
			/** The line the new lines go before; the body's line count puts them at its end. */
			readonly before: number;
			/** At least one, each without line breaks. */
			readonly lines: readonly string[];
	  }
	| {
			readonly kind: "replace";
			/** The first line replaced. */
			readonly from: number;
			/** The line after the last one replaced: the body's line count to replace up to its end; above `from`. */
			readonly to: number;
			/** At least one, each without line breaks. */
			readonly lines: readonly string[];
	  };

/** One line of a body: where its text starts and ends, and the line break that ends it (`""` for none). */
export interface BodyLine {
	readonly start: number;
	readonly end: number;
	readonly newline: "" | "\n" | "\r\n";
}

/** The lines of a body. An empty body has none; a final line break starts no new line. */
export function bodyLines(body: string): BodyLine[] {
	const lines: BodyLine[] = [];
	let start = 0;
	while (start < body.length) {
		const lf = body.indexOf("\n", start);
		if (lf === -1) {
			lines.push({ start, end: body.length, newline: "" });
			break;
		}
		const crlf = lf > start && body[lf - 1] === "\r";
		lines.push({ start, end: crlf ? lf - 1 : lf, newline: crlf ? "\r\n" : "\n" });
		start = lf + 1;
	}
	return lines;
}

export type AppliedLines =
	| { readonly ok: true; readonly body: string }
	| { readonly ok: false; readonly message: string };

const BREAK = /[\r\n]/;

/**
 * The body with the line edits made, every other character kept. A new line ends in the line break of the line
 * before it, else of the line after it, else `newline` (the file's); at the end of a body whose last line has no
 * line break, the new lines go after one, and the body still ends without one. Edits must not overlap: two splices
 * of one line must not share characters, and line numbers refer to the body as given.
 */
export function applyBodyLines(
	body: string,
	edits: readonly BodyLineEdit[],
	newline: "\n" | "\r\n",
): AppliedLines {
	const lines = bodyLines(body);
	const splices: { start: number; end: number; insert: string }[] = [];
	for (const edit of edits) {
		if (edit.kind === "splice") {
			const line = lines[edit.line];
			if (line === undefined || !Number.isInteger(edit.line)) {
				return { ok: false, message: `The body has no line ${edit.line}.` };
			}
			const length = line.end - line.start;
			if (
				!Number.isInteger(edit.start) ||
				!Number.isInteger(edit.end) ||
				edit.start < 0 ||
				edit.start > edit.end ||
				edit.end > length
			) {
				return {
					ok: false,
					message: `Columns ${edit.start} to ${edit.end} are not on line ${edit.line}.`,
				};
			}
			if (BREAK.test(edit.text))
				return { ok: false, message: "A line edit must not break a line." };
			splices.push({
				start: line.start + edit.start,
				end: line.start + edit.end,
				insert: edit.text,
			});
			continue;
		}
		if (edit.kind === "replace") {
			if (
				!Number.isInteger(edit.from) ||
				!Number.isInteger(edit.to) ||
				edit.from < 0 ||
				edit.from >= edit.to ||
				edit.to > lines.length
			) {
				return {
					ok: false,
					message: `The body has no lines ${edit.from} to ${edit.to} to replace.`,
				};
			}
			if (edit.lines.length === 0) return { ok: false, message: "Replace with at least one line." };
			if (edit.lines.some((text) => BREAK.test(text))) {
				return { ok: false, message: "A new line must not hold a line break." };
			}
			splices.push(replacement(body, lines, edit.from, edit.to, edit.lines, newline));
			continue;
		}
		if (!Number.isInteger(edit.before) || edit.before < 0 || edit.before > lines.length) {
			return { ok: false, message: `The body has no line ${edit.before} to insert before.` };
		}
		if (edit.lines.length === 0) return { ok: false, message: "Insert at least one line." };
		if (edit.lines.some((text) => BREAK.test(text))) {
			return { ok: false, message: "An inserted line must not hold a line break." };
		}
		splices.push(insertion(body, lines, edit.before, edit.lines, newline));
	}
	const ordered = splices.sort((a, b) => a.start - b.start || a.end - b.end);
	for (let i = 1; i < ordered.length; i += 1) {
		const previous = ordered[i - 1] as (typeof ordered)[number];
		const next = ordered[i] as (typeof ordered)[number];
		if (next.start < previous.end) return { ok: false, message: "Two line edits overlap." };
	}
	let result = "";
	let from = 0;
	for (const splice of ordered) {
		result += body.slice(from, splice.start) + splice.insert;
		from = splice.end;
	}
	return { ok: true, body: result + body.slice(from) };
}

function insertion(
	body: string,
	lines: readonly BodyLine[],
	before: number,
	added: readonly string[],
	fallback: "\n" | "\r\n",
): { start: number; end: number; insert: string } {
	const above = lines[before - 1];
	const below = lines[before];
	if (below !== undefined) {
		const newline = above?.newline || below.newline || fallback;
		const insert = added.map((text) => `${text}${newline}`).join("");
		return { start: below.start, end: below.start, insert };
	}
	// At the end of the body.
	if (above === undefined) {
		return { start: 0, end: 0, insert: added.map((text) => `${text}${fallback}`).join("") };
	}
	if (above.newline !== "") {
		const insert = added.map((text) => `${text}${above.newline}`).join("");
		return { start: body.length, end: body.length, insert };
	}
	// The last line has no line break: the new lines go after one, and the body still ends without one.
	const newline = lines[before - 2]?.newline || fallback;
	const insert = added.map((text) => `${newline}${text}`).join("");
	return { start: body.length, end: body.length, insert };
}

/**
 * Whole lines `from` to `to` (not included), with their line breaks, swapped for new lines. Each new line ends in the
 * line break of the last line replaced; when that is the body's last line and has none, the new lines are joined by
 * the line break before them and the body still ends without one.
 */
function replacement(
	body: string,
	lines: readonly BodyLine[],
	from: number,
	to: number,
	added: readonly string[],
	fallback: "\n" | "\r\n",
): { start: number; end: number; insert: string } {
	const first = lines[from] as BodyLine;
	const last = lines[to - 1] as BodyLine;
	const end = lines[to]?.start ?? body.length;
	if (last.newline !== "") {
		return {
			start: first.start,
			end,
			insert: added.map((text) => `${text}${last.newline}`).join(""),
		};
	}
	const newline = lines[to - 2]?.newline || lines[from - 1]?.newline || fallback;
	return { start: first.start, end, insert: added.join(newline) };
}
