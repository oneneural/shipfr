// The parts links are written with (CommonMark, as `micromark` reads them): labels, addresses, titles. Each is read
// from a text whose line endings are LF, without the marks of the quotes and lists around it.

/** A search asked for places in order. */
export type Finder = (from: number) => number;

/**
 * Finds the next `wanted` at or after a place, remembering the last answer: asked for places in order, it reads the
 * text once, where a search from each opener would read the rest of a long text again each time. -1 when none is left.
 */
export function finder(text: string, wanted: string): Finder {
	let asked = 0;
	let found = text.indexOf(wanted);
	return (from) => {
		if (from < asked || (found !== -1 && found < from)) found = text.indexOf(wanted, from);
		asked = from;
		return found;
	};
}

/** Where the code span that a run of `length` backticks opens is closed: the next run of as many, or -1. */
export function codeCloser(text: string): (length: number, from: number) => number {
	/** The runs of each length, in order. */
	const runs = new Map<number, { readonly starts: number[]; next: number }>();
	for (const { index, 0: ticks } of text.matchAll(/`+/g)) {
		const same = runs.get(ticks.length);
		if (same === undefined) runs.set(ticks.length, { starts: [index], next: 0 });
		else same.starts.push(index);
	}
	return (length, from) => {
		const same = runs.get(length);
		if (same === undefined) return -1;
		while ((same.starts[same.next] ?? text.length) < from) same.next += 1;
		return same.starts[same.next] ?? -1;
	};
}

/** Where the title opened before a place is closed by `closer`, or -1; asked for places in order. */
export type TitleCloser = (closer: string, from: number) => number;

export function titleCloser(text: string): TitleCloser {
	const finders = new Map<string, Finder>();
	return (closer, from) => {
		let find = finders.get(closer);
		if (find === undefined) {
			find = finder(text, closer);
			finders.set(closer, find);
		}
		let at = find(from);
		while (at !== -1 && isEscaped(text, at)) at = find(at + 1);
		return at;
	};
}

/** Whether an odd number of backslashes stands before a place. */
function isEscaped(text: string, at: number): boolean {
	let from = at;
	while (text[from - 1] === "\\") from -= 1;
	return (at - from) % 2 === 1;
}

export function isBlank(char: string | undefined): boolean {
	return char === " " || char === "\t";
}

export function skipBlanks(text: string, from: number): number {
	let at = from;
	while (isBlank(text[at])) at += 1;
	return at;
}

export function skipSpace(text: string, from: number): number {
	let at = from;
	while (isBlank(text[at]) || text[at] === "\n") at += 1;
	return at;
}

const LABEL_MAX = 999;

/**
 * Where the label whose `[` is at a place ends, after its `]`, or null when none is there: it holds at most 999
 * characters, no bracket without a backslash, and something other than blanks.
 */
export function labelEnd(text: string, start: number): number | null {
	let size = 0;
	let seen = false;
	for (let at = start + 1; at < text.length && size <= LABEL_MAX; at += 1) {
		const char = text.charAt(at);
		if (char === "[") return null;
		if (char === "]") return seen ? at + 1 : null;
		if (char === "\n") continue;
		size += 1;
		if (!isBlank(char)) seen = true;
		if (char === "\\" && "[\\]".includes(text[at + 1] ?? " ")) {
			at += 1;
			size += 1;
		}
	}
	return null;
}

/** How CommonMark compares labels: white space collapsed, in any case. */
export function labelKey(label: string): string {
	return label
		.replace(/[\t\n\r ]+/g, " ")
		.replace(/^ | $/g, "")
		.toLowerCase()
		.toUpperCase();
}

/**
 * Where the address that starts here ends, or null when none does. `depth` is how many `(` it may have open at once:
 * 32 in an inline link, any number in a definition.
 */
export function addressEnd(
	text: string,
	start: number,
	depth: number = Number.POSITIVE_INFINITY,
): number | null {
	if (text[start] === "<") {
		for (let at = start + 1; at < text.length; at += 1) {
			const char = text[at];
			if (char === ">") return at + 1;
			if (char === "<" || char === "\n") return null;
			if (char === "\\" && "<>\\".includes(text[at + 1] ?? " ")) at += 1;
		}
		return null;
	}
	let open = 0;
	let at = start;
	for (; at < text.length; at += 1) {
		const char = text.charAt(at);
		if (open === 0 && (char === ")" || isBlank(char) || char === "\n")) break;
		if (char <= " " || char === "\u007f") return null;
		if (char === "(") {
			if (open === depth) return null;
			open += 1;
		} else if (char === ")") open -= 1;
		else if (char === "\\" && "()\\".includes(text[at + 1] ?? " ")) at += 1;
	}
	return at === start || open > 0 ? null : at;
}

/** An address as written, without its angle brackets. */
export function writtenAddress(text: string, start: number, end: number): string {
	return text[start] === "<" ? text.slice(start + 1, end - 1) : text.slice(start, end);
}

/** Where the title that starts here ends, after its closing mark; null when none does. */
export function titleEnd(text: string, start: number, close: TitleCloser): number | null {
	const opener = text.charAt(start);
	if (opener === "" || !"\"'(".includes(opener)) return null;
	const end = close(opener === "(" ? ")" : opener, start + 1);
	return end === -1 ? null : end + 1;
}

const ESCAPED = /\\([!-/:-@[-`{-~])|&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([\da-zA-Z]{1,31}));/g;

/**
 * An address as CommonMark reads it: backslash escapes removed, character references decoded. `named` gives the text of
 * a named one (`amp`), and what is no reference stays as written.
 */
export function readAddress(written: string, named: (name: string) => string | undefined): string {
	if (!/[\\&]/.test(written)) return written;
	return written.replace(
		ESCAPED,
		(whole, char?: string, decimal?: string, hex?: string, name?: string) => {
			if (char !== undefined) return char;
			if (decimal !== undefined) return numbered(Number.parseInt(decimal, 10));
			if (hex !== undefined) return numbered(Number.parseInt(hex, 16));
			return (name === undefined ? undefined : named(name)) ?? whole;
		},
	);
}

/** The names of the character references an address may hold. */
export function* namesIn(written: string): Generator<string> {
	if (!written.includes("&")) return;
	for (const { 4: name } of written.matchAll(ESCAPED)) if (name !== undefined) yield name;
}

/** The character of a numeric reference: U+FFFD for a control character, a surrogate or no character. */
function numbered(code: number): string {
	const none =
		code < 9 ||
		code === 11 ||
		(code > 13 && code < 32) ||
		(code > 126 && code < 160) ||
		(code >= 0xd800 && code <= 0xdfff) ||
		(code >= 0xfdd0 && code <= 0xfdef) ||
		(code & 0xfffe) === 0xfffe ||
		code > 0x10ffff;
	return none ? "\uFFFD" : String.fromCodePoint(code);
}
