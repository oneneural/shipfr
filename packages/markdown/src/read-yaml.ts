import {
	type CollectionTag,
	Composer,
	type CST,
	type Document,
	isMap,
	isNode,
	isPair,
	isScalar,
	isSeq,
	Lexer,
	type Pair,
	Parser,
	Schema,
	YAMLParseError,
	type YAMLSeq,
} from "yaml";

/**
 * How ShipFR reads YAML: the 1.2 core schema and no custom tags. Duplicate keys are found here (`duplicateKeys`): the
 * library compares each key with every key before it, so a mapping of many thousand keys would take minutes.
 */
export const YAML_OPTIONS = {
	version: "1.2",
	schema: "core",
	strict: true,
	uniqueKeys: false,
	prettyErrors: false,
	// A key's place is in its token.
	keepSourceTokens: true,
} as const;

/** The most mappings and lists inside each other (docs/format/files.md): the library calls itself for each. */
const DEPTH_MAX = 100;

/** One thing wrong with the YAML, and the offset in the text it is at. */
export interface YamlProblem {
	readonly duplicateKey: boolean;
	readonly message: string;
	readonly offset: number;
}

export type YamlRead =
	| { readonly ok: true; readonly document: Document }
	/** At least one problem, in the order of the text where it can be told. */
	| { readonly ok: false; readonly problems: readonly YamlProblem[] };

/** Reads one YAML document in time in proportion to its size, or gives every problem it has. */
export function readYaml(text: string): YamlRead {
	const { tokens, tooDeep } = tokensOf(text);
	const { document, errors } = compose(tokens, text);
	const duplicates = duplicateKeys(document.contents);
	if (tooDeep === null && errors.length === 0 && duplicates.length === 0) {
		return { ok: true, document };
	}
	const problems = errors.map(({ code, message, pos }) => ({
		duplicateKey: false,
		message,
		offset: pos[0],
		// Said of a key once it is read, so after the key is found twice.
		afterKey: code === "MISSING_CHAR" || code === "KEY_OVER_1024_CHARS",
	}));
	const all = merged(problems, duplicates);
	if (tooDeep === null) return { ok: false, problems: all };
	// What is wrong before that place comes first; from there on the text was cut, which is no fault of the file.
	const message = `Mappings and lists are nested more than ${DEPTH_MAX} levels deep.`;
	const before = all.filter(({ offset }) => offset < tooDeep);
	return { ok: false, problems: [...before, { duplicateKey: false, message, offset: tooDeep }] };
}

/**
 * The text's tokens, and where the first mapping or list too deep starts: the text is read no further than that, so a
 * long one takes no time. Null when none is.
 */
function tokensOf(text: string): {
	readonly tokens: readonly CST.Token[];
	readonly tooDeep: number | null;
} {
	const parser = new Parser();
	const tokens: CST.Token[] = [];
	let tooDeep: number | null = null;
	for (const lexeme of new Lexer().lex(text)) {
		for (const token of parser.next(lexeme)) tokens.push(token);
		// The parser keeps what is still open on a stack: the document, mappings and lists, a scalar.
		if (parser.stack.length <= DEPTH_MAX) continue;
		tooDeep = parser.stack.filter(isCollectionToken)[DEPTH_MAX]?.offset ?? null;
		if (tooDeep !== null) break;
	}
	for (const token of parser.end()) tokens.push(token);
	return { tokens, tooDeep };
}

function isCollectionToken(token: CST.Token): boolean {
	return (
		token.type === "block-map" || token.type === "block-seq" || token.type === "flow-collection"
	);
}

/** What the library's `parseDocument` does with the tokens. */
function compose(
	tokens: readonly CST.Token[],
	text: string,
): { readonly document: Document; readonly errors: Document["errors"] } {
	const options = text.includes("omap")
		? { ...YAML_OPTIONS, customTags: [omapTag()] }
		: YAML_OPTIONS;
	// Told to give a document for an empty text too, the composer always gives one.
	const [document, second] = new Composer(options).compose(
		tokens,
		true,
		text.length,
	) as Iterable<Document.Parsed>;
	const errors = [...(document as Document.Parsed).errors];
	if (second !== undefined) {
		const message = "Source contains multiple documents; please use YAML.parseAllDocuments()";
		errors.push(new YAMLParseError([second.range[0], second.range[1]], "MULTIPLE_DOCS", message));
	}
	return { document: document as unknown as Document, errors };
}

