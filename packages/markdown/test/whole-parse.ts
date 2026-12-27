import { fromMarkdown } from "mdast-util-from-markdown";
import {
	type BodyLink,
	type BodyWikiLink,
	wikiLinkFromMarkdown,
	wikiLinkSyntax,
} from "../src/index.ts";

// Links as the Markdown library's tree of a whole body has them: what `readLinks` and `readWikiLinks` are compared with.

interface Node {
	readonly type: string;
	readonly url?: string;
	readonly target?: string;
	readonly section?: string | null;
	readonly label?: string | null;
	readonly position?: {
		readonly start: { readonly line: number; readonly offset?: number };
		readonly end: { readonly offset?: number };
	};
	readonly children?: readonly Node[];
}

const KINDS = new Map([
	["link", "inline"],
	["definition", "definition"],
	["image", "image"],
] as const);

function placeOf({ position }: Node): { start: number; end: number; line: number } {
	const { start, end } = position ?? {};
	if (start?.offset === undefined || end?.offset === undefined) throw new Error("no position");
	return { start: start.offset, end: end.offset, line: start.line };
}

/** Every link, definition and image of a body. */
export function linksByTree(body: string): BodyLink[] {
	const links: BodyLink[] = [];
	const visit = (node: Node): void => {
		const kind = KINDS.get(node.type as "link");
		if (kind !== undefined) links.push({ kind, url: node.url ?? "", ...placeOf(node) });
		for (const child of node.children ?? []) visit(child);
	};
	visit(fromMarkdown(body) as Node);
	return links;
}

/** Every wiki link of a body: none in the text of a link or a reference. */
export function wikiLinksByTree(body: string): BodyWikiLink[] {
	const links: BodyWikiLink[] = [];
	const visit = (node: Node): void => {
		if (node.type === "link" || node.type === "linkReference") return;
		if (node.type === "wikiLink") {
			const { target = "", section = null, label = null } = node;
			links.push({ target, section, label, ...placeOf(node) });
		}
		for (const child of node.children ?? []) visit(child);
	};
	const extensions = { extensions: [wikiLinkSyntax], mdastExtensions: [wikiLinkFromMarkdown] };
	visit(fromMarkdown(body, extensions) as Node);
	return links;
}
