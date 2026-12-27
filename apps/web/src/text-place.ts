/** How far on in the source a drawn word is looked for: past a link's address, not into another paragraph's words. */
const REACH = 400;

/**
 * Where in a Markdown text a click on its drawn form points (SHIP-427): `before` is what is drawn before the click. The
 * drawn words are found in the source in turn; one that isn't there, such as a status the page adds, is passed over.
 */
export function placeInSource(source: string, before: string): number {
	const words = before.match(/\s+|\S+/g) ?? [];
	let at = 0;
	for (const word of words) {
		if (word.trim() === "") continue;
		const found = source.slice(at, at + REACH + word.length).indexOf(word);
		if (found !== -1) at += found + word.length;
	}
	// A click after a space is at the start of the next word.
	if (/[^\S\n]$/.test(before) && /[^\S\n]/.test(source[at] ?? "")) at += 1;
	return at;
}
