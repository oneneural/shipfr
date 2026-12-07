import { fromMarkdown } from "mdast-util-from-markdown";
import { type WikiParts, wikiLinkFromMarkdown, wikiLinkSyntax } from "./wiki-links.ts";

/**
 * A link written in a Markdown body (ADR 0027): an inline link (`[text](address)`, `[text](<address> "title")`), a
 * reference definition (`[label]: address`) or, when asked for, an inline image (`![alt](address)`). Positions are in
 * the body as given, so they place the link in the file once the frontmatter before the body is counted.
 */
export interface BodyLink {
	readonly kind: "inline" | "definition" | "image";
	/**
	 * The address as CommonMark reads it: angle brackets and backslash escapes removed and character references
	 * decoded, percent escapes kept (`a%20b.md` stays so).
	 */
	readonly url: string;
	/** Where the whole link or definition is: `[start, end)` in UTF-16 code units of the body. */
	readonly start: number;
	readonly end: number;
	/** Its first line in the body, from 1. */
	readonly line: number;
}

/** As much of an mdast node as finding links reads. */
interface LinkNode {
	readonly type: string;
	readonly url?: string | undefined;
	readonly target?: string | undefined;
	readonly section?: string | null | undefined;
	readonly label?: string | null | undefined;
	readonly position?:
		| {
				readonly start: { readonly line: number; readonly offset?: number | undefined };
				readonly end: { readonly offset?: number | undefined };
		  }
		| undefined;
	readonly children?: readonly LinkNode[] | undefined;
}

/** Nothing can be a link without one of these: a body without them is never parsed. */
const MAY_LINK = /\]\(|\]:/;

/**
 * Every inline link and reference definition of a Markdown body, in order (CommonMark, as `parseDocument` reads
 * bodies). Code spans, fenced and indented code and HTML hold no links. Images are not links, so they are given only
 * with `images` (a moved document's own addresses, ADR 0027). An autolink (`<https://…>`) always has a scheme, so it
 * is given only when the body has a link of another form. Reads only.
 */
export function readLinks(body: string, options: { readonly images?: boolean } = {}): BodyLink[] {
	if (!MAY_LINK.test(body)) return [];
	const links: BodyLink[] = [];
	const visit = (node: LinkNode): void => {
		if (
			(node.type === "link" ||
				node.type === "definition" ||
				(options.images === true && node.type === "image")) &&
			node.url !== undefined &&
			node.position !== undefined
		) {
			const { start, end } = node.position;
			if (start.offset !== undefined && end.offset !== undefined) {
				links.push({
					kind: node.type === "link" ? "inline" : node.type === "image" ? "image" : "definition",
					url: node.url,
					start: start.offset,
					end: end.offset,
					line: start.line,
				});
			}
		}
		for (const child of node.children ?? []) visit(child);
	};
	visit(fromMarkdown(body));
	return links;
}

/** A wiki link written in a Markdown body (ADR 0027): its parts, and where it is, as `BodyLink` gives them. */
export interface BodyWikiLink extends WikiParts {
	readonly start: number;
	readonly end: number;
	readonly line: number;
}

/** Nodes whose text holds no wiki link: a link's text (a link never holds another) and a reference definition. */
const NO_WIKI = new Set(["link", "linkReference", "definition"]);

/**
 * Every wiki link of a Markdown body, in order (`wiki-links.ts`): never in code spans, fenced or indented code, raw
 * HTML, an image or a link's text; `\[[` is an escape. A body without `[[` is never parsed. Reads only.
 */
export function readWikiLinks(body: string): BodyWikiLink[] {
	if (!body.includes("[[")) return [];
	const links: BodyWikiLink[] = [];
	const visit = (node: LinkNode): void => {
		if (node.type === "wikiLink" && node.target !== undefined && node.position !== undefined) {
			const { start, end } = node.position;
			if (start.offset !== undefined && end.offset !== undefined) {
				links.push({
					target: node.target,
					section: node.section ?? null,
					label: node.label ?? null,
					start: start.offset,
					end: end.offset,
					line: start.line,
				});
			}
		}
		if (NO_WIKI.has(node.type)) return;
		for (const child of node.children ?? []) visit(child);
	};
	visit(
		fromMarkdown(body, {
			extensions: [wikiLinkSyntax],
			mdastExtensions: [wikiLinkFromMarkdown],
		}),
	);
	return links;
}
