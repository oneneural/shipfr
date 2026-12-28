import { nestingOf, plainText, readLinks, readWikiLinks } from "@shipfr/markdown";

/**
 * The most levels of quotes, lists, emphasis and images a page of the site is drawn with. The renderer calls itself for
 * each, and its time grows faster than their number: a hundred take a tenth of a second, a few thousand minutes, or it
 * fails. A body a person writes has fewer than ten.
 */
export const SITE_NESTING_MAX = 100;

/** Whether a body nests too deep to be drawn. The levels decide, never the time, so a site's bytes stay the same. */
export function isTooDeep(body: string): boolean {
	return nestingOf(body) > SITE_NESTING_MAX;
}

/** A character no Markdown parser reads as markup, standing in for `<` while `plainText` runs. */
const LESS_THAN = "\uE000";

/**
 * A body's text as its page shows it: `plainText`, except that raw HTML (a tag, `<!--` closed or not) stays text, as
 * the static pages render it, rather than being dropped.
 */
export function searchText(body: string): string {
	const text = plainText(body.replaceAll("<", LESS_THAN)).text;
	return text.replaceAll(LESS_THAN, "<");
}

/** A picture's text written with a wiki link in it, up to its last bracket. */
const PICTURE_TEXT = /!\[(?:[^[\]\n]|\[\[[^[\]\n]+\]\])+\]/g;

/** A wiki link in a picture's text, whose last bracket the picture may have taken. */
const WIKI_LINK = /\[\[[^[\]\n]+\]{0,2}/g;

/**
 * What the page of a body that can't be drawn shows: its text, line by line. The addresses of the links, images and
 * definitions that `readLinks` and `readWikiLinks` read in it are cut, wherever its line breaks are: a drawn page
 * doesn't show those of what the site leaves out.
 */
export function undrawnText(body: string): string {
	const cuts: (readonly [start: number, end: number])[] = [];
	// A wiki link in a picture's text is no link there, and a drawn page shows nothing of it.
	const cutWikiLinks = (from: number, text: string): void => {
		for (const { index, 0: wiki } of text.matchAll(WIKI_LINK)) {
			cuts.push([from + index, from + index + wiki.length]);
		}
	};
	// Those of pictures written by reference (`![text][name]`), which `readLinks` doesn't give.
	for (const { index, 0: picture } of body.matchAll(PICTURE_TEXT)) cutWikiLinks(index, picture);
	const links = readLinks(body, { images: true });
	for (const [index, { kind, start, end }] of links.entries()) {
		// An address on its own (`<https://...>`) is its own text.
		if (body[start] === "<") continue;
		if (kind === "definition") {
			cuts.push([start, end]);
			continue;
		}
		const text = start + (kind === "image" ? 2 : 1);
		let inner = text;
		for (let next = index + 1; (links[next]?.start ?? end) < end; next += 1) {
			inner = Math.max(inner, links[next]?.end ?? inner);
		}
		// Where the first address can start: a `](` in the text itself only shortens what is shown.
		const address = body.indexOf("](", inner);
		const textEnd = address === -1 || address >= end ? start : address;
		cuts.push([start, text], [textEnd, end]);
		if (kind === "image") cutWikiLinks(text, body.slice(text, textEnd));
	}
	for (const { start, end } of readWikiLinks(body)) {
		const label = body.indexOf("|", start);
		cuts.push([start, label === -1 || label >= end ? start + 2 : label + 1], [end - 2, end]);
	}
	cuts.sort((a, b) => a[0] - b[0]);
	let text = "";
	let at = 0;
	for (const [start, end] of cuts) {
		if (start > at) text += body.slice(at, start);
		at = Math.max(at, end);
	}
	return searchText(text + body.slice(at));
}
