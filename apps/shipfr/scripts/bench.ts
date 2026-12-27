// The performance benchmark (SHIP-148): measures the built `shipfr` on the product brief's 19.7 workspace and prints
// each measure beside its budget and the hardware it ran on. It is not part of `pnpm check`: it takes minutes and its
// numbers belong to the machine. docs/performance.md has the budgets, the last results and how to read them.
//
//   pnpm build && pnpm build:web
//   pnpm bench                            # node apps/shipfr/scripts/bench.ts [--runs <n>] [--cli-runs <n>] [--port <n>]
//                                         #   [--after-start-runs <n>] [--long-list-runs <n>] [--home-runs <n>] [--seed <n>]
//                                         #   [--projects <n>] [--issues <n>] [--docs <n>] [--json] [--keep]
//
// It writes the fixture (bench-fixture.ts) in a new temporary HOME and SHIPFR_HOME, so it never touches your data,
// starts its own service on --port (4500 by default; a free port at or after it) and drives the installed Google Chrome
// through playwright-core for the board, the long lists and Home (SHIPFR_BENCH_CHROME names another). Nothing reaches the network. At the end it
// stops its service and removes the folder, unless --keep. The machine should be quiet: it prints the load average at
// the start and the end, and a load above the core count makes every number worse.
import { execFile, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, platform, release, totalmem } from "node:os";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { type Browser, chromium } from "playwright-core";
import {
	DEV_BIN,
	FIXTURE_ARGS,
	type Fixture,
	type FixtureProject,
	fixtureOptions,
	makeFixture,
	writeLongProjects,
} from "./bench-fixture.ts";
import { type HomeRow, homeReport, measureHome } from "./bench-home.ts";
import { type LongListRow, longListReport, measureLongLists } from "./bench-long-list.ts";

const run = promisify(execFile);

const { values } = parseArgs({
	options: {
		...FIXTURE_ARGS,
		runs: { type: "string", default: "50" },
		"cli-runs": { type: "string", default: "20" },
		"after-start-runs": { type: "string", default: "3" },
		"long-list-runs": { type: "string", default: "15" },
		"home-runs": { type: "string", default: "15" },
		port: { type: "string", default: "4500" },
		bin: { type: "string" },
		json: { type: "boolean", default: false },
		keep: { type: "boolean", default: false },
	},
});
const runs = Number(values.runs);
const cliRuns = Number(values["cli-runs"]);
const afterStartRuns = Number(values["after-start-runs"]);
const longListRuns = Number(values["long-list-runs"]);
const homeRuns = Number(values["home-runs"]);
/** The first page after a start is timed fewer times: each time starts a service. */
const HOME_START_RUNS = 5;
const firstPort = Number(values.port);

/**
 * The `shipfr` measured: --bin, else the release bundle `pnpm release:pack` staged (what a person installs: one file,
 * so it starts faster than the tsc build), else the tsc build, with a note.
 */
const RELEASE_BIN = fileURLToPath(new URL("../release/package/dist/bin.js", import.meta.url));
const bin =
	values.bin !== undefined ? resolve(values.bin) : existsSync(RELEASE_BIN) ? RELEASE_BIN : DEV_BIN;

/**
 * The brief's 19.7 budgets: most searches and operations within 200 ms, a useful board within a few seconds; and no
 * request held back more than about 100 ms by the watcher's first looks and checks just after a start (SHIP-148.2).
 */
const OPERATION_MS = 200;
const BOARD_MS = 3000;
const AFTER_START_MS = 100;
/** `shipfr doctor` without --links over the whole fixture, in CPU time (ADR 0034). */
const DOCTOR_CPU_MS = 3000;
/**
 * The service's resident memory budget on the 19.7 fixture (decision-65): idle after a cold start and the board, and
 * loaded, its peak while the benchmark's operations run (at the service and through the CLI).
 */
const IDLE_MB = 400;
const LOADED_MB = 600;
/** How long requests are sent after each start, every how many ms: covers the first looks and the first checks. */
const AFTER_START_FOR_MS = 3000;
const STATUS_EVERY_MS = 5;
const LIST_EVERY_MS = 100;

