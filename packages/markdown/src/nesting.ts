import { visitText } from "./blocks.ts";
import { codeCloser } from "./link-syntax.ts";

/** What can nest in a text: emphasis, strikethrough and brackets. A text without them has no levels. */
const MARKS = /[*_~[]/;

/** A mark that may open something, until what closes it is found. */
interface Opener {
	readonly mark: string;
	/** How many of its marks are not used yet. */
	left: number;
	/** The levels found inside it so far. */
	inside: number;
}

/**
 * How many levels a Markdown body nests at its deepest: quotes and list items, then the emphasis and brackets (links,
 * images or none) of a text in them. The Markdown library calls itself for each level, and its time grows faster than
 * their number, so what draws a body asks this first. Read in one pass, in time in proportion to the body. It pairs
 * marks by simpler rules than CommonMark's, so it may be a few levels off. Reads only.
 */
export function nestingOf(body: string): number {
	let deepest = 0;
	const note = (levels: number): void => {
		if (levels > deepest) deepest = levels;
	};
	visitText(
		body,
		(block) => {
			const text = block.text();
			if (MARKS.test(text)) note(block.depth + levelsIn(text));
			return false;
		},
		undefined,
		note,
	);
	return deepest;
}

/** What stands beside a mark decides whether it opens or closes; an end of the text is as a blank. */
function kindOf(char: string): "blank" | "punctuation" | "word" {
	if (/^\s?$/.test(char)) return "blank";
	return /[\p{P}\p{S}]/u.test(char) ? "punctuation" : "word";
}

function levelsIn(text: string): number {
	const openers: Opener[] = [];
	/** Where in `openers` those of each mark are, so the nearest one is found at once. */
	const places = new Map<string, number[]>();
	const placesOf = (mark: string): number[] => {
		let found = places.get(mark);
		if (found === undefined) {
			found = [];
			places.set(mark, found);
		}
		return found;
	};
	let levels = 0;
	const inside = (found: number): void => {
		const around = openers.at(-1);
		if (around === undefined) levels = Math.max(levels, found);
		else around.inside = Math.max(around.inside, found);
	};
	const open = (mark: string, left: number): void => {
		placesOf(mark).push(openers.length);
		openers.push({ mark, left, inside: 0 });
	};
	/** Takes the last opener away; what was found inside it counts for the one around it. */
	const drop = (levelsMore: number): void => {
		const last = openers.pop();
		if (last === undefined) return;
		placesOf(last.mark).pop();
		inside(last.inside + levelsMore);
	};
	/** Closes the nearest opener of a run's mark, two marks at a time or one; gives how many marks are left over. */
	const close = (mark: string, run: number): number => {
		let left = run;
		while (left > 0) {
			const place = placesOf(mark).at(-1);
			if (place === undefined) break;
			while (openers.length > place + 1) drop(0);
			const opener = openers[place] as Opener;
			const used = Math.min(2, left, opener.left);
			left -= used;
			opener.left -= used;
			opener.inside += 1;
			if (opener.left === 0) drop(0);
		}
		return left;
	};

	const codeEnd = codeCloser(text);
	for (let at = 0; at < text.length; ) {
		const char = text.charAt(at);
		if (char === "\\") at += 2;
		else if (char === "`") {
			const start = at;
			while (text[at] === "`") at += 1;
			const end = codeEnd(at - start, at);
			if (end !== -1) at = end + at - start;
		} else if (char === "[") {
			open(text[at - 1] === "!" ? "!" : "[", 1);
			at += 1;
		} else if (char === "]") {
			const [link, image] = [placesOf("[").at(-1) ?? -1, placesOf("!").at(-1) ?? -1];
			const place = Math.max(link, image);
			if (place !== -1) {
				while (openers.length > place + 1) drop(0);
				// Brackets that turn out to be no link's cost the library as much.
				drop(1);
			}
			at += 1;
		} else if (char === "*" || char === "_" || char === "~") {
			const start = at;
			while (text[at] === char) at += 1;
			const [before, after] = [kindOf(text.charAt(start - 1)), kindOf(text.charAt(at))];
			const opens = after !== "blank" && (after !== "punctuation" || before !== "word");
			const closes = before !== "blank" && (before !== "punctuation" || after !== "word");
			// Inside a word `_` is a character like any other.
			const inWord = char === "_" && before === "word" && after === "word";
			let left = at - start;
			if (closes && !inWord) left = close(char, left);
			if (left > 0 && opens && !inWord) open(char, left);
		} else at += 1;
	}
	while (openers.length > 0) drop(0);
	return levels;
}
