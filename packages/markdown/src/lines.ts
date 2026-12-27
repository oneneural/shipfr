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

/** Where each line of a text is, for asking about many places of it. */
export interface LineMap {
	/** What `positionAt` gives for the index. */
	at(index: number): { readonly line: number; readonly column: number };
	/** The text of a 1-based line, without its LF. */
	line(line: number): string;
}

/** Finds the text's lines once: `positionAt` counts from the start each time, too slow for one place per line. */
export function lineMap(text: string): LineMap {
	const starts = [0];
	for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
	return {
		at(index) {
			let low = 0;
			let high = starts.length;
			while (high - low > 1) {
				const middle = (low + high) >> 1;
				if ((starts[middle] ?? 0) <= index) low = middle;
				else high = middle;
			}
			return { line: low + 1, column: index - (starts[low] ?? 0) + 1 };
		},
		line(line) {
			const next = starts[line];
			return text.slice(starts[line - 1], next === undefined ? undefined : next - 1);
		},
	};
}

/** The 1-based line of a byte offset. */
export function lineOfByte(bytes: Uint8Array, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset; i += 1) {
		if (bytes[i] === 0x0a) line += 1;
	}
	return line;
}
