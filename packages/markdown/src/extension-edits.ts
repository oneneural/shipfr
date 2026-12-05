import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, type Pair, Scalar, type YAMLMap } from "yaml";
import { decodeUtf8 } from "./decode.ts";
import {
	diagnosticsError,
	type EditSourceError,
	type EditSourceResult,
	isSafeString,
	SIMPLE_KEY,
	spliceBytes,
} from "./edit-source.ts";
import { formatNewFile, type NestedMapping } from "./format-new-file.ts";
import { findPair, type IssueSource, readIssueSource } from "./issue-source.ts";
import { refusal } from "./plan.ts";
import { bodyOf } from "./plan-body.ts";
import { revisionOf } from "./revision.ts";
import { renderScalar } from "./scalar.ts";

/** A namespace to add under `extensions` (ADR 0001), and the revision the file must still have. */
export interface AddExtensionInput {
	/** A plain key, such as `backlog`. The namespace must not exist yet. */
	readonly namespace: string;
	readonly value: NestedMapping;
	/** Double-quote every string inside it, as `formatNewFile` does. */
	readonly quote: boolean;
	readonly expectedRevision: string;
}

/**
 * Adds one namespace under the top-level `extensions` mapping by inserting its lines, every other byte kept (ADR 0017:
 * the Backlog.md import's origin). With no `extensions` key, `extensions:` and the namespace are inserted before the
 * closing `---`; with a block mapping there, the namespace's lines go after its last entry, at its entries'
 * indentation. Refused when `extensions` is something else (a flow mapping, a scalar, a list) or already has the
 * namespace. Pure: returns new bytes and never writes.
 */
export function addExtensionNamespace(
	bytes: Uint8Array,
	input: AddExtensionInput,
): EditSourceResult {
	if (!SIMPLE_KEY.test(input.namespace)) {
		return fail({ code: "invalid_input", message: `"${input.namespace}" is not a plain key.` });
	}
	const opened = open(bytes, input.expectedRevision);
	if (!opened.ok) return opened;
	const { source, currentRevision } = opened;
	const { block, text } = source;
	const newline = block.newlineBeforeEnd;
	const rendered = renderedLines({ extensions: { [input.namespace]: input.value } }, input.quote);

	const pair = findPair(source.root, "extensions");
	let start: number;
	let lines: string[];
	if (pair === undefined) {
		start = block.end;
		lines = rendered;
	} else {
		const map = pair.value;
		const at = (offset: number): number => block.start + offset;
		const keyStart = at(isScalar(pair.key) ? (pair.key.range?.[0] ?? 0) : 0);
		if (!isMap(map) || map.flow === true || map.items.length === 0) {
			return refused(
				text,
				keyStart,
				"refused.value_shape",
				"extensions is not a block mapping of namespaces, so ShipFR can't add one to it.",
			);
		}
		if (findPair(map, input.namespace) !== undefined) {
			return refused(
				text,
				keyStart,
				"refused.value_shape",
				`extensions already has the namespace ${input.namespace}.`,
			);
		}
		const first = map.items[0] as Pair;
		const firstKey = at(isScalar(first.key) ? (first.key.range?.[0] ?? 0) : 0);
		const indent = " ".repeat(firstKey - lineStart(text, firstKey));
		start = afterLine(text, lastEnd(map, at), block.end);
		lines = rendered.slice(1).map((line) => `${indent}${line.slice(2)}`);
	}
	const next = spliceBytes(bytes, text, [
		{ start, end: start, insert: lines.map((line) => `${line}${newline}`).join("") },
	]);
	const extensions =
		typeof source.data.extensions === "object" && source.data.extensions !== null
			? (source.data.extensions as Record<string, unknown>)
			: {};
	const expected = {
		...source.data,
		extensions: { ...extensions, [input.namespace]: input.value },
	};
	return checked(source, next, expected, currentRevision, "extensions", pair === undefined);
}

