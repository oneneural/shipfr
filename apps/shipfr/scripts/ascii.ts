// The first non-ASCII character of a bundled file, for pack.ts: V8 holds a source of ASCII in one byte a character,
// and one character such as U+2026 makes that two for the whole file (ADR 0002).

export interface NonAscii {
	/** Both from 1, the column in UTF-16 units, as an editor and a stack trace count them. */
	readonly line: number;
	readonly column: number;
	/** `U+2026`. */
	readonly character: string;
	/** The text around it on its line, every non-ASCII character as its escape. */
	readonly around: string;
}

/** The first character of `code` past U+007F, or undefined when all of it is ASCII. */
export function firstNonAscii(code: string): NonAscii | undefined {
	const at = code.search(/[\u0080-\uffff]/);
	if (at < 0) return undefined;
	const start = code.lastIndexOf("\n", at) + 1;
	const newline = code.indexOf("\n", at);
	const end = newline < 0 ? code.length : newline;
	const hex = (code.codePointAt(at) ?? 0).toString(16).toUpperCase().padStart(4, "0");
	return {
		line: code.slice(0, at).split("\n").length,
		column: at - start + 1,
		character: `U+${hex}`,
		around: code
			.slice(Math.max(start, at - 40), Math.min(end, at + 40))
			.trim()
			.replace(
				/[\u0080-\uffff]/g,
				(unit) => `\\u${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`,
			),
	};
}
