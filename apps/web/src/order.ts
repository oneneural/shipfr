import type { ShipfrError } from "@shipfr/contracts";
import { unreachableText } from "./edits.ts";

/** A move in the project's one manual order (ADR 0018), as `issue rank` sends it: no `none`, which the web doesn't offer. */
export type OrderMove =
	| { readonly to: "top" | "bottom" }
	| { readonly to: "before" | "after"; readonly anchor: string };

/**
 * The move that puts the issue at `from` in a group's rows (`refs`: each row's ID or UID, null when it has neither) at
 * index `to` among the others (SHIP-289.3): `top` for the group's first place, `bottom` for its last, otherwise
 * `before` the row it passed when it moved up and `after` the row it passed when it moved down. The neighbours are the
 * rows on screen. Null when nothing moves, or an issue it needs has no ID or UID to name it by.
 */
export function placeInGroup(
	refs: readonly (string | null)[],
	from: number,
	to: number,
): OrderMove | null {
	const moved = refs[from];
	if (moved === undefined || moved === null || to === from) return null;
	const others = refs.filter((_, index) => index !== from);
	if (others.length === 0 || to < 0 || to > others.length) return null;
	if (to === 0) return { to: "top" };
	if (to === others.length) return { to: "bottom" };
	const anchor = to < from ? others[to] : others[to - 1];
	if (anchor === undefined || anchor === null) return null;
	return to < from ? { to: "before", anchor } : { to: "after", anchor };
}

/**
 * Where a key moves the focused row in its group of `count` rows, as an index among the others: Alt and ↑ or ↓ one
 * place, with Shift to the group's top or bottom. Null at an edge or for another key.
 */
export function keyTarget(key: string, shift: boolean, from: number, count: number): number | null {
	const last = count - 1;
	if (key === "ArrowUp") return from <= 0 ? null : shift ? 0 : from - 1;
	if (key === "ArrowDown") return from >= last ? null : shift ? last : from + 1;
	return null;
}

/** Where a dragged row lands among the others: how many of their middles (`middles`, top to bottom) are above `y`. */
export function dropIndex(middles: readonly number[], y: number): number {
	return middles.filter((middle) => middle < y).length;
}

interface Named {
	readonly id: string | null;
	readonly uid: string | null;
}

/** Whether a row is the one `ref` names: by readable ID in any case, or by UID. */
function names(row: Named, ref: string): boolean {
	return row.uid === ref || (row.id !== null && row.id.toUpperCase() === ref.toUpperCase());
}

/**
 * The list as it reads with `move` made to the issue `ref` names: what the page shows while the move is on its way.
 * The same list (unchanged) when the issue or its anchor isn't in it. Applying a move twice gives the same list, so a
 * read that lands meanwhile can take it again.
 */
export function applyMove<T extends Named>(
	rows: readonly T[],
	ref: string,
	move: OrderMove,
): readonly T[] {
	const at = rows.findIndex((row) => names(row, ref));
	const moved = rows[at];
	if (moved === undefined) return rows;
	const rest = rows.filter((_, index) => index !== at);
	let index = move.to === "top" ? 0 : rest.length;
	if (move.to === "before" || move.to === "after") {
		const named = move.anchor;
		const anchor = rest.findIndex((row) => names(row, named));
		if (anchor < 0) return rows;
		index = move.to === "before" ? anchor : anchor + 1;
	}
	return [...rest.slice(0, index), moved, ...rest.slice(index)];
}

/** The rows now, in the stored order (`files`, the server's list's files in order); any row it lacks after them. */
export function restoreOrder<T extends { readonly file: string }>(
	rows: readonly T[],
	files: readonly string[],
): readonly T[] {
	const place = new Map(files.map((file, index) => [file, index]));
	const at = (row: T, index: number): number => place.get(row.file) ?? files.length + index;
	return rows
		.map((row, index) => ({ row, key: at(row, index) }))
		.sort((a, b) => a.key - b.key)
		.map(({ row }) => row);
}

/** What the page announces after a move: the issue's place in its group now. */
export function movedText(issue: string, position: number, count: number, group: string): string {
	return `${issue} moved to ${position} of ${count} in ${group}.`;
}

/** The words for a refused move of `issue` (its ID). */
export function rankRefusal(error: ShipfrError, issue: string): string {
	return `${issue} wasn't moved: ${unreachableText(error) ?? error.message}`;
}
