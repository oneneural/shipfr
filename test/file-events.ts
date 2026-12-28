import { mkdtempSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { removeFolder } from "./temp.ts";

// Tests that wait for a file event (`fs.watch`: FSEvents on macOS, inotify on Linux) run last and one file at a time
// (vitest.config.ts), since the rest of the suite's writes make a busy macOS fseventsd slow or drop events (SHIP-13.10).
// Each such wait is one of two kinds:
// - an arrival check: only that the change is reported. It waits ARRIVAL_MS, as fseventsd can take over a second.
//   As fseventsd can also drop an event for good, store watch.test makes a change again until it is reported.
// - a speed budget: a product promise, such as a live change within two seconds (SHIP-11). It keeps its budget, and
//   takes the documented 5 s only on evidence that the system was late: the service's log says its stat check found
//   the change (the event was dropped; SHIP-13.11), or a `witness` in the test saw the system announce it late, and
//   ShipFR still showed it within the budget of that announcement (apps/shipfr test/service-harness.ts `liveChange`).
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
		await removeFolder(folder);
	}
}

/** A test's own watcher on a folder and every folder in it: when the system announced a change to each file. */
export interface Witness {
	/** When the system first announced a change to a file named `name` at or after `since` (ms), or null. */
	announced(name: string, since: number): number | null;
	close(): void;
}

/**
 * Watches `folder` as ShipFR does, with a stream of the test's own. A busy macOS fseventsd announces changes seconds
 * late to every watcher, so when the witness heard a change late, ShipFR could not have heard it sooner.
 */
export function witness(folder: string): Witness {
	const heard: { at: number; name: string }[] = [];
	const watcher = watch(folder, { recursive: true }, (_event, name) => {
		if (name !== null) heard.push({ at: Date.now(), name: basename(name) });
	});
	return {
		announced: (name, since) => heard.find((e) => e.name === name && e.at >= since)?.at ?? null,
		close: () => watcher.close(),
	};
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
