import { readLinks, readWikiLinks } from "@shipfr/markdown";
import { resolveAddress } from "./relative-address.ts";

/** A body's link to a document path (ADR 0027): the path it names and the first line, in the body, that names it. */
export interface BodyDocumentLink {
	/** Relative to the project root, `/`-separated, NFC. Not yet checked against the project's documents. */
	readonly path: string;
	readonly line: number;
}

const MARKDOWN_NAME = /\.(md|markdown)$/i;

/** The folder of a path relative to the project root: "" for a file at the root. */
export function folderOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? "" : path.slice(0, slash);
}

/**
 * The document paths a Markdown body links to (ADR 0027), each once, in the order first linked: inline links and
 * reference definitions whose address is relative and names a Markdown file (`.md` or `.markdown`, any case, before
 * any `?` or `#`), resolved against `base` (a document's folder; the project root, "", for an issue body) as
 * `resolveAddress` does. An address with a scheme, an absolute one, one that climbs above the root or has a refused
 * form, and a link to a section of the same page (`#install`) are no document links. Derived from the body alone: the
 * paths are not looked up, so the answer holds until the body changes.
 */
export function bodyDocumentLinks(body: string, base: string): BodyDocumentLink[] {
	const seen = new Set<string>();
	const links: BodyDocumentLink[] = [];
	for (const link of readLinks(body)) {
		const address = link.url.trim().replace(/[?#].*$/s, "");
		if (!MARKDOWN_NAME.test(address)) continue;
		const resolved = resolveAddress(address, base);
		if (!resolved.ok || seen.has(resolved.path)) continue;
		seen.add(resolved.path);
		links.push({ path: resolved.path, line: link.line });
	}
	return links;
}

/** A wiki link's target as a body writes it (ADR 0027): trimmed, NFC, and the first line, in the body, that writes it. */
export interface BodyWikiTarget {
	readonly target: string;
	readonly line: number;
}

/**
 * The wiki link targets a Markdown body writes (ADR 0027), each once, in the order first written: `[[target]]` with
 * any section or label, read by `readWikiLinks` (never in code, HTML, images or a link's text). A link to a section of
 * the same page (`[[#install]]`) names no document. Raw, never resolved here: which document a name or a record ID
 * means depends on the project's other files, so `resolveWikiTarget` resolves them when they are read.
 */
export function bodyWikiTargets(body: string): BodyWikiTarget[] {
	const seen = new Set<string>();
	const targets: BodyWikiTarget[] = [];
	for (const link of readWikiLinks(body)) {
		if (link.target === "" || seen.has(link.target)) continue;
		seen.add(link.target);
		targets.push({ target: link.target, line: link.line });
	}
	return targets;
}
