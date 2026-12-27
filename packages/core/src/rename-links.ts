import {
	type BodyLink,
	type BodyWikiLink,
	readLinks,
	readWikiLinks,
	resolveWikiTarget,
	type WikiIndex,
	withoutEnding,
} from "@shipfr/markdown";
import { resolveAddress } from "./relative-address.ts";

// The text side of a rename (ADR 0027): where a body's links to a renamed document are, and what each becomes. Pure:
// it reads only the text and the lookups it is given, and every byte outside an address or a wiki target is kept.

/** One change to a text: `[start, end)` in UTF-16 code units replaced by `text`. */
export interface TextSplice {
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

/** A link a rename should change but can't write well: its address spans lines, say. */
interface UnwritableLink {
	/** Its first line in the text, from 1. */
	readonly line: number;
	readonly why: string;
}

/** What a rename does to one text's links. */
export interface LinkRewrite {
	readonly splices: readonly TextSplice[];
	readonly unwritable: readonly UnwritableLink[];
}

/** How a text's links are read and where its paths lead, before and after the rename. */
export interface RenameLinks {
	/** The folder relative links resolve against: the text's own now ("" for an issue body). */
	readonly base: string;
	/** The folder they are written relative to after the rename: `base`, except for the moved document. */
	readonly newBase: string;
	/** Where a document path now leads after the rename: the renamed one moves, the rest stay. */
	readonly moved: (path: string) => string;
	/** The project's documents before and after the rename, for wiki links. */
	readonly before: WikiIndex;
	readonly after: WikiIndex;
}

const MARKDOWN_NAME = /\.(md|markdown)$/i;

/**
 * A relative address from the folder `base` to the path `to`, both relative to the project root: `../` for each of
 * the folder's segments it doesn't share, then the rest of the path.
 */
export function relativePath(base: string, to: string): string {
	const from = base === "" ? [] : base.split("/");
	const target = to.split("/");
	let shared = 0;
	while (shared < from.length && shared < target.length - 1 && from[shared] === target[shared]) {
		shared += 1;
	}
	return [...from.slice(shared).map(() => ".."), ...target.slice(shared)].join("/");
}

/** A path written as a Markdown link address: each segment percent-encoded when `encode`, else as it is. */
function addressOf(path: string, encode: boolean): string {
	if (!encode) return path;
	return path
		.split("/")
		.map((segment) => (segment === ".." ? segment : encodeURIComponent(segment)))
		.join("/");
}

/** Characters a bare (not `<...>`) link address can't hold as they are. */
const NEEDS_ESCAPE = /[\s()<>]/;

/**
 * Where an inline link's or image's text ends in its source (`[text]` or `![alt]`): the `]` that closes the first `[`,
 * counting nested brackets and skipping backslash escapes and code spans, as CommonMark reads link text. Scanning
 * forward, a title holding `](` is never taken for the text's end.
 */
function labelClose(source: string): number | null {
	let at = source.startsWith("![") ? 2 : 1;
	let depth = 0;
	while (at < source.length) {
		const char = source[at] as string;
		if (char === "\\") {
			at += 2;
			continue;
		}
		if (char === "`") {
			let run = 1;
			while (source[at + run] === "`") run += 1;
			const fence = "`".repeat(run);
			let close = source.indexOf(fence, at + run);
			while (close >= 0 && source[close + run] === "`") {
				let past = close;
				while (source[past] === "`") past += 1;
				close = source.indexOf(fence, past);
			}
			at = close < 0 ? at + run : close + run;
			continue;
		}
		if (char === "[") depth += 1;
		if (char === "]") {
			if (depth === 0) return at;
			depth -= 1;
		}
		at += 1;
	}
	return null;
}

/** The raw destination of an inline link, an image or a definition in its source: where it is and whether `<...>`. */
function destinationOf(
	source: string,
	kind: "inline" | "definition" | "image",
): { start: number; end: number; angled: boolean } | null {
	let at: number;
	if (kind !== "definition") {
		const close = labelClose(source);
		if (close === null || source[close + 1] !== "(") return null;
		at = close + 2;
	} else {
		at = source.indexOf("]:");
		if (at < 0) return null;
		at += 2;
	}
	while (
		at < source.length &&
		(source[at] === " " || source[at] === "\t" || source[at] === "\n" || source[at] === "\r")
	) {
		at += 1;
	}
	if (source[at] === "<") {
		const close = source.indexOf(">", at + 1);
		return close < 0 ? null : { start: at + 1, end: close, angled: true };
	}
	let end = at;
	let depth = 0;
	while (end < source.length) {
		const char = source[end] as string;
		if (char === "\\") {
			end += 2;
			continue;
		}
		if (/\s/.test(char)) break;
		if (char === "(") depth += 1;
		if (char === ")") {
			if (depth === 0) break;
			depth -= 1;
		}
		end += 1;
	}
	return end > at ? { start: at, end, angled: false } : null;
}

/**
 * The splices that point a text's relative links and wiki links at where their documents are after the rename
 * (`RenameLinks`), keeping each address's style (`<...>`, percent escapes, a leading `./`), its `?` and `#` part, a
 * wiki link's section and label, and every other byte.
 * - A relative link or definition is rewritten when the document it leads to moves. In the moved document itself
 *   (`newBase` differs from `base`), every relative link, definition and image is re-based, whatever it leads to.
 * - A wiki link by path is rewritten when its document moves; by name when its document moves and the name changes,
 *   or when the name would lead elsewhere after the rename (written as the new name when that is unique, else as the
 *   path). A record ID link is left alone.
 * - Links whose new text would not read back as meant are not written: the text gets no splice, and each is unwritable.
 */
export function rewriteLinks(text: string, links: RenameLinks): LinkRewrite {
	const splices: TextSplice[] = [];
	const unwritable: UnwritableLink[] = [];
	const rebased = links.newBase !== links.base;
	const bodyLinks = readLinks(text, { images: true });
	const wikiLinks = readWikiLinks(text);
	/** Each link and wiki link that changes, by where it starts: `[[a]](b.md)` is one of each. */
	const meantLinks = new Map<number, Meant>();
	const meantWikiLinks = new Map<number, Meant>();
	for (const link of bodyLinks) {
		if (link.kind === "image" && !rebased) continue;
		const raw = link.url.trim();
		const at = raw.search(/[?#]/);
		const address = at < 0 ? raw : raw.slice(0, at);
		const suffix = at < 0 ? "" : raw.slice(at);
		if (!rebased && !MARKDOWN_NAME.test(address)) continue;
		const resolved = resolveAddress(address, links.base);
		if (!resolved.ok) {
			// The moved document's link to the project root or above it can't be written as a path to a file: when it
			// would lead elsewhere from the new folder it breaks, so the plan says so.
			const why = rebased ? beyondFiles(address, links.base, links.newBase) : null;
			if (why !== null) unwritable.push({ line: link.line, why });
			continue;
		}
		const target = links.moved(resolved.path);
		if (target === resolved.path && !rebased) continue;
		const source = text.slice(link.start, link.end);
		const destination = destinationOf(source, link.kind);
		if (destination === null) {
			unwritable.push({ line: link.line, why: "its address can't be found in the text" });
			continue;
		}
		const written = source.slice(destination.start, destination.end);
		if (/[\r\n]/.test(written)) {
			unwritable.push({ line: link.line, why: "its address spans lines" });
			continue;
		}
		const writtenAt = written.search(/[?#]/);
		const writtenPath = writtenAt < 0 ? written : written.slice(0, writtenAt);
		const writtenSuffix = writtenAt < 0 ? "" : written.slice(writtenAt);
		const dotted = writtenPath.startsWith("./");
		let relative = relativePath(links.newBase, target);
		if (dotted && !relative.startsWith("../")) relative = `./${relative}`;
		// A folder's link keeps its trailing slash.
		if (writtenPath.endsWith("/") && !relative.endsWith("/")) relative = `${relative}/`;
		const encode =
			!destination.angled && (/%[0-9a-f]{2}/i.test(writtenPath) || NEEDS_ESCAPE.test(relative));
		const next = `${addressOf(relative, encode)}${suffix === "" ? "" : writtenSuffix}`;
		if (next === written) continue;
		splices.push({
			start: link.start + destination.start,
			end: link.start + destination.end,
			text: next,
		});
		meantLinks.set(link.start, {
			line: link.line,
			isIt: (url) => {
				const read = url.trim();
				const stop = read.search(/[?#]/);
				const leads = resolveAddress(stop < 0 ? read : read.slice(0, stop), links.newBase);
				return leads.ok && leads.path === target && (stop < 0 ? "" : read.slice(stop)) === suffix;
			},
		});
	}
	for (const link of wikiLinks) {
		if (link.target === "") continue;
		const before = resolveWikiTarget(link.target, links.before);
		if (before.kind !== "document" || before.by === "id") continue;
		const target = links.moved(before.path);
		const after = resolveWikiTarget(link.target, links.after);
		if (after.kind === "document" && after.path === target) continue;
		let next: string;
		if (before.by === "path") {
			next = target;
		} else {
			const extension = MARKDOWN_NAME.exec(link.target)?.[0] ?? "";
			const name = target.slice(target.lastIndexOf("/") + 1).replace(MARKDOWN_NAME, "");
			const named = resolveWikiTarget(`${name}${extension}`, links.after);
			next =
				named.kind === "document" && named.path === target && !name.includes("/")
					? `${name}${extension}`
					: target;
		}
		const source = text.slice(link.start, link.end);
		const inside = source.slice(2, -2);
		let head = inside.length;
		for (const stop of ["#", "|"]) {
			const found = inside.indexOf(stop);
			if (found >= 0 && found < head) head = found;
		}
		if (head > 0 && inside[head - 1] === "\\" && inside[head] === "|") head -= 1;
		const part = inside.slice(0, head);
		const lead = part.length - part.trimStart().length;
		const trimmed = part.trim();
		if (trimmed.normalize("NFC") !== link.target) {
			unwritable.push({ line: link.line, why: "its target can't be found in the text" });
			continue;
		}
		splices.push({
			start: link.start + 2 + lead,
			end: link.start + 2 + lead + trimmed.length,
			text: next,
		});
		meantWikiLinks.set(link.start, {
			line: link.line,
			isIt: (said) => said === next.normalize("NFC"),
		});
	}
	splices.sort((a, b) => a.start - b.start);
	if (
		splices.length === 0 ||
		saysWhatIsMeant(text, splices, [bodyLinks, meantLinks], [wikiLinks, meantWikiLinks])
	) {
		return { splices, unwritable };
	}
	const why = "with the new path, the text would not have the same links";
	const lines = [...meantLinks.values(), ...meantWikiLinks.values()].map(({ line }) => line);
	for (const line of lines.sort((a, b) => a - b)) unwritable.push({ line, why });
	return { splices: [], unwritable };
}

/** A link a rename changes. */
interface Meant {
	readonly line: number;
	/** Whether the address or wiki target it has in the new text is the meant one. */
	readonly isIt: (said: string) => boolean;
}

/**
 * Reads the text the splices make: whether it has the same links, in the same order and places, the changed ones with
 * their meant addresses and targets, and all others with their own. A rename writes no text that hasn't (SHIP-726): a
 * new path can hold characters that mean something in a link, and a splice at a wrong place would damage the file.
 */
function saysWhatIsMeant(
	text: string,
	splices: readonly TextSplice[],
	[bodyLinks, meantLinks]: readonly [readonly BodyLink[], ReadonlyMap<number, Meant>],
	[wikiLinks, meantWikiLinks]: readonly [readonly BodyWikiLink[], ReadonlyMap<number, Meant>],
): boolean {
	const next = spliced(text, splices);
	const movedTo = placesAfter(splices);
	const isKept = (was: Placed, now: Placed | undefined): now is Placed =>
		now?.start === movedTo(was.start) && now.end === movedTo(was.end) && now.line === was.line;
	const nextLinks = readLinks(next, { images: true });
	const nextWikiLinks = readWikiLinks(next);
	return (
		nextLinks.length === bodyLinks.length &&
		nextWikiLinks.length === wikiLinks.length &&
		bodyLinks.every((was, index) => {
			const now = nextLinks[index];
			if (now === undefined || !isKept(was, now) || now.kind !== was.kind) return false;
			return meantLinks.get(was.start)?.isIt(now.url) ?? now.url === was.url;
		}) &&
		wikiLinks.every((was, index) => {
			const now = nextWikiLinks[index];
			if (now === undefined || !isKept(was, now)) return false;
			if (now.section !== was.section || now.label !== was.label) return false;
			return meantWikiLinks.get(was.start)?.isIt(now.target) ?? now.target === was.target;
		})
	);
}

type Placed = Pick<BodyLink, "start" | "end" | "line">;

/** Where a place outside every splice is once they are made; they are in order. */
function placesAfter(splices: readonly TextSplice[]): (at: number) => number {
	/** How far the text after each splice moves. */
	const shifts: number[] = [];
	let shift = 0;
	for (const { start, end, text } of splices) {
		shift += text.length - (end - start);
		shifts.push(shift);
	}
	return (at) => {
		let low = 0;
		let high = splices.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if ((splices[middle]?.end ?? 0) <= at) low = middle + 1;
			else high = middle;
		}
		return at + (shifts[low - 1] ?? 0);
	};
}

/**
 * Why a relative address in the moved document, which `resolveAddress` refuses, breaks with the move: it leads to the
 * project root (`..` from a folder one down) or climbs above it, and from the new folder it would lead elsewhere. Null
 * when it leads to the same place from both folders (`../..` from `docs/a` and from `docs/b`; `../../../y.md` from
 * both, the same file above the root), and for an address any folder reads the same (remote, absolute, a scheme,
 * empty) or that is refused for its form.
 */
function beyondFiles(address: string, base: string, newBase: string): string | null {
	const before = leadsTo(address, base);
	if (before === null) return null;
	const after = leadsTo(address, newBase);
	if (before === after) return null;
	if (before === "root")
		return "it leads to the project root, and from the new folder it would lead elsewhere";
	return after?.startsWith("above:") === true
		? "it climbs above the project root, and from the new folder it would lead somewhere else above it"
		: "it climbs above the project root, and from the new folder it would lead into the project";
}

/**
 * Where a relative address leads from a folder: a file's path, the project root, a place above the root (how many
 * folders above, and the path from there), or null (no place).
 */
function leadsTo(address: string, base: string): string | null {
	const resolved = resolveAddress(address, base);
	if (resolved.ok) return `path:${resolved.path}`;
	if (resolved.reason === "outside_root") return aboveRoot(address, base);
	if (resolved.reason !== "path_form" || address.trim() === "") return null;
	const below = resolveAddress(`${withoutEnding(address, "/")}/x`, base);
	return below.ok && below.path === "x" ? "root" : null;
}

/**
 * Where an address that climbs above the project root leads from a folder: `above:<folders up>:<path from there>`. Its
 * segments are read as `resolveAddress` reads them: the `?` and `#` part dropped, each decoded once, so `%2E%2E`
 * climbs as `..` does.
 */
function aboveRoot(address: string, base: string): string {
	const folders = base === "" ? [] : base.split("/");
	let up = 0;
	for (const raw of address
		.trim()
		.replace(/[?#].*$/s, "")
		.split("/")) {
		const segment = decodedOnce(raw);
		if (segment === "" || segment === ".") continue;
		if (segment !== "..") folders.push(segment);
		else if (folders.length > 0) folders.pop();
		else up += 1;
	}
	return `above:${up}:${folders.join("/")}`;
}

/** A segment decoded once, or as written when its `%` escape is malformed. */
function decodedOnce(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

/** A text with its splices made, in order; they never overlap. */
export function spliced(text: string, splices: readonly TextSplice[]): string {
	let out = "";
	let at = 0;
	for (const splice of splices) {
		out += text.slice(at, splice.start) + splice.text;
		at = splice.end;
	}
	return out + text.slice(at);
}
