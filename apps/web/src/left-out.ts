import { visibleText } from "@shipfr/contracts";
import { wikiLinkFromMarkdown, wikiLinkSyntax } from "@shipfr/markdown/wiki-links";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { groupDetails, type MdNode } from "./components/markdown-extras.ts";
import { imageAddressOf } from "./images.ts";
import { type IssueParts, type PartLines, startsIn } from "./issue-sections.ts";

/**
 * What a part of a body holds and its page doesn't draw (ADR 0026): a person approves a plan's lines, so they see each
 * one before they do. The rule is turned round, so a syntax nobody thought of shows by itself: every node that is drawn
 * covers its place in the source, and a line with a word outside those places is left out.
 */

/**
 * Why a line is listed: Markdown doesn't draw it or a piece of it; it holds characters that draw nothing; it starts a
 * part that is folded; it starts a diagram, whose text is behind its Source button.
 */
export type LeftOutWhy = "undrawn" | "unseen" | "folded" | "diagram";

export interface LeftOutLine {
	/** The body's line, counted from 0. */
	readonly line: number;
	/** The line as the file has it, with what can't be seen written as `\uXXXX`. */
	readonly text: string;
	readonly why: LeftOutWhy;
}

/** What the nodes read here carry besides `MdNode`'s own. */
interface SourceNode extends MdNode {
	children?: SourceNode[];
	title?: string | null;
	alt?: string | null;
	url?: string;
	lang?: string | null;
	meta?: string | null;
	align?: unknown[];
	identifier?: string;
	label?: string | null;
}

/** Something to read: a letter, a digit or an emoji. */
const WORD = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;
/** A footnote's name or a code block's language: one word or two, which says nothing the page has to repeat. */
const NAME = /^[\p{L}\p{N}+#]+(?:[-_.][\p{L}\p{N}+#]+)?$/u;
const LIST_MARKER = /^(?:[-*+]|\d+[.)])(?:[ \t]+\[[ \txX]\])?/;
const DETAILS_TAG = /^\s*(?:<\/?details(?: open)?>\s*)?(?:<summary>[^<>]*<\/summary>)?\s*$/i;

const NONE: readonly LeftOutLine[] = [];

