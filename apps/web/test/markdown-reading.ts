import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/**
 * What a Markdown text says, read by another parser than the editor's (micromark, which draws the reading view). The
 * tests of the editor's commands compare it before and after, so a mistake the editor's own parser shares with its
 * commands can't hide.
 */

type Root = ReturnType<typeof fromMarkdown>;
type Nodes = Root | Root["children"][number];

export interface Letter {
	readonly char: string;
	/** Where it is in the text; null where the source isn't the letter itself (an entity, an escape). */
	readonly at: number | null;
	/** The marks around it: bold, a link with its address. */
	readonly marks: readonly string[];
	/** The blocks around it, the outer first: `quote`, `item task`, `h2`. */
	readonly blocks: readonly string[];
	/** The source of the piece that is formatted whole or not at all: code, an address, a wiki link. */
	readonly whole: { readonly from: number; readonly to: number } | null;
	/** Its block: a paragraph, a heading, a code block. */
	readonly leaf: number;
	/** Where that block is in the text. */
	readonly block: { readonly from: number; readonly to: number };
}

const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\n)??---[ \t]*(?:\r?\n|$)/;
export const bodyOf = (text: string): number => FRONTMATTER.exec(text)?.[0].length ?? 0;

const MARKS: Readonly<Record<string, string>> = {
	strong: "bold",
	emphasis: "italic",
	delete: "strike",
	inlineCode: "code",
};

const childrenIn = (node: Nodes): readonly Nodes[] | null =>
	"children" in node ? node.children : null;

/** Where each character shown is in its source, past marks and indents; null where the two can't be lined up. */
function placesOf(source: string, shown: string, code: boolean): number[] | null {
	const places: number[] = [];
	let at = code ? (/^`+/.exec(source)?.[0].length ?? 0) : 0;
	for (const [index, char] of [...shown.split("")].entries()) {
		places[index] = at;
		if (/\s/.test(char)) continue;
		while (at < source.length && source[at] !== char && /[\s>]/.test(source[at] ?? "")) at += 1;
		// In a table a pipe has a backslash before it, in code too.
		if (char === "|" && source.startsWith("\\|", at)) at += 1;
		if (source[at] !== char) return null;
		places[index] = at;
		at += 1;
	}
	return places;
}

/** Every letter that isn't space, in order. */
export function lettersOf(text: string): Letter[] {
	const start = bodyOf(text);
	const tree = fromMarkdown(text.slice(start), {
		extensions: [gfm()],
		mdastExtensions: [gfmFromMarkdown()],
	});
	const found: Letter[] = [];
	let leaf = 0;
	let block = { from: 0, to: 0 };
	const visit = (
		node: Nodes,
		marks: readonly string[],
		blocks: readonly string[],
		whole: Letter["whole"],
		ordered: boolean,
	): void => {
		const from = start + (node.position?.start.offset ?? 0);
		const to = start + (node.position?.end.offset ?? 0);
		const source = text.slice(from, to);
		let nextMarks = marks;
		let nextBlocks = blocks;
		let nextWhole = whole;
		const mark = MARKS[node.type];
		if (mark !== undefined) nextMarks = [...marks, mark];
		switch (node.type) {
			case "link":
				// An address by itself is a link only as long as it isn't code.
				nextMarks = [...marks, source.startsWith("[") ? `link ${node.url}` : "address"];
				if (!source.startsWith("[")) nextWhole = { from, to };
				break;
			case "blockquote":
				nextBlocks = [...blocks, "quote"];
				break;
			case "listItem": {
				const kind = node.checked != null ? "task" : ordered ? "number" : "bullet";
				nextBlocks = [...blocks, `item ${kind}`];
				break;
			}
			case "heading":
				nextBlocks = [...blocks, `h${node.depth}`];
				leaf += 1;
				block = { from, to };
				break;
			case "paragraph":
				// A box with no words yet is a box to the editor, and text to this parser.
				if (/^\[[ xX]\]\s*$/.test(source) && blocks.at(-1)?.startsWith("item") === true) return;
				leaf += 1;
				block = { from, to };
				break;
			case "code":
			case "html":
			case "table":
			case "thematicBreak":
			case "definition":
				// A tag among the words of a paragraph is no block.
				if (node.type === "html" && block.from <= from && block.to >= to && leaf > 0) break;
				nextBlocks = [...blocks, node.type];
				// A table right under a paragraph's text is one block with it: the editor edits both or neither.
				if (node.type === "table" && /^\r?\n[ \t>]*$/.test(text.slice(block.to, from))) {
					block.to = to;
					break;
				}
				leaf += 1;
				block = { from, to };
				break;
			default:
		}
		if (node.type === "inlineCode" || node.type === "image" || node.type === "html")
			nextWhole = { from, to };
		const children = childrenIn(node);
		if (children !== null) {
			for (const child of children)
				visit(
					child,
					nextMarks,
					nextBlocks,
					nextWhole,
					node.type === "list" ? node.ordered === true : ordered,
				);
			return;
		}
		const shown =
			node.type === "image"
				? `!${node.alt ?? ""}${node.url}`
				: node.type === "definition"
					? `${node.identifier}${node.url}`
					: node.type === "thematicBreak"
						? "—"
						: "value" in node
							? node.value
							: "";
		const places =
			node.type === "text" || node.type === "inlineCode"
				? placesOf(source, shown, node.type === "inlineCode")
				: null;
		const sorted = [...new Set(nextMarks)].sort();
		for (let at = 0; at < shown.length; at++) {
			const char = shown[at] ?? "";
			if (/\s/.test(char)) continue;
			found.push({
				char,
				at: places === null ? null : from + (places[at] ?? 0),
				marks: sorted,
				blocks: nextBlocks,
				whole: nextWhole,
				leaf,
				block,
			});
		}
	};
	visit(tree, [], [], null, false);
	return found;
}
