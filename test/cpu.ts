// The CPU time of work, for the tests that a read takes time in proportion to its size. Such a test compares with a
// baseline of the same run, never with a wall clock (AGENTS.md, Tests).

/** The least CPU time of a few runs in milliseconds: a loaded machine or a collection makes a run longer, never shorter. */
export function cpuOf(work: () => unknown, runs = 3): number {
	let least = Number.POSITIVE_INFINITY;
	for (let run = 0; run < runs; run += 1) {
		const from = process.cpuUsage();
		work();
		const used = process.cpuUsage(from);
		least = Math.min(least, (used.user + used.system) / 1000);
	}
	return least;
}

/**
 * How many times longer `work` takes for a text eight times as long: about 8 when it is in proportion, 64 when it
 * grows with the square. The first size counts as at least 1 ms, so a very quick read can't fail on the clock's steps.
 */
export function growthOf(work: (size: number) => unknown, size: number): number {
	const one = Math.max(
		1,
		cpuOf(() => work(size)),
	);
	return cpuOf(() => work(size * 8), 2) / one;
}

/** The most `growthOf` a read in proportion to its size may show: between 8 and 64, with room for a loaded machine. */
export const LINEAR_GROWTH = 24;
