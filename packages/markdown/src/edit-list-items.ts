import { isDeepStrictEqual } from "node:util";
import {
	isAlias,
	isMap,
	isScalar,
	isSeq,
	type Node,
	Scalar,
	type YAMLMap,
	type YAMLSeq,
} from "yaml";
import type { SourceDiagnostic } from "./diagnostic.ts";
import { sourceError } from "./diagnostic.ts";
import {
	diagnosticsError,
	type EditSourceError,
	type EditSourceResult,
	isSafeString,
	SIMPLE_KEY,
	spliceBytes,
} from "./edit-source.ts";
import { findPair, type IssueSource, readIssueSource } from "./issue-source.ts";
import { type KeyPlan, keyPlan, type Planned, refusal, type Splice } from "./plan.ts";
import { bodyOf } from "./plan-body.ts";
import { planClearCollection } from "./plan-collection.ts";
import { scalarProblem } from "./plan-scalar.ts";
import { revisionOf } from "./revision.ts";
import { renderScalar } from "./scalar.ts";

/** One entry of a new item: a string, or a list of at least one string (written as a nested block list). */
export type ItemValue = string | readonly string[];

/** A new item of a list of mappings, its entries in the order they are written. */
export type ItemData = Readonly<Record<string, ItemValue>>;

/** Appends one item to, or removes one item from, a top-level block list of block mappings. */
export interface EditListItemsInput {
	readonly key: string;
	/** The item to write after the last one. Not with `removeAt`. */
	readonly append?: ItemData;
	/** The 0-based index of the item whose lines are deleted. Not with `append`. */
	readonly removeAt?: number;
	/**
	 * With `removeAt`: when the last item goes, delete the key's lines (its line and every item's) instead of writing
	 * `null` in place of the value, as if the key had never been there (SHIP-305.1).
	 */
	readonly removeKeyWhenEmpty?: boolean;
	/** The revision the caller read. The edit applies only if the file still has exactly this content. */
	readonly expectedRevision: string;
}

/** The indentation of a new nested list under an entry, past the entry's own indentation. */
const NESTED_INDENT = "  ";

/**
 * Whole-item edits of a block list of block mappings, such as the descriptor's `documentation` (ADR 0010): append an
 * item after the last item's last line (inserting the list when the key is missing or reads as null), or delete
 * one item's lines (`null` in place of the value when it was the only one, or with `removeKeyWhenEmpty` the key's
 * lines too). Never edits inside an item. Pure: returns new bytes; every byte outside the splice is the original
 * byte, and the result must read back as the old list plus or minus the item (or without the key) with every other
 * key and the body unchanged.
 */
export function editListItems(bytes: Uint8Array, input: EditListItemsInput): EditSourceResult {
	const invalid = checkInput(input);
	if (invalid !== null) return fail({ code: "invalid_input", message: invalid });
	const { key, expectedRevision } = input;

	const currentRevision = revisionOf(bytes);
	if (currentRevision !== expectedRevision) {
		return fail({ code: "conflict.stale_revision", expectedRevision, currentRevision });
	}
	const read = readIssueSource(bytes);
	if (!read.ok) return fail(diagnosticsError(read.diagnostics));
	const { source } = read;
	if (source.root?.flow === true) {
		const diagnostic = refusal(
			source.text,
			source.block.start + (source.root.range?.[0] ?? 0),
			"refused.flow_mapping",
			"The frontmatter is a flow mapping ({...}); ShipFR edits only block mappings.",
		);
		return fail({ code: "refused", diagnostics: [diagnostic] });
	}

	const planned = planItems(source, input);
	if (planned.kind === "refuse")
		return fail({ code: "refused", diagnostics: [planned.diagnostic] });
	if (planned.kind === "invalid") return fail({ code: "invalid_input", message: planned.message });

	const next = spliceBytes(bytes, source.text, planned.splices);
	const unsafe = verify(source, next, key, planned.expected, planned.how === "removed");
	if (unsafe !== null) return fail({ code: "refused", diagnostics: [unsafe] });
	return {
		ok: true,
		bytes: next,
		revision: revisionOf(next),
		previousRevision: currentRevision,
		change: "edited",
		edited: [{ key, how: planned.how }],
		body: null,
	};
}

type ItemsPlan =
	| {
			readonly kind: "splice";
			readonly splices: readonly Splice[];
			readonly how: "replaced" | "inserted" | "removed";
			/** The key's data after the edit: the new list, or null when the last item went (or the key with it). */
			readonly expected: unknown;
	  }
	| { readonly kind: "refuse"; readonly diagnostic: SourceDiagnostic }
	| { readonly kind: "invalid"; readonly message: string };

