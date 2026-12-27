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
