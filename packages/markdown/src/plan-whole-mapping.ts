import { isDeepStrictEqual } from "node:util";
import { isAlias, isScalar, isSeq, type Pair, Scalar, type YAMLMap } from "yaml";
import { type KeyPlan, type Planned, type Splice, UNCHANGED } from "./plan.ts";
import { planCollectionAs } from "./plan-collection.ts";
import { scalarProblem } from "./plan-scalar.ts";
import { renderFlowList, renderNumber, renderScalar } from "./scalar.ts";

/** A value inside a mapping replaced whole: a string, a finite number, a boolean or a list of strings. */
export type WholeMappingValue = string | number | boolean | readonly string[];

/** A mapping written whole in place of a key's old one (a saved view's `query`, ADR 0031). */
export type WholeMapping = Readonly<Record<string, WholeMappingValue>>;

function renderValue(value: WholeMappingValue, context: "map" | "flow"): string {
	if (typeof value === "string") return renderScalar(value, Scalar.PLAIN, context);
	if (typeof value === "number") return renderNumber(value);
	if (typeof value === "boolean") return String(value);
	return renderFlowList(value);
}

/** The entries one per line, without indent: `type: [bug]`, `blocked: true`. */
export function renderWholeEntries(next: WholeMapping): string[] {
	return Object.entries(next).map(([key, value]) => `${key}: ${renderValue(value, "map")}`);
}

/** The mapping on one line: `{ type: [bug], blocked: true }`. */
export function renderWholeFlow(next: WholeMapping): string {
	return `{ ${Object.entries(next)
		.map(([key, value]) => `${key}: ${renderValue(value, "flow")}`)
		.join(", ")} }`;
}

/**
 * Replaces a mapping whole (ADR 0031: a view's `query`): a block mapping's entry lines become the new entries at the
 * first entry's indent, with the file's newline, lists on one line; a flow mapping is replaced where it stands, on one
 * line. Every byte outside the value stays. Refused when the old mapping carries an anchor or a tag, holds an alias,
 * a value deeper than a list of single values, a flow form over several lines, or a comment anywhere inside it, since
 * replacing it would drop them.
 */
/**
 * An empty mapping (`query: {}`, written by hand): the new entries in flow form where it stands, or `null` for a clear.
 * Only `{}` on one line, with nothing but spaces inside, is replaced; anything else in its braces would be dropped.
 */
function planEmpty(plan: KeyPlan, node: YAMLMap, next: WholeMapping | null): Planned {
	const { key } = plan;
	const [from, to] = node.range as [number, number, number];
	const start = plan.at(from);
	const end = plan.at(to);
	if (node.flow !== true || !/^\{[ \t]*\}$/.test(plan.source.text.slice(start, end))) {
		return plan.refuse("refused.value_shape", `\`${key}\` has no entries ShipFR can locate.`);
	}
	if (next === null) return planCollectionAs(plan, node, "null");
	return { kind: "replace", splices: [{ start, end, insert: renderWholeFlow(next) }] };
}

export function planWholeMapping(plan: KeyPlan, node: YAMLMap, next: WholeMapping | null): Planned {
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
		return plan.refuse("refused.value_shape", `\`${key}\` has no entries ShipFR can locate.`);
	}
	if (node.items.length === 0) return planEmpty(plan, node, next);
	const scalars: Scalar[] = [];
	for (const pair of node.items as Pair[]) {
		const name = `\`${key}\``;
		const entries: unknown[] = [pair.key];
		if (isSeq(pair.value)) {
			if (pair.value.anchor !== undefined || pair.value.tag !== undefined) {
				return plan.refuse(
					"refused.value_anchor",
					`A value of ${name} carries an anchor or a tag; replacing it would drop it.`,
				);
			}
			entries.push(...pair.value.items);
		} else entries.push(pair.value);
		for (const entry of entries) {
			if (isAlias(entry)) {
				return plan.refuse(
					"refused.value_alias",
					`A value of ${name} is an alias (*name); changing it would change what it points to.`,
				);
			}
			if (entry === null) continue;
			if (!isScalar(entry)) {
				return plan.refuse(
					"refused.value_shape",
					`A value of ${name} is deeper than a list of single values, so ShipFR won't replace it.`,
				);
			}
			const problem = scalarProblem(plan, entry, `a value of ${name}`);
			if (problem !== null) return problem;
			scalars.push(entry);
		}
	}
	const { text } = plan.source;
	const [from, to] = node.range;
	const keyNode = plan.pair.key;
	const start = plan.at(isScalar(keyNode) ? (keyNode.range?.[1] ?? 0) : 0);
	const end = plan.at(to);
	if (node.flow === true && /[\r\n]/.test(text.slice(plan.at(from), end))) {
		return plan.refuse(
			"refused.value_multiline",
			`\`${key}\` is a flow mapping over several lines.`,
		);
	}
	// Blank out every scalar's own text: a `#` left between the colon and the value's end is a comment.
	const chars = text.slice(start, end).split("");
	for (const scalar of scalars) {
		const [a, b] = scalar.range ?? [0, 0];
		for (let i = plan.at(a); i < plan.at(b); i += 1) chars[i - start] = " ";
	}
	if (chars.includes("#")) {
		return plan.refuse(
			"refused.value_comment",
			`\`${key}\` has a comment inside its value; ShipFR would have to drop it.`,
		);
	}
	// A clear: `null` in place of the whole value, as for any list or mapping.
	if (next === null) return planCollectionAs(plan, node, "null");
	if (isDeepStrictEqual(node.toJSON(), { ...next })) return UNCHANGED;

	if (node.flow === true) {
		return {
			kind: "replace",
			splices: [{ start: plan.at(from), end, insert: renderWholeFlow(next) }],
		};
	}
	const first = node.items[0] as Pair;
	const firstAt = plan.at(isScalar(first.key) ? (first.key.range?.[0] ?? from) : from);
	const lineStart = text.lastIndexOf("\n", firstAt - 1) + 1;
	const indent = text.slice(lineStart, firstAt);
	if (!/^[ ]*$/.test(indent)) {
		return plan.refuse(
			"refused.value_shape",
			`\`${key}\` doesn't start its entries on lines of their own.`,
		);
	}
	// The end of the last entry's line, before its newline.
	let last = end;
	while (last > firstAt && (text[last - 1] === "\n" || text[last - 1] === "\r")) last -= 1;
	const lineEnd = text.indexOf("\n", firstAt);
	const newline = lineEnd > 0 && text[lineEnd - 1] === "\r" ? "\r\n" : "\n";
	const splice: Splice = {
		start: lineStart,
		end: last,
		insert: renderWholeEntries(next)
			.map((line) => `${indent}${line}`)
			.join(newline),
	};
	return { kind: "replace", splices: [splice] };
}
