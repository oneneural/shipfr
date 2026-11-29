/** The 1-based line and column of a character index in text (lines end at LF; CRLF counts once). */
export function positionAt(text: string, index: number): { line: number; column: number } {
	let line = 1;
	let lineStart = 0;
	for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) {
		line += 1;
		lineStart = i + 1;
	}
	return { line, column: index - lineStart + 1 };
}

/** The 1-based line of a byte offset. */
export function lineOfByte(bytes: Uint8Array, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset; i += 1) {
		if (bytes[i] === 0x0a) line += 1;
	}
	return line;
}
