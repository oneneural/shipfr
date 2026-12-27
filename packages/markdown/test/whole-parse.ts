import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as textOf } from "mdast-util-to-string";
import {
	type BodyHeading,
	type BodyLink,
	type BodyWikiLink,
	wikiLinkFromMarkdown,
	wikiLinkSyntax,
} from "../src/index.ts";

// What the Markdown library's tree of a whole body says: the readers of links, headings, open blocks and task
// items are compared with it.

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

/** Every heading at the top level of a body. */
export function headingsByTree(body: string): BodyHeading[] {
	const headings: BodyHeading[] = [];
	for (const node of fromMarkdown(body).children) {
		if (node.type !== "heading") continue;
		const endLine = node.position?.end.line ?? 0;
		headings.push({
			level: node.depth,
			text: textOf(node).trim(),
			...placeOf(node as Node),
			endLine,
		});
	}
	return headings;
}

/** The line of the block that takes in a heading written after the body and a blank line, and whether it is code. */
export function openBlockByTree(body: string): { line: number; code: boolean } | null {
	const tree = fromMarkdown(`${body}\n\n## Next`);
	const last = tree.children.at(-1);
	if (last === undefined || last.type === "heading") return null;
	return { line: last.position?.start.line ?? 0, code: last.type === "code" };
}

/** The line, end and last line of each task item of a list at the top level. */
export function taskItemsByTree(body: string): [line: number, end: number, endLine: number][] {
	const items: [number, number, number][] = [];
	for (const node of fromMarkdown(body).children) {
		for (const item of node.type === "list" ? node.children : []) {
			const { end, line } = placeOf(item as Node);
			const first = body.split(/\r\n|\r|\n/)[line - 1] ?? "";
			if (!/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\](?:[ \t]|$)/.test(first)) continue;
			items.push([line, end, item.position?.end.line ?? 0]);
		}
	}
	return items;
}