/**
 * Every key a mapping already has, at any depth, in the order of the text. Keys are the same when their values are, as
 * the library has it: `1` and `"1"` are two keys, and a mapping, a list or an alias as a key is never the same as another.
 */
function duplicateKeys(contents: unknown): YamlProblem[] {
	const found: YamlProblem[] = [];
	const walk = (node: unknown): void => {
		if (isPair(node)) {
			walk(node.key);
			walk(node.value);
		} else if (isMap(node)) {
			const seen = new Set<unknown>();
			let end: number | undefined;
			for (const pair of node.items) {
				walk(pair.key);
				if (isScalar(pair.key)) {
					const { value } = pair.key;
					// `NaN` is no other `NaN`, though a Set takes them for one.
					if (seen.has(value) && !Number.isNaN(value)) {
						const offset = keyOffset(pair.srcToken, end) ?? 0;
						found.push({ duplicateKey: true, message: "Map keys must be unique", offset });
					}
					seen.add(value);
				}
				walk(pair.value);
				end = entryEnd(pair);
			}
		} else if (isSeq(node)) {
			for (const item of node.items) walk(item);
		}
	};
	walk(contents);
	return found;
}

/** Where an entry of a mapping ends for the library: after its value, else after what follows its key. */
function entryEnd({ key, value, srcToken }: Pair): number | undefined {
	if (isNode(value)) return value.range?.[2];
	const after = srcToken?.sep?.at(-1);
	if (after !== undefined) return after.offset + after.source.length;
	return isNode(key) ? key.range?.[2] : undefined;
}

/**
 * Where the library has an entry's key start: after the `?`, anchor, tag or blanks before it, else where the entry
 * before it ends.
 */
function keyOffset(entry: CST.CollectionItem | undefined, end?: number): number | undefined {
	const before = entry?.start.at(-1);
	if (before !== undefined) return before.offset + before.source.length;
	return end ?? entry?.key?.offset ?? entry?.sep?.[0]?.offset;
}

/** The library's problems, in its order, with each duplicate key before the first one that is further on in the text. */
function merged(
	problems: readonly (YamlProblem & { readonly afterKey: boolean })[],
	duplicates: readonly YamlProblem[],
): readonly YamlProblem[] {
	const all: YamlProblem[] = [];
	let next = 0;
	for (const { afterKey, ...problem } of problems) {
		const until = afterKey ? problem.offset + 1 : problem.offset;
		for (; (duplicates[next]?.offset ?? until) < until; next += 1) {
			all.push(duplicates[next] as YamlProblem);
		}
		all.push(problem);
	}
	for (const duplicate of duplicates.slice(next)) all.push(duplicate);
	return all;
}

let omap: CollectionTag | undefined;

/** The library's `!!omap`, whose own check for duplicate keys compares each key with every key before it. */
function omapTag(): CollectionTag {
	if (omap !== undefined) return omap;
	const { tags } = new Schema({ schema: "core", customTags: ["omap", "pairs"] });
	const named = (name: string): CollectionTag =>
		tags.find(({ tag }) => tag === `tag:yaml.org,2002:${name}`) as CollectionTag;
	const [library, pairs] = [named("omap"), named("pairs")];
	const OrderedMap = library.nodeClass as unknown as new () => YAMLSeq;
	omap = {
		...library,
		resolve(value, onError, options) {
			const read = pairs.resolve?.(value, onError, options) as YAMLSeq;
			const seen = new Set<unknown>();
			for (const item of read.items) {
				if (!isPair(item) || !isScalar(item.key)) continue;
				const key = item.key.value;
				if (seen.has(key)) onError(`Ordered maps must not include duplicate keys: ${key}`);
				seen.add(key);
			}
			return Object.assign(new OrderedMap(), read);
		},
	};
	return omap;
}
