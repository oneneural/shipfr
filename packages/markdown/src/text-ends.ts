// What stands at the end of a text, found by walking back from there. A pattern such as `[ \t]+$` tries again from every
// blank of a run that doesn't end the text, so its time grows with the square of the run.

/** Where the run of the given characters that ends `text.slice(0, end)` starts; `end` when there is none. */
export function endRunStart(text: string, characters: string, end: number = text.length): number {
	let at = end;
	while (at > 0 && characters.includes(text.charAt(at - 1))) at -= 1;
	return at;
}

/** The text without the run of the given characters at its end. */
export function withoutEnding(text: string, characters: string): string {
	return text.slice(0, endRunStart(text, characters));
}

/**
 * The text without the lines at its start and end that hold only spaces and tabs, for a text whose line endings are
 * `\n`. The first kept line keeps its indentation and the last one its trailing blanks. A text of one line is kept,
 * blank or not.
 */
export function trimBlankLines(text: string): string {
	let start = 0;
	for (let at = 0; at < text.length && " \t\n".includes(text.charAt(at)); at += 1) {
		if (text.charAt(at) === "\n") start = at + 1;
	}
	const kept = text.slice(start);
	const blank = kept.indexOf("\n", endRunStart(kept, " \t\n"));
	return blank === -1 ? kept : kept.slice(0, blank);
}

/** A heading's text without its closing `#`s (after a blank, or the whole text) and the blanks around them. */
export function withoutClosingHashes(text: string): string {
	const end = endRunStart(text, " \t");
	const hashes = endRunStart(text, "#", end);
	if (hashes === end) return text;
	if (hashes === 0) return "";
	const before = endRunStart(text, " \t", hashes);
	return before === hashes ? text : text.slice(0, before);
}

/** An ATX heading's level and its text as written, without the closing `#`s and the blanks around it. */
export interface AtxHeading {
	readonly level: number;
	readonly text: string;
}

/** Whether the text holds a character that ends a line for a pattern's `.`, which no heading's text has. */
const LINE_END = /[\n\r\u2028\u2029]/;

/** The ATX heading a line is (CommonMark's rule, the line without its line break), or null. */
export function atxHeading(line: string): AtxHeading | null {
	const level = /^ {0,3}(#{1,6})(?=[ \t]|$)/.exec(line);
	if (level?.[1] === undefined) return null;
	const written = line.slice(level[0].length).replace(/^[ \t]+/, "");
	if (LINE_END.test(written)) return null;
	const text = written.slice(0, endRunStart(written, " \t"));
	const hashes = endRunStart(text, "#");
	const before = endRunStart(text, " \t", hashes);
	// `#`s that are the whole text, or that follow a word at once, are text.
	const closed = hashes < text.length && before > 0 && before < hashes;
	return { level: level[1].length, text: closed ? text.slice(0, before) : text };
}
