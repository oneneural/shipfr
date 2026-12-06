/**
 * Turns of the event loop for the watching's reads (SHIP-148.2): each call resolves on a later turn, one caller a turn,
 * oldest first. The reconciler awaits one before every 100 files it reads (core's `pause`), so the looks at
 * every project just after a start, or at the minute's sweep, take turns with the requests: a request waits for one
 * batch of reads, not for every project's.
 */
export function createTurns(): () => Promise<void> {
	const waiting: (() => void)[] = [];
	let scheduled = false;
	const next = (): void => {
		// Its work runs once this callback returns; a turn for the next caller comes after the loop's next poll.
		waiting.shift()?.();
		if (waiting.length > 0) setImmediate(next);
		else scheduled = false;
	};
	return () =>
		new Promise<void>((resolve) => {
			waiting.push(resolve);
			if (scheduled) return;
			scheduled = true;
			setImmediate(next);
		});
}
