import type { DatabaseSync } from "node:sqlite";

// FTS5's highlight() copies all it has written for every match it adds, so its time grows with the square of a text with
// many matches. A long text is marked in pieces instead, each a row of a table in memory that goes away after it, by the
// same tokenizer: the marks are the ones highlight() gives for the whole text.

/** A text over this many characters is marked in pieces. */
export const MARKED_WHOLE_CHARS = 16_384;
/** About how long a piece is: what follows the first separator after this many characters is the next one's. */
const PIECE_CHARS = 4_096;

// What `unicode61` never takes into a word: a text is cut only there. A character it might take, such as an unassigned
// or a private-use one, isn't among them.
const SEPARATOR = /[\p{P}\p{S}\p{Z}\p{Cc}\p{Cf}]/gu;
const WORD = /[^\p{P}\p{S}\p{Z}\p{Cc}\p{Cf}]+/gu;

/** Where the first match of a global pattern at or after a place starts and ends; null when there is none. */
function next(pattern: RegExp, text: string, from: number): [start: number, end: number] | null {
	pattern.lastIndex = from;
	const match = pattern.exec(text);
	return match === null ? null : [match.index, match.index + match[0].length];
}

/**
 * The pieces of a text, `[start, end)`: each starts at a word, and goes on into the next one for the words a match that
 * starts in it can still hold.
 */
function piecesOf(text: string, wordsInMatch: number): [start: number, end: number][] {
	const pieces: [number, number][] = [];
	let start: number | undefined = 0;
	while (start !== undefined) {
		const cut: number = next(SEPARATOR, text, start + PIECE_CHARS)?.[0] ?? text.length;
		const following = next(WORD, text, cut);
		let end = cut;
		for (let more = 1; more < wordsInMatch && end < text.length; more += 1) {
			end = next(WORD, text, end)?.[1] ?? text.length;
		}
		pieces.push([start, end]);
		start = following?.[0];
	}
	return pieces;
}

/** How to mark a long text: a database in memory, the search's terms as FTS5 phrases, and the marks. */
interface LongMarks {
	readonly open: () => DatabaseSync;
	readonly tokenizer: string;
	/** Each a quoted phrase, with `*` after it for a prefix. */
	readonly phrases: readonly string[];
	readonly openMark: string;
	readonly closeMark: string;
}

/** The text with every match of a phrase between the marks, as `highlight()` gives it, in time in step with its length. */
export function highlightLong(text: string, by: LongMarks): string {
	// A phrase is a match of all its words in a row; one more, for a character that only one side takes for a word.
	const words = Math.max(...by.phrases.map((phrase) => phrase.match(WORD)?.length ?? 0));
	const pieces = piecesOf(text, words < 2 ? words : words + 1);
	const db = by.open();
	try {
		db.exec(`CREATE VIRTUAL TABLE pieces USING fts5(piece, tokenize = '${by.tokenizer}'); BEGIN`);
		const add = db.prepare("INSERT INTO pieces (rowid, piece) VALUES (?, ?)");
		for (const [n, [start, end]] of pieces.entries()) add.run(n, text.slice(start, end));
		db.exec("COMMIT");
		// The text matched as a whole, so each piece shows whichever phrase it holds.
		const rows = db
			.prepare(
				"SELECT rowid AS n, highlight(pieces, 0, ?, ?) AS marked FROM pieces WHERE pieces MATCH ? ORDER BY rowid",
			)
			.all(by.openMark, by.closeMark, by.phrases.join(" OR ")) as { n: number; marked: string }[];
		// A match in the words that two pieces share is in both, and one may go on in the next piece.
		const marks = rows
			.flatMap(({ n, marked }) => [...marksOf(marked, pieces[n]?.[0] ?? 0, by)])
			.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
		const out: string[] = [];
		let written = 0;
		for (let i = 0; i < marks.length; ) {
			const start = marks[i]?.[0] ?? 0;
			let end = marks[i]?.[1] ?? 0;
			for (i += 1; (marks[i]?.[0] ?? text.length) < end; i += 1)
				end = Math.max(end, marks[i]?.[1] ?? 0);
			out.push(text.slice(written, start), by.openMark, text.slice(start, end), by.closeMark);
			written = end;
		}
		out.push(text.slice(written));
		return out.join("");
	} finally {
		db.close();
	}
}

/** The marked places of a piece that starts at `from`, in the whole text. */
function* marksOf(marked: string, from: number, by: LongMarks): Generator<[number, number]> {
	let at = from;
	for (const [i, part] of marked.split(by.openMark).entries()) {
		if (i === 0) {
			at += part.length;
			continue;
		}
		const length = part.indexOf(by.closeMark);
		yield [at, at + length];
		at += part.length - by.closeMark.length;
	}
}
