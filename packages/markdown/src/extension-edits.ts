import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, isSeq, type Pair, Scalar, type YAMLMap } from "yaml";
import { decodeUtf8 } from "./decode.ts";
import {
	diagnosticsError,
	type EditedKey,
	type EditSourceError,
	type EditSourceResult,
	editSource,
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

/** A fork's change to a project descriptor (ADR 0034), and the revision the file must still have. */
export interface ForkDescriptorInput {
	/** The fork's new UID. */
	readonly uid: string;
	/** The UID the descriptor has now, and when the fork is made: the new first item of `forked_from`. */
	readonly from: { readonly uid: string; readonly at: string };
	/** The fork's new name; the name is kept when omitted. */
	readonly name?: string;
	readonly expectedRevision: string;
}

/**
 * Makes a copy's descriptor a fork's (ADR 0034), every other byte kept: `uid` gets its new value in place, `name` too
 * when given, and `forked_from` gets the old UID as its first item: a block list inserted on the line after `uid`'s
 * when the key is missing, the same list under the key's own line when it holds no fork (`[]`, null or no value, which
 * ADR 0001 reads as none: the value goes, a comment after it stays), or a new first item of the block list it holds. Refused when `forked_from` is anything else (a flow list with items, a
 * scalar) or when the result wouldn't read back as asked. Pure.
 */
export function forkDescriptor(bytes: Uint8Array, input: ForkDescriptorInput): EditSourceResult {
	if (!isSafeString(input.from.uid) || !isSafeString(input.from.at)) {
		return fail({ code: "invalid_input", message: "Give a single-line UID and time." });
	}
	const before = open(bytes, input.expectedRevision);
	if (!before.ok) return before;
	const fields = editSource(bytes, {
		fields: [
			{ key: "uid", value: input.uid, quote: true },
			...(input.name === undefined ? [] : [{ key: "name", value: input.name, quote: true }]),
		],
		expectedRevision: input.expectedRevision,
	});
	if (!fields.ok) return fields;
	const opened = open(fields.bytes, fields.revision);
	if (!opened.ok) return opened;
	const { source } = opened;
	const { block, text } = source;
	const at = (offset: number): number => block.start + offset;
	const item = [
		`- uid: ${renderScalar(input.from.uid, Scalar.QUOTE_DOUBLE)}`,
		`  at: ${renderScalar(input.from.at, Scalar.QUOTE_DOUBLE)}`,
	];
	const newline = block.newlineBeforeEnd;
	const present = findPair(source.root, "forked_from");
	const none = present === undefined ? null : noForks(text, at, block.end, present);
	let insert: { readonly start: number; readonly text: string };
	if (none !== null) {
		// A key with no fork yet (ADR 0001: `[]` and null mean none) is as if missing: its value goes, the list follows.
		insert = {
			start: none.after,
			text: item.map((line) => `${none.indent}  ${line}${newline}`).join(""),
		};
	} else if (present === undefined) {
		const uid = findPair(source.root, "uid");
		const end = isScalar(uid?.value) ? uid.value.range?.[1] : undefined;
		if (uid === undefined || end === undefined) {
			return refused(text, block.start, "refused.value_shape", "The descriptor has no uid value.");
		}
		const keyAt = at(isScalar(uid.key) ? (uid.key.range?.[0] ?? 0) : 0);
		const indent = " ".repeat(keyAt - lineStart(text, keyAt));
		insert = {
			start: afterLine(text, at(end), block.end),
			text: [`forked_from:`, ...item.map((line) => `  ${line}`)]
				.map((line) => `${indent}${line}${newline}`)
				.join(""),
		};
	} else {
		const list = present.value;
		const first = isSeq(list) && list.flow !== true ? list.items[0] : undefined;
		const firstAt = (first as { range?: [number, number, number] } | undefined)?.range?.[0];
		const start = firstAt === undefined ? -1 : lineStart(text, at(firstAt));
		const dash = firstAt === undefined ? null : /^( *)- +$/.exec(text.slice(start, at(firstAt)));
		if (dash === null || dash === undefined || firstAt === undefined) {
			return refused(
				text,
				block.start,
				"refused.value_shape",
				"forked_from is not a block list ShipFR can add a fork to.",
			);
		}
		const indent = dash[1] ?? "";
		insert = { start, text: item.map((line) => `${indent}${line}${newline}`).join("") };
	}
	const next = spliceBytes(fields.bytes, text, [
		...(none === null ? [] : [{ start: none.start, end: none.end, insert: "" }]),
		{ start: insert.start, end: insert.start, insert: insert.text },
	]);
	const former = before.source.data.forked_from;
	const expected = {
		...source.data,
		forked_from: [{ ...input.from }, ...(Array.isArray(former) ? former : [])],
	};
	const done = checked(
		source,
		next,
		expected,
		before.currentRevision,
		"forked_from",
		present === undefined,
	);
	if (!done.ok) return done;
	const edited: EditedKey[] = [
		{ key: "uid", how: "replaced" },
		...(input.name === undefined || !fields.edited.some((each) => each.key === "name")
			? []
			: [{ key: "name", how: "replaced" as const }]),
		{ key: "forked_from", how: present === undefined ? "inserted" : "replaced" },
	];
	return { ...done, edited };
}

/**
 * A `forked_from` that holds no fork (`[]`, `null`, `~` or no value) written on the key's line, as `forked_from: []`
 * or `forked_from: # none`: the value and the blanks before it (`start` to `end`), which go, and where the line after
 * it starts (`after`), where the list's lines go. A comment after the value stays on the key's line. Null when the
 * key holds anything else, has an anchor or tag, or its value isn't on that line.
 */
function noForks(
	text: string,
	at: (offset: number) => number,
	limit: number,
	pair: Pair,
): {
	readonly start: number;
	readonly end: number;
	readonly after: number;
	readonly indent: string;
} | null {
	const { key, value } = pair as Pair<unknown, unknown>;
	const empty =
		value === null ||
		(isScalar(value) && value.value === null) ||
		(isSeq(value) && value.flow === true && value.items.length === 0);
	const decorated =
		(isScalar(value) || isSeq(value)) && (value.anchor !== undefined || value.tag !== undefined);
	const keyRange = isScalar(key) ? key.range : undefined;
	if (!empty || decorated || keyRange === undefined || keyRange === null) return null;
	const from = at(keyRange[1]);
	const after = afterLine(text, from, limit);
	const line = text.slice(from, after).replace(/\r?\n$/, "");
	const match = /^:((?:[ \t]*(?:\[[ \t]*\]|null|Null|NULL|~))?)(?:[ \t]+#.*|[ \t]*)$/.exec(line);
	if (match === null || text[after - 1] !== "\n") return null;
	const keyAt = at(keyRange[0]);
	return {
		start: from + 1,
		end: from + 1 + (match[1]?.length ?? 0),
		after,
		indent: " ".repeat(keyAt - lineStart(text, keyAt)),
	};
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