interface Row {
	readonly group: string;
	readonly name: string;
	readonly samples: readonly number[];
	/** The budget p95 (or `judged`) is held to, in the row's unit; none for a measure without one. */
	readonly budget?: number;
	/** Which sample the budget holds: p95 by default, or the worst of them. */
	readonly judged?: "p95" | "max";
	readonly unit?: "ms" | "MB";
}

const rows: Row[] = [];
const notes: string[] = [];
let longLists: readonly LongListRow[] = [];
let homes: readonly HomeRow[] = [];

function quantile(sorted: readonly number[], q: number): number {
	if (sorted.length === 0) return Number.NaN;
	const at = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
	return sorted[Math.max(0, at)] as number;
}

function stats(samples: readonly number[]): { p50: number; p95: number; max: number } {
	const sorted = [...samples].sort((a, b) => a - b);
	return {
		p50: quantile(sorted, 0.5),
		p95: quantile(sorted, 0.95),
		max: sorted.at(-1) ?? Number.NaN,
	};
}

function progress(text: string): void {
	process.stderr.write(`${text}\n`);
}

// --- the fixture and the service --------------------------------------------------------------------------------------

const options = fixtureOptions(values);
const loadBefore = loadavg();
progress(
	`Writing the fixture (seed ${options.seed}, ${options.projects} projects, ${options.issues} issues, ${options.docs} documents)...`,
);
const fixtureStart = performance.now();
const fixture: Fixture = makeFixture({ ...options, bin });
const fixtureSeconds = (performance.now() - fixtureStart) / 1000;
const project = fixture.projects[0] as FixtureProject;
const issueCount = fixture.projects.reduce((sum, p) => sum + p.issues, 0);
const docCount = fixture.projects.reduce((sum, p) => sum + p.docs.length, 0);
const cwd = fixture.home;

interface Service {
	readonly address: string;
	readonly token: string;
	readonly pid: number;
}

function shipfr(args: readonly string[], where = cwd): { ms: number; stdout: string } {
	const started = performance.now();
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd: where,
		env: fixture.env,
		encoding: "utf8",
		// A whole project's list as JSON is several MB.
		maxBuffer: 256 * 2 ** 20,
	});
	const ms = performance.now() - started;
	if (result.status !== 0) {
		throw new Error(
			`shipfr ${args.join(" ")} failed (${result.status}):\n${result.stdout}${result.stderr}`,
		);
	}
	return { ms, stdout: result.stdout };
}

