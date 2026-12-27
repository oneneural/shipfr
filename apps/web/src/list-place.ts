import { moveSelection } from "./issues.ts";

// The rules of a list's selection (SHIP-433.3), without a page: which row J and K go to, what Enter opens, and where the
// selection goes when a live update takes its row. `list-keys.ts` is the hook every list uses them through.

/**
 * How long Enter waits after a live update moved the selection to another row: long enough to see that it moved, so a
 * press meant for the row that left never opens its neighbour unseen.
 */
export const ENTER_SETTLES_MS = 700;

/**
 * The row selected after the rows changed from `before` to `after`: the same one while it is there; when it left, the
 * nearest that followed it, else the nearest before it. A row the list never had is left alone, as is any row while the
 * list is empty (it is being read) or when none of its neighbours is left.
 */
export function rowAfter(
	before: readonly string[],
	after: readonly string[],
	selected: string | null,
): string | null {
	if (selected === null || after.length === 0 || after.includes(selected)) return selected;
	const at = before.indexOf(selected);
	if (at === -1) return selected;
	const there = new Set(after);
	const next = before.slice(at + 1).find((key) => there.has(key));
	return next ?? before.slice(0, at).findLast((key) => there.has(key)) ?? selected;
}

/** One list's rows and selection, as the last key left them: keys pressed faster than React renders each count. */
export class ListPlace {
	#keys: readonly string[] = [];
	#shownBy = "";
	#selected: string | null;
	/** Until when Enter opens nothing, on the clock `show` and `opens` are given. */
	#settles = 0;

	constructor(selected: string | null) {
		this.#selected = selected;
	}

	get selected(): string | null {
		return this.#selected;
	}

	/**
	 * The rows as shown now, in order. `shownBy` is what the person chose them by (a filter, a layout): when that
	 * changed, the rows left because they asked, and the selection stays. Answers the row selected in place of one a live
	 * update took, or null when nothing moved.
	 */
	show(keys: readonly string[], shownBy: string, now: number): string | null {
		const before = this.#keys;
		const asked = this.#shownBy !== shownBy;
		this.#shownBy = shownBy;
		if (keys.length > 0) this.#keys = keys;
		if (asked) return null;
		const next = rowAfter(before, keys, this.#selected);
		if (next === null || next === this.#selected) return null;
		this.#selected = next;
		this.#settles = now + ENTER_SETTLES_MS;
		return next;
	}

	/** Selects a row because the person did: a key, a click, Tab. */
	select(key: string | null): void {
		this.#selected = key;
		this.#settles = 0;
	}

	/** A row got focus. The selected one may have got it from the list itself, which says nothing of the person. */
	focused(key: string): boolean {
		if (key === this.#selected) return false;
		this.select(key);
		return true;
	}

	/** The row a key moves to, selected; null for an empty list or a key that moves nothing. */
	step(key: string): string | null {
		const at = this.#selected === null ? -1 : this.#keys.indexOf(this.#selected);
		const to = moveSelection(key, at, this.#keys.length);
		const next = to === null ? undefined : this.#keys[to];
		if (next === undefined) return null;
		this.select(next);
		return next;
	}

	/** Whether Enter still waits after a live update moved the selection. */
	settling(now: number): boolean {
		return now < this.#settles;
	}

	/** The row Enter opens; null when none is selected or in the list, or while it still waits. */
	opens(now: number): string | null {
		const key = this.#selected;
		return key === null || this.settling(now) || !this.#keys.includes(key) ? null : key;
	}
}