/** A top-level key to add with a mapping value, and the revision the file must still have. */
export interface AddTopLevelInput {
	/** A plain key that the frontmatter doesn't hold yet, such as `origin`. */
	readonly key: string;
	readonly value: NestedMapping;
	/** Double-quote every string inside it, as `formatNewFile` does. */
	readonly quote: boolean;
	readonly expectedRevision: string;
}

/**
 * Adds a top-level key with a mapping value by inserting its lines before the closing `---`, every other byte kept,
 * comments included (SHIP-293.5: the origin an import records in its config file). Refused when the key is there
 * already. Pure: returns new bytes and never writes.
 */
export function addTopLevelMapping(bytes: Uint8Array, input: AddTopLevelInput): EditSourceResult {
	if (!SIMPLE_KEY.test(input.key)) {
		return fail({ code: "invalid_input", message: `"${input.key}" is not a plain key.` });
	}
	const opened = open(bytes, input.expectedRevision);
	if (!opened.ok) return opened;
	const { source, currentRevision } = opened;
	const { block, text } = source;
	if (findPair(source.root, input.key) !== undefined) {
		return refused(
			text,
			block.start,
			"refused.value_shape",
			`The frontmatter already has ${input.key}.`,
		);
	}
	const lines = renderedLines({ [input.key]: input.value }, input.quote);
	const next = spliceBytes(bytes, text, [
		{
			start: block.end,
			end: block.end,
			insert: lines.map((line) => `${line}${block.newlineBeforeEnd}`).join(""),
		},
	]);
	return checked(
		source,
		next,
		{ ...source.data, [input.key]: input.value },
		currentRevision,
		input.key,
		true,
	);
}

/** One scalar key to insert into a nested block mapping, and the revision the file must still have. */
export interface InsertNestedInput {
	/** The keys leading to the mapping from the top level, such as `["extensions", "backlog", "import"]`. */
	readonly path: readonly string[];
	/** The key of that mapping after whose line the new one goes. */
	readonly after: string;
	readonly key: string;
	readonly value: string;
	readonly quote: boolean;
	readonly expectedRevision: string;
}

/**
 * Inserts `key: value` into a nested block mapping on the line after `after`'s entry, at its indentation, every other
 * byte kept (ADR 0017: the import's `completed_at` after `started_at`). Refused when the path doesn't lead through
 * block mappings to one holding `after`, or when the key is already there. Pure.
 */
export function insertNestedKey(bytes: Uint8Array, input: InsertNestedInput): EditSourceResult {
	if (!SIMPLE_KEY.test(input.key) || !isSafeString(input.value) || input.path.length === 0) {
		return fail({
			code: "invalid_input",
			message: "Give a plain key, a single-line value and a path.",
		});
	}
	const opened = open(bytes, input.expectedRevision);
	if (!opened.ok) return opened;
	const { source, currentRevision } = opened;
	const { block, text } = source;
	const at = (offset: number): number => block.start + offset;
	let map: YAMLMap | null = source.root;
	for (const segment of input.path) {
		const value: unknown = findPair(map, segment)?.value;
		map = isMap(value) && value.flow !== true ? value : null;
	}
	const after = findPair(map, input.after);
	const end = isScalar(after?.value) ? after.value.range?.[1] : undefined;
	if (
		map === null ||
		after === undefined ||
		end === undefined ||
		findPair(map, input.key) !== undefined
	) {
		return refused(
			text,
			block.start,
			"refused.value_shape",
			`${[...input.path, input.after].join(".")} is not a scalar in a block mapping ShipFR can add ${input.key} beside.`,
		);
	}
	const keyAt = at(isScalar(after.key) ? (after.key.range?.[0] ?? 0) : 0);
	const indent = " ".repeat(keyAt - lineStart(text, keyAt));
	const start = afterLine(text, at(end), block.end);
	const rendered = input.quote
		? renderScalar(input.value, Scalar.QUOTE_DOUBLE)
		: renderScalar(input.value, undefined);
	const next = spliceBytes(bytes, text, [
		{ start, end: start, insert: `${indent}${input.key}: ${rendered}${block.newlineBeforeEnd}` },
	]);
	const expected = structuredClone(source.data) as Record<string, unknown>;
	let target = expected;
	for (const segment of input.path) target = target[segment] as Record<string, unknown>;
	const ordered: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(target)) {
		ordered[key] = value;
		if (key === input.after) ordered[input.key] = input.value;
	}
	for (const key of Object.keys(target)) delete target[key];
	Object.assign(target, ordered);
	return checked(source, next, expected, currentRevision, input.path[0] as string, false);
}