/** Starts the service on the first free port from --port, as `shipfr open` would on a stopped one. */
function startService(): { ms: number; service: Service } {
	let lastError: unknown;
	for (let port = firstPort; port < firstPort + 20; port++) {
		try {
			const { ms } = shipfr(["service", "start", "--port", String(port)]);
			const record = JSON.parse(
				readFileSync(join(fixture.dataHome, "service", "service.json"), "utf8"),
			) as Service;
			return { ms, service: record };
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError;
}

function stopService(): void {
	spawnSync(process.execPath, [bin, "service", "stop"], { cwd, env: fixture.env });
}

let service: Service | null = null;

function running(): Service {
	if (service === null) throw new Error("The service isn't running.");
	return service;
}

async function call(method: string, input: unknown): Promise<{ ms: number; data: unknown }> {
	const { address, token } = running();
	const started = performance.now();
	const response = await fetch(`${address}/v1/${method}`, {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify(input),
	});
	const outcome = (await response.json()) as { ok: boolean; data?: unknown; error?: unknown };
	const ms = performance.now() - started;
	if (!outcome.ok) throw new Error(`${method} failed: ${JSON.stringify(outcome.error)}`);
	return { ms, data: outcome.data };
}

/** The service's resident memory in MB, from `ps` (macOS and Linux). */
async function rss(pid: number): Promise<number> {
	const { stdout } = await run("ps", ["-o", "rss=", "-p", String(pid)]);
	return Number(stdout.trim()) / 1024;
}

// --- the board ---------------------------------------------------------------------------------------------------------

async function launchChrome(): Promise<Browser | null> {
	const path = process.env.SHIPFR_BENCH_CHROME;
	try {
		return await chromium.launch(
			path === undefined
				? { channel: "chrome", headless: true }
				: { executablePath: path, headless: true },
		);
	} catch (error) {
		notes.push(
			`No board measures: Chrome could not start (${(error as Error).message.split("\n")[0]}).`,
		);
		return null;
	}
}

/** Opens the board in a new browser profile (no cache) from a sign-in link: the ms to the first issue row on screen. */
async function board(browser: Browser, link: string): Promise<number> {
	const context = await browser.newContext();
	try {
		const page = await context.newPage();
		const since = performance.now();
		await page.goto(link);
		await page.locator("[data-issue]").first().waitFor({ state: "visible", timeout: 60_000 });
		return performance.now() - since;
	} finally {
		await context.close();
	}
}

/** A fresh one-time sign-in link to the first project's board, from `shipfr open --no-browser`. */
function open(): { ms: number; url: string } {
	const { ms, stdout } = shipfr(["open", "--no-browser", "--project", project.key, "--json"]);
	return { ms, url: (JSON.parse(stdout) as { data: { url: string } }).data.url };
}

/**
 * A start from a stopped service, as a person makes it: the service starts (`shipfr open` starts it the same way, on
 * --port here), `shipfr open` makes the link, and the board shows in the browser. Cold has no search index (the first
 * search builds it); warm keeps the one the last run left.
 */
async function start(kind: "cold" | "warm", browser: Browser | null): Promise<void> {
	const group = kind === "cold" ? "Cold start (no search index)" : "Warm start (index kept)";
	stopService();
	if (kind === "cold") rmSync(join(fixture.dataHome, "index.sqlite"), { force: true });
	const since = performance.now();
	const started = startService();
	service = started.service;
	rows.push({ group, name: "service start", samples: [started.ms] });
	const opened = open();
	rows.push({ group, name: "shipfr open (the sign-in link)", samples: [opened.ms] });
	if (browser !== null) {
		const page = await board(browser, opened.url);
		rows.push({ group, name: "board: sign-in link to issue rows", samples: [page] });
		rows.push({
			group,
			name: "useful board from a stopped service",
			samples: [performance.now() - since],
			budget: BOARD_MS,
		});
		rows.push({
			group,
			name: "board again, service running",
			samples: [await board(browser, open().url)],
		});
	}
	const search = await call("search", { scope: { cwd, project: project.key }, query: "checkout" });
	rows.push({ group, name: "first search in a project", samples: [search.ms] });
	const all = await call("search", { scope: { cwd }, query: "webhook", all: true });
	rows.push({ group, name: "first workspace search", samples: [all.ms] });
}

/**
 * How long requests wait just after a start (SHIP-148.2): the service starts as `start()` starts it, on the port the
 * last start used, and from the moment its record appears `GET /v1/service` goes out every 5 ms and `listIssues` (the
 * first page of the first project) every 100 ms for 3 s, without waiting for the answers, while the watcher's first
 * looks and checks run. Each request's wait is from when it was sent to its whole answer; the status answers at once
 * when nothing holds the service back.
 */
async function afterStart(): Promise<void> {
	const group = `Just after a start (${afterStartRuns} starts, requests for ${AFTER_START_FOR_MS / 1000} s from the record)`;
	const port = new URL(running().address).port;
	const record = join(fixture.dataHome, "service", "service.json");
	const status: number[] = [];
	const lists: number[] = [];
	for (let n = 0; n < afterStartRuns; n++) {
		stopService();
		const child = spawn(process.execPath, [bin, "service", "start", "--port", port], {
			cwd,
			env: fixture.env,
			stdio: "ignore",
		});
		const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
		let found: Service | null = null;
		const deadline = performance.now() + 60_000;
		while (found === null) {
			if (performance.now() > deadline) throw new Error("The service wrote no record within 60 s.");
			try {
				found = JSON.parse(readFileSync(record, "utf8")) as Service;
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 1));
			}
		}
		service = found;
		const { address, token } = found;
		const waits: Promise<void>[] = [];
		const send = (into: number[], request: () => Promise<Response>): void => {
			const sent = performance.now();
			waits.push(
				request().then(async (response) => {
					await response.arrayBuffer();
					if (!response.ok) throw new Error(`${response.url} answered ${response.status}`);
					into.push(performance.now() - sent);
				}),
			);
		};
		const since = performance.now();
		let lastList = Number.NEGATIVE_INFINITY;
		while (performance.now() - since < AFTER_START_FOR_MS) {
			send(status, () =>
				fetch(`${address}/v1/service`, { headers: { authorization: `Bearer ${token}` } }),
			);
			if (performance.now() - lastList >= LIST_EVERY_MS) {
				lastList = performance.now();
				send(lists, () =>
					fetch(`${address}/v1/listIssues`, {
						method: "POST",
						headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
						body: JSON.stringify({ scope, limit: 50 }),
					}),
				);
			}
			await new Promise((resolve) => setTimeout(resolve, STATUS_EVERY_MS));
		}
		await Promise.all(waits);
		await exited;
	}
	rows.push({
		group,
		name: `GET /v1/service, every ${STATUS_EVERY_MS} ms`,
		samples: status,
		budget: AFTER_START_MS,
		judged: "max",
	});
	rows.push({
		group,
		name: `listIssues (first page), every ${LIST_EVERY_MS} ms`,
		samples: lists,
	});
}

