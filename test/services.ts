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
import { join, sep } from "node:path";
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
export interface Service {
	readonly pid: number;
	readonly command: string;
}

/**
 * A process in a listing. On Windows also its parent's pid and when it started (milliseconds since 1601), which a
 * teardown there needs (`descendantsOf`); elsewhere those are null.
 */
export interface Listed extends Service {
	readonly parent: number | null;
	readonly started: number | null;
}

/** The program and arguments that run a PowerShell script, encoded so no quoting reaches it. */
function powershell(script: string): [string, string[]] {
	return [
		"powershell.exe",
		[
			"-NoProfile",
			"-NonInteractive",
			"-EncodedCommand",
			Buffer.from(script, "utf16le").toString("base64"),
		],
	];
}

/**
 * The program and arguments that list the running processes: `<pid> <command line>` lines from `ps` on macOS and
 * Linux; on Windows, which has no `ps`, the node processes from CIM, as `<pid> <parent pid> <start> <command line>`.
 */
export function processListing(platform: NodeJS.Platform): [string, string[]] {
	if (platform !== "win32") return ["ps", ["-A", "-ww", "-o", "pid=", "-o", "args="]];
	return powershell(
		"Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { [long][math]::Floor($_.CreationDate.ToFileTimeUtc() / 10000) } else { 0 }), $_.CommandLine }",
	);
}

/** The processes in a listing `processListing` printed for `platform`. */
export function processesIn(listing: string, platform: NodeJS.Platform): Listed[] {
	const windows = platform === "win32";
	const line = windows ? /^\s*(\d+)\s+(\d+)\s+(\d+) ?(.*)$/ : /^\s*(\d+)\s+(.*)$/;
	const found: Listed[] = [];
	for (const text of listing.split(/\r?\n/)) {
		const match = line.exec(text);
		if (match === null) continue;
		const [pid, parent, started, command] = windows
			? match.slice(1)
			: [match[1], undefined, undefined, match[2]];
		found.push({
			pid: Number(pid),
			parent: parent === undefined ? null : Number(parent),
			started: started === undefined || started === "0" ? null : Number(started),
			command: command ?? "",
		});
	}
	return found;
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

/** The processes now running, as `processListing` lists them on this platform. */
function processesNow(): Listed[] {
	const [program, args] = processListing(process.platform);
	const listing = execFileSync(program, args, { encoding: "utf8", windowsHide: true });
	return processesIn(listing, process.platform);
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

/** Whether `pid` is now a service of this checkout (a pid in a stale lock may have gone to another process). */
function isOurService(pid: number): boolean {
	try {
		if (process.platform === "win32")
			return runningServices().some((service) => service.pid === pid);
		const command = execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
			encoding: "utf8",
		});
		return isService(command.trim(), app, process.platform);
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
 * waited for, up to `ms`. Windows can't tell another process's environment, so there the other ones are every service
 * this test worker started, directly or through processes still running: a worker runs one test file, a test at a
 * time, and its teardown is for that test's machines.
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
	// run's end check catches anything left. On Windows a start that lost the race to a service whose starter has
	// exited is in no file and no longer this worker's: the end check catches it if it is still running then.
	let listed: Listed[] | null = null;
	try {
		listed = processesNow();
	} catch {
		// The files' pids alone.
	}
	const ours = listed?.filter((service) => isService(service.command, app, process.platform));
	if (process.platform === "win32" && listed !== null) {
		const started = descendantsOf(process.pid, listed);
		for (const service of ours ?? []) if (started.has(service.pid)) pids.add(service.pid);
	} else {
		for (const service of ours ?? []) {
			if (dataFolderOf(service.pid) === dataFolder) pids.add(service.pid);
		}
	}
	// On Windows the listing just read tells which pids are services; elsewhere `ps` asks for each.
	const isOurs = (pid: number): boolean =>
		process.platform === "win32" && ours !== undefined
			? ours.some((service) => service.pid === pid)
			: isOurService(pid);
	await Promise.all([...pids].filter((pid) => alive(pid) && isOurs(pid)).map((pid) => stop(pid)));
}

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
			rmSync(folder, { recursive: true, force: true });
		}
	};
}
