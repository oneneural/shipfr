import { availableParallelism } from "node:os";

// Every test listener in the workspace takes its port from here, so no two pickers share ports without knowing.
// ShipFR's test ports are 4300 to 4399 (HERDR.md, founder 2026-11-29):
// - 4300 to 4389: every listener whose port doesn't matter, one block per Vitest worker;
// - 4390: the smoke test's service (apps/shipfr/scripts/smoke.ts), its own process (SHIPFR_SMOKE_PORT moves it);
// - 4391 to 4398: tests about `--port` itself (`PORT_FLAG_PORTS`), and no other test;
// - 4399: never bound (`DEAD_PORT`), a port nothing listens on.
// A port is never probed and then bound: the listener itself binds it, and a port found taken (another suite on the
// machine, a service of an earlier test still closing) moves it to the next one.

/** A port nothing listens on: never bound by any test, and the smoke test's dead registry. */
export const DEAD_PORT = 4399;

/** The ports of tests about `--port` itself, used by no other test. */
export const PORT_FLAG_PORTS: readonly number[] = range(4391, 4398);

const SHARED: readonly number[] = range(4300, 4389);

// Vitest numbers its workers 1 to maxWorkers across every project of the run, and a worker runs one test file at a
// time, so each worker's block is its own. More workers than cores wrap onto a block in use, and the retry below
// copes with that.
const workers = Math.max(1, availableParallelism());
const size = Math.max(1, Math.floor(SHARED.length / workers));
const first = ((Number(process.env.VITEST_POOL_ID ?? "1") - 1) % workers) * size;

/**
 * The ports to try for one listener, in order: this worker's block from a random point, then every other shared port.
 * A random start, not the next port after the last, keeps a second suite's worker with the same pool ID from walking
 * the same ports in step with this one, where each retry lands on the port the other takes next. (To let the OS pick
 * instead, this would return `[0]`.)
 */
export function testPorts(): readonly number[] {
	const block = SHARED.slice(first, first + size);
	const at = Math.floor(Math.random() * size);
	return [
		...block.slice(at),
		...block.slice(0, at),
		...SHARED.slice(first + size),
		...SHARED.slice(0, first),
	];
}

/**
 * Binds a listener on the first of `ports` that isn't taken. `bind` binds `port` itself and resolves `undefined`
 * only when the port was taken (EADDRINUSE); any other failure it throws.
 */
export async function bindTestPort<T>(
	bind: (port: number) => Promise<T | undefined>,
	ports: readonly number[] = testPorts(),
): Promise<T> {
	for (const port of ports) {
		const bound = await bind(port);
		if (bound !== undefined) return bound;
	}
	throw new Error(`every test port was taken: ${ports[0]} to ${ports.at(-1)}`);
}

function range(from: number, to: number): number[] {
	return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
