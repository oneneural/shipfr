import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { end, type Listed, noted, processesIn, processesNow, startedBy } from "./processes.ts";
import { removeFolder } from "./temp.ts";

// A ShipFR service a test starts runs on its own (detached, stopping only after 30 minutes idle), so a test that fails
// or times out before stopping it leaves it running after the run, its temporary folder gone (SHIP-280). Two things
// stop that:
// - `stopServices` stops every service of test machines' data folders, whoever started it (a test, `shipfr open`, or
//   an MCP server that started it on its own), one still starting that no lock names yet included; apps/shipfr's
//   harness calls it once for a test's machines after the test, and once for all the file's machines after the file,
//   for a test still running past its timeout.
// - this file is the run's Vitest globalSetup: at the end of the run it stops any service of this checkout the run
//   started that still runs, names each with the test that made its machine, and fails the run.

/** This checkout's root: only a service started from its binary (or a test entry beside it) is the run's. */
const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const app = join(root, "apps", "shipfr");

/** The variable naming the run's log of test machines, set by `setup` and read by the workers it starts. */
const MACHINE_LOG = "SHIPFR_TEST_MACHINE_LOG";

/** A ShipFR service process of this checkout: `<node> <this checkout's apps/shipfr entry> service start --foreground`. */
export interface Service {
	readonly pid: number;
	readonly command: string;
}

/** The services of the checkout at `checkoutApp` (its apps/shipfr) in a listing `processListing` printed. */
export function servicesIn(
	listing: string,
	checkoutApp: string,
	platform: NodeJS.Platform,
): Service[] {
	return processesIn(listing, platform)
		.filter((listed) => isService(listed.command, checkoutApp, platform))
		.map(({ pid, command }) => ({ pid, command }));
}

/**
 * The processes `root` started, directly or through processes still running, in a Windows listing. Windows keeps a
 * process's parent pid after that parent exits, for another process to take, so a process counts only when it started
 * after the parent it names.
 */
export function descendantsOf(root: number, processes: readonly Listed[]): Set<number> {
	const byPid = new Map(processes.map((listed) => [listed.pid, listed]));
	const found = new Set<number>();
	const parents = [root];
	for (let parent = parents.pop(); parent !== undefined; parent = parents.pop()) {
		const since = byPid.get(parent)?.started ?? null;
		for (const listed of processes) {
			if (listed.parent !== parent || listed.pid === root || found.has(listed.pid)) continue;
			if (since !== null && (listed.started === null || listed.started < since)) continue;
			found.add(listed.pid);
			parents.push(listed.pid);
		}
	}
	return found;
}

/**
 * Whether a command line runs `service start --foreground` from an entry in `checkoutApp`: after a space, or after
 * the quote Windows puts around a path with a space, and on Windows in any case with `\\` between folders.
 */
export function isService(
	command: string,
	checkoutApp: string,
	platform: NodeJS.Platform,
): boolean {
	const windows = platform === "win32";
	const text = windows ? command.toLowerCase() : command;
	const entry = windows ? `${checkoutApp.toLowerCase()}\\` : `${checkoutApp}/`;
	return (
		(text.includes(` ${entry}`) || text.includes(`"${entry}`)) &&
		text.includes(" service start --foreground")
	);
}

/** Every service of this checkout now running. */
export function runningServices(): Service[] {
	return processesNow().filter((listed) => isService(listed.command, app, process.platform));
}

/** The pid of the process that started `pid`, or null when it no longer runs: `ps` or, on Windows, CIM. */
export function parentOf(pid: number): number | null {
	if (process.platform === "win32") {
		return processesNow().find((listed) => listed.pid === pid)?.parent ?? null;
	}
	const parent = execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], {
		encoding: "utf8",
	}).trim();
	return parent === "" ? null : Number(parent);
}

/** The process with this pid as `ps` lists it on macOS and Linux, or none when it is gone. */
function listedAlone(pid: number): Listed[] {
	try {
		const command = execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
			encoding: "utf8",
		});
		return [{ pid, parent: null, started: null, command: command.trim() }];
	} catch {
		return [];
	}
}

/** The pid a service file names and when its service started, or null when it is missing or not (yet) readable. */
function namedIn(path: string): { readonly pid: number; readonly at: number } | null {
	try {
		const { pid, started_at } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		return typeof pid === "number" ? { pid, at: Date.parse(String(started_at)) } : null;
	} catch {
		return null;
	}
}

/** How `stopServices` reads and judges the process list; tests count the reads and fake the platform. */
export interface StopOptions {
	/** How long a lock still being written is waited for. */
	readonly ms?: number;
	/** Reads the running processes, as `processListing` lists them. */
	readonly list?: () => Listed[];
	/** The platform whose rules find a folder's services. */
	readonly platform?: NodeJS.Platform;
}

