/**
 * What can end a line or act on the reader of one: C0 and C1 controls and DEL, the Unicode line and paragraph
 * separators, and what turns the direction of the text after it (the embeddings, overrides and isolates). The marks
 * LRM, RLM and ALM are ordinary text in Hebrew, Arabic and Persian, and stay.
 */
const UNPRINTED =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this escapes.
	/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;

/**
 * Text from a file, a name or a person as it stands in a line ShipFR writes: line breaks, control characters and
 * direction overrides as `\uXXXX`, so it stays on that line. Any other text is as it was, byte for byte: the joiners
 * of Persian, Hindi and emoji stay.
 */
export function oneLine(text: string): string {
	return text.replace(
		UNPRINTED,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}
