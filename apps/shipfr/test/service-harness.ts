import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServiceClient } from "@shipfr/client";
import type {
	Envelope,
	Outcome,
	ServiceControl,
	ServiceStart,
	ServiceStatus,
	ShipfrError,
} from "@shipfr/contracts";
import { afterEach } from "vitest";
import { budget, describeBudget } from "../../../test/budgets.ts";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort, portRefused, portUnavailable, testPorts } from "../../../test/ports.ts";
import { alive, end, NO_PROCESS, type Noted, noted } from "../../../test/processes.ts";
import { compileCacheFolder } from "../src/compile-cache.ts";
import type { Ended } from "./crash-point.ts";

// The built `shipfr` binary: the service runs as its own process, as it does for a person.
export const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

export interface Machine {
	readonly home: string;
	readonly data: string;
}

/** How long one `shipfr` run may take before it is killed. */
const RUN_MS = 30_000;

/**
 * When a run still going starts saying what keeps it open (run-trace.ts, through SHIPFR_TEST_TRACE): a third of the way
 * to the kill, so a run killed at the timeout has looked a few times.
 */
const TRACE_AFTER_MS = 10_000;

/** The trace every run loads (`--import`), writing to its fourth pipe. */
const TRACE = new URL("./run-trace.ts", import.meta.url).href;

