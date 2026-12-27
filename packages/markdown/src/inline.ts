import {
	addressEnd,
	codeCloser,
	finder,
	labelEnd,
	labelKey,
	skipSpace,
	titleCloser,
	titleEnd,
	writtenAddress,
} from "./link-syntax.ts";

// The links in a heading's or paragraph's text, read in one pass, in time in proportion to its size. The library reads a
// text of many brackets in time that grows with its square, or faster. The rules are CommonMark's as `micromark` reads
// them, its few departures included; the tests compare the links with those of the library's tree.

/** A link found in a text: `[start, end)` of the whole of it. */
export interface InlineLink {
	readonly kind: "inline" | "image" | "wiki";
	/** The address as written (without angle brackets), or the text between a wiki link's brackets. */
	readonly written: string;
	/** An autolink's address is taken as it is: nothing in it is an escape or a character reference. */
	readonly auto: boolean;
	readonly start: number;
	readonly end: number;
}

/** A `[` or `![` whose `]` is not found yet. */
interface Opener {
	readonly image: boolean;
	readonly start: number;
	/** Where its text starts, after the bracket. */
	readonly text: number;
	/** How many links were found before it. */
	readonly found: number;
}

/** How many `(` an inline link's address may have open at once. */
const ADDRESS_DEPTH = 32;

/**
 * The links of a text, in order: its inline links, images and autolinks or, with `wiki`, its wiki links, for which
 * `[[...]]` is tried before a link's text. `defined` tells whether the body defines a label (`labelKey`), which makes
 * `[text][label]`, `[text][]` and `[text]` links: none is given, but a link around one is none. What an image's text
 * holds is not given, and neither is a wiki link in the text of a link.
 */
export function inlineLinks(
	text: string,
	from: number,
	defined: ReadonlySet<string>,
	wiki: boolean,
): InlineLink[] {
	const found: InlineLink[] = [];
	const openers: Opener[] = [];
	/** The `[`s below this one in the stack are before a link, so they open none: a link holds no other. */
	let off = 0;
	const closeCode = once(() => codeCloser(text));
	const closeTitle = titleCloser(text);
	const markup = markupReader(text);

	/** The link or image the `]` at a place ends, and whether by its own address; null when it ends none. */
	const closed = (
		opener: Opener,
		at: number,
	): { readonly end: number; readonly address: string | null } | null => {
		const next = text[at + 1];
		if (next === "(") {
			const inline = resource(at + 1);
			if (inline !== null) return inline;
		} else if (next === "[") {
			const end = labelEnd(text, at + 1);
			if (end !== null && defined.has(labelKey(text.slice(at + 2, end - 1)))) {
				return { end, address: null };
			}
		}
		// With a bracket in it, it is no label, so no part of the text is compared twice.
		if (defined.size === 0 || lastOpened !== opener.start) return null;
		if (!defined.has(labelKey(text.slice(opener.text, at)))) return null;
		if (next !== "[") return { end: at + 1, address: null };
		return text[at + 2] === "]" ? { end: at + 3, address: null } : null;
	};
	const resource = (open: number): { readonly end: number; readonly address: string } | null => {
		const start = skipSpace(text, open + 1);
		if (text[start] === ")") return { end: start + 1, address: "" };
		const end = addressEnd(text, start, ADDRESS_DEPTH);
		if (end === null) return null;
		let after = skipSpace(text, end);
		if (after > end && "\"'(".includes(text[after] ?? " ")) {
			const title = titleEnd(text, after, closeTitle);
			if (title === null) return null;
			after = skipSpace(text, title);
		}
		if (text[after] !== ")") return null;
		return { end: after + 1, address: writtenAddress(text, start, end) };
	};

	let lastOpened = -1;
	let at = from;
	const open = (image: boolean): void => {
		lastOpened = at;
		const start = at;
		at += image ? 2 : 1;
		openers.push({ image, start, text: at, found: found.length });
	};
	while (at < text.length) {
		switch (text.charCodeAt(at)) {
			case BACKSLASH:
				at += 2;
				break;
			case BACKTICK: {
				const start = at;
				while (text.charCodeAt(at) === BACKTICK) at += 1;
				const close = closeCode()(at - start, at);
				if (close !== -1) at = close + at - start;
				break;
			}
			case LESS_THAN: {
				const link = autolink(text, at);
				if (link !== null && !wiki) found.push(link);
				at = link?.end ?? markup(at) ?? at + 1;
				break;
			}
			case EXCLAMATION:
				if (text.charCodeAt(at + 1) === LEFT_BRACKET) open(true);
				else at += 1;
				break;
			case LEFT_BRACKET: {
				const link = wiki ? wikiLink(text, at) : null;
				if (link === null) open(false);
				else {
					found.push(link);
					at = link.end;
				}
				break;
			}
			case RIGHT_BRACKET: {
				const opener = openers.pop();
				const isOff = openers.length < off;
				off = Math.min(off, openers.length);
				const link = opener === undefined || (isOff && !opener.image) ? null : closed(opener, at);
				if (opener === undefined || link === null) {
					at += 1;
					break;
				}
				if (opener.image || wiki) found.length = opener.found;
				if (!opener.image) off = openers.length;
				if (link.address !== null && !wiki) {
					const kind = opener.image ? "image" : "inline";
					const { start } = opener;
					found.push({ kind, written: link.address, auto: false, start, end: link.end });
				}
				at = link.end;
				break;
			}
			default:
				at += 1;
		}
	}
	// A link comes before the images in it.
	return found.sort((a, b) => a.start - b.start);
}

