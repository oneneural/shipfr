import { startTransition, useEffect, useState } from "react";

// A long list's rows come into the page in steps (SHIP-410.1): the ones a person can see at once, then the rest right
// after, so a list with 700 Done issues shows about as soon as one without them. Every row ends up in the page, which the
// browser's find, screen readers and focus need. The list's rows out of view then cost little to keep (`skip-row` in
// `styles.css`).

/** Up to this many new rows come in at once: more is a list just loaded, or a filter cleared. */
const NEW_AT_ONCE = 60;
/** How many rows each later step adds at least; half as many again as there are, once that is more. */
const STEP = 80;

/** How many rows to draw first: those down to the bottom of the view and a few more, and down to `needed`. */
export function firstRows(at: {
	readonly scrolled: number;
	readonly height: number;
	readonly rowHeight: number;
	/** The index of a row that must be there from the start (the selected one, which keys act on); -1 for none. */
	readonly needed: number;
}): number {
	const inView = Math.ceil((at.scrolled + at.height) / at.rowHeight);
	return Math.max(inView + 5, at.needed + 1);
}

/** Whether `keys` has more rows that `before` lacks than come in at once. */
export function manyNew(before: ReadonlySet<string>, keys: readonly string[]): boolean {
	let fresh = 0;
	for (const key of keys) if (!before.has(key)) fresh += 1;
	return fresh > NEW_AT_ONCE;
}

/**
 * How many of `keys`' rows to draw now, from the first: all of them, unless many are new at once; then the first ones,
 * and more after each paint, in transitions, which a key or a click interrupts. `total` is the count that ends it (a
 * board's longest column, as its columns fill side by side).
 */
export function useGradual({
	keys,
	total,
	needed,
	rowHeight,
	scrolled,
}: {
	readonly keys: readonly string[];
	readonly total: number;
	readonly needed: number;
	readonly rowHeight: number;
	/** How far the rows are scrolled, or are about to be; asked only when many are new. */
	readonly scrolled: () => number;
}): {
	/** How many rows to draw now, from the first. */
	readonly limit: number;
	/**
	 * Whether the row at `index` comes in a later step: out of view, so it doesn't fade in as a new row does. Hundreds of
	 * fades nobody sees kept the browser busier than the rows themselves.
	 */
	readonly late: (key: string, index: number) => boolean;
} {
	const first = (): number =>
		firstRows({ scrolled: scrolled(), height: window.innerHeight, rowHeight, needed });
	const [seen, setSeen] = useState(() => ({ keys, total, set: new Set(keys) }));
	const [limit, setLimit] = useState(first);
	/** The rows of the last list drawn in steps, and how many of them came first. */
	const [batch, setBatch] = useState(() => ({ first: limit, set: seen.set }));
	let now = limit;
	if (seen.keys !== keys) {
		// While rendering, so the rows never all go in first.
		const set = new Set(keys);
		setSeen({ keys, total, set });
		if (manyNew(seen.set, keys)) {
			now = first();
			setBatch({ first: now, set });
		}
		// Every row was in: a few new ones go straight in too.
		else if (limit >= seen.total) now = Math.max(limit, total);
	}
	if (now < needed + 1) now = needed + 1;
	if (now !== limit) setLimit(now);
	useEffect(() => {
		if (limit >= total) return;
		return afterPaint(() =>
			startTransition(() => setLimit((last) => last + Math.max(STEP, Math.ceil(last / 2)))),
		);
	}, [limit, total]);
	return { limit: now, late: (key, index) => index >= batch.first && batch.set.has(key) };
}

/** Runs `run` once what was just rendered is on screen; also in a tab in the background, which paints nothing. */
function afterPaint(run: () => void): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const frame = requestAnimationFrame(() => {
		clearTimeout(timer);
		timer = setTimeout(run, 0);
	});
	timer = setTimeout(run, 100);
	return () => {
		cancelAnimationFrame(frame);
		clearTimeout(timer);
	};
}
