import { Alias, type Document, type Scalar, visit, type YAMLMap, type YAMLSeq } from "yaml";

const MAX_ALIAS_COUNT = 100;

type Anchored = Scalar | YAMLMap | YAMLSeq;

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
		const inside = text.includes("*") ? resolveAliases(document) : null;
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
 * Gives each alias the node it stands for, and returns the first alias inside that node, or null. An alias means the
 * last node before it with its anchor, and can only reach back, so every loop has one whose node is still open around
 * it.
 */
function resolveAliases(document: Document): Alias | null {
	const anchored = new Map<string, Anchored>();
	let found: Alias | null = null;
	const remember = (_: unknown, node: Anchored): void => {
		if (node.anchor) anchored.set(node.anchor, node);
	};
	visit(document, {
		Map: remember,
		Seq: remember,
		Scalar: remember,
		Alias(_, alias, path) {
			const target = anchored.get(alias.source);
			resolveTo(alias, target);
			if (target === undefined || !path.includes(target)) return undefined;
			found = alias;
			return visit.BREAK;
		},
	});
	return found;
}

/**
 * Tells an alias its node, which the library would look for among all anchors of the document each time. Its count of
 * what aliases expand to stays the library's.
 */
function resolveTo(alias: Alias, target: Anchored | undefined): void {
	alias.resolve = (document, context) => {
		if (context === undefined || target === undefined) return target;
		const counted = context.anchors.get(target);
		// A value that expands to nothing is measured again for each alias, and stays nothing.
		if (counted !== undefined && counted.count > 1 && counted.aliasCount === 0) return target;
		// The library looks for the alias's anchor in this list, so it finds the node at once.
		context.aliasResolveCache = [target];
		return Alias.prototype.resolve.call(alias, document, context) as Anchored | undefined;
	};
}