const EXCLAMATION = 33;
const LESS_THAN = 60;
const LEFT_BRACKET = 91;
const BACKSLASH = 92;
const RIGHT_BRACKET = 93;
const BACKTICK = 96;

function once<T>(make: () => T): () => T {
	let made: T | undefined;
	return () => {
		made ??= make();
		return made;
	};
}

/** The longest text between a wiki link's brackets, and what it can't hold: as `wikiLinkSyntax` has it. */
const WIKI = /\[\[([^[\]\n]{1,1000})\]\]/y;

function wikiLink(text: string, start: number): InlineLink | null {
	WIKI.lastIndex = start;
	const written = WIKI.exec(text)?.[1];
	if (written === undefined) return null;
	return { kind: "wiki", written, auto: false, start, end: start + written.length + 4 };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: an address with a control character is none.
const URL = /<([a-z][a-z0-9+.-]{1,31}:[^\u0000- <>\u007f]*)>/iy;
const EMAIL =
	/<([a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)>/iy;

/** The autolink that starts here (`<https://example.com>`, `<name@example.com>`), or null. */
function autolink(text: string, start: number): InlineLink | null {
	for (const [pattern, scheme] of [
		[URL, ""],
		[EMAIL, "mailto:"],
	] as const) {
		pattern.lastIndex = start;
		const address = pattern.exec(text)?.[1];
		if (address === undefined) continue;
		const end = start + address.length + 2;
		return { kind: "inline", written: scheme + address, auto: true, start, end };
	}
	return null;
}

/** Reads the HTML that starts at a place: where it ends, or null when none does. Asked for places in order. */
function markupReader(text: string): (start: number) => number | null {
	const comment = once(() => finder(text, "-->"));
	const instruction = once(() => finder(text, "?>"));
	const cdata = once(() => finder(text, "]]>"));
	const declaration = once(() => finder(text, ">"));
	const after = (end: number, length: number): number | null => (end === -1 ? null : end + length);
	return (start) => {
		// The dashes that open a comment may be the ones that close it: `<!-->`.
		if (text.startsWith("<!--", start)) return after(comment()(start + 2), 3);
		if (text.startsWith("<?", start)) return after(instruction()(start + 2), 2);
		if (text.startsWith("<![CDATA[", start)) return after(cdata()(start + 9), 3);
		if (text.startsWith("<!", start)) {
			return /[a-z]/i.test(text.charAt(start + 2)) ? after(declaration()(start + 3), 1) : null;
		}
		return tagEnd(text, start);
	};
}

const CLOSING_TAG = /<\/[a-z][a-z0-9-]*[ \t\n]*>/iy;
const TAG_NAME = /<[a-z][a-z0-9-]*(?=[ \t\n/>])/iy;
const ATTRIBUTE_NAME = /[a-z:_][a-z0-9:_.-]*/iy;
/** Its first character may be a slash. */
const BARE_VALUE = /[^ \t\n"'<=>`][^ \t\n"'/<=>`]*/y;

/** Where the tag that starts here ends; null when it is none. Two tags never read the same quoted value. */
function tagEnd(text: string, start: number): number | null {
	const past = (pattern: RegExp, from: number): number | null => {
		pattern.lastIndex = from;
		return pattern.test(text) ? pattern.lastIndex : null;
	};
	if (text[start + 1] === "/") return past(CLOSING_TAG, start);
	let at = past(TAG_NAME, start);
	while (at !== null) {
		at = skipSpace(text, at);
		const name = past(ATTRIBUTE_NAME, at);
		if (name === null) {
			if (text[at] === "/") at += 1;
			return text[at] === ">" ? at + 1 : null;
		}
		at = skipSpace(text, name);
		if (text[at] !== "=") continue;
		at = skipSpace(text, at + 1);
		const quote = text.charAt(at);
		if (quote === '"' || quote === "'") {
			const close = text.indexOf(quote, at + 1);
			at = close === -1 ? null : close + 1;
		} else {
			at = past(BARE_VALUE, at);
		}
		if (at !== null && !/[ \t\n/>]/.test(text.charAt(at))) return null;
	}
	return null;
}
