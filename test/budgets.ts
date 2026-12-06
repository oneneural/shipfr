import { availableParallelism, loadavg } from "node:os";

// A speed budget an end-to-end test checks on the wall clock, such as a change reaching a client within 2 s (SHIP-11),
// holds on a machine with a core to spare. On a machine with more runnable work than cores (another checkout's
// `pnpm check`, a build), every process waits its turn, the service, Chrome and the test alike, so the budget is
// stretched by the machine's load per core when it is checked: 1-minute load average / cores, never below 1 and at
// most MAX_SCALE. Each budget also keeps a ceiling under the next slower way the same result could come (a 2 s live
// change stays under the service's 5 s stat check), so a stretched budget still tells the two apart.
// Unit tests never use this: they compare CPU time or wait on a lock, a promise or a fake clock (AGENTS.md).

/** The most a budget is stretched, however busy the machine. */
export const MAX_SCALE = 3;

/** How much a busy machine stretches a wall-clock budget now: 1 with a core to spare, up to MAX_SCALE. */
export function loadScale(
	load: number = loadavg()[0] ?? 0,
	cores: number = availableParallelism(),
): number {
	return Math.min(MAX_SCALE, Math.max(1, load / Math.max(1, cores)));
}

/**
 * A wall-clock budget of `ms` on an idle machine, stretched by `loadScale` and kept under `ceiling`, the time of the
 * next slower way the result could come.
 */
export function budget(
	ms: number,
	ceiling = Number.POSITIVE_INFINITY,
	scale = loadScale(),
): number {
	return Math.round(Math.min(ceiling, ms * scale));
}

/** How a missed budget names itself: `2000 ms` on an idle machine, `2000 ms (x1.6 for load 31.2 on 20 cores = 3200 ms)`. */
export function describeBudget(ms: number, ceiling = Number.POSITIVE_INFINITY): string {
	const scale = loadScale();
	if (scale === 1) return `${ms} ms`;
	const load = loadavg()[0] ?? 0;
	return `${ms} ms (x${scale.toFixed(1)} for load ${load.toFixed(1)} on ${availableParallelism()} cores = ${budget(ms, ceiling, scale)} ms)`;
}
