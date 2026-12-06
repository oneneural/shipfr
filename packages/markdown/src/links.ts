import { fromMarkdown } from "mdast-util-from-markdown";

/**
 * A link written in a Markdown body (ADR 0027): an inline link (`[text](address)`, `[text](<address> "title")`) or a
 * reference definition (`[label]: address`). Positions are in the body as given, so they place the link in the file
 * once the frontmatter before the body is counted.
 */
export interface BodyLink {
	readonly kind: "inline" | "definition";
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
 * bodies). Code spans, fenced and indented code and HTML hold no links, and images are not links. An autolink
 * (`<https://…>`) always has a scheme, so it is given only when the body has a link of another form. Reads only.
 */
export function readLinks(body: string): BodyLink[] {
	if (!MAY_LINK.test(body)) return [];
	const links: BodyLink[] = [];
	const visit = (node: LinkNode): void => {
		if (
			(node.type === "link" || node.type === "definition") &&
			node.url !== undefined &&
			node.position !== undefined
		) {
			const { start, end } = node.position;
			if (start.offset !== undefined && end.offset !== undefined) {
				links.push({
					kind: node.type === "link" ? "inline" : "definition",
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