// --- operations ----------------------------------------------------------------------------------------------------------

/** A deterministic sequence of issue numbers in the first project, so runs touch different files. */
function issueNumber(n: number): number {
	return ((n * 7919) % project.issues) + 1;
}

const scope = { cwd, project: project.key };

interface Operation {
	readonly name: string;
	readonly service: (n: number) => Promise<number>;
	readonly cli: (n: number) => readonly string[];
}

const SEARCHES: readonly {
	name: string;
	input: Record<string, unknown>;
	cli: readonly string[];
}[] = [
	{ name: "search: one word", input: { query: "checkout" }, cli: ["checkout"] },
	{ name: "search: two words", input: { query: "session token" }, cli: ["session", "token"] },
	{ name: "search: phrase", input: { query: '"merge conflict"' }, cli: ['"merge conflict"'] },
	{ name: "search: word start", input: { query: "migr" }, cli: ["migr"] },
	{ name: "search: an ID", input: { query: `${project.key}-512` }, cli: [`${project.key}-512`] },
	{
		name: "search: word and filter",
		input: { query: "cache", status: "todo" },
		cli: ["cache", "--status", "todo"],
	},
];

const operations: Operation[] = [
	...SEARCHES.map((s) => ({
		name: s.name,
		service: async () => (await call("search", { scope, ...s.input })).ms,
		cli: () => ["search", ...s.cli, "--project", project.key],
	})),
	{
		name: "search: workspace, one word",
		service: async () => (await call("search", { scope: { cwd }, query: "webhook", all: true })).ms,
		cli: () => ["search", "webhook", "--all"],
	},
	{
		name: "issue show",
		service: async (n) =>
			(await call("showIssue", { scope, ref: `${project.key}-${issueNumber(n)}` })).ms,
		cli: (n) => ["issue", "show", `${project.key}-${issueNumber(n)}`, "--project", project.key],
	},
	{
		name: "issue list: first page (50)",
		service: async () => (await call("listIssues", { scope, limit: 50 })).ms,
		cli: () => ["issue", "list", "--limit", "50", "--project", project.key],
	},
	{
		name: `issue list: whole project (${project.issues})`,
		service: async () => (await call("listIssues", { scope })).ms,
		cli: () => ["issue", "list", "--project", project.key],
	},
	{
		name: "issue create",
		service: async (n) => (await call("createIssue", { scope, title: `Bench issue ${n}` })).ms,
		cli: (n) => ["issue", "create", "--title", `Bench CLI issue ${n}`, "--project", project.key],
	},
	{
		name: "issue edit (title)",
		service: async (n) =>
			(
				await call("editIssue", {
					scope,
					ref: `${project.key}-${issueNumber(n)}`,
					title: `Edited ${n}`,
				})
			).ms,
		cli: (n) => [
			"issue",
			"edit",
			`${project.key}-${issueNumber(n + 500)}`,
			"--title",
			`CLI edited ${n}`,
			"--project",
			project.key,
		],
	},
	{
		name: "issue move (status)",
		service: async (n) =>
			(
				await call("editIssue", {
					scope,
					ref: `${project.key}-${issueNumber(n + 250)}`,
					status: n % 2 === 0 ? "review" : "in_progress",
					// A move out of Done names who made it, as the CLI's SHIPFR_ACTOR does.
					actor: "bench",
				})
			).ms,
		cli: (n) => [
			"issue",
			"move",
			`${project.key}-${issueNumber(n + 750)}`,
			"--to",
			n % 2 === 0 ? "review" : "in_progress",
			"--project",
			project.key,
		],
	},
];

