import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { type Random, random } from "../../../test/markdown-samples.ts";
import { indentItem, outdentItem } from "../src/editor/editing.ts";
import { writing } from "../src/editor/markdown-editor.ts";

/**
 * Moving a numbered item writes bytes nobody typed, so its exact result is checked over seeded lists. Each expected
 * text is built from the list's own model by the two rules: the moved item becomes 1 only where it starts a list, and
 * a next item whose number would stop it being a list is set off by a blank line. No neighbour's number ever changes.
 */

const SEED = 22_412;
const LISTS = 400;

interface Item {
	readonly number: number;
	readonly text: string;
	readonly nested: readonly Item[];
}

/** Numbers as people write them: counted, or the same on every item. A nested list can only start at 1. */
function items(rnd: Random, count: number, first: number, name: string, deep: boolean): Item[] {
	const same = rnd.int(3) === 0;
	return Array.from({ length: count }, (_, at) => ({
		number: same ? first : first + at,
		text: `${name}${at}`,
		nested: deep && rnd.int(2) === 0 ? items(rnd, 1 + rnd.int(3), 1, `${name}${at}n`, false) : [],
	}));
}

const lineOf = (depth: number, { number, text }: Item): string =>
	`${"   ".repeat(depth)}${number}. ${text}`;
const linesOf = (item: Item, depth: number): string[] => [
	lineOf(depth, item),
	...item.nested.map((each) => lineOf(depth + 1, each)),
];

/** The lines after Tab or Shift+Tab on one item: `inner` is its place in a nested list, or -1. */
function moved(list: readonly Item[], outer: number, inner: number, out: boolean): string[] {
	return list.flatMap((item, at) => {
		const own = linesOf(item, 0);
		if (at !== outer) return own;
		if (inner < 0) {
			const above = list[at - 1];
			if (out || above === undefined) return own;
			const number = above.nested.length > 0 ? item.number : 1;
			return linesOf({ ...item, number }, 1);
		}
		const lines = [...own];
		const child = item.nested[inner] as Item;
		if (!out) {
			if (inner > 0) lines[inner + 1] = lineOf(2, { ...child, number: 1 });
			return lines;
		}
		lines[inner + 1] = lineOf(0, child);
		const next = item.nested[inner + 1];
		if (next !== undefined && next.number !== 1) lines.splice(inner + 2, 0, "");
		return lines;
	});
}

describe("moving a numbered item", () => {
	it(`gives the exact bytes in ${LISTS} lists, seed ${SEED}`, () => {
		const rnd = random(SEED);
		const wrong: string[] = [];
		let changed = 0;
		for (let count = 0; count < LISTS; count++) {
			const list = items(rnd, 2 + rnd.int(4), 1 + rnd.int(4), "w", true);
			const newline = rnd.pick(["\n", "\r\n"]);
			const outer = rnd.int(list.length);
			const item = list[outer] as Item;
			const inner = rnd.int(item.nested.length + 1) - 1;
			const out = rnd.int(2) === 0;
			const text = (lines: readonly string[]): string => `${lines.join(newline)}${newline}`;
			const before = text(list.flatMap((each) => linesOf(each, 0)));
			const word = (inner < 0 ? item : (item.nested[inner] as Item)).text;
			let state = EditorState.create({
				doc: before,
				selection: { anchor: before.indexOf(`. ${word}`) + 2 + word.length },
				extensions: writing,
			});
			(out ? outdentItem : indentItem)({
				state,
				dispatch: (tr) => {
					state = tr.state;
				},
			});
			const after = state.doc.toString();
			const expected = text(moved(list, outer, inner, out));
			if (after !== before) changed += 1;
			if (after !== expected)
				wrong.push(
					`${out ? "Shift+Tab" : "Tab"} on ${word}\n${before}--- gave\n${after}--- not\n${expected}`,
				);
		}
		expect(wrong.slice(0, 3)).toEqual([]);
		expect(changed).toBeGreaterThan(LISTS / 3);
	});
});