function planItems(source: IssueSource, input: EditListItemsInput): ItemsPlan {
	const { key, append, removeAt, removeKeyWhenEmpty } = input;
	const { text, block } = source;
	const pair = findPair(source.root, key);
	const asData = (item: ItemData): Record<string, unknown> =>
		Object.fromEntries(
			Object.entries(item).map(([k, v]) => [k, typeof v === "string" ? v : [...v]]),
		);

	if (pair === undefined) {
		if (append === undefined) return { kind: "invalid", message: `There is no \`${key}\` list.` };
		const newline = block.newlineBeforeEnd;
		const insert = `${key}:${newline}${renderItem(append, "  - ", "    ", newline)}`;
		return {
			kind: "splice",
			splices: [{ start: block.end, end: block.end, insert }],
			how: "inserted",
			expected: [asData(append)],
		};
	}

	const plan = keyPlan(source, key, pair);
	const value = pair.value;
	if (isAlias(value)) {
		return refused(
			plan,
			"refused.value_alias",
			`\`${key}\` is an alias (*name); changing it would change what it points to.`,
		);
	}
	if (value === null || (isScalar(value) && value.value === null)) {
		if (append === undefined) return { kind: "invalid", message: `\`${key}\` has no items.` };
		const node = isScalar(value) ? value : null;
		if (node !== null) {
			const problem = scalarProblem(plan, node, `\`${key}\``);
			if (problem !== null) return asRefusal(problem);
		}
		return appendInPlaceOfNull(plan, node, append, asData(append));
	}
	if (!isSeq(value)) {
		return refused(plan, "refused.value_shape", `\`${key}\` is not a list of mappings.`);
	}
	const problem = itemsProblem(plan, value);
	if (problem !== null) return asRefusal(problem);
	const items = value.items as YAMLMap[];
	const old = plan.source.data[key] as unknown[];

	if (append !== undefined) {
		return appendAfterLast(plan, value, items, append, [...old, asData(append)]);
	}
	const index = removeAt ?? -1;
	if (index >= items.length) {
		return { kind: "invalid", message: `\`${key}\` has no item ${index}.` };
	}
	if (items.length === 1 && removeKeyWhenEmpty === true) {
		// Every line from the key's to the list's last: a comment inside them was refused above, so none is lost.
		const start = lineStart(text, plan.at((plan.pair.key as Node).range?.[0] ?? 0));
		return {
			kind: "splice",
			splices: [{ start, end: listEnd(plan, value), insert: "" }],
			how: "removed",
			expected: null,
		};
	}
	if (items.length === 1) {
		const cleared = planClearCollection(plan, value);
		if (cleared.kind !== "replace") return { kind: "invalid", message: `\`${key}\` has no items.` };
		return { kind: "splice", splices: cleared.splices, how: "replaced", expected: null };
	}
	const start = lineStart(text, plan.at(items[index]?.range?.[0] ?? 0));
	const end =
		index === items.length - 1
			? listEnd(plan, value)
			: lineStart(text, plan.at(items[index + 1]?.range?.[0] ?? 0));
	return {
		kind: "splice",
		splices: [{ start, end, insert: "" }],
		how: "replaced",
		expected: old.filter((_, i) => i !== index),
	};
}

/**
 * Why a list can't take whole-item edits, or null when it can: a flow list, an anchor or tag on it, an item that is
 * not a block mapping, an entry that is not a single value or a block list of single values, an alias, anchor, tag
 * or multi-line scalar anywhere inside, or a comment anywhere inside the value.
 */