/**
 * Stops every service of this checkout for the data folders, however it was started: those a folder's service lock or
 * record names, and every other one whose SHIPFR_HOME is one of the folders. A lock still being written (a start under
 * way) is waited for, up to `ms`. Windows can't tell another process's environment, so there the other ones are every
 * service this test worker started, directly or through processes still running: a worker runs one test file, a test
 * at a time, and its teardown is for that test's machines.
 *
 * A pid in a lock or record that a killed service left may be another process's by now, another test's service even
 * (SHIP-739): it counts only for a service whose SHIPFR_HOME is one of the folders, and on Windows for one that had
 * started by the time the file gives.
 *
 * The process list is read once for all the folders: on Windows each read is a PowerShell process, so a file's
 * afterAll over 30 machines makes one, not 30.
 *
 * The lock names only the service that won it. Two MCP servers connecting at once each start one when neither finds
 * a lock yet; the loser exits once it sees the winner, but it can still be booting when the test ends. Stopped by its
 * name alone, the winner would leave the lock free for that loser, which then takes it and runs on.
 */
export async function stopServices(
	dataFolders: string | readonly string[],
	{ ms = 5_000, list = processesNow, platform = process.platform }: StopOptions = {},
): Promise<void> {
	const folders = typeof dataFolders === "string" ? [dataFolders] : dataFolders;
	const deadline = Date.now() + ms;
	const named = new Map<number, number>();
	for (const dataFolder of folders) {
		const folder = join(dataFolder, "service");
		const lock = join(folder, "service.lock");
		while (existsSync(lock) && namedIn(lock) === null && Date.now() < deadline) await sleep(25);
		for (const by of [namedIn(lock), namedIn(join(folder, "service.json"))]) {
			if (by !== null) named.set(by.pid, by.at);
		}
	}
	const windows = platform === "win32";
	// A process list that can't be read now (ENOMEM or EAGAIN on a loaded machine) leaves the pids the files name, each
	// asked of `ps` alone (on macOS and Linux), so the harness goes on to its next machine; the run's end check catches
	// anything left. On Windows a start that lost the race to a service whose starter has exited is in no file and no
	// longer this worker's: the end check catches it if it is still running then.
	let listed: Listed[];
	try {
		listed = list();
	} catch {
		listed = windows ? [] : [...named.keys()].flatMap(listedAlone);
	}
	const mine = windows ? descendantsOf(process.pid, listed) : new Set<number>();
	const wanted = new Set(folders);
	const theirs = (service: Listed): boolean => {
		if (windows) return mine.has(service.pid) || startedBy(service, named.get(service.pid) ?? 0);
		const data = dataFolderOf(service.pid);
		return data === null ? named.has(service.pid) : wanted.has(data);
	};
	const ours = listed.filter((service) => isService(service.command, app, platform));
	await Promise.all(ours.filter(theirs).map(({ pid }) => stop(pid)));
}

/** Stops a service just seen in the process list: asked first, so it removes its record and lock. */
const stop = (pid: number): Promise<void> => end(noted(pid), { ask: true, seen: true });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Notes that the test now running made a machine at `folder`, so a service left there can be named after it. */
export function logMachine(folder: string, test: string): void {
	const log = process.env[MACHINE_LOG];
	if (log !== undefined && log !== "") appendFileSync(log, `${JSON.stringify({ folder, test })}\n`);
}

/** The data folder a service runs for: its SHIPFR_HOME, or null where it can't be read, as on Windows. */
function dataFolderOf(pid: number): string | null {
	if (process.platform === "win32") return null;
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
		if (dataFolder === folder || dataFolder.startsWith(`${folder}${sep}`)) return test;
	}
	return "a test outside the machine log";
}

/** The services of this checkout now running, or null when the process list can't be read: never a failed setup. */
function servicesNow(): Service[] | null {
	try {
		return runningServices();
	} catch {
		return null;
	}
}

/**
 * Vitest globalSetup: notes the services already running (another run's), and returns the end-of-run check. A
 * process list that can't be read, at the start or the end, leaves the check out rather than failing the run: the
 * harness still stops each machine's services by their files.
 */
export function setup(): () => Promise<void> {
	const before = servicesNow();
	const folder = mkdtempSync(join(tmpdir(), "shipfr-test-run-"));
	const log = join(folder, "machines.log");
	process.env[MACHINE_LOG] = log;
	return async () => {
		try {
			const after = before === null ? null : servicesNow();
			if (before === null || after === null) return;
			const started = new Set(before.map((service) => service.pid));
			const left = after.filter((service) => !started.has(service.pid));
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
			await removeFolder(folder);
		}
	};
}
