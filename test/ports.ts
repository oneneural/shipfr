import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";

// Every test listener in the workspace takes its port from here, so no two pickers share ports without knowing.
// ShipFR's test ports are 4300 to 4399 (HERDR.md, founder 2026-11-29):
// - 4300 to 4389: every listener whose port doesn't matter, one block per Vitest worker (`SHIPFR_TEST_PORTS` moves
//   them, so each checkout on a shared machine can have its own);
// - 4390: the smoke test's service (apps/shipfr/scripts/smoke.ts), its own process (SHIPFR_SMOKE_PORT moves it);
// - 4391 to 4398: tests about `--port` itself (`PORT_FLAG_PORTS`), and no other test;
// - 4399: never bound (`DEAD_PORT`), a port nothing listens on.
// A port is never probed and then bound: the listener itself binds it, and a port found taken (another suite on the
// machine, a service of an earlier test still closing) or refused (EACCES: Windows reserves ranges of ports for
// Hyper-V, WSL and Docker, and refuses a bind there) moves it to the next one.

/** A port nothing listens on: never bound by any test, and the smoke test's dead registry. */
export const DEAD_PORT = 4399;

/** The ports of tests about `--port` itself, used by no other test. */
export const PORT_FLAG_PORTS: readonly number[] = range(4391, 4398);

/** The shared ports when `SHIPFR_TEST_PORTS` doesn't name others. */
const DEFAULT_SHARED = "4300-4389";

/**
 * The shared ports `SHIPFR_TEST_PORTS` names, as `<first>-<last>` (`4520-4539`), or the default block. A value that
 * isn't such a range, or that takes in a port kept for something else, throws, so a typo can't move a run onto the
 * founder's service or another project's ports unnoticed.
 */
export function sharedPorts(text: string | undefined = process.env.SHIPFR_TEST_PORTS): number[] {
	const value = text === undefined || text.trim() === "" ? DEFAULT_SHARED : text.trim();
	const match = /^(\d{1,5})-(\d{1,5})$/.exec(value);
	const first = Number(match?.[1]);
	const last = Number(match?.[2]);
	if (match === null || first < 1024 || last > 65535 || first > last) {
		throw new Error(
			`SHIPFR_TEST_PORTS is ${JSON.stringify(text)}, not a range of ports such as 4520-4539 (from 1024 to 65535).`,
		);
	}
	const ports = range(first, last);
	const kept = ports.filter((port) => port === DEAD_PORT || PORT_FLAG_PORTS.includes(port));
	if (kept.length > 0) {
		throw new Error(
			`SHIPFR_TEST_PORTS takes in ${kept.join(", ")}, kept for the --port tests and the port nothing listens on (4391 to 4399).`,
		);
	}
	return ports;
}

const SHARED: readonly number[] = sharedPorts();

// Vitest numbers its workers 1 to maxWorkers across every project of the run, and a worker runs one test file at a
// time, so each worker's block is its own. More workers than cores, or than ports, wrap onto a block in use, and the
// retry below copes with that.
const capped = Number(process.env.SHIPFR_TEST_WORKERS);
const workers = Math.max(
	1,
	Math.min(Number.isInteger(capped) && capped > 0 ? capped : availableParallelism(), SHARED.length),
);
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
	const at = Math.floor(Math.random() * block.length);
	return [
		...block.slice(at),
		...block.slice(0, at),
		...SHARED.slice(first + size),
		...SHARED.slice(0, first),
	];
}

/**
 * Whether a failure to listen means the port can't be had here, so the next one is tried: taken (EADDRINUSE), or
 * refused (EACCES, a port in a range Windows reserves). Takes the error, or text that quotes it: a message, a log, a
 * `--json` envelope (`listen EACCES: permission denied 127.0.0.1:4312`).
 */
