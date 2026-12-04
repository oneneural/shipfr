/**
 * Where B goes back to (SHIP-299.2): the places the person was, newest last. A place is a path with its search (the
 * filter and sort come back too) and the issue in focus there when it was left (`issue-focus.ts`), which is selected
 * again on the way back. Pure, so the rules are tested without a page.
 */

export interface Place {
	readonly href: string;
	readonly pathname: string;
	/** The issue in focus there as it was left: selected again on return. */
	readonly issue: { readonly projectUid: string; readonly ref: string } | null;
}

/** How many places are kept. */
export const MAX_PLACES = 50;

/**
 * The places after leaving `left` for a path: kept when the path changes, never for a change of search alone (the
 * filter); one place replaces the last when both are the same path.
 */
export function leave(places: readonly Place[], left: Place, to: string): readonly Place[] {
	if (left.pathname === to) return places;
	const last = places.at(-1);
	const kept = last?.pathname === left.pathname ? places.slice(0, -1) : places;
	return [...kept, left].slice(-MAX_PLACES);
}

/** The place B goes to from `pathname`, and the places left after it; null when there is none to go to. */
export function back(
	places: readonly Place[],
	pathname: string,
): { readonly to: Place; readonly rest: readonly Place[] } | null {
	let rest = places;
	while (rest.length > 0) {
		const to = rest.at(-1) as Place;
		rest = rest.slice(0, -1);
		if (to.pathname !== pathname) return { to, rest };
	}
	return null;
}
