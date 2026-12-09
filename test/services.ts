import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// A ShipFR service a test starts runs on its own (detached, stopping only after 30 minutes idle), so a test that fails
// or times out before stopping it leaves it running after the run, its temporary folder gone (SHIP-280). Two things
// stop that:
// - `stopServices` stops every service of one test machine's data folder, whoever started it (a test, `shipfr open`, or
//   an MCP server that started it on its own), one still starting that no lock names yet included; apps/shipfr's
//   harness calls it for every machine after each test and again after each file, for a test still running past its
//   timeout.
// - this file is the run's Vitest globalSetup: at the end of the run it stops any service of this checkout the run
//   started that still runs, names each with the test that made its machine, and fails the run.

/** This checkout's root: only a service started from its binary (or a test entry beside it) is the run's. */
const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const app = join(root, "apps", "shipfr");

/** The variable naming the run's log of test machines, set by `setup` and read by the workers it starts. */
const MACHINE_LOG = "SHIPFR_TEST_MACHINE_LOG";

/** A ShipFR service process of this checkout: `<node> <this checkout's apps/shipfr entry> service start --foreground`. */
interface Service {
	readonly pid: number;
	readonly command: string;
}

/** Every service of this checkout now running. */
function services(): Service[] {
	const listing = execFileSync("ps", ["-A", "-ww", "-o", "pid=", "-o", "args="], {
		encoding: "utf8",
	});
	const found: Service[] = [];
	for (const line of listing.split("\n")) {
		const match = /^\s*(\d+)\s+(.*)$/.exec(line);
		if (match === null) continue;
		const [, pid, command] = match;
		if (pid !== undefined && command !== undefined && isService(command)) {
			found.push({ pid: Number(pid), command });
		}
	}
	return found;
}

function isService(command: string): boolean {
	return command.includes(` ${app}/`) && command.includes(" service start --foreground");
}

/** Whether `pid` is now a service of this checkout (a pid in a stale lock may have gone to another process). */
function isOurService(pid: number): boolean {
	try {
		const command = execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
			encoding: "utf8",
		});
		return isService(command.trim());
	} catch {
		return false;
	}
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Stops a service: SIGTERM (it removes its record and lock), then SIGKILL if it is still running after `ms`, and waits
 * up to `ms` more for it to be gone.
 */
async function stop(pid: number, ms = 5_000): Promise<void> {
	try {
		process.kill(pid, "SIGTERM");
	} catch {
		return;
	}
	const deadline = Date.now() + ms;
	while (alive(pid) && Date.now() < deadline) await sleep(25);
	if (alive(pid)) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// It exited just now.
		}
		const killed = Date.now() + ms;
		while (alive(pid) && Date.now() < killed) await sleep(25);
	}
}

/** The pid a service file names, or null when it is missing or not (yet) readable. */
function pidIn(path: string): number | null {
	try {
		const { pid } = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown };
		return typeof pid === "number" ? pid : null;
	} catch {
		return null;
	}
}

/**
 * Stops every service of this checkout for the data folder, however it was started: those its service lock or record
 * names, and every other one whose SHIPFR_HOME is the folder. A lock still being written (a start under way) is
 * waited for, up to `ms`.
 *
 * The lock names only the service that won it. Two MCP servers connecting at once each start one when neither finds
 * a lock yet; the loser exits once it sees the winner, but it can still be booting when the test ends. Stopped by its
 * name alone, the winner would leave the lock free for that loser, which then takes it and runs on.
 */
export async function stopServices(dataFolder: string, ms = 5_000): Promise<void> {
	const folder = join(dataFolder, "service");
	const lock = join(folder, "service.lock");
	const deadline = Date.now() + ms;
	while (existsSync(lock) && pidIn(lock) === null && Date.now() < deadline) await sleep(25);
	const pids = new Set(
		[pidIn(lock), pidIn(join(folder, "service.json"))].filter((pid) => pid !== null),
	);
	// A process list that can't be read now (ENOMEM or EAGAIN on a loaded machine) leaves the pids the files name, each
	// still checked as this checkout's service before it is stopped, so the harness goes on to its next machine; the
	// run's end check catches anything left.
	let listed: Service[] = [];
	try {
		listed = services();
	} catch {
		// The files' pids alone.
	}
	for (const service of listed) {
		if (dataFolderOf(service.pid) === dataFolder) pids.add(service.pid);
	}
	await Promise.all(
		[...pids].filter((pid) => alive(pid) && isOurService(pid)).map((pid) => stop(pid)),
	);
}

/** Notes that the test now running made a machine at `folder`, so a service left there can be named after it. */
export function logMachine(folder: string, test: string): void {
	const log = process.env[MACHINE_LOG];
	if (log !== undefined && log !== "") appendFileSync(log, `${JSON.stringify({ folder, test })}\n`);
}

/** The data folder a service runs for: its SHIPFR_HOME, or failing that its working folder (where it is started). */
function dataFolderOf(pid: number): string | null {
	try {
		if (process.platform === "linux") {
			const environ = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
			const home = environ.find((entry) => entry.startsWith("SHIPFR_HOME="));
			return home === undefined ? null : home.slice("SHIPFR_HOME=".length);
		}
		const command = execFileSync("ps", ["-E", "-ww", "-o", "command=", "-p", String(pid)], {
			encoding: "utf8",
		});
		return /(?:^|\s)SHIPFR_HOME=(\S+)/.exec(command)?.[1] ?? null;
	} catch {
		return null;
	}
}

/** The test that made the machine a data folder belongs to, from the run's machine log. */
function testOf(dataFolder: string | null, log: string): string {
	if (dataFolder === null || !existsSync(log)) return "an unknown test";
	const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
	for (const line of lines) {
		const { folder, test } = JSON.parse(line) as { folder: string; test: string };
		if (dataFolder === folder || dataFolder.startsWith(`${folder}/`)) return test;
	}
	return "a test outside the machine log";
}

/** Vitest globalSetup: notes the services already running (another run's), and returns the end-of-run check. */
export function setup(): () => Promise<void> {
	const before = new Set(services().map((service) => service.pid));
	const folder = mkdtempSync(join(tmpdir(), "shipfr-test-run-"));
	const log = join(folder, "machines.log");
	process.env[MACHINE_LOG] = log;
	return async () => {
		try {
			const left = services().filter((service) => !before.has(service.pid));
			if (left.length === 0) return;
			const named = left.map((service) => {
				const data = dataFolderOf(service.pid);
				return `- pid ${service.pid}, started by ${testOf(data, log)} (data folder ${data ?? "unknown"}): ${service.command}`;
			});
			for (const service of left) await stop(service.pid);
			throw new Error(
				`The run left ${left.length} ShipFR service${left.length === 1 ? "" : "s"} running (now stopped). Every test stops the services it starts (apps/shipfr test/harness.ts):\n${named.join("\n")}`,
			);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	};
}
