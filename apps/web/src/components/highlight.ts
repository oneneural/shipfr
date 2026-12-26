import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { createLowlight } from "lowlight";

/**
 * The languages fenced code is highlighted in: a pinned set, registered by name, so the build carries only these
 * grammars and highlighting never guesses. A fence in any other language, or none, stays plain text. Each grammar's
 * own aliases work too (`ts`, `js`, `sh`, `html`, `yml`, `toml`, `py`, `rs`, `md`), plus `shell` and `console`.
 */
const lowlight = createLowlight({
	bash,
	css,
	diff,
	go,
	ini,
	javascript,
	json,
	markdown,
	python,
	rust,
	sql,
	typescript,
	xml,
	yaml,
});
lowlight.registerAlias({ bash: ["shell", "console"] });

/** The names a fence may use to be highlighted, aliases included (for the docs and tests). */
export function highlightedLanguages(): string[] {
	return lowlight.listLanguages();
}

/** The little of hast this needs: the tree react-markdown hands its rehype plugins. */
interface HastNode {
	type: string;
	tagName?: string;
	value?: string;
	properties?: { className?: unknown };
	children?: HastNode[];
}

function textOf(node: HastNode): string {
	if (node.type === "text") return node.value ?? "";
	return (node.children ?? []).map(textOf).join("");
}

/** The language a `code` element names in its class (`language-ts`), when it is one we highlight. */
function languageOf(node: HastNode): string | null {
	const classes = node.properties?.className;
	if (!Array.isArray(classes)) return null;
	for (const name of classes) {
		if (typeof name === "string" && name.startsWith("language-")) {
			const language = name.slice("language-".length).toLowerCase();
			return lowlight.registered(language) ? language : null;
		}
	}
	return null;
}

function visit(node: HastNode, parent: HastNode | null): void {
	if (
		node.type === "element" &&
		node.tagName === "code" &&
		parent?.type === "element" &&
		parent.tagName === "pre"
	) {
		const language = languageOf(node);
		if (language === null) return;
		const result = lowlight.highlight(language, textOf(node));
		node.children = result.children as HastNode[];
		const classes = node.properties?.className as unknown[];
		if (!classes.includes("hljs")) classes.unshift("hljs");
		return;
	}
	for (const child of node.children ?? []) visit(child, node);
}

/** A piece of code and the classes that colour it, as places in the code. In order, and none overlaps another. */
interface ColouredSpan {
	readonly from: number;
	readonly to: number;
	readonly className: string;
}

/** The coloured pieces of some code, for the editor; none for a language we don't highlight. */
export function codeSpans(language: string, code: string): ColouredSpan[] {
	const name = language.split(/\s/)[0]?.toLowerCase() ?? "";
	if (!lowlight.registered(name)) return [];
	const spans: ColouredSpan[] = [];
	let at = 0;
	const read = (node: HastNode, classes: string): void => {
		if (node.type === "text") {
			const to = at + (node.value ?? "").length;
			if (classes !== "" && to > at) spans.push({ from: at, to, className: classes });
			at = to;
			return;
		}
		const own = node.properties?.className;
		const all = Array.isArray(own) ? `${classes} ${own.join(" ")}`.trim() : classes;
		for (const child of node.children ?? []) read(child, all);
	};
	read(lowlight.highlight(name, code) as HastNode, "");
	return spans;
}

/**
 * A rehype plugin: highlights each fenced code block (`pre > code.language-x`) in a pinned language, as `span`s with
 * highlight.js's token classes, which styles.css colours from the theme's tokens. Text stays text: the grammars only
 * split it into spans, and nothing is styled inline.
 */
export function highlightCode(): (tree: HastNode) => void {
	return (tree) => visit(tree, null);
}