export function leftOutOf(
	parts: IssueParts | null,
	part: PartLines | undefined,
): readonly LeftOutLine[] {
	if (parts === null || part === undefined) return NONE;
	// As the page reads it: a lone CR ends a line to Markdown and none to core, whose lines these are.
	const source = parts.lines.map((line) => line.replaceAll("\r", " ")).join("\n");
	const starts: number[] = [0];
	for (const line of parts.lines) starts.push((starts.at(-1) ?? 0) + line.length + 1);
	const tree: SourceNode = fromMarkdown(source, {
		extensions: [gfm(), wikiLinkSyntax],
		mdastExtensions: [gfmFromMarkdown(), wikiLinkFromMarkdown],
	}) as unknown as SourceNode;

	const drawn = new Uint8Array(source.length);
	const found = new Map<number, LeftOutWhy>();
	const from = (node: SourceNode): number => node.position?.start.offset ?? 0;
	const to = (node: SourceNode): number => node.position?.end?.offset ?? 0;
	const cover = (start: number, end: number): void =>
		void drawn.fill(1, start, Math.max(start, end));
	const lineOf = (node: SourceNode): number => (node.position?.start.line ?? 1) - 1;
	const add = (line: number, why: LeftOutWhy): void => {
		if (!found.has(line)) found.set(line, why);
	};
	/** The lines of the source from `start` to before `end`. */
	const addRange = (start: number, end: number): void => {
		for (let line = 0; line < parts.lines.length; line += 1)
			if ((starts[line] ?? 0) < end && (starts[line + 1] ?? 0) > start) add(line, "undrawn");
	};

	const tags: SourceNode[] = [];
	const footnotes = new Map<string, SourceNode>();
	const definitions: SourceNode[] = [];
	const collect = (node: SourceNode): void => {
		if (node.type === "html" && DETAILS_TAG.test(node.value ?? "")) tags.push(node);
		if (node.type === "definition") definitions.push(node);
		// The first of a name counts.
		if (node.type === "footnoteDefinition" && !footnotes.has(node.identifier ?? ""))
			footnotes.set(node.identifier ?? "", node);
		for (const child of node.children ?? []) collect(child);
	};
	collect(tree);
	groupDetails()(tree);

	const read = new Set<SourceNode>();
	/** The nodes a page draws, each covering its place; `hidden` in a section that is folded. */
	const draw = (node: SourceNode): void => {
		const children = node.children ?? [];
		switch (node.type) {
			case "definition":
			case "footnoteDefinition":
				return;
			case "footnoteReference": {
				cover(from(node), to(node));
				if (!NAME.test(node.label ?? "")) addRange(from(node), to(node));
				const note = footnotes.get(node.identifier ?? "");
				if (note === undefined || read.has(note)) return;
				read.add(note);
				cover(from(note), from(note) + `[^${note.label ?? ""}]:`.length);
				for (const child of note.children ?? []) draw(child);
				return;
			}
			case "code": {
				const fence = /^[`~]/.test(source.slice(from(node)));
				const text = fence ? source.indexOf("\n", from(node)) : from(node);
				if (text !== -1) cover(text, to(node));
				if (!fence) break;
				if (node.lang === "mermaid") add(lineOf(node), "diagram");
				if ((node.meta ?? "") !== "" || (node.lang != null && !NAME.test(node.lang)))
					add(lineOf(node), "undrawn");
				cover(from(node), text === -1 ? to(node) : text);
				break;
			}
			case "link":
			case "image":
			case "linkReference":
			case "imageReference": {
				const shown = children.at(-1);
				// Its address opens or shows on a hover; its title is only there.
				cover(from(node), to(node));
				if ((node.title ?? "") !== "")
					addRange(shown?.position === undefined ? from(node) : to(shown), to(node));
				// A picture that loads stands for its text; one that doesn't is shown as it.
				const loads = node.type === "imageReference" || imageAddressOf(node.url).kind === "local";
				if (node.type.startsWith("image") && loads && WORD.test(node.alt ?? ""))
					addRange(from(node), to(node));
				break;
			}
			case "listItem": {
				const marker = LIST_MARKER.exec(source.slice(from(node), from(node) + 80));
				if (marker !== null) cover(from(node), from(node) + marker[0].length);
				break;
			}
			case "table": {
				const columns = node.align?.length ?? 0;
				for (const row of children)
					for (const cell of (row.children ?? []).slice(0, columns)) draw(cell);
				return;
			}
			case "details":
				for (const tag of tags)
					if (from(tag) >= from(node) && to(tag) <= to(node)) cover(from(tag), to(tag));
				if (node.data?.hProperties?.open !== true) add(lineOf(node), "folded");
				break;
			case "text":
			case "inlineCode":
			case "html":
			case "wikiLink":
				cover(from(node), to(node));
				break;
			default:
				break;
		}
		if (node.value !== undefined && visibleText(node.value) !== node.value) {
			const shown = visibleText(source.slice(from(node), to(node)));
			if (shown === source.slice(from(node), to(node))) add(lineOf(node), "unseen");
		}
		// An address found in a text cuts it into nodes that don't say where they are: their parent does.
		if (children.some((child) => child.position === undefined && child.type !== "summary"))
			cover(from(node), to(node));
		for (const child of children) draw(child);
	};
	for (const block of tree.children ?? [])
		if (block.position !== undefined && startsIn(part, lineOf(block))) draw(block);
	for (const definition of definitions) addRange(from(definition), to(definition));

	const lines: LeftOutLine[] = [];
	for (const { from: first, to: last } of part.ranges) {
		for (let line = first; line < last; line += 1) {
			const text = parts.lines[line] ?? "";
			if (part.without.includes(line)) continue;
			const start = starts[line] ?? 0;
			const rest = [...source.slice(start, start + text.length)];
			let at = start;
			const undrawn = rest.map((character) => {
				const kept = drawn[at] === 1 ? " " : character;
				at += character.length;
				return kept;
			});
			const why = WORD.test(undrawn.join("")) ? "undrawn" : found.get(line);
			const shown = visibleText(text);
			if (why === "undrawn" || shown !== text)
				lines.push({ line, text: shown, why: why === "undrawn" ? why : "unseen" });
			else if (why !== undefined) lines.push({ line, text: shown, why });
		}
	}
	return lines.length === 0 ? NONE : lines;
}
