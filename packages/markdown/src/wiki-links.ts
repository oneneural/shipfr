import { RECORD_ID_PATTERN } from "@shipfr/contracts";
import type { CompileContext, Extension as MdastExtension, Token } from "mdast-util-from-markdown";
import type {
	Code,
	Construct,
	Effects,
	Extension,
	State,
	TokenizeContext,
} from "micromark-util-types";

// Wiki links (ADR 0027): `[[target]]`, `[[target#section]]`, `[[target|label]]`. The syntax is a micromark text
// construct, so CommonMark's own rules keep it out of code spans, fenced and indented code, raw HTML and autolinks, and
// a backslash before the first `[` escapes it. This file has no runtime import beyond the contracts, so the web app
// parses and resolves wiki links with the same code as the CLI, MCP and the index (`@shipfr/markdown/wiki-links`).

declare module "micromark-util-types" {
	interface TokenTypeMap {
		wikiLink: "wikiLink";
		wikiLinkMarker: "wikiLinkMarker";
		wikiLinkData: "wikiLinkData";
	}
}

/** The longest text between the brackets: anything longer is plain text, so a stray `[[` never scans a whole line. */
const MAX_INSIDE = 1000;

const LEFT_BRACKET = 91;
const RIGHT_BRACKET = 93;

/**
 * `[[`, then at least one character other than `[`, `]` or a line ending (at most `MAX_INSIDE`), then `]]`. Tried before
 * a link's label, so `[[a]]` is never read as a link to `[a]`.
 */
function tokenizeWikiLink(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
	let size = 0;
	const isEnd = (code: Code): boolean => code === null || code < -2;
	const close = (code: Code): State | undefined => {
		if (code !== RIGHT_BRACKET) return nok(code);
		effects.consume(code);
		effects.exit("wikiLinkMarker");
		effects.exit("wikiLink");
		return ok;
	};
	const inside = (code: Code): State | undefined => {
		if (isEnd(code) || code === LEFT_BRACKET || size > MAX_INSIDE) return nok(code);
		if (code === RIGHT_BRACKET) {
			effects.exit("wikiLinkData");
			effects.enter("wikiLinkMarker");
			effects.consume(code);
			return close;
		}
		effects.consume(code);
		size += 1;
		return inside;
	};
	const first = (code: Code): State | undefined => {
		if (isEnd(code) || code === LEFT_BRACKET || code === RIGHT_BRACKET) return nok(code);
		effects.enter("wikiLinkData");
		return inside(code);
	};
	const second = (code: Code): State | undefined => {
		if (code !== LEFT_BRACKET) return nok(code);
		effects.consume(code);
		effects.exit("wikiLinkMarker");
		return first;
	};
	return (code: Code): State | undefined => {
		effects.enter("wikiLink");
		effects.enter("wikiLinkMarker");
		effects.consume(code);
		return second;
	};
}

const wikiLinkConstruct: Construct = { name: "wikiLink", tokenize: tokenizeWikiLink };

/** The micromark syntax extension: pass it in `extensions` (or a remark plugin's `micromarkExtensions`). */
export const wikiLinkSyntax: Extension = { text: { [LEFT_BRACKET]: wikiLinkConstruct } };

/** A wiki link as written, read from the text between its brackets. */
export interface WikiParts {
	/** Before any `#` or `|`, trimmed, NFC. Empty for a link to a section of the same page (`[[#install]]`). */
	readonly target: string;
	/** After the first `#` (and before any `|`), trimmed; null without one, or when it is empty. */
	readonly section: string | null;
	/** After the first `|`, trimmed; null without one, or when it is empty. */
	readonly label: string | null;
}

/**
 * The parts of a wiki link's inside (`releasing#tags|how to tag`). The first `|` starts the label, and `\|` does too,
 * so a wiki link can have a label inside a GitHub table cell. Null when neither a target nor a section is there.
 */
export function wikiParts(inside: string): WikiParts | null {
	const bar = inside.indexOf("|");
	let head = bar < 0 ? inside : inside.slice(0, bar);
	if (bar > 0 && head.endsWith("\\")) head = head.slice(0, -1);
	const label = bar < 0 ? "" : inside.slice(bar + 1).trim();
	const hash = head.indexOf("#");
	const target = (hash < 0 ? head : head.slice(0, hash)).trim().normalize("NFC");
	const section = hash < 0 ? "" : head.slice(hash + 1).trim();
	if (target === "" && section === "") return null;
	return { target, section: section === "" ? null : section, label: label === "" ? null : label };
}

/**
 * The mdast node a wiki link becomes: `wikiLink`, with its parts and `inside`, the text between the brackets as
 * written. One the parts can't be read from (`[[ | ]]`) becomes a `text` node of its source instead.
 */
export interface WikiLinkNode extends WikiParts {
	readonly type: "wikiLink";
	readonly inside: string;
	data?: Record<string, unknown>;
}

