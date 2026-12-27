import { type Alias, type Document, type Node, visit } from "yaml";

/** How both YAML parsers read: 1.2 core schema, duplicate keys rejected, no custom tags. */
export const YAML_OPTIONS = {
	version: "1.2",
	schema: "core",
	strict: true,
	uniqueKeys: true,
	prettyErrors: false,
} as const;

const MAX_ALIAS_COUNT = 100;

export type PlainData =
	| { readonly ok: true; readonly data: Readonly<Record<string, unknown>> }
	/** `offset` is where in the parsed text the problem is, or null when it has no one place. */
	| { readonly ok: false; readonly message: string; readonly offset: number | null };

/**
 * The data of a parsed document whose contents are a mapping or nothing. A value that contains itself is refused before
 * any data is built, so whatever walks the data comes to an end (SHIP-619); so is one that expands too many aliases.
 * `text` is what was parsed.
 */
export function plainData(document: Document, text: string): PlainData {
	try {
		const inside = text.includes("&") ? aliasInsideItsAnchor(document) : null;
		if (inside !== null) {
			return {
				ok: false,
				message:
					"A value contains itself: this alias is inside the value its anchor names. Remove the alias, or write the value out.",
				offset: inside.range?.[0] ?? null,
			};
		}
		const data = document.toJS({ maxAliasCount: MAX_ALIAS_COUNT }) ?? {};
		return { ok: true, data: data as Record<string, unknown> };
	} catch (error) {
		return {
			ok: false,
			message: error instanceof Error ? error.message : String(error),
			offset: null,
		};
	}
}

/**
 * The first alias inside the value it stands for, or null. An alias means the last node before it with its anchor, and
 * can only reach back, so every loop has one whose node is still open around it.
 */
function aliasInsideItsAnchor(document: Document): Alias | null {
	const anchored = new Map<string, Node>();
	let found: Alias | null = null;
	const remember = (_: unknown, node: Node & { anchor?: string }): void => {
		if (node.anchor) anchored.set(node.anchor, node);
	};
	visit(document, {
		Map: remember,
		Seq: remember,
		Scalar: remember,
		Alias(_, alias, path) {
			const target = anchored.get(alias.source);
			if (target === undefined || !path.includes(target)) return undefined;
			found = alias;
			return visit.BREAK;
		},
	});
	return found;
}
