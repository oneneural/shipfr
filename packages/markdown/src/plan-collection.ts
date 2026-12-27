import { isAlias, isMap, isScalar, isSeq, type Scalar, type YAMLMap, type YAMLSeq } from "yaml";
import { type KeyPlan, type Planned, type Splice, UNCHANGED } from "./plan.ts";
import { planScalar, scalarProblem } from "./plan-scalar.ts";
import { renderBlockItem, renderFlowMapping, renderScalar } from "./scalar.ts";
import { withoutEnding } from "./text-ends.ts";

/** A list or a mapping, block or flow, at the top level of the frontmatter. */
type Collection = YAMLSeq | YAMLMap;

/**
 * Why a list or mapping value can't be edited safely, or null when it can: an anchor or tag on it or on any entry,
 * an alias, a nested list or mapping, an entry over several lines, a flow form over several lines, or a comment
 * anywhere inside the value (from the key's colon to its last entry). A comment after a flow value's closing
 * bracket is outside it.
 */
export function collectionProblem(plan: KeyPlan, node: Collection): Planned | null {
	const { key } = plan;
	if (node.anchor !== undefined) {
		return plan.refuse(
			"refused.value_anchor",
			`\`${key}\` carries an anchor (&name) that other keys may share.`,
		);
	}
	if (node.tag !== undefined) {
		return plan.refuse("refused.value_tag", `\`${key}\` carries an explicit tag (!tag).`);
	}
	if (node.range === undefined || node.range === null) {
		return plan.refuse("refused.value_shape", `\`${key}\` has no value ShipFR can locate.`);
	}
	const scalars: Scalar[] = [];
	// A list's item may be a flat mapping (ADR 0013's cross-project entry): its keys and values are checked as scalars.
	const entries = isSeq(node)
		? node.items.flatMap((item) => {
				const name = `an item of \`${key}\``;
				if (!isMap(item)) return [{ entry: item, name }];
				if (item.anchor !== undefined || item.tag !== undefined) return [{ entry: item, name }];
				return item.items.flatMap((pair) => [
					{ entry: pair.key, name },
					{ entry: pair.value, name },
				]);
			})
		: node.items.flatMap((pair) => [
				{ entry: pair.key, name: `a key of \`${key}\`` },
				{ entry: pair.value, name: `a value of \`${key}\`` },
			]);
	for (const { entry, name } of entries) {
		if (isAlias(entry)) {
			return plan.refuse(
				"refused.value_alias",
				`${name} is an alias (*name); changing it would change what it points to.`,
			);
		}
		if (!isScalar(entry)) {
			return plan.refuse("refused.value_shape", `${name} is not a single value.`);
		}
		const problem = scalarProblem(plan, entry, name);
		if (problem !== null) return problem;
		scalars.push(entry);
	}
	const { text } = plan.source;
	const start = plan.at(keyEnd(plan));
	const end = plan.at(node.range[1]);
	if (node.flow === true && /[\r\n]/.test(text.slice(plan.at(node.range[0]), end))) {
		return plan.refuse(
			"refused.value_multiline",
			`\`${key}\` is a flow ${isSeq(node) ? "list" : "mapping"} over several lines.`,
		);
	}
	// Blank out every entry's own text: a `#` left between the colon and the value's end is a comment.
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

/** A list item as written: a scalar, or a flat mapping of scalars (ADR 0013). */
type Item = Scalar | YAMLMap;

/** A list item to write: a string, or a flat mapping of strings. */
type NextItem = string | Readonly<Record<string, string>>;

/** One key for an item's value, so a mapping matches whatever its key order or style. */
function keyOf(value: unknown): string {
	if (typeof value !== "object" || value === null) return JSON.stringify(value);
	return JSON.stringify(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function itemValue(item: Item): unknown {
	return isMap(item) ? item.toJSON() : item.value;
}

/**
 * Sets a list to `next` (at least one item). A block list keeps every line of an item that stays, deletes the lines of
 * an item that goes, and adds lines per new item after its last item; a flow list keeps its items' text, separator
 * and padding. New items reuse the text of an old item with the same value, else are plain when they read back the
 * same, otherwise double-quoted. A mapping item (ADR 0013) is added as a block mapping, the dash at the first item's
 * indent and each later key under the first, or as `{ key: value, ... }` in a flow list.
 */
export function planList(plan: KeyPlan, node: YAMLSeq, next: readonly NextItem[]): Planned {
	const items = node.items as Item[];
	const keys = items.map((item) => keyOf(itemValue(item)));
	const wanted = next.map(keyOf);
	if (keys.length === wanted.length && keys.every((key, i) => key === wanted[i])) {
		return UNCHANGED;
	}
	// Keep the old items that are, in order, a prefix of the new list; delete the rest; append the remainder.
	const kept: boolean[] = [];
	let matched = 0;
	for (const key of keys) {
		const keep = matched < wanted.length && key === wanted[matched];
		kept.push(keep);
		if (keep) matched += 1;
	}
	const appended = next.slice(matched);
	const { text } = plan.source;
	const sourceOf = (item: Item): string => {
		const [from, to] = item.range ?? [0, 0];
		return withoutEnding(text.slice(plan.at(from), plan.at(to)), "\r\n");
	};
	const old = (value: NextItem): Item | undefined => {
		const key = keyOf(value);
		return items.find((item) => keyOf(itemValue(item)) === key && !isMap(item));
	};
	return node.flow === true
		? planFlowList(
				plan,
				node,
				items,
				kept,
				appended.map((value) => {
					const same = old(value);
					if (same !== undefined) return sourceOf(same);
					return typeof value === "string"
						? renderScalar(value, undefined, "flow")
						: renderFlowMapping(value);
				}),
				sourceOf,
			)
		: planBlockList(
				plan,
				items,
				kept,
				appended.map((value) => {
					const same = old(value);
					return same !== undefined ? [sourceOf(same)] : renderBlockItem(value);
				}),
			);
}

function planBlockList(
	plan: KeyPlan,
	items: readonly Item[],
	kept: readonly boolean[],
	appended: readonly (readonly string[])[],
): Planned {
	const { text } = plan.source;
	const first = items[0];
	const last = items.at(-1);
	if (first === undefined || last === undefined) {
		return plan.refuse("refused.value_shape", `\`${plan.key}\` is an empty block list.`);
	}
	/** The lines an item takes: from its first line's start to its last line's end, newline included. */
	const linesOf = (item: Item): { start: number; end: number; newline: string } => {
		const at = plan.at(item.range?.[0] ?? 0);
		const start = text.lastIndexOf("\n", at - 1) + 1;
		// A block mapping's range may run past its last line's newline: its last character is before that.
		let last = plan.at(item.range?.[1] ?? 0);
		while (last > at && (text[last - 1] === "\n" || text[last - 1] === "\r")) last -= 1;
		const newlineAt = text.indexOf("\n", Math.max(at, last - 1));
		const end = newlineAt === -1 ? text.length : newlineAt + 1;
		return { start, end, newline: text[newlineAt - 1] === "\r" ? "\r\n" : "\n" };
	};
	const firstLine = linesOf(first);
	const prefix = text.slice(firstLine.start, plan.at(first.range?.[0] ?? 0));
	if (!/^[ \t]*-[ \t]+$/.test(prefix)) {
		return plan.refuse(
			"refused.value_shape",
			`\`${plan.key}\` is a block list ShipFR can't extend line by line.`,
		);
	}
	// A mapping's later keys line up under its first: the dash and its spacing become spaces.
	const under = prefix.replace("-", " ").replace(/\t/g, " ");
	const splices: Splice[] = [];
	items.forEach((item, i) => {
		if (kept[i] === true) return;
		const lines = linesOf(item);
		splices.push({ start: lines.start, end: lines.end, insert: "" });
	});
	if (appended.length > 0) {
		const lastLines = linesOf(last);
		const insert = appended
			.flatMap((lines) =>
				lines.map((line, i) => `${i === 0 ? prefix : under}${line}${lastLines.newline}`),
			)
			.join("");
		splices.push({ start: lastLines.end, end: lastLines.end, insert });
	}
	return { kind: "replace", splices };
}

function planFlowList(
	plan: KeyPlan,
	node: YAMLSeq,
	items: readonly Item[],
	kept: readonly boolean[],
	appended: readonly string[],
	sourceOf: (item: Item) => string,
): Planned {
	const { text } = plan.source;
	const [from, to] = node.range ?? [0, 0];
	const open = plan.at(from);
	const close = plan.at(to) - 1;
	if (text[open] !== "[" || text[close] !== "]") {
		return plan.refuse(
			"refused.value_shape",
			`\`${plan.key}\` is not a flow list ShipFR can read.`,
		);
	}
	const first = items[0];
	const second = items[1];
	const last = items.at(-1);
	const separator =
		first !== undefined && second !== undefined
			? text.slice(plan.at(first.range?.[1] ?? 0), plan.at(second.range?.[0] ?? 0))
			: ", ";
	const lead = first === undefined ? "" : text.slice(open + 1, plan.at(first.range?.[0] ?? 0));
	const tail = last === undefined ? "" : text.slice(plan.at(last.range?.[1] ?? 0), close);
	const texts = [...items.filter((_, i) => kept[i] === true).map(sourceOf), ...appended];
	const insert = `[${lead}${texts.join(separator)}${tail}]`;
	if (insert === text.slice(open, close + 1)) return UNCHANGED;
	return { kind: "replace", splices: [{ start: open, end: close + 1, insert }] };
}

/**
 * Sets a mapping's entries in place: the mapping must have exactly the keys of `next`, and each value is spliced as
 * a scalar, keeping its style, so a block mapping stays block and a flow mapping stays flow.
 */
export function planMapping(
	plan: KeyPlan,
	node: YAMLMap,
	next: Readonly<Record<string, string | number>>,
): Planned {
	const names = Object.keys(next);
	const pairs = node.items;
	const has = pairs.map((pair) => (isScalar(pair.key) ? pair.key.value : undefined));
	if (has.length !== names.length || !names.every((name) => has.includes(name))) {
		return plan.refuse(
			"refused.value_shape",
			`\`${plan.key}\` doesn't have exactly the keys ${names.join(" and ")}.`,
		);
	}
	const splices: Splice[] = [];
	for (const pair of pairs) {
		const name = (pair.key as Scalar).value as string;
		const value = next[name];
		if (value === undefined || !isScalar(pair.value)) continue;
		const planned = planScalar(plan, pair.value, value, false, `\`${plan.key}.${name}\``);
		if (planned.kind === "refuse") return planned;
		if (planned.kind === "replace") splices.push(...planned.splices);
	}
	return splices.length === 0 ? UNCHANGED : { kind: "replace", splices };
}

/**
 * Clears a list or mapping: `null` in place of the whole value, which for a block value means in place of its entry
 * lines (they are the value), keeping the key's line. An empty one already reads as no value and stays.
 */
export function planClearCollection(plan: KeyPlan, node: Collection): Planned {
	if (node.items.length === 0) return UNCHANGED;
	return planCollectionAs(plan, node, "null");
}

/**
 * Puts one rendered single value in place of a list or mapping (SHIP-272): a flow one is replaced where it stands; a
 * block one from just after the key's colon to the end of its last entry's line, so the key keeps its line and every
 * byte after the value stays. The caller has checked the value with `collectionProblem`.
 */
export function planCollectionAs(plan: KeyPlan, node: Collection, rendered: string): Planned {
	const { text } = plan.source;
	const [from, to] = node.range ?? [0, 0];
	if (node.flow === true) {
		return {
			kind: "replace",
			splices: [{ start: plan.at(from), end: plan.at(to), insert: rendered }],
		};
	}
	const colon = text.indexOf(":", plan.at(keyEnd(plan)));
	// The end of the last entry's line, before its newline.
	let end = plan.at(to);
	while (end > colon && (text[end - 1] === "\n" || text[end - 1] === "\r")) end -= 1;
	return { kind: "replace", splices: [{ start: colon + 1, end, insert: ` ${rendered}` }] };
}

/** The offset just after the key's own text. */
function keyEnd(plan: KeyPlan): number {
	const key = plan.pair.key;
	return isScalar(key) ? (key.range?.[1] ?? 0) : 0;
}

export function isCollection(node: unknown): node is Collection {
	return isSeq(node) || isMap(node);
}