interface Stacked {
	type: string;
	value?: string;
	target?: string;
	section?: string | null;
	label?: string | null;
	inside?: string;
}

function top(context: CompileContext): Stacked {
	return context.stack[context.stack.length - 1] as unknown as Stacked;
}

/** The mdast extension that turns the syntax's tokens into `WikiLinkNode`s: pass it in `mdastExtensions`. */
export const wikiLinkFromMarkdown: MdastExtension = {
	enter: {
		wikiLink(this: CompileContext, token: Token) {
			const node = { type: "wikiLink", target: "", section: null, label: null, inside: "" };
			this.enter(node as unknown as Parameters<CompileContext["enter"]>[0], token);
		},
	},
	exit: {
		wikiLinkData(this: CompileContext, token: Token) {
			top(this).inside = this.sliceSerialize(token);
		},
		wikiLink(this: CompileContext, token: Token) {
			const node = top(this);
			const parts = wikiParts(node.inside ?? "");
			if (parts === null) {
				node.type = "text";
				node.value = `[[${node.inside ?? ""}]]`;
				delete node.inside;
				delete node.target;
				delete node.section;
				delete node.label;
			} else {
				node.target = parts.target;
				node.section = parts.section;
				node.label = parts.label;
			}
			this.exit(token);
		},
	},
};

// Resolving --------------------------------------------------------------------------------------------------------

/** A document as a wiki link names it: its path from the project root and its record ID, if it has one. */
export interface WikiDocument {
	readonly path: string;
	readonly id: string | null;
}

/** The project's documents as wiki links look them up (`wikiIndex`). */
export interface WikiIndex {
	readonly paths: ReadonlySet<string>;
	/** By `wikiNameKey`, every path with that file name. */
	readonly names: ReadonlyMap<string, readonly string[]>;
	/** By record ID, every path with that ID. */
	readonly ids: ReadonlyMap<string, readonly string[]>;
}

/** Where a wiki target leads: one document (and which rule found it), several, or none. */
export type WikiResolution =
	| { readonly kind: "document"; readonly path: string; readonly by: "id" | "path" | "name" }
	| { readonly kind: "ambiguous"; readonly by: "id" | "name"; readonly paths: readonly string[] }
	| { readonly kind: "missing" };

const MARKDOWN_EXTENSION = /\.(md|markdown)$/i;

/**
 * The key a file name is compared by: the last path segment without its `.md` or `.markdown`, in NFC, lower case.
 * `docs/Café Notes.md` and `café notes` have the same key.
 */
export function wikiNameKey(name: string): string {
	const last = name.slice(name.lastIndexOf("/") + 1);
	return last.replace(MARKDOWN_EXTENSION, "").normalize("NFC").toLowerCase();
}

/** Whether `target` has a record ID's form (`decision-34`, ADR 0017). */
export function isRecordTarget(target: string): boolean {
	return RECORD_ID_PATTERN.test(target);
}

/** The lookups of `resolveWikiTarget` over the project's documents. */
export function wikiIndex(documents: readonly WikiDocument[]): WikiIndex {
	const paths = new Set<string>();
	const names = new Map<string, string[]>();
	const ids = new Map<string, string[]>();
	for (const { path, id } of documents) {
		const nfc = path.normalize("NFC");
		paths.add(nfc);
		const key = wikiNameKey(nfc);
		names.set(key, [...(names.get(key) ?? []), nfc]);
		if (id !== null) ids.set(id, [...(ids.get(id) ?? []), nfc]);
	}
	for (const list of [...names.values(), ...ids.values()]) list.sort();
	return { paths, names, ids };
}

/**
 * Where a wiki link's target leads (ADR 0027), in order: a record ID one document has (several: ambiguous, and no
 * later rule is tried); else a path from the project root that is a listed document; else, for a target without `/`, a
 * file name without its extension (`[[releasing]]`, `[[releasing.md]]`), case and Unicode form ignored, that one
 * document has (several: ambiguous). Anything else is missing.
 */
export function resolveWikiTarget(target: string, index: WikiIndex): WikiResolution {
	const wanted = target.normalize("NFC");
	if (wanted === "") return { kind: "missing" };
	if (isRecordTarget(wanted)) {
		const paths = index.ids.get(wanted) ?? [];
		if (paths.length === 1) return { kind: "document", path: paths[0] as string, by: "id" };
		if (paths.length > 1) return { kind: "ambiguous", by: "id", paths };
	}
	if (index.paths.has(wanted)) return { kind: "document", path: wanted, by: "path" };
	if (wanted.includes("/")) return { kind: "missing" };
	const named = index.names.get(wikiNameKey(wanted)) ?? [];
	if (named.length === 1) return { kind: "document", path: named[0] as string, by: "name" };
	if (named.length > 1) return { kind: "ambiguous", by: "name", paths: named };
	return { kind: "missing" };
}