function itemsProblem(plan: KeyPlan, node: YAMLSeq): Planned | null {
	const { key } = plan;
	if (node.anchor !== undefined) {
		return plan.refuse(
			"refused.value_anchor",
			`\`${key}\` carries an anchor (&name) that other keys may share.`,
		);
	}
	if (node.tag !== undefined)
		return plan.refuse("refused.value_tag", `\`${key}\` carries an explicit tag (!tag).`);
	if (node.flow === true || node.range == null) {
		return plan.refuse(
			"refused.value_shape",
			`\`${key}\` is a flow list; ShipFR edits only a block list of mappings.`,
		);
	}
	const scalars: Scalar[] = [];
	const check = (entry: unknown, name: string): Planned | null => {
		if (isAlias(entry)) {
			return plan.refuse(
				"refused.value_alias",
				`${name} is an alias (*name); changing it would change what it points to.`,
			);
		}
		if (!isScalar(entry))
			return plan.refuse("refused.value_shape", `${name} is not a single value.`);
		const problem = scalarProblem(plan, entry, name);
		if (problem !== null) return problem;
		scalars.push(entry);
		return null;
	};
	const collection = (entry: YAMLMap | YAMLSeq, name: string): Planned | null => {
		if (entry.anchor !== undefined) {
			return plan.refuse(
				"refused.value_anchor",
				`${name} carries an anchor (&name) that other keys may share.`,
			);
		}
		if (entry.tag !== undefined)
			return plan.refuse("refused.value_tag", `${name} carries an explicit tag (!tag).`);
		if (entry.flow === true) {
			return plan.refuse(
				"refused.value_shape",
				`${name} is written in flow form ({...} or [...]); ShipFR edits only block items.`,
			);
		}
		return null;
	};
	for (const [i, item] of node.items.entries()) {
		const name = `item ${i + 1} of \`${key}\``;
		if (isAlias(item)) {
			return plan.refuse(
				"refused.value_alias",
				`${name} is an alias (*name); changing it would change what it points to.`,
			);
		}
		if (!isMap(item)) return plan.refuse("refused.value_shape", `${name} is not a mapping.`);
		const problem = collection(item, name);
		if (problem !== null) return problem;
		for (const entry of item.items) {
			const keyProblem = check(entry.key, `a key of ${name}`);
			if (keyProblem !== null) return keyProblem;
			const entryName = `\`${String((entry.key as Scalar).value)}\` of ${name}`;
			if (isSeq(entry.value)) {
				const nested = collection(entry.value, entryName);
				if (nested !== null) return nested;
				for (const value of entry.value.items) {
					const valueProblem = check(value, `an item of ${entryName}`);
					if (valueProblem !== null) return valueProblem;
				}
			} else if (entry.value !== null) {
				const valueProblem = check(entry.value, entryName);
				if (valueProblem !== null) return valueProblem;
			}
		}
	}
	// Blank out every scalar's own text: a `#` left between the key's colon and the list's end is a comment.
	const { text } = plan.source;
	const keyNode = plan.pair.key as Node;
	const start = plan.at(keyNode.range?.[1] ?? 0);
	const end = listEnd(plan, node);
	const chars = text.slice(start, end).split("");
	for (const scalar of scalars) {
		const [from, to] = scalar.range ?? [0, 0];
		for (let i = plan.at(from); i < plan.at(to); i += 1) chars[i - start] = " ";
	}
	if (chars.includes("#")) {
		return plan.refuse(
			"refused.value_comment",
			`\`${key}\` has a comment inside its value; ShipFR would have to drop or move it.`,
		);
	}
	return null;
}

/** A new item after the last item's last line, indented as the first item is, with the last line's newline. */
function appendAfterLast(
	plan: KeyPlan,
	node: YAMLSeq,
	items: readonly YAMLMap[],
	append: ItemData,
	expected: unknown,
): ItemsPlan {
	const { text } = plan.source;
	const first = items[0];
	if (first === undefined)
		return refused(plan, "refused.value_shape", `\`${plan.key}\` is an empty block list.`);
	const firstAt = plan.at(first.range?.[0] ?? 0);
	const dash = text.slice(lineStart(text, firstAt), firstAt);
	if (!/^[ \t]*-[ \t]+$/.test(dash)) {
		return refused(
			plan,
			"refused.value_shape",
			`\`${plan.key}\` is a block list ShipFR can't extend item by item.`,
		);
	}
	const entryIndent = " ".repeat(dash.length);
	const end = listEnd(plan, node);
	const newline = text[end - 2] === "\r" ? "\r\n" : "\n";
	const insert = renderItem(append, dash, entryIndent, newline);
	// A list ending the frontmatter without a newline before `---` can't happen: the closing line starts a line.
	return { kind: "splice", splices: [{ start: end, end, insert }], how: "replaced", expected };
}

/**
 * The item's lines in place of a value that reads as null (`null`, `~`, or nothing): the null's text and the spaces
 * between the colon and it go, anything after it on the key's line (a comment) stays, and the item's lines follow
 * the key's line. `key: null # note` becomes `key: # note`.
 */
