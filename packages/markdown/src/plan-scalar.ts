import { Scalar } from "yaml";
import { inPlaceOfNull, type KeyPlan, type Planned, UNCHANGED } from "./plan.ts";
import { renderNumber, renderScalar } from "./scalar.ts";

/**
 * Why a scalar can't be edited by replacing its bytes, or null when it can: an anchor other keys may share, an
 * explicit tag, or a value over several lines. `what` names it in the message, such as `priority` or
 * `an item of labels`.
 */
export function scalarProblem(plan: KeyPlan, node: Scalar, what: string): Planned | null {
	if (node.range === undefined || node.range === null) {
		return plan.refuse("refused.value_shape", `${what} has no value ShipFR can locate.`);
	}
	if (node.anchor !== undefined) {
		return plan.refuse(
			"refused.value_anchor",
			`${what} carries an anchor (&name) that other keys may share.`,
		);
	}
	if (node.tag !== undefined) {
		return plan.refuse("refused.value_tag", `${what} carries an explicit tag (!tag).`);
	}
	const [start, end] = node.range;
	const original = plan.source.text.slice(plan.at(start), plan.at(end));
	if (
		node.type === Scalar.BLOCK_LITERAL ||
		node.type === Scalar.BLOCK_FOLDED ||
		/[\r\n]/.test(original)
	) {
		return plan.refuse(
			"refused.value_multiline",
			`${what} spans several lines (a block or multi-line scalar).`,
		);
	}
	return null;
}

/**
 * Replaces one scalar's bytes with a new string, number or boolean, or `null` to clear it. A string keeps the old value's
 * quote style; a value that read as null gets the new one plain, or double-quoted when `quote` is set. The same
 * value, however it is written, is left alone.
 */
export function planScalar(
	plan: KeyPlan,
	node: Scalar,
	next: string | number | boolean | null,
	quote: boolean,
	what: string,
): Planned {
	const problem = scalarProblem(plan, node, what);
	if (problem !== null) return problem;
	if (node.value === next) return UNCHANGED;

	const [valueStart, valueEnd] = node.range ?? [0, 0];
	const start = plan.at(valueStart);
	const end = plan.at(valueEnd);
	let rendered: string;
	if (next === null) {
		// Always plain: a quoted "null" would be a string.
		rendered = "null";
	} else if (typeof next === "number") {
		rendered = renderNumber(next);
	} else if (typeof next === "boolean") {
		rendered = String(next);
	} else if (node.value === null) {
		rendered = renderScalar(next, quote ? Scalar.QUOTE_DOUBLE : Scalar.PLAIN);
	} else {
		rendered = renderScalar(next, node.type);
	}
	const splice = inPlaceOfNull(plan.source.text, start, end, rendered);
	if (splice.insert === plan.source.text.slice(start, end)) return UNCHANGED;
	return { kind: "replace", splices: [splice] };
}