type Opened =
	| { readonly ok: true; readonly source: IssueSource; readonly currentRevision: string }
	| { readonly ok: false; readonly error: EditSourceError };

function open(bytes: Uint8Array, expectedRevision: string): Opened {
	const currentRevision = revisionOf(bytes);
	if (currentRevision !== expectedRevision) {
		return {
			ok: false,
			error: { code: "conflict.stale_revision", expectedRevision, currentRevision },
		};
	}
	const read = readIssueSource(bytes);
	if (!read.ok) return { ok: false, error: diagnosticsError(read.diagnostics) };
	if (read.source.root?.flow === true) {
		return refused(
			read.source.text,
			read.source.block.start,
			"refused.flow_mapping",
			"The frontmatter is a flow mapping ({...}); ShipFR edits only block mappings.",
		);
	}
	return { ok: true, source: read.source, currentRevision };
}

/** The frontmatter lines `formatNewFile` writes for `value`, without the `---` lines. */
function renderedLines(value: NestedMapping, quote: boolean): string[] {
	const [key, inner] = Object.entries(value)[0] as [string, NestedMapping];
	const decoded = decodeUtf8(formatNewFile([{ key, value: inner, quote }]));
	if (!decoded.ok) throw new Error("formatNewFile wrote text that is not UTF-8");
	return decoded.text.split("\n").slice(1, -2);
}

/** Where the last entry of a block mapping ends, as an index in the file's text. */
function lastEnd(map: YAMLMap, at: (offset: number) => number): number {
	const last = map.items[map.items.length - 1] as Pair;
	const node = (last.value ?? last.key) as { range?: [number, number, number] } | null;
	return at(node?.range?.[1] ?? map.range?.[1] ?? 0);
}

/** The index just after the line break of the line holding the character before `index`, at most `limit`. */
function afterLine(text: string, index: number, limit: number): number {
	if (index > 0 && text[index - 1] === "\n") return Math.min(index, limit);
	const newline = text.indexOf("\n", index);
	return newline === -1 ? limit : Math.min(newline + 1, limit);
}

function lineStart(text: string, index: number): number {
	return text.lastIndexOf("\n", index - 1) + 1;
}

/** The new bytes must read back as `expected` with the body unchanged, or nothing is edited. */
function checked(
	source: IssueSource,
	next: Uint8Array,
	expected: unknown,
	previousRevision: string,
	key: string,
	inserted: boolean,
): EditSourceResult {
	const reread = readIssueSource(next);
	if (
		!reread.ok ||
		!isDeepStrictEqual({ ...reread.source.data }, expected) ||
		bodyOf(reread.source) !== bodyOf(source)
	) {
		return refused(
			source.text,
			source.block.start,
			"refused.unsafe_edit",
			"The edited file would not read back with only the asked values added, so it was not edited.",
		);
	}
	return {
		ok: true,
		bytes: next,
		revision: revisionOf(next),
		previousRevision,
		change: "edited",
		edited: [{ key, how: inserted ? "inserted" : "replaced" }],
		body: null,
	};
}

function refused(
	text: string,
	index: number,
	code: "refused.value_shape" | "refused.unsafe_edit" | "refused.flow_mapping",
	message: string,
): { ok: false; error: EditSourceError } {
	return {
		ok: false,
		error: { code: "refused", diagnostics: [refusal(text, index, code, message)] },
	};
}

function fail(error: EditSourceError): EditSourceResult {
	return { ok: false, error };
}
