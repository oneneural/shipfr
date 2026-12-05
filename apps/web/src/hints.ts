/**
 * Fitting the list's shortcut bar on one line (SHIP-299.6, SHIP-303): which hints it shows, and whether with their
 * labels, in the width it has. Pure, so it is tested without a page; `components/key-hints.tsx` measures and draws.
 */

/** A hint as measured: its width with its label and with its keys only, and how much it is worth keeping. */
export interface HintSize {
	readonly id: string;
	/** Its width with its label, in pixels. */
	readonly full: number;
	/** Its width with its keys only. */
	readonly keys: number;
	/** Higher stays longer: the lowest goes first. */
	readonly rank: number;
	/** Never dropped while its label fits: Open issue, Close and Shortcuts, from which every other key can be found. */
	readonly keep: boolean;
}

/** What the bar shows: these hints, with their labels or keys only. */
export interface HintFit {
	readonly labels: boolean;
	readonly shown: readonly string[];
}

/**
 * The hints that fit in `available` pixels with `gap` between them, in their order. With labels first: the hints
 * worth least go one by one, the kept ones never. When even the kept ones don't fit with their labels, the bar shows
 * keys only, as many as fit, the most worth first. A label is never cut off or wrapped, and the bar never wraps.
 */
export function fitHints(available: number, hints: readonly HintSize[], gap: number): HintFit {
	const width = (set: readonly HintSize[], labels: boolean): number =>
		set.reduce((sum, hint) => sum + (labels ? hint.full : hint.keys), 0) +
		gap * Math.max(0, set.length - 1);
	const inOrder = (set: readonly HintSize[]): readonly string[] =>
		hints.filter((hint) => set.includes(hint)).map((hint) => hint.id);
	const byWorth = [...hints].sort((a, b) => a.rank - b.rank);
	let shown = [...hints];
	for (const hint of byWorth) {
		if (width(shown, true) <= available) return { labels: true, shown: inOrder(shown) };
		if (!hint.keep) shown = shown.filter((each) => each !== hint);
	}
	if (width(shown, true) <= available) return { labels: true, shown: inOrder(shown) };
	const keys: HintSize[] = [];
	for (const hint of [...byWorth].reverse()) {
		if (width([...keys, hint], false) <= available) keys.push(hint);
	}
	return { labels: false, shown: inOrder(keys) };
}

/** Whether two fits show the same. */
export function sameFit(a: HintFit, b: HintFit): boolean {
	return (
		a.labels === b.labels &&
		a.shown.length === b.shown.length &&
		a.shown.every((id, i) => b.shown[i] === id)
	);
}