/** What a run returns. */
export interface Ran {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

/** How each run ended, beyond its code: kept beside it, so a run still compares as `{ code, stdout, stderr }`. */
const endings = new WeakMap<Ran, string>();

/** The signal that ended each run, kept beside it for the same reason. */
const signals = new WeakMap<Ran, NodeJS.Signals | null>();

/** How a run ended, as `diedAt` (crash-point.ts) reads it. */
export function endOf(run: Ran): Ended {
	return { code: run.code, signal: signals.get(run) ?? null, stderr: run.stderr };
}

/**
 * Runs the built binary (or another entry, such as the crash tests') to completion with the machine's HOME and
 * SHIPFR_HOME, killed after `timeoutMs`. A run killed then says what its trace saw (run-trace.ts).
 */
export function shipfr(
	args: readonly string[],
	cwd: string,
	m: Machine,
	env: Readonly<Record<string, string | undefined>> = {},
	entry: string = bin,
	timeoutMs: number = RUN_MS,
): Ran {
	const began = Date.now();
	const runEnv = childEnv({
		PATH: process.env.PATH,
		HOME: m.home,
		SHIPFR_HOME: m.data,
		NO_COLOR: "1",
		SHIPFR_TEST_TRACE: String(TRACE_AFTER_MS),
		...env,
	});
	const result = spawnSync(process.execPath, ["--import", TRACE, entry, ...args], {
		cwd,
		env: runEnv,
		encoding: "utf8",
		timeout: timeoutMs,
		stdio: ["pipe", "pipe", "pipe", "pipe"],
	});
	const ran: Ran = { code: result.status, stdout: result.stdout, stderr: result.stderr };
	let ended = ending(args, result, Date.now() - began, timeoutMs);
	if (timedOut(result)) {
		// ShipFR's own folder, or the run's shared one that childEnv names instead (SHIP-389).
		const cache =
			compileCacheFolder({ env: runEnv, platform: process.platform, home: m.home }) ??
			runEnv.NODE_COMPILE_CACHE;
		ended += `\n${traced(result.output?.[3] ?? "", Number(runEnv.SHIPFR_TEST_TRACE), cache === undefined ? null : filesIn(cache))}`;
	}
	endings.set(ran, ended);
	signals.set(ran, result.signal);
	return ran;
}

function timedOut(result: { error?: Error }): boolean {
	return (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
}

/** One line saying how a run ended: its exit code, or why it has none (killed at the timeout, a signal, not started). */
export function ending(
	args: readonly string[],
	result: { status: number | null; signal: NodeJS.Signals | null; error?: Error },
	ms: number,
	timeoutMs: number = RUN_MS,
): string {
	const command = `\`shipfr ${args.join(" ")}\``;
	if (timedOut(result))
		return `${command} was still running after ${timeoutMs} ms and was killed (${result.signal ?? "no signal"})`;
	if (result.error !== undefined && result.status === null && result.signal === null)
		return `${command} could not run: ${result.error.message}`;
	if (result.signal !== null) return `${command} was killed by ${result.signal} after ${ms} ms`;
	return `${command} exited ${result.status} after ${ms} ms`;
}

/** The machine's compile cache when a run was killed: its folder and how many files it holds (none when missing). */
export interface CacheFiles {
	readonly folder: string;
	readonly files: number;
}

function filesIn(folder: string): CacheFiles {
	try {
		const entries = readdirSync(folder, { recursive: true, withFileTypes: true });
		return { folder, files: entries.filter((entry) => entry.isFile()).length };
	} catch {
		return { folder, files: 0 };
	}
}

/**
 * What a run killed at the timeout was doing, from its trace (run-trace.ts): past its exit event, in Node's own teardown
 * (writing its compile cache, `cache`, is the one such step that writes files); its event loop held open, and by what;
 * or blocked on its main thread, when nothing ran after `after` ms.
 */
export function traced(trace: string, after: number, cache: CacheFiles | null): string {
	const lines = trace
		.split("\n")
		.map((text) => /^(\d+) (drained|exit|open)\b ?(.*)$/.exec(text))
		.filter((match) => match !== null)
		.map(([, ms, kind, rest]) => ({ ms: Number(ms), kind, rest: rest ?? "" }));
	const at = (kind: string) => lines.find((line) => line.kind === kind);
	const exit = at("exit");
	const drained = at("drained");
	const opened = lines.filter((line) => line.kind === "open");
	const cached =
		cache === null
			? "no compile cache"
			: `its compile cache then held ${cache.files} files (${cache.folder})`;
	if (exit !== undefined) {
		return `trace: it reached its exit event at ${exit.ms} ms (code ${exit.rest}), so Node's own teardown was still running, such as writing its compile cache; ${cached}`;
	}
	const loop = drained === undefined ? "" : `; its event loop drained at ${drained.ms} ms`;
	if (opened.length > 0) {
		const held = opened.map((line) => `at ${line.ms} ms ${line.rest}`).join("; ");
		return `trace: it never reached its exit event; its event loop was held open: ${held}${loop}`;
	}
	return `trace: it never reached its exit event, and nothing ran on its main thread from ${after} ms: a synchronous call blocked it${loop}; ${cached}`;
}

/**
 * How a run of `shipfr` ended and what it printed, for an assertion's message, so a failure on a machine no one can
 * watch (a Windows runner) says whether the command failed, was killed at the timeout or never started.
 */
export function ranAs(run: Ran): string {
	// A run that never started has no output at all (undefined, whatever its type says).
	const tail = (text: string | undefined): string => {
		const all = text ?? "";
		return all.length > 4000 ? `…${all.slice(-4000)}` : all;
	};
	return [
		endings.get(run) ?? `exited ${run.code}`,
		`stderr: ${tail(run.stderr) || "(none)"}`,
		`stdout: ${tail(run.stdout) || "(none)"}`,
	].join("\n");
}

/**
 * The revision `shipfr <noun> show <ref>` gives, read with the built binary: what a write that replaces a whole body,
 * sets a section or removes a view must name (ADR 0035), and a document's body or a request's answer (ADR 0017).
 */
export function revisionNow(noun: string, ref: string, cwd: string, m: Machine): string {
	const run = shipfr([noun, "show", ref, "--json"], cwd, m);
	const envelope = JSON.parse(run.stdout) as Envelope<Record<string, { revision?: string | null }>>;
	const revision = envelope.ok ? envelope.data[noun === "doc" ? "document" : noun]?.revision : null;
	if (typeof revision !== "string")
		throw new Error(`no revision for ${noun} ${ref}: ${run.stdout}`);
	return revision;
}

/** The services the tests started, stopped after each test. */
const started: { service: Noted; m: Machine }[] = [];

afterEach(async () => {
	for (const { service, m } of started.splice(0)) {
		if (!alive(service.pid)) continue;
		shipfr(["service", "stop"], m.home, m);
		// Only the service this test started, never a process that has its id now, and only if asking it to stop didn't work.
		await end(service);
	}
});

export { alive };

/**
 * Ends a service as a crash does and waits until it is gone. Its lock and record stay as it left them but for its id: on
 * Windows another process can have that within the test, and the dead service would look alive, so they get one no
 * process has.
 */
export async function killService(m: Machine, { pid }: { readonly pid: number }): Promise<void> {
	await end(noted(pid));
	const { lock, record } = serviceFiles(m);
	for (const file of [lock, record]) {
		if (!existsSync(file)) continue;
		const text = readFileSync(file, "utf8");
		writeFileSync(file, text.replace(`"pid":${pid}`, `"pid":${NO_PROCESS}`));
	}
}

/**
 * Starts the machine's service in the background on a test port (`test/ports.ts`), binding the next port when the
 * service finds one taken or refused.
 */
export async function startService(
	m: Machine,
	env: Readonly<Record<string, string | undefined>> = {},
	entry: string = bin,
	ports: readonly number[] = testPorts(),
): Promise<ServiceStatus & { pid: number; address: string; port: number }> {
	return bindTestPort(async (port) => {
		const flag = port === 0 ? [] : ["--port", String(port)];
		const run = shipfr(["service", "start", ...flag, "--json"], m.home, m, env, entry);
		if (run.code === null) throw new Error(ranAs(run));
		const envelope = JSON.parse(run.stdout) as Envelope<ServiceStart>;
		if (!envelope.ok) {
			if (portInUse(envelope.error) || taken(envelope.error.details.log_tail)) return undefined;
			throw new Error(ranAs(run));
		}
		const { status } = envelope.data;
		if (status.pid === null || status.address === null) throw new Error(ranAs(run));
		started.push({ service: noted(status.pid), m });
		const bound = Number(new URL(status.address).port);
		return { ...status, pid: status.pid, address: status.address, port: bound };
	}, ports);
}

/**
 * Runs a service in the test's own process (`ServiceControl.serve`) on a test port, moving to the next port when one
 * is taken or refused, as `startService` does for the binary's.
 */
export function serveOnTestPort(
	control: Pick<ServiceControl, "serve">,
	ports: readonly number[] = testPorts(),
): Promise<Extract<Outcome<ServiceStart>, { ok: true }>> {
	return bindTestPort(async (port) => {
		const served = await control.serve({ port });
		if (served.ok) return served;
		if (portInUse(served.error) || portRefused(served.error.message)) return undefined;
		throw new Error(served.error.message);
	}, ports);
}

/**
 * Whether a failed start, in an outcome or an envelope, was refused because its port was taken or refused (the
 * service's `port_in_use`, ADR 0022, or `port_reserved`, ADR 0036; neither message says EADDRINUSE or EACCES).
 */
export function portInUse(error: Pick<ShipfrError, "details">): boolean {
	return portUnavailable(error.details?.reason);
}

/** Whether the machine's last service start found its port taken or refused (each start writes its log afresh). */
export function portTaken(m: Machine): boolean {
	const { log } = serviceFiles(m);
	return existsSync(log) && taken(readFileSync(log, "utf8"));
}

function taken(log: unknown): boolean {
	return typeof log === "string" && (log.includes("EADDRINUSE") || portRefused(log));
}

/**
 * Opens an event stream on the machine's running service and waits until it is live. An open stream is a connected
 * client, so the service doesn't stop for being idle until `close` (or the end of the test): a test of the idle exit
 * makes its requests through the service however long each process takes to start on a busy machine, then lets it go.
 */
export async function holdOffIdle(m: Machine): Promise<{ close(): void }> {
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service running");
	const controller = new AbortController();
	holds.push(controller);
	let live = false;
	void createServiceClient({ address: record.address, token: record.token }).subscribe({
		onEvent: () => {
			live = true;
		},
		signal: controller.signal,
		retryMs: 50,
	});
	await until(() => live);
	return { close: () => controller.abort() };
}

const holds: AbortController[] = [];
afterEach(() => {
	for (const hold of holds.splice(0)) hold.abort();
});

/** Tracks a service pid started some other way, so it is stopped after the test. */
export function track(pid: number, m: Machine): void {
	started.push({ service: noted(pid), m });
}

export function serviceFiles(m: Machine) {
	const folder = join(m.data, "service");
	const record = join(folder, "service.json");
	return {
		folder,
		record,
		lock: join(folder, "service.lock"),
		log: join(folder, "service.log"),
		read: (): {
			token: string;
			read_token?: string;
			address: string;
			pid: number;
			version: string;
		} | null => (existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : null),
	};
}

/**
 * Waits until a service this test started has written its start lines to service.log: its own `started at` line and
 * the two lines `service start --foreground` prints. Both come just after the service answers, so `startService` can
 * return first; a test that snapshots the data folder waits for them, or sees them as a write (SHIP-265).
 */
export async function startLogged(
	m: Machine,
	service: { readonly pid: number; readonly address: string },
): Promise<void> {
	const { log } = serviceFiles(m);
	const own = `started at ${service.address} (pid ${service.pid}, `;
	// The foreground's two lines are one write, ending with the second.
	const printed = `${service.address} (pid ${service.pid}).\nCommands now go through it;`;
	await until(() => {
		if (!existsSync(log)) return false;
		const text = readFileSync(log, "utf8");
		return text.includes(own) && text.includes(printed) && text.endsWith("\n");
	});
}

/** SHIP-11's live budget: a change reaches a client within this while file events announce it. */
const LIVE_MS = 2_000;

/**
 * The documented bound while the system drops file events (http-api.md, 'When file events go missing'; ADR 0006):
 * the service's stat check, every 5 s while events keep up, finds the change.
 */
const DROPPED_MS = 5_000;

/**
 * The live budget now (test/budgets.ts): LIVE_MS on an idle machine, stretched on a busy one, and kept under 4 s, well
 * inside the 5 s stat check that finds a change no file event announced.
 */
export function liveMs(): number {
	return budget(LIVE_MS, LIVE_CEILING_MS);
}

/** The dropped-event bound now: DROPPED_MS on an idle machine, stretched on a busy one, and kept under the 60 s sweep. */
export function droppedMs(): number {
	return budget(DROPPED_MS, DROPPED_CEILING_MS);
}

const LIVE_CEILING_MS = 4_000;
const DROPPED_CEILING_MS = 30_000;

/** What the service logs when a stat check finds a change no file event announced, while it checks every 5 s. */
const NO_FILE_EVENT = " watch: a change came with no file event";

/** The machine's service log lines about watching. */
function watchLines(m: Machine): string[] {
	const { log } = serviceFiles(m);
	return existsSync(log)
		? readFileSync(log, "utf8")
				.split("\n")
				.filter((line) => line.includes(" watch: "))
		: [];
}

/**
 * What the machine's service logged about watching, for a missed budget: `a change came with no file event` means a
 * stat check found a change the system didn't announce in time; no such line means a file event announced it, so the
 * time went to a late event or a slow service (the canary tells which is likelier).
 */
function watchLog(m: Machine): string {
	const lines = watchLines(m);
	return lines.length === 0 ? "service log: no watch lines" : `service log: ${lines.join(" | ")}`;
}

/**
 * The speed budget of a change made outside ShipFR, written at `wroteAt` and seen by a client at `seenAt` (ms since the
 * epoch, or Infinity when it never came). It holds when the change took under the live budget (`liveMs`, LIVE_MS on an
 * idle machine). It holds under the dropped bound (`droppedMs`, DROPPED_MS on an idle machine) when the system was late
 * and ShipFR was not:
 * - the service logged, between the write and `seenAt`, that a stat check found a change no file event announced (the
 *   system dropped it). The service logs that once, when its checks go from every 5 s to every second; after that a
 *   dropped change is found within about a second and keeps the live budget. The line names no file, so the test must
 *   have no other change in flight.
 * - or the system announced it late (`announcedAt`, from a test's own `witness`), and the client saw it within the live
 *   budget of that.
 * Throws with the times, the budgets, the service's watch lines and what the witness heard otherwise.
 */
export function liveChange(
	m: Machine,
	wroteAt: number,
	seenAt: number,
	announcedAt: number | null,
): void {
	const took = seenAt - wroteAt;
	const live = liveMs();
	if (took < live) return;
	const found = watchLines(m).some((line) => {
		if (!line.includes(NO_FILE_EVENT)) return false;
		const at = Date.parse(line.slice(0, line.indexOf(" ")));
		return at >= wroteAt && at <= seenAt;
	});
	const late = announcedAt !== null && seenAt - announcedAt < live;
	if ((found || late) && took < droppedMs()) return;
	const system =
		announcedAt === null
			? "the test's own watcher heard no event for it"
			: `the test's own watcher heard it after ${announcedAt - wroteAt} ms`;
	const dropped = describeBudget(DROPPED_MS, DROPPED_CEILING_MS);
	throw new Error(
		!Number.isFinite(took)
			? `a change was not seen within ${dropped} (${system}; ${watchLog(m)})`
			: found || late
				? `a change the system was late with took ${took} ms, over the ${dropped} bound (${system}; ${watchLog(m)})`
				: `a change took ${took} ms, over the ${describeBudget(LIVE_MS, LIVE_CEILING_MS)} live budget, and the system wasn't late with it (${system}; ${watchLog(m)})`,
	);
}

/** What a check of `until` throws when the thing it looks at isn't there yet: the wait goes on. */
export class NotThere extends Error {}

/**
 * Waits until `check` holds, up to `ms`. A check that throws `NotThere` is looked at again, and the last one's reason is
 * in the error when the time is up; any other error ends the wait at once.
 */
export async function until(check: () => boolean, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	for (;;) {
		let missing = "";
		try {
			if (check()) return;
		} catch (error) {
			if (!(error instanceof NotThere)) throw error;
			missing = `: ${error.message}`;
		}
		if (Date.now() > deadline) throw new Error(`timed out waiting${missing}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