export function portRefused(failure: unknown): boolean {
	if (typeof failure === "string") return /\blisten (EADDRINUSE|EACCES)\b/.test(failure);
	if (typeof failure !== "object" || failure === null) return false;
	const { code, message } = failure as { code?: unknown; message?: unknown };
	return code === "EADDRINUSE" || code === "EACCES" || portRefused(message);
}

/**
 * Why port 1 can't show a refused port here, if it can't: Windows and macOS refuse no low port, root may bind it, and
 * a Linux whose unprivileged ports start at 1 lets anyone.
 */
export function lowPortWhy(): string | undefined {
	if (process.platform === "win32")
		return "Windows refuses no low port, and its excluded ranges differ per machine";
	if (process.getuid?.() === 0) return "root may listen on any port";
	if (process.platform === "darwin") return "macOS lets every user listen on a low port";
	if (process.platform !== "linux") return undefined;
	try {
		const start = Number(readFileSync("/proc/sys/net/ipv4/ip_unprivileged_port_start", "utf8"));
		return start <= 1 ? "this Linux lets every user listen on port 1" : undefined;
	} catch {
		return undefined;
	}
}

/** The ranges `netsh interface ipv4 show excludedportrange protocol=tcp` lists, as `[start, end]`, in its order. */
export function excludedRanges(netsh: string): [number, number][] {
	const ranges: [number, number][] = [];
	for (const line of netsh.split(/\r?\n/)) {
		const range = /^\s*(\d+)\s+(\d+)\b/.exec(line);
		if (range) ranges.push([Number(range[1]), Number(range[2])]);
	}
	return ranges;
}

/**
 * A port in one of this Windows' excluded ranges, where a listen is refused (EACCES), or why there is none: only
 * Windows has them, and a machine may exclude no range. `netsh` lists them; its words may be in the system's language,
 * but its numbers are not. The first port of the widest range from 1024 up is taken.
 */
export function excludedPort(
	platform: NodeJS.Platform = process.platform,
	list: () => string = netshExclusions,
): { readonly port: number } | { readonly why: string } {
	if (platform !== "win32") return { why: "only Windows excludes ranges of ports" };
	let text: string;
	try {
		text = list();
	} catch (error) {
		const first = String((error as Error).message).split(/\r?\n/)[0];
		return { why: `netsh could not list the excluded port ranges (${first})` };
	}
	const ranges = excludedRanges(text).filter(([start]) => start >= 1024);
	const widest = ranges.sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];
	return widest === undefined
		? { why: "this Windows excludes no port range" }
		: { port: widest[0] };
}

function netshExclusions(): string {
	return execFileSync("netsh", ["interface", "ipv4", "show", "excludedportrange", "protocol=tcp"], {
		encoding: "utf8",
		windowsHide: true,
		timeout: 10_000,
	});
}

/**
 * Whether a ShipFR service's refusal to start, by its `details.reason`, means the port can't be had here: taken
 * (`port_in_use`), or refused by the system (`port_reserved`: EACCES, a port in a range Windows reserves), whose message
 * no longer quotes the system's words.
 */
export function portUnavailable(reason: unknown): boolean {
	return reason === "port_in_use" || reason === "port_reserved";
}

/**
 * Binds a listener on the first of `ports` that isn't taken or refused. `bind` binds `port` itself and resolves
 * `undefined` when the port was taken (EADDRINUSE); a failure it throws moves on to the next port when `portRefused`
 * says the port can't be had (EACCES included), and is thrown as it is otherwise.
 */
export async function bindTestPort<T>(
	bind: (port: number) => Promise<T | undefined>,
	ports: readonly number[] = testPorts(),
): Promise<T> {
	let refused: unknown;
	for (const port of ports) {
		try {
			const bound = await bind(port);
			if (bound !== undefined) return bound;
		} catch (error) {
			if (!portRefused(error)) throw error;
			refused = error;
		}
	}
	throw new Error(`every test port was taken or refused: ${ports[0]} to ${ports.at(-1)}`, {
		cause: refused,
	});
}

function range(from: number, to: number): number[] {
	return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
