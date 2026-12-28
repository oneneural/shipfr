import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// The processes a test meets by their ids. An id is a process's own only while that process runs: afterwards the system
// gives it to another, Windows within seconds. A test that kept the id of an ended process then took a stranger for it:
// a lock whose owner should be gone was held (SHIP-748), and a teardown ended a test worker (SHIP-739). So:
// - a test that needs an id nobody has takes `NO_PROCESS`, never an ended process's;
// - a test that ends a process it isn't the parent of notes it while it runs (`noted`), and ends it with `end`, which
//   does nothing once the id is another's. A child it started itself has `child.kill`, which knows its own child.

/**
 * An id no process has, at any time: above every id Linux (at most 4194304), macOS (99999) and Windows (multiples of 4
 * from a table of at most 16 million) give out, and still one that `process.kill` takes.
 */
export const NO_PROCESS = 2_147_483_640;

/**
 * A process in a listing. On Windows also its parent's pid and when it started (milliseconds since 1601), which a
 * teardown there needs (`descendantsOf`); elsewhere those are null.
 */
export interface Listed {
	readonly pid: number;
	readonly command: string;
	readonly parent: number | null;
	readonly started: number | null;
}

/** The program and arguments that run a PowerShell script, encoded so no quoting reaches it. */
function powershell(script: string): [string, string[]] {
	// No progress records: they would reach the run's log as CLIXML ("Preparing modules for first use").
	const quiet = `$ProgressPreference = 'SilentlyContinue'; ${script}`;
	return [
		"powershell.exe",
		[
			"-NoProfile",
			"-NonInteractive",
			"-EncodedCommand",
			Buffer.from(quiet, "utf16le").toString("base64"),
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

/** The processes now running, as `processListing` lists them on this platform. */
export function processesNow(): Listed[] {
	const [program, args] = processListing(process.platform);
	// Its standard error is kept, not passed on, so nothing the listing prints reaches the run's report.
	const listing = execFileSync(program, args, {
		encoding: "utf8",
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
		// A listing that hangs fails (and the check is left out), never holding the run open.
		timeout: 60_000,
		// Windows PowerShell 5.1 started from PowerShell 7 (the workflow's shell) would inherit 7's module path and fail
		// to load its own CIM cmdlets: without it, 5.1 uses its own.
		env: Object.fromEntries(
			Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"),
		),
	});
	return processesIn(listing, process.platform);
}

/** Whether a process has this id now, whichever it is. */
export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** A running process as a test noted it: what tells it from a later one with its id. */
export interface Noted {
	readonly pid: number;
	/** When it was noted. It had started by then, so on Windows a process that started later isn't it. */
	readonly at: number;
	/** When it started, as the system says it; null on Windows, where asking takes a PowerShell process. */
	readonly start: string | null;
}

/** Notes the process with this id, which runs now. */
export function noted(pid: number): Noted {
	return { pid, at: Date.now(), start: startOf(pid) };
}

/** When a process started, in the system's own words, the same at every read; null when it is gone, and on Windows. */
function startOf(pid: number): string | null {
	try {
		if (process.platform === "win32") return null;
		if (process.platform === "linux") {
			// Field 22, in clock ticks since the boot. The second, the program's name, may hold spaces and parentheses.
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
		}
		const start = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
		return start.trim() || null;
	} catch {
		return null;
	}
}

/** Milliseconds from 1601, which Windows counts from, to 1970. */
const SINCE_1601 = 11_644_473_600_000;

/** Whether a process in a Windows listing had started at `at` (milliseconds since 1970), so it is the one noted then. */
export function startedBy(listed: Listed | undefined, at: number): boolean {
	const started = listed?.started ?? null;
	return started !== null && started - SINCE_1601 <= at;
}

/**
 * Whether the noted process still runs: its id is in use, and by the process that had it then. On Windows that reads
 * the process list, and only when the id is in use; `platform` and `list` fake it elsewhere.
 */
export function stillRuns(
	{ pid, at, start }: Noted,
	{
		platform = process.platform,
		list = processesNow,
	}: { readonly platform?: NodeJS.Platform; readonly list?: () => Listed[] } = {},
): boolean {
	if (!alive(pid)) return false;
	if (platform !== "win32") return start !== null && startOf(pid) === start;
	return startedBy(
		list().find((listed) => listed.pid === pid),
		at,
	);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Ends the noted process and waits up to `ms` for it to be gone; does nothing once it has ended, whoever has its id. With
 * `ask` it gets SIGTERM and `ms` first (a service then removes its record and lock), and SIGKILL only if it still runs.
 * `seen`: the caller has just read it in the process list, which on Windows isn't read again for it. When that list can't
 * be read, nobody can tell whose id it is, and the process is left alone: the run's end check finds a service left behind.
 * `list` and `platform` fake it.
 */
export async function end(
	target: Noted,
	{
		ask = false,
		seen = false,
		ms = 5_000,
		platform = process.platform,
		list = processesNow,
	}: {
		readonly ask?: boolean;
		readonly seen?: boolean;
		readonly ms?: number;
		readonly platform?: NodeJS.Platform;
		readonly list?: () => Listed[];
	} = {},
): Promise<void> {
	let known = seen;
	for (const signal of ask ? (["SIGTERM", "SIGKILL"] as const) : (["SIGKILL"] as const)) {
		try {
			if (!known && !stillRuns(target, { platform, list })) return;
		} catch {
			return;
		}
		known = false;
		try {
			process.kill(target.pid, signal);
		} catch {
			// It exited just now.
			return;
		}
		const deadline = Date.now() + ms;
		while (alive(target.pid) && Date.now() < deadline) await sleep(25);
	}
}