/**
 * The service's peak RSS in MB from now until `stop`. On Linux it is exact: the kernel's high-water mark (VmHWM), reset
 * here through `/proc/<pid>/clear_refs`. Elsewhere it is sampled every 200 ms and on each `sample()`: the CLI's
 * commands run with spawnSync, which holds this process, so the timer can't sample during them.
 */
function peakRss(pid: number): { sample: () => Promise<void>; stop: () => Promise<number> } {
	let exact = false;
	try {
		writeFileSync(`/proc/${pid}/clear_refs`, "5");
		exact = true;
	} catch {
		// Not Linux, or no such file: sampled.
	}
	let peak = 0;
	let sampling = !exact;
	const sample = async (): Promise<void> => {
		if (!exact) peak = Math.max(peak, await rss(pid));
	};
	const sampler = (async () => {
		while (sampling) {
			await sample();
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	})();
	return {
		sample,
		stop: async () => {
			sampling = false;
			await sampler;
			if (exact) {
				const hwm = /VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
				if (hwm !== null) return Number(hwm[1]) / 1024;
			}
			return Math.max(peak, await rss(pid));
		},
	};
}

async function measureService(): Promise<void> {
	for (const operation of operations) {
		progress(`  service: ${operation.name}`);
		for (let n = 0; n < 3; n++) await operation.service(10_000 + n); // warm-up, not counted
		const samples: number[] = [];
		for (let n = 0; n < runs; n++) samples.push(await operation.service(n));
		rows.push({
			group: "At the service (HTTP)",
			name: operation.name,
			samples,
			budget: OPERATION_MS,
		});
	}
}

/**
 * Loaded into a measured `shipfr` (`--import`): at exit it writes the process's own CPU time (user and system, every
 * thread) to stderr, so the benchmark reads what the command cost, not the wall clock.
 */
const CPU_HOOK = `data:text/javascript,${encodeURIComponent(
	'process.on("exit", () => { const u = process.cpuUsage(); process.stderr.write("\\nshipfr-bench-cpu " + (u.user + u.system) / 1000 + "\\n"); });',
)}`;

/**
 * `shipfr doctor` from `from` (the fixture's home: every project): its CPU time in ms. Exit 5 (a problem found) is
 * fine.
 */
function doctorCpu(args: readonly string[], from = cwd): number {
	const result = spawnSync(
		process.execPath,
		["--import", CPU_HOOK, bin, "doctor", ...args, "--json"],
		{
			cwd: from,
			env: fixture.env,
			encoding: "utf8",
			maxBuffer: 256 * 2 ** 20,
		},
	);
	const cpu = /shipfr-bench-cpu ([\d.]+)/.exec(result.stderr);
	if ((result.status !== 0 && result.status !== 5) || cpu === null) {
		throw new Error(`shipfr doctor ${args.join(" ")} failed (${result.status}):\n${result.stderr}`);
	}
	return Number(cpu[1]);
}

/** Doctor's CPU time over the whole fixture (ADR 0034): without --links within its budget; with --links for reading. */
function measureDoctor(): void {
	for (const [name, args, count, budget] of [
		["shipfr doctor, every project (no --links)", [], cliRuns, DOCTOR_CPU_MS],
		["shipfr doctor --links, every project", ["--links"], 3, undefined],
	] as const) {
		progress(`  ${name}`);
		doctorCpu(args); // warm-up
		const samples: number[] = [];
		for (let n = 0; n < count; n++) samples.push(doctorCpu(args));
		rows.push({
			group: "Doctor (CPU time, its own process)",
			name,
			samples,
			...(budget === undefined ? {} : { budget }),
		});
	}
	// A fork reads every record under its .shipfr/ for `project/fork`: the first project, copied and forked.
	const fork = join(fixture.home, "fork", project.key.toLowerCase());
	cpSync(project.path, fork, { recursive: true });
	const forked = spawnSync(process.execPath, [bin, "project", "add", "--fork", "--json"], {
		cwd: fork,
		env: fixture.env,
		encoding: "utf8",
	});
	if (forked.status !== 0)
		throw new Error(`project add --fork failed (${forked.status}):\n${forked.stdout}`);
	const name = `shipfr doctor in a fork of ${project.key} (${project.issues} issues, no --links)`;
	progress(`  ${name}`);
	doctorCpu([], fork); // warm-up
	const samples: number[] = [];
	for (let n = 0; n < cliRuns; n++) samples.push(doctorCpu([], fork));
	rows.push({ group: "Doctor (CPU time, its own process)", name, samples, budget: DOCTOR_CPU_MS });
}

async function measureCli(sample: () => Promise<void>): Promise<void> {
	const floor: number[] = [];
	for (let n = 0; n < cliRuns; n++) floor.push(shipfr(["--version"]).ms);
	rows.push({
		group: "Through the CLI (service running)",
		name: "shipfr --version (Node start, no work)",
		samples: floor,
	});
	for (const operation of operations) {
		progress(`  cli: ${operation.name}`);
		shipfr([...operation.cli(20_000), "--json"]); // warm-up
		const samples: number[] = [];
		for (let n = 0; n < cliRuns; n++) {
			samples.push(shipfr([...operation.cli(1_000 + n), "--json"]).ms);
			await sample(); // between the timed runs, for the memory peak where it is sampled
		}
		rows.push({
			group: "Through the CLI (service running)",
			name: operation.name,
			samples,
			budget: OPERATION_MS,
		});
	}
}

// --- the run ------------------------------------------------------------------------------------------------------------

const version = shipfr(["--version"]).stdout.trim();
let browser: Browser | null = null;
try {
	browser = await launchChrome();
	progress("Cold start...");
	await start("cold", browser);
	await new Promise((resolve) => setTimeout(resolve, 3000));
	const idle = await rss(running().pid);
	const loaded = peakRss(running().pid);
	progress("Operations at the service...");
	await measureService();
	progress("Operations through the CLI...");
	await measureCli(loaded.sample);
	const peak = await loaded.stop();
	const after = await rss(running().pid);
	rows.push({
		group: "Memory (service RSS)",
		name: "idle, after a cold start and the board",
		samples: [idle],
		budget: IDLE_MB,
		unit: "MB",
	});
	rows.push({
		group: "Memory (service RSS)",
		name: "loaded: peak during the operations, at the service and through the CLI",
		samples: [peak],
		budget: LOADED_MB,
		unit: "MB",
	});
	rows.push({
		group: "Memory (service RSS)",
		name: "after every operation",
		samples: [after],
		unit: "MB",
	});
	progress("Warm start...");
	await start("warm", browser);
	progress("Just after a start...");
	await afterStart();
	progress("Doctor...");
	measureDoctor();
	if (browser !== null && longListRuns > 0) {
		// Last, and added only now, so the other measures are of the 19.7 workspace alone.
		progress("Long lists...");
		const long = writeLongProjects(join(fixture.home, "long"), options.seed);
		for (const { path } of [long.all, long.open]) shipfr(["project", "add", path]);
		longLists = await measureLongLists(browser, running().address, long, longListRuns, progress);
	}
	if (browser !== null && homeRuns > 0) {
		// On two services of its own, so this one stops first.
		stopService();
		progress("Home...");
		homes = await measureHome(browser, {
			bin,
			port: firstPort,
			runs: homeRuns,
			startRuns: HOME_START_RUNS,
			progress,
		});
	}
} finally {
	stopService();
	await browser?.close();
	if (!values.keep) rmSync(fixture.home, { recursive: true, force: true });
}
const loadAfter = loadavg();

// --- the report -----------------------------------------------------------------------------------------------------------

const cpu = cpus();
const hardware = {
	cpu: `${cpu[0]?.model.trim() ?? "unknown"}, ${cpu.length} threads`,
	memory: `${(totalmem() / 2 ** 30).toFixed(0)} GiB`,
	os: `${platform()} ${release()}`,
	node: process.version,
	shipfr: version,
	load: `${loadBefore.map((l) => l.toFixed(1)).join(" ")} before, ${loadAfter.map((l) => l.toFixed(1)).join(" ")} after`,
};

if (values.json) {
	process.stdout.write(
		`${JSON.stringify(
			{
				hardware,
				fixture: { ...options, digest: fixture.digest, files: fixture.files, bytes: fixture.bytes },
				runs,
				cli_runs: cliRuns,
				after_start_runs: afterStartRuns,
				rows: rows.map((row) => ({ ...row, ...stats(row.samples) })),
				long_lists: longLists,
				home: homes,
				notes,
			},
			null,
			"\t",
		)}\n`,
	);
} else {
	const out: string[] = [
		`## ShipFR benchmark, ${new Date().toISOString().slice(0, 10)}`,
		"",
		`- Binary: ${relative(process.cwd(), bin)}${bin === DEV_BIN ? " (the tsc build: `pnpm release:pack` stages the bundle a person installs, which starts faster)" : ""}`,
		`- CPU: ${hardware.cpu}; memory ${hardware.memory}; ${hardware.os}; Node ${hardware.node}; shipfr ${hardware.shipfr}`,
		`- Load average (1, 5, 15 min): ${hardware.load}`,
		`- Fixture: seed ${options.seed}, ${fixture.projects.length} projects, ${issueCount} issues, ${docCount} documents; ${fixture.files} files, ${(fixture.bytes / 1e6).toFixed(1)} MB, sha256 ${fixture.digest.slice(0, 16)}, written in ${fixtureSeconds.toFixed(1)} s`,
		`- Runs: ${runs} per operation at the service, ${cliRuns} through the CLI, each after a warm-up; operations in project ${project.key} (${project.issues} issues); ${afterStartRuns} starts for the waits just after a start`,
		"",
	];
	let group = "";
	for (const row of rows) {
		if (row.group !== group) {
			group = row.group;
			const single = row.samples.length === 1;
			out.push(
				`### ${group}`,
				"",
				single ? "| Measure | Value | Budget |" : "| Measure | p50 | p95 | max | Budget |",
			);
			out.push(single ? "| --- | ---: | --- |" : "| --- | ---: | ---: | ---: | --- |");
		}
		const unit = row.unit ?? "ms";
		const show = (n: number): string => `${n.toFixed(unit === "MB" ? 0 : n < 10 ? 1 : 0)} ${unit}`;
		const s = stats(row.samples);
		const verdict =
			row.budget === undefined
				? ""
				: unit === "MB"
					? `${row.budget} MB: ${s.max <= row.budget ? "met" : "over"}`
					: row.judged === "max"
						? `${row.budget} ms, every request: ${s.max <= row.budget ? "met" : "missed"}`
						: `${row.budget} ms: ${s.p95 <= row.budget ? "met" : s.p50 <= row.budget ? "p50 only" : "missed"}`;
		out.push(
			row.samples.length === 1
				? `| ${row.name} | ${show(s.p50)} | ${verdict} |`
				: `| ${row.name} | ${show(s.p50)} | ${show(s.p95)} | ${show(s.max)} | ${verdict} |`,
		);
		const next = rows[rows.indexOf(row) + 1];
		if (next === undefined || next.group !== group) out.push("");
	}
	if (longLists.length > 0) {
		out.push(
			`### Long lists in the browser (800 issues, 720 Done, beside its 80 open ones alone; ${longListRuns} runs, p50 / p95)`,
			"",
			...longListReport(longLists),
			"",
		);
	}
	if (homes.length > 0) {
		out.push(
			`### Home over five projects, two of 800 issues (720 Done), beside their open issues alone (${homeRuns} runs warm, ${HOME_START_RUNS} after a start, p50 / p95)`,
			"",
			...homeReport(homes),
			"",
		);
	}
	for (const note of notes) out.push(`- ${note}`);
	if (existsSync(fixture.home)) out.push(`Fixture kept in ${fixture.home}`);
	process.stdout.write(`${out.join("\n")}\n`);
}
