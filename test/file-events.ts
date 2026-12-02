import { mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests that wait for a file event (`fs.watch`: FSEvents on macOS, inotify on Linux) run last and one file at a time
// (vitest.config.ts), since the rest of the suite's writes make a busy macOS fseventsd slow or drop events (SHIP-13.10).
// Each such wait is one of two kinds:
// - an arrival check: only that the change is reported. It waits ARRIVAL_MS, as fseventsd can take over a second.
//   One that a busy fseventsd was seen to drop makes the change again until it is reported (store watch.test).
// - a speed budget: a product promise, such as a live change within two seconds (SHIP-11). It keeps its budget.
// When either fails, `diagnosed` adds what a fresh watcher sees, so a dropping fseventsd reads as the system's state.

/** How long an arrival check waits for a file event. */
export const ARRIVAL_MS = 10_000;

/** The options of a test or suite that makes several arrival checks, outside apps/shipfr's process allowance. */
export const waitsForFileEvents = { timeout: 60_000 } as const;

/** Watches a new folder, writes one file in it, and says how long the event took, or that none came in `ms`. */
async function fileEventCanary(ms = 5_000): Promise<string> {
	const folder = mkdtempSync(join(tmpdir(), "shipfr-canary-"));
	try {
		const seen = new Promise<number>((resolve) => {
			const started = Date.now();
			const done = (took: number): void => {
				clearTimeout(timer);
				watcher.close();
				resolve(took);
			};
			const timer = setTimeout(() => done(Number.POSITIVE_INFINITY), ms);
			const watcher = watch(folder, () => done(Date.now() - started));
			writeFileSync(join(folder, "canary.md"), "canary\n");
		});
		const took = await seen;
		return Number.isFinite(took)
			? `file-event canary: seen after ${took} ms`
			: `file-event canary: not seen in ${ms} ms, so the system is dropping file events (on macOS, fseventsd is busy); not a ShipFR failure`;
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

/** Runs `wait`; when it fails, the error also says what the file-event canary saw. */
export async function diagnosed<T>(wait: () => Promise<T>): Promise<T> {
	try {
		return await wait();
	} catch (error) {
		const canary = await fileEventCanary();
		if (error instanceof Error) {
			error.message = `${error.message} (${canary})`;
			throw error;
		}
		throw new Error(`${String(error)} (${canary})`);
	}
}