function appendInPlaceOfNull(
	plan: KeyPlan,
	node: Scalar | null,
	append: ItemData,
	data: Record<string, unknown>,
): ItemsPlan {
	const { text } = plan.source;
	const keyNode = plan.pair.key as Node;
	const colon = text.indexOf(":", plan.at(keyNode.range?.[1] ?? 0));
	const lineEndAt = text.indexOf("\n", colon);
	if (colon === -1 || lineEndAt === -1) {
		return refused(plan, "refused.value_shape", `\`${plan.key}\` has no line ShipFR can extend.`);
	}
	const newline = text[lineEndAt - 1] === "\r" ? "\r\n" : "\n";
	const splices: Splice[] = [];
	const [from, to] = node?.range ?? [0, 0];
	if (node !== null && to > from) splices.push({ start: colon + 1, end: plan.at(to), insert: "" });
	const insert = renderItem(append, "  - ", "    ", newline);
	splices.push({ start: lineEndAt + 1, end: lineEndAt + 1, insert });
	return { kind: "splice", splices, how: "replaced", expected: [data] };
}

/** The item as block lines: the first entry after `dash`, the others at `indent`, a list entry as a nested block list. */
function renderItem(item: ItemData, dash: string, indent: string, newline: string): string {
	const lines: string[] = [];
	for (const [i, [name, value]] of Object.entries(item).entries()) {
		const prefix = i === 0 ? dash : indent;
		if (typeof value === "string") {
			lines.push(`${prefix}${name}: ${renderScalar(value, Scalar.PLAIN, "map")}`);
			continue;
		}
		lines.push(`${prefix}${name}:`);
		for (const entry of value)
			lines.push(`${indent}${NESTED_INDENT}- ${renderScalar(entry, Scalar.PLAIN, "list")}`);
	}
	return lines.map((line) => `${line}${newline}`).join("");
}

/** The index just after the newline that ends the list's last line. */
function listEnd(plan: KeyPlan, node: YAMLSeq): number {
	const { text } = plan.source;
	let end = plan.at(node.range?.[1] ?? 0);
	while (end > 0 && (text[end - 1] === "\n" || text[end - 1] === "\r")) end -= 1;
	const newline = text.indexOf("\n", end);
	return newline === -1 ? text.length : newline + 1;
}

function lineStart(text: string, index: number): number {
	return text.lastIndexOf("\n", index - 1) + 1;
}

function refused(
	plan: KeyPlan,
	code: Parameters<KeyPlan["refuse"]>[0],
	message: string,
): ItemsPlan {
	return asRefusal(plan.refuse(code, message));
}

function asRefusal(planned: Planned): ItemsPlan {
	if (planned.kind !== "refuse") throw new Error("not a refusal");
	return { kind: "refuse", diagnostic: planned.diagnostic };
}

function checkInput({
	key,
	append,
	removeAt,
	removeKeyWhenEmpty,
}: EditListItemsInput): string | null {
	if (!SIMPLE_KEY.test(key)) return `"${key}" is not a key ShipFR edits.`;
	if ((append === undefined) === (removeAt === undefined))
		return "Give either an item to append or one to remove.";
	if (removeKeyWhenEmpty !== undefined && removeAt === undefined)
		return "Removing the key when the list is empty goes with a removal only.";
	if (removeAt !== undefined) {
		return Number.isInteger(removeAt) && removeAt >= 0
			? null
			: "The item to remove must be a whole number from 0.";
	}
	const entries = Object.entries(append ?? {});
	if (entries.length === 0) return "The new item must have at least one entry.";
	for (const [name, value] of entries) {
		if (!SIMPLE_KEY.test(name)) return `The new item has a key "${name}" ShipFR doesn't write.`;
		const values = typeof value === "string" ? [value] : value;
		if (values.length === 0 || !values.every((v) => typeof v === "string" && isSafeString(v))) {
			return `The new item's "${name}" must be a non-empty single line, or a list of at least one.`;
		}
	}
	return null;
}

/**
 * The edited file must parse, hold `expected` under `key` (or, `removed`, not hold `key` at all), and keep every other
 * key's data and the body.
 */
function verify(
	source: IssueSource,
	next: Uint8Array,
	key: string,
	expected: unknown,
	removed: boolean,
): SourceDiagnostic | null {
	const reread = readIssueSource(next);
	const others = (data: Readonly<Record<string, unknown>>): Record<string, unknown> =>
		Object.fromEntries(Object.entries(data).filter(([k]) => k !== key));
	const ok =
		reread.ok &&
		(removed
			? !Object.hasOwn(reread.source.data, key)
			: isDeepStrictEqual(reread.source.data[key] ?? null, expected)) &&
		isDeepStrictEqual(others(reread.source.data), others(source.data)) &&
		bodyOf(reread.source) === bodyOf(source);
	if (ok) return null;
	return sourceError(
		"refused.unsafe_edit",
		"The edited file would not read back with only the list item changed, so it was not edited.",
		1,
	);
}

function fail(error: EditSourceError): EditSourceResult {
	return { ok: false, error };
}
