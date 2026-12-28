import { type SpawnOptions, spawn } from "node:child_process";
import { homedir, platform } from "node:os";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { neverSent } from "@shipfr/client";
import {
	API_VERSION,
	type Diagnostic,
	type ImageReader,
	isOwnerUnchecked,
	type LogSink,
	type Outcome,
	type ServiceControl,
	type ServiceSet,
	type ServiceSettings,
	type ServiceStart,
	type ServiceStartInput,
	type ServiceStatus,
	type ServiceStop,
	type ShipfrApi,
	type ShipfrError,
	type WebOpen,
} from "@shipfr/contracts";
import { errorText, sharedApiVersion } from "@shipfr/core";
import {
	ANY_IPV4,
	createEventLog,
	createStallWatch,
	DEFAULT_IDLE_MS,
	type EventLog,
	LOOPBACK,
	type ProjectWatching,
	portInUse,
	portReserved,
	runService,
	type StallWatch,
	type WebApp,
} from "@shipfr/service";
import {
	type CalledOff,
	createBrowserKey,
	type ExaminedServiceFiles,
	elsewhere,
	installedShipfr,
	isGone,
	isProcessAlive,
	NO_STOP,
	type RefusedShipfr,
	type ServiceFiles,
	type ServiceHandover,
	type ServiceLock,
	type ServiceRecord,
	type ServiceSettingsFile,
	staleFiles,
} from "@shipfr/store";
import { whyBusy } from "./busy.ts";
import { createLocalClient } from "./local-client.ts";
import { fitOf, type KeptOlder, olderWarning, type RunningService } from "./older-service.ts";

export interface ServiceControlDeps {
	readonly files: ServiceFiles;
	/** The service's settings in the data folder's `config.json` (ADR 0022), read at every start. */
	readonly settings: ServiceSettingsFile;
	readonly version: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The Node binary and the shipfr script, to start the service as a new process. */
	readonly execPath?: string;
	readonly entry?: string;
	/** The folder this process runs in: no `shipfr` of the repository there is ever started (SHIP-685). */
	readonly cwd?: string;
	readonly pid: number;
	/**
	 * What the service runs: ShipFR in-process, publishing each change to `events`, and the watching of the projects'
	 * files that publishes the changes made outside ShipFR to the same log.
	 */
	readonly serving: (
		events: EventLog,
		workingOn?: StallWatch["working"],
	) => {
		readonly api: ShipfrApi;
		/** Reads the images documents and issue bodies show (SHIP-305.3), for the service's image route. */
		readonly images?: ImageReader;
		readonly watching?: ProjectWatching;
		/** Settles the writes processes left open when they died, as the service starts (SHIP-262). */
		readonly recover?: () => Promise<void>;
		/** Releases what `api` holds open (the runtime store), once the service has stopped. */
		readonly close?: () => void;
		/** The largest request body, `limits.request_bytes` read as the service starts (ADR 0033). */
		readonly requestBytes?: number;
	};
	readonly onShutdownSignal?: (stop: () => void) => void;
	/** The built web app the service serves, made as it starts. */
	readonly web?: () => Promise<WebApp>;
	/** The OS user's name: who a signed-in browser's edits are by (SHIP-271.8). */
	readonly user?: string;
	/** The OS user's home: a place a page on the network is never told (ADR 0034). */
	readonly home?: string;
	/** The OS user's UID: only their connections from this machine reach the service (ADR 0033). None on Windows. */
	readonly ownerUid?: number;
	/** The module of the thread that names a file which keeps the service busy (SHIP-707). None: nothing names it. */
	readonly stallWatch?: URL;
	/** The funnel for the foreground service's log lines (the log file, when started in the background). */
	readonly log: LogSink;
	/** Hands the funnel a credential the service holds (its token), so no log line shows it. */
	readonly hold?: (credential: string) => void;
	/**
	 * Read-only (ADR 0035): every request this control sends, its checks that the service answers included, carries the
	 * record's read token, never its token; a service whose record has none is `service.version_mismatch`
	 * (`details.reason: "no_read_token"`), and `stop` and `set` are refused.
	 */
	readonly readOnly?: boolean;
	/** Whether a pid still runs; the store's check by default (tests slow it down). */
	readonly alive?: (pid: number) => boolean;
	/** The system, for Windows' port rules (ADR 0036); this one by default. */
	readonly platform?: NodeJS.Platform;
}

/** How long `start` waits for a new service to answer, and `status`, `start` and `stop` for one to settle. */
const WAIT_MS = 10_000;
/**
 * How long `stop` waits for a service that answered the stop to exit. It closes its file watchers first, which on a
 * busy macOS blocks for seconds each (ADR 0006: 31 watchers up to 11 s, 256 up to 61 s), so it is shutting down
 * normally long after 10 s (SHIP-275).
 */
const STOP_WAIT_MS = 60_000;
const POLL_MS = 50;
/**
 * How long a status check waits for the service to answer: longer than two owner checks that run out of their 2 s
 * (ADR 0033), the first and the one retry, so that the service's own words are heard.
 */
const PROBE_TIMEOUT_MS = 5_000;

/** What is there now: a service that answers, files and nothing answering, or a live lock that doesn't answer. */
type Probe =
	| { readonly kind: "running"; readonly record: ServiceRecord; readonly status: ServiceStatus }
	| {
			readonly kind: "stopped";
			readonly state: ExaminedServiceFiles;
			readonly unreachable: boolean;
	  }
	| {
			readonly kind: "busy";
			readonly state: ExaminedServiceFiles;
			readonly message: string;
			/** The lock was written where this process can't look, so waiting tells nothing more (SHIP-399). */
			readonly elsewhere: boolean;
	  }
	/** It answers, and couldn't check who asks (ADR 0033), the second time too: its own words say what to do. */
	| { readonly kind: "unchecked"; readonly error: ShipfrError };

/** A read-only probe's (ADR 0035): a running service whose record has no read token, which it never sends the token. */
type NoReadToken = { readonly kind: "no_read_token"; readonly record: ServiceRecord };

/** What became of an older service: replaced by this ShipFR's, or left running and why. */
export type Replacement =
	| { readonly replaced: true; readonly status: ServiceStatus }
	| { readonly replaced: false; readonly kept: KeptOlder };

/** The service's control, with the one step only this app's own callers take. */
export interface LocalServiceControl extends ServiceControl {
	/**
	 * Replaces an older service with this ShipFR's (ADR 0004), or says why not: it is only one ShipFR started in the
	 * background, whose release's agent sessions can follow, with no live claim. `askedBy` goes to the new service's log.
	 */
	replaceOlder(running: RunningService, askedBy: string): Promise<Outcome<Replacement>>;
}

/** What starts a background service: a program and the arguments before `service start`. */
interface Starter {
	readonly program: string;
	readonly args: readonly string[];
	/** Set when it is the ShipFR installed now, in place of this one: the PATH to give it, and why, in words. */
	readonly instead: { readonly path: string; readonly why: string } | null;
}

/** Set for a service ShipFR starts in the background itself, so its record says so. */
const BACKGROUND = "SHIPFR_SERVICE_BACKGROUND";
/** Beside it, the stop mark its starter read before anything else: a later stop calls the start off (SHIP-757). */
const AFTER_STOP = "SHIPFR_SERVICE_AFTER_STOP";

/** `shipfr service start`, `status` and `stop`, and the service itself with `start --foreground`. */
export function createServiceControl(deps: ServiceControlDeps): LocalServiceControl {
	const { files, settings } = deps;
	const alive = deps.alive ?? isProcessAlive;
	const os = deps.platform ?? platform();

	const readOnly = deps.readOnly === true;
	/** The credential this control sends a service: its read token when read-only (ADR 0035), never its token then. */
	const tokenOf = (record: ServiceRecord): string | undefined =>
		readOnly ? record.read_token : record.token;

	const probe = async (): Promise<Probe | NoReadToken> => {
		const state = await files.examine();
		const { record, lock } = state;
		if (lock !== null && !state.lockDead && record?.session !== lock.session) {
			if (state.lockFrom !== null && state.lockFrom !== "here")
				return writtenElsewhere(state, lock);
			return {
				kind: "busy",
				state,
				message: `Process ${lock.pid} on ${JSON.stringify(lock.host)} wrote the service lock and no service record yet. A process with that number is running.`,
				elsewhere: false,
			};
		}
		if (lock === null && state.lockStarting) {
			// Another start created the lock with O_EXCL and hasn't written it yet (SHIP-274).
			return {
				kind: "busy",
				state,
				message: "A ShipFR service is starting: its service lock isn't written yet.",
				elsewhere: false,
			};
		}
		if (record === null || lock === null || state.lockDead) {
			return { kind: "stopped", state, unreachable: false };
		}
		const token = tokenOf(record);
		if (token === undefined) return { kind: "no_read_token", record };
		const client = createLocalClient({
			address: record.address,
			token,
			timeoutMs: PROBE_TIMEOUT_MS,
		});
		const outcome = await client.status();
		if (outcome.ok) return { kind: "running", record, status: fromAnyVersion(outcome.value) };
		if (isOwnerUnchecked(outcome.error)) return { kind: "unchecked", error: outcome.error };
		if (neverSent(outcome)) {
			if (state.answersHere) return { kind: "stopped", state, unreachable: true };
			// Its address is on another computer, or in another network of this one: silence here proves nothing.
			if (state.lockFrom !== "here") return writtenElsewhere(state, lock);
			return {
				kind: "busy",
				state,
				message: `Process ${lock.pid} wrote the service lock in another network of this computer, such as a sandbox's, so its service can't be reached from here. A process with that number is running.`,
				elsewhere: true,
			};
		}
		return {
			kind: "busy",
			state,
			message: `Process ${lock.pid} doesn't answer as a ShipFR service (${outcome.error.message}).`,
			elsewhere: false,
		};
	};

	/** Waits for a service that is starting or stopping to settle. */
	const settle = async (): Promise<Probe | NoReadToken> => {
		const deadline = Date.now() + WAIT_MS;
		for (;;) {
			const now = await probe();
			if (now.kind !== "busy" || now.elsewhere || Date.now() >= deadline) return now;
			await sleep(POLL_MS);
		}
	};

	/** What a read-only control answers for a service it can't reach with the read token, or for `stop` and `set`. */
	const noRead = (record: ServiceRecord): Outcome<never> =>
		noReadToken(record.version, deps.version);
	const refused = (command: string): Outcome<never> =>
		failure(
			"access.read_only",
			`This run is read-only, and \`shipfr ${command}\` writes, so it was refused. Nothing was written.`,
			{ details: { command, access: "read", where: "cli" } },
		);

	const notRunning = (
		state: ExaminedServiceFiles,
		unreachable: boolean,
		saved: ServiceSettings,
	): ServiceStatus => {
		const stale = staleFiles(state, { unreachable });
		return {
			running: false,
			stale: stale.lock || stale.record,
			data_folder: files.dataFolder,
			pid: null,
			address: null,
			version: null,
			api_version: null,
			started_at: null,
			uptime_seconds: null,
			requests: null,
			network: null,
			settings: saved,
			owner_check: null,
		};
	};

	/** systemd runs this very command as a unit's process, so the service it starts is that unit's. */
	const supervised = deps.env.SYSTEMD_EXEC_PID === String(deps.pid);
	const mine = { version: deps.version, api_version: API_VERSION };
	const already = (status: ServiceStatus): Outcome<ServiceStart> =>
		success({ outcome: "already_running", status: { ...status, shipfr: mine } });
	const fits = (record: ServiceRecord, status: ServiceStatus): Promise<Outcome<RunningService>> =>
		fitOf(record, deps.version, async () => success(status));

	/** Asks the service of `record` to stop, and waits until its process has exited. */
	const stopService = async (record: ServiceRecord): Promise<Outcome<ServiceStop>> => {
		const client = createLocalClient({
			address: record.address,
			token: record.token,
			timeoutMs: WAIT_MS,
			whyNoAnswer: () => whyBusy(files),
		});
		const asked = await client.stop();
		if (!asked.ok) return asked;
		// Stopped means the process has exited: its lock released first, then the pid gone.
		const { pid, session } = record;
		const deadline = Date.now() + STOP_WAIT_MS;
		while (Date.now() < deadline) {
			const { lock } = await files.read();
			if (lock?.session !== session && !alive(pid)) return asked;
			await sleep(POLL_MS);
		}
		return failure(
			"service.unavailable",
			`The service (pid ${pid}) was asked to stop but is still running after ${STOP_WAIT_MS / 1000} s.`,
			{ hint: "Run `shipfr service status` in a moment." },
		);
	};

	/** The releases this process restarted: each once, so an older package on disk can't make it loop. */
	const restarted = new Set<string>();

	/** This process's own files that are gone, since an upgrade replaced or removed them (SHIP-685). */
	const goneFiles = async (execPath: string, entry: string): Promise<string[]> => {
		const gone: string[] = [];
		if (await isGone(execPath)) gone.push(execPath);
		// Node also runs a script that is named without its `.js`.
		if ((await isGone(entry)) && (await isGone(`${entry}.js`))) gone.push(entry);
		return gone;
	};

	/**
	 * What starts the service: this ShipFR, or once its own files are gone, the one installed now (SHIP-685). Looked up at
	 * every start, so a session works again as soon as one can be found.
	 */
	const starterOf = async (execPath: string, entry: string): Promise<Outcome<Starter>> => {
		const gone = await goneFiles(execPath, entry);
		if (gone.length === 0) return success({ program: execPath, args: [entry], instead: null });
		const why = goneWords(gone, gone.includes(entry));
		const installed = await installedShipfr({
			path: deps.env.PATH ?? "",
			cwd: deps.cwd ?? files.dataFolder,
			home: deps.home ?? homedir(),
			platform: os,
			...(deps.env.PATHEXT === undefined ? {} : { pathext: deps.env.PATHEXT }),
		});
		if (installed?.kind === "found") {
			const { program, args, path, shipfr } = installed;
			return success({ program, args, instead: { path, why: `${why} ShipFR started ${shipfr}.` } });
		}
		return failure(
			"service.start_failed",
			`${why} ${installed === null ? "No other ShipFR was found on its PATH" : `ShipFR found ${installed.shipfr} and didn't start it: ${refusedWords(installed)}`}, so the service can't start.`,
			{
				hint: "Run `shipfr service start` in a new terminal: an open agent session then goes on with it, its claims kept. If there is no `shipfr` there, install ShipFR again first.",
				details: { reason: "program_gone", missing: gone },
			},
		);
	};

	/**
	 * The installed ShipFR's service, started a moment ago in place of this one's, by the rules for one of another version
	 * (SHIP-421): an older one is used and said to be older, never replaced (`keeps`). One this process can't work with is
	 * stopped again, so that it isn't in the way of anybody else, and the answer says so.
	 */
	const judged = async (
		{ record, status }: Extract<Probe, { kind: "running" }>,
		why: string,
		done: Outcome<ServiceStart>,
	): Promise<Outcome<ServiceStart>> => {
		const found = await fits(record, status);
		if (!found.ok) return found;
		const { fit, api_version } = found.value;
		if (fit === "older") {
			return withWarnings(done, [
				olderWarning(found.value, deps.version, { why: "upgraded_away" }),
			]);
		}
		if (fit !== "incompatible") return done;
		// A read-only control never sends the token a stop needs (ADR 0035): that service stops once it is idle.
		if (!readOnly) await stopService(record);
		const old = Number(api_version?.split(".")[0] ?? 0) < Number(API_VERSION.split(".")[0]);
		return failure(
			"service.version_mismatch",
			`${why} That one is version ${record.version}, too ${old ? "old" : "new"} to work with this process, which is version ${deps.version}, so the call was not sent. Nothing was written.`,
			{
				hint: old
					? "Update the ShipFR that is installed there: the next call then starts it."
					: "Start this agent session or command again: it then runs the version that is installed.",
				details: {
					service_version: record.version,
					version: deps.version,
					reason: "installed_version",
				},
			},
		);
	};

	/** Why the older service stays, or null when it may be replaced. */
	const keeps = async ({ record, api_version }: RunningService): Promise<KeptOlder | null> => {
		if (readOnly) return { why: "read_only" };
		// Once stopped, this process might not be able to start another.
		if (
			deps.execPath !== undefined &&
			deps.entry !== undefined &&
			(await goneFiles(deps.execPath, deps.entry)).length > 0
		) {
			return { why: "upgraded_away" };
		}
		if (record.api_version === undefined) return { why: "earlier_release" };
		if (record.started?.background !== true) return { why: "not_ours" };
		if (restarted.has(record.version)) return { why: "came_back" };
		const claims = await createLocalClient({
			address: record.address,
			token: record.token,
			apiVersion: sharedApiVersion(API_VERSION, api_version ?? API_VERSION),
			timeoutMs: WAIT_MS,
			whyNoAnswer: () => whyBusy(files),
		}).listLiveClaims({});
		if (!claims.ok || claims.warnings.some(({ code }) => code === "claims.unavailable")) {
			return { why: "claims_unreadable" };
		}
		return claims.value.total === 0 ? null : { why: "claims", holders: claims.value.holders };
	};

	/** Waits until the service of `session` is no longer the one the record names, for as long as a stop may take. */
	const gone = async (session: string): Promise<void> => {
		const deadline = Date.now() + STOP_WAIT_MS;
		while ((await files.read()).record?.session === session && Date.now() < deadline) {
			await sleep(POLL_MS);
		}
	};

	const replaceOlder = async (
		running: RunningService,
		askedBy: string,
		input: ServiceStartInput = {},
		began?: string | null,
	): Promise<Outcome<Replacement>> => {
		const { record } = running;
		// Stopping the old one is no `service stop`, so its start goes on, unless a person stops ShipFR meanwhile.
		const after = began === undefined ? await files.stopMark() : began;
		const kept = await keeps(running);
		if (kept !== null) return success({ replaced: false, kept });
		const { session, pid, version, port, started } = record;
		// `keeps` has seen it; this tells the compiler.
		if (started === undefined) return success({ replaced: false, kept: { why: "not_ours" } });
		const first = await files.claimHandover({
			schema_version: 1,
			session,
			pid,
			version,
			port,
			started,
			asked_by: askedBy,
			at: new Date().toISOString(),
		});
		try {
			// Another process is replacing it: this one only waits for the new service.
			if (!first) await gone(session);
			else if ((await files.read()).record?.session === session) await stopService(record);
			// However the stop went, what counts is whether the old service is still the one to call.
			if ((await files.read()).record?.session === session) {
				return success({ replaced: false, kept: { why: "still_running" } });
			}
			restarted.add(version);
			const next = await startAs({ ...input, keep_older: true }, askedBy, after);
			if (!next.ok) return next;
			const { record: now } = await files.read();
			const fit = now === null ? null : await fits(now, next.value.status);
			if (fit?.ok === true && fit.value.fit === "older") {
				return success({ replaced: false, kept: { why: "came_back" } });
			}
			return success({ replaced: true, status: next.value.status });
		} finally {
			if (first) await files.removeHandover(session);
		}
	};

	/**
	 * `start` found a service running: an older one is replaced when it may be, and otherwise the answer says it is older
	 * and how to change it, so nobody stays on it unknowingly (SHIP-417).
	 */
	const startOver = async (
		record: ServiceRecord,
		status: ServiceStatus,
		input: ServiceStartInput,
		askedBy: string,
		after: string | null,
	): Promise<Outcome<ServiceStart>> => {
		const found = await fits(record, status);
		if (!found.ok) return found;
		if (input.keep_older === true || found.value.fit === "same" || found.value.fit === "newer") {
			return already(status);
		}
		if (found.value.fit === "incompatible") {
			return withWarnings(already(status), [
				{
					code: "service.version_mismatch",
					severity: "warning",
					message: `The running service is shipfr ${record.version} and this shipfr is ${deps.version}, and the two can't work together. Run \`shipfr service stop\`, then \`shipfr service start\`, to change it.`,
				},
			]);
		}
		const { keep_older: _, ...rest } = input;
		const done = await replaceOlder(found.value, askedBy, rest, after);
		if (!done.ok) return done;
		if (done.value.replaced) {
			return success({
				outcome: "restarted",
				status: { ...done.value.status, shipfr: mine },
				replaced: { version: record.version, pid: record.pid },
			});
		}
		// The one running now: another process may have started the older release again meanwhile.
		const now = await probe();
		if (now.kind !== "running") return already(status);
		return withWarnings(already(now.status), [
			olderWarning(found.value, deps.version, done.value.kept),
		]);
	};

	/** `began` is the stop mark of the start this one belongs to; without it, this start begins now. */
	const startAs = (
		input: ServiceStartInput,
		askedBy: string,
		began?: string | null,
	): Promise<Outcome<ServiceStart>> =>
		guard(async () => {
			const after = began === undefined ? await files.stopMark() : began;
			const saved = await settings.read();
			const before = await settle();
			// A service that takes over from an older one keeps that one's port and settings, whichever process starts it:
			// nothing of this one's environment, and the port is the service's to work out from the note (SHIP-421). Read
			// once the old one has gone, so a start that waited for it sees the note.
			const handover = await files.readHandover();
			const env =
				handover === null ? deps.env : handoverEnv(deps.env, handover, files.dataFolder, os);
			const port = portOf(input, env, saved);
			if (!port.ok) return port;
			if (before.kind === "no_read_token") return noRead(before.record);
			if (before.kind === "running") {
				return startOver(before.record, before.status, input, askedBy, after);
			}
			if (before.kind === "busy") return unresponsive(before, files);
			if (before.kind === "unchecked") return { ok: false, error: before.error };
			if (deps.execPath === undefined || deps.entry === undefined) {
				return failure("internal", "This shipfr can't start a background service.");
			}
			const starter = await starterOf(deps.execPath, deps.entry);
			if (!starter.ok) return starter;
			const { program, args, instead } = starter.value;
			// Before the log's folder is made: the wait for a service that is stopping can be long.
			const early = await files.calledOff(after);
			if (early !== null) return calledOff(early, files);
			await files.removeStale({ unreachable: before.unreachable });
			const log = await files.openLog();
			let exited: number | null | undefined;
			let failed: unknown;
			let child: ReturnType<typeof spawn> | undefined;
			try {
				child = spawn(
					program,
					[
						...args,
						"service",
						"start",
						"--foreground",
						...(port.value === 0 ? [] : ["--port", String(port.value)]),
					],
					serviceSpawnOptions(log.fd, files.dataFolder, {
						...(instead === null ? env : withPath(env, instead.path, os)),
						[BACKGROUND]: supervised ? "0" : "1",
						[AFTER_STOP]: after ?? NO_STOP,
					}),
				);
				// Before anything is awaited: Node tells a failed start in the next tick, and an `error` nobody listens for
				// ends this process (SHIP-685).
				child.once("exit", (code) => {
					exited = code;
				});
				child.once("error", (error) => {
					failed = error;
					exited = null;
				});
				child.unref();
			} catch (error) {
				failed = error;
				exited = null;
			} finally {
				await log.close();
			}
			const deadline = Date.now() + WAIT_MS;
			let unchecked: ShipfrError | undefined;
			while (Date.now() < deadline) {
				await sleep(POLL_MS);
				const now = await probe();
				unchecked = now.kind === "unchecked" ? now.error : undefined;
				// Another start won the race with a service from before the read token.
				if (now.kind === "no_read_token") return noRead(now.record);
				if (now.kind === "running") {
					// An installed `shipfr` can be a version manager's program that runs ShipFR as a process of its own.
					const ours = now.status.pid === child?.pid || (instead !== null && exited === undefined);
					const done = success<ServiceStart>({
						outcome: ours ? "started" : "already_running",
						status: { ...now.status, shipfr: mine },
					});
					return instead !== null && ours ? judged(now, instead.why, done) : done;
				}
				if (exited !== undefined) break;
			}
			const off = await files.calledOff(after ?? NO_STOP);
			if (off !== null) return calledOff(off, files);
			// It runs, and until the end couldn't check who asks.
			if (exited === undefined && unchecked !== undefined) return { ok: false, error: unchecked };
			const tail = await files.readLogTail(5);
			// The service's own words for a taken port (ADR 0022), or one the system refuses (ADR 0036), rather
			// than "exited".
			const error =
				exited === undefined || port.value === 0
					? null
					: portFailure(tail, port.value, saved.network ? ANY_IPV4 : LOOPBACK, os);
			if (error !== null) {
				return {
					ok: false,
					error: { ...error, details: { ...error.details, log: files.logPath, log_tail: tail } },
				};
			}
			const why = exited === undefined ? await whyBusy(files) : null;
			const other = instead === null ? "" : `${instead.why} `;
			return failure(
				"service.start_failed",
				failed !== undefined
					? `${other}The service couldn't be started: ${failed instanceof Error ? failed.message : String(failed)}.`
					: exited === undefined
						? `${other}The service did not answer within ${WAIT_MS / 1000} s.${why === null ? "" : ` ${why.message}`}`
						: `${other}The service exited before it answered${exited === null ? "" : ` (exit ${exited})`}.`,
				{
					hint: `${why === null ? "" : `${why.hint} `}Its log is ${files.logPath}.`,
					details: {
						log: files.logPath,
						...(tail === "" ? {} : { log_tail: tail }),
						...why?.details,
					},
				},
			);
		});

	const control: LocalServiceControl = {
		replaceOlder: (running, askedBy) => guard(() => replaceOlder(running, askedBy)),

		async status() {
			return guard(async () => {
				const now = await settle();
				if (now.kind === "no_read_token") return noRead(now.record);
				if (now.kind === "busy") return unresponsive(now, files);
				if (now.kind === "unchecked") return { ok: false, error: now.error };
				// The settings the next start uses, read now: a running service reports the ones it started with.
				const saved = await settings.read();
				const status =
					now.kind === "running"
						? { ...now.status, settings: saved }
						: notRunning(now.state, now.unreachable, saved);
				return success({ ...status, shipfr: mine });
			});
		},

		start: (input) => startAs(input, "shipfr service start"),

		async serve(input) {
			return guard(
				async () => {
					// One started in the background can be called off until it has the lock. An older starter hands over no mark.
					const after =
						deps.env[BACKGROUND] === undefined
							? undefined
							: (deps.env[AFTER_STOP] ?? (await files.stopMark()) ?? NO_STOP);
					const saved = await settings.read();
					const port = portOf(input, deps.env, saved);
					if (!port.ok) return port;
					// Only a service ShipFR starts in the background takes over: one a person or a supervisor runs is its own.
					const background = deps.env[BACKGROUND] === "1";
					const handover = background ? await files.readHandover() : null;
					const idle = idleOf(deps.env);
					if (!idle.ok) return idle;
					const before = await settle();
					if (before.kind === "no_read_token") return noRead(before.record);
					if (before.kind === "running") return already(before.status);
					if (before.kind === "busy") return unresponsive(before, files);
					if (before.kind === "unchecked") return { ok: false, error: before.error };
					await files.removeStale({ unreachable: before.unreachable });
					const events = createEventLog();
					const stalls =
						deps.stallWatch === undefined
							? undefined
							: createStallWatch({
									module: deps.stallWatch,
									notePath: files.busyPath,
									log: deps.log,
								});
					const { api, images, watching, recover, close, requestBytes } = deps.serving(
						events,
						stalls?.working,
					);
					const web = await deps.web?.();
					const run = (listenOn: number) =>
						runService({
							api,
							...(requestBytes === undefined ? {} : { requestBytes }),
							...(images === undefined ? {} : { images }),
							events,
							...(watching === undefined ? {} : { watching }),
							...(recover === undefined ? {} : { recover }),
							files,
							...(stalls === undefined ? {} : { stalls }),
							port: listenOn,
							network: saved.network,
							settings: saved,
							idleMs: idle.value,
							version: deps.version,
							pid: deps.pid,
							platform: os,
							log: deps.log,
							...(deps.hold === undefined ? {} : { hold: deps.hold }),
							...(web === undefined ? {} : { web }),
							started: {
								background,
								idle_ms: idle.value,
								projects_home: nonEmpty(deps.env.SHIPFR_PROJECTS_HOME),
								home: deps.home ?? homedir(),
							},
							...(after === undefined ? {} : { after }),
							...(handover === null ? {} : { replaces: handover }),
							...(deps.user === undefined ? {} : { user: deps.user }),
							...(deps.home === undefined ? {} : { home: deps.home }),
							...(deps.ownerUid === undefined ? {} : { ownerUid: deps.ownerUid }),
							// The key the web app seals its private cookies with, in the data folder (ADR 0033).
							browserKey: createBrowserKey(
								files.dataFolder,
								deps.ownerUid === undefined ? {} : { ownerUid: deps.ownerUid },
							),
							...(deps.onShutdownSignal === undefined
								? {}
								: { onShutdownSignal: deps.onShutdownSignal }),
						});
					// With no port of its own to keep to, a replacement tries the old service's, so an open page still finds it; one
					// taken meanwhile only means another port.
					const old = port.value === 0 ? (handover?.port ?? 0) : port.value;
					let result = await run(old);
					const refusedPort = result.kind === "failed" && result.error.details?.port === old;
					if (refusedPort && port.value === 0 && old !== 0) result = await run(0);
					if (result.kind === "started" && handover !== null) {
						await files.removeHandover(handover.session);
					}
					if (result.kind !== "started") close?.();
					else void result.stopped.finally(() => close?.());
					if (result.kind === "failed") return { ok: false, error: result.error };
					if (result.kind === "called_off") return calledOff(result.why, files);
					if (result.kind === "held") {
						// Another start won the lock a moment ago.
						const now = await settle();
						if (now.kind === "no_read_token") return noRead(now.record);
						if (now.kind === "running") return already(now.status);
						if (now.kind === "unchecked") return { ok: false, error: now.error };
						return now.kind === "busy"
							? unresponsive(now, files)
							: failure(
									"service.start_failed",
									"Another service took the lock and then went away.",
								);
					}
					return success({
						outcome: "started",
						status: { ...result.status, shipfr: mine },
					} satisfies ServiceStart);
				},
				// The foreground service's stderr is its log: a thrown failure is said as the log says an error (ADR 0033).
				logged,
			);
		},

		async stop() {
			// The read-only CLI refuses it first; a read-only control never sends the token a stop needs.
			if (readOnly) return refused("service stop");
			return guard(async () => {
				// Before the look: a start that takes the lock after it finds the mark (SHIP-757).
				const marked = await files.markStop();
				const answer = <T>(outcome: Outcome<T>): Outcome<T> =>
					marked ? outcome : withWarnings(outcome, [NOT_MARKED]);
				const before = await settle();
				if (before.kind === "busy") return unresponsive(before, files);
				if (before.kind === "unchecked") return { ok: false, error: before.error };
				if (before.kind === "stopped") {
					const removed = await files.removeStale({ unreachable: before.unreachable });
					return answer(
						success({
							outcome: "not_running",
							pid: null,
							address: null,
							removed_stale: removed,
						} as const),
					);
				}
				return answer(await stopService(before.record));
			});
		},

		async open({ scope }) {
			return guard(async () => {
				const start = await startAs({}, "shipfr open");
				if (!start.ok) return start;
				const now = await probe();
				if (now.kind === "no_read_token") return noRead(now.record);
				if (now.kind === "unchecked") return { ok: false, error: now.error };
				if (now.kind !== "running") {
					return failure("service.unavailable", "The service stopped right after it started.", {
						hint: "Run `shipfr open` again.",
					});
				}
				const { record } = now;
				const found = await fits(record, now.status);
				if (!found.ok) return found;
				// Each service serves its own app, which fits it. One from before the record said its API reads that app's files
				// as they are now, and an upgrade may have put this version's there.
				const { fit, api_version } = found.value;
				if (fit === "incompatible" || (fit === "older" && record.api_version === undefined)) {
					return failure(
						"service.version_mismatch",
						`The running service is shipfr ${now.status.version ?? "?"}, not ${deps.version}, so it can't open this version's app.`,
						{ hint: "Run `shipfr service stop`, then `shipfr open` again." },
					);
				}
				const token = tokenOf(record);
				if (token === undefined) return noRead(record);
				const client = createLocalClient({
					address: record.address,
					token,
					apiVersion: sharedApiVersion(API_VERSION, api_version ?? API_VERSION),
					whyNoAnswer: () => whyBusy(files),
				});
				const shown = await client.showProject(scope);
				let project: WebOpen["project"] = null;
				if (shown.ok) {
					const { uid, key, name } = shown.value;
					project = { uid, key, name };
				} else if (scope.project !== undefined || !NO_PROJECT_HERE.has(shown.error.code)) {
					return shown;
				}
				const to =
					project === null ? "/" : `/projects/${encodeURIComponent(project.key ?? project.uid)}`;
				// No sign-in: the board opens at its address, here and from the network (ADR 0023).
				const opened: WebOpen = {
					url: `${record.address}${to}`,
					address: record.address,
					network_urls: (now.status.network ?? []).map((address) => `${address}${to}`),
					project,
					started: start.value.outcome !== "already_running",
					opened: false,
				};
				return withWarnings(success(opened), start.warnings);
			});
		},

		async set(input) {
			if (readOnly) return refused("service set");
			return guard(async () => {
				const written = await settings.set(input);
				const now = await probe();
				const next = written.settings;
				let restart = false;
				if (now.kind === "running") {
					// What the running service does, against what the settings now ask for. Its port is the one in its record.
					const listening = now.status.settings.network;
					const port = Number(new URL(now.record.address).port);
					restart = listening !== next.network || (next.port !== null && next.port !== port);
				}
				const outcome: Outcome<ServiceSet> = {
					ok: true,
					value: { ...written, restart_needed: restart },
					warnings: [
						...(restart
							? [
									{
										code: "service.restart_needed" as const,
										severity: "warning" as const,
										message:
											"The running service keeps its port and network until it restarts: run `shipfr service stop`, and the next command, `shipfr open` or `shipfr service start` starts it with these settings.",
									},
								]
							: []),
						...(next.network && next.port === null
							? [
									{
										code: "service.port_not_set" as const,
										severity: "warning" as const,
										message:
											"No port is set, so the network address changes at every start: set one with `shipfr service set --port <port>`.",
									},
								]
							: []),
					],
				};
				return outcome;
			});
		},
	};
	return control;
}

/**
 * A running service's status, whichever shipfr started it. One from before SHIP-318 (0.11.0-pre.5) answers without
 * `network` and `settings`: it listens on 127.0.0.1 only, as a service started with the default settings does
 * (SHIP-322). One from before ADR 0033 answers without `owner_check`: any user on this machine can reach it. One from
 * before ADR 0035 answers without `api_version`: it says no API version.
 */
function fromAnyVersion(status: ServiceStatus): ServiceStatus {
	const answered: Partial<ServiceStatus> = status;
	return {
		...status,
		network: answered.network ?? [],
		settings: answered.settings ?? { port: null, network: false },
		// One from before ADR 0033 checks no connection's owner.
		owner_check: answered.owner_check ?? "unavailable",
		api_version: answered.api_version ?? null,
	};
}

/** Why the current folder names no project: `shipfr open` then opens the workspace instead. */
const NO_PROJECT_HERE: ReadonlySet<ShipfrError["code"]> = new Set<ShipfrError["code"]>([
	"scope.no_project",
	"project.not_registered",
	"project.not_initialized",
]);

/** A lock written where this process can't look its pid up: another computer, container or host name (SHIP-399). */
function writtenElsewhere(
	state: ExaminedServiceFiles,
	lock: ServiceLock,
): Extract<Probe, { kind: "busy" }> {
	const from = state.lockFrom === null || state.lockFrom === "here" ? "name" : state.lockFrom;
	return {
		kind: "busy",
		state,
		message: `The service lock was written ${elsewhere(lock, from, "service").written}.`,
		elsewhere: true,
	};
}

async function unresponsive(
	{ state, message }: Extract<Probe, { kind: "busy" }>,
	files: ServiceFiles,
): Promise<Outcome<never>> {
	const { lock, lockFrom, present } = state;
	const why = await whyBusy(files);
	if (why !== null) {
		// It runs and will go on, so its lock is no one's to delete.
		return failure("service.unavailable", `${message} ${why.message}`, {
			hint: why.hint,
			details: {
				pid: lock?.pid ?? null,
				host: lock?.host ?? null,
				lock: files.lockPath,
				...why.details,
			},
		});
	}
	const unless =
		lock === null || lockFrom === null || lockFrom === "here"
			? "If no ShipFR service is running"
			: elsewhere(lock, lockFrom, "service").unless;
	return failure("service.unavailable", message, {
		hint: `${unless}, delete ${present.join(" and ")}, then try again.`,
		details: { pid: lock?.pid ?? null, host: lock?.host ?? null, lock: files.lockPath },
	});
}

/** `service stop` couldn't leave the mark that calls off a start under way: a full disk, a folder that refuses it. */
const NOT_MARKED: Diagnostic = {
	code: "service.stop_not_marked",
	severity: "warning",
	message:
		"ShipFR couldn't write its note of this stop in the data folder, so a start that is under way now may bring the service back.",
};

/** A start that gave up because of a stop, or because its data folder went (SHIP-757). The next one starts as ever. */
function calledOff(why: CalledOff, files: ServiceFiles): Outcome<never> {
	return failure(
		"service.start_failed",
		why === "stopped"
			? "`shipfr service stop` was run while the service was starting, so this start gave up."
			: `${files.folder} was removed while the service was starting, so this start gave up and didn't make it again.`,
		{
			hint: "To start ShipFR again, run `shipfr service start`. An agent sends its call again.",
			details: { reason: why },
		},
	);
}

/**
 * How `service start` starts the service in the background: in its own session with no stdin, so closing the terminal
 * that ran it doesn't stop it; its output to its log; from the data folder; and with no console window on Windows,
 * where a detached child gets one otherwise (ADR 0036).
 */
export function serviceSpawnOptions(
	logFd: number,
	dataFolder: string,
	env: Readonly<Record<string, string | undefined>>,
): SpawnOptions {
	return {
		detached: true,
		windowsHide: true,
		stdio: ["ignore", logFd, logFd],
		cwd: dataFolder,
		env: { ...env },
	};
}

/**
 * What a background service's log tail says of its port: taken (`port_in_use`) or refused by the system
 * (`port_reserved`), told only by its failed listen (`listen EADDRINUSE`, `listen EACCES`), never by another failure
 * the tail holds (an EACCES opening a file, say); null otherwise.
 */
export function portFailure(
	tail: string,
	port: number,
	host: string,
	os: NodeJS.Platform,
): ShipfrError | null {
	if (/\blisten EADDRINUSE\b/.test(tail)) return portInUse(port, host);
	if (/\blisten EACCES\b/.test(tail)) return portReserved(port, host, os);
	return null;
}

/** The port: `--port`, else `SHIPFR_SERVICE_PORT`, else the port setting (ADR 0022), else 0 (the OS picks). */
function portOf(
	input: ServiceStartInput,
	env: Readonly<Record<string, string | undefined>>,
	saved: ServiceSettings,
): Outcome<number> {
	if (input.port !== undefined) return success(input.port);
	const text = env.SHIPFR_SERVICE_PORT ?? "";
	if (text === "") return success(saved.port ?? 0);
	const port = /^\d{1,5}$/.test(text) ? Number(text) : Number.NaN;
	return port >= 1 && port <= 65535
		? success(port)
		: failure(
				"invalid_input",
				`SHIPFR_SERVICE_PORT is ${JSON.stringify(text)}, not a port from 1 to 65535.`,
			);
}

/** The idle timeout: `SHIPFR_SERVICE_IDLE_MS`, else 30 minutes. */
function idleOf(env: Readonly<Record<string, string | undefined>>): Outcome<number> {
	const text = env.SHIPFR_SERVICE_IDLE_MS ?? "";
	if (text === "") return success(DEFAULT_IDLE_MS);
	const ms = /^\d{1,10}$/.test(text) ? Number(text) : 0;
	return ms > 0
		? success(ms)
		: failure(
				"invalid_input",
				`SHIPFR_SERVICE_IDLE_MS is ${JSON.stringify(text)}, not a number of milliseconds above 0.`,
			);
}

/**
 * The environment for a service that takes over from an older one: this process's, without a `SHIPFR_` variable of its
 * own (an agent's port, home or idle time), and with what the old service's record says it was started with.
 */
export function handoverEnv(
	env: Readonly<Record<string, string | undefined>>,
	{ started }: Pick<ServiceHandover, "started">,
	dataFolder: string,
	os: NodeJS.Platform,
): Record<string, string | undefined> {
	return {
		...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("SHIPFR_"))),
		[os === "win32" ? "USERPROFILE" : "HOME"]: started.home,
		SHIPFR_HOME: resolve(dataFolder),
		SHIPFR_SERVICE_IDLE_MS: String(started.idle_ms),
		...(started.projects_home === null ? {} : { SHIPFR_PROJECTS_HOME: started.projects_home }),
	};
}

/** What an upgrade took away from under this process, in words: ShipFR's own file too, or only its Node. */
function goneWords(gone: readonly string[], own: boolean): string {
	const what = own ? "ShipFR was" : "The Node that ShipFR runs on was";
	const are = gone.length === 1 ? "is" : "are";
	return `${what} upgraded or removed since this process started: ${gone.join(" and ")} ${are} gone.`;
}

/** Why the `shipfr` on the PATH isn't started, in words. */
function refusedWords({ why }: RefusedShipfr): string {
	switch (why.kind) {
		case "project":
			return `it is in ${why.folder}, the project this process runs in, and a project can bring a program of that name`;
		case "package_bin":
			return "a node_modules/.bin holds a project's programs";
		case "relative":
			return "its folder on the PATH isn't a full path, so it depends on where a program starts";
		case "shim":
			return "it names no ShipFR file that is there, and to run it as it is would leave a console window open";
		case "no_node":
			return "there is no node.exe beside it or on the PATH to run it";
	}
}

/** `env` with this PATH: on Windows its name can have any case, and a second one of another case would be there too. */
function withPath(
	env: Readonly<Record<string, string | undefined>>,
	path: string,
	os: NodeJS.Platform,
): Record<string, string | undefined> {
	const isPath = (name: string): boolean => (os === "win32" ? name.toUpperCase() : name) === "PATH";
	return {
		...Object.fromEntries(Object.entries(env).filter(([name]) => !isPath(name))),
		PATH: path,
	};
}

function nonEmpty(text: string | undefined): string | null {
	return text === undefined || text === "" ? null : text;
}

function withWarnings<T>(outcome: Outcome<T>, warnings: readonly Diagnostic[]): Outcome<T> {
	return outcome.ok ? { ...outcome, warnings: [...outcome.warnings, ...warnings] } : outcome;
}

function success<T>(value: T): Outcome<T> {
	return { ok: true, value, warnings: [] };
}

function failure(
	code: ShipfrError["code"],
	message: string,
	extra: { hint?: string; details?: Readonly<Record<string, unknown>> } = {},
): Outcome<never> {
	return { ok: false, error: { code, message, ...extra } };
}

/** A port's expected failure (`PortFailure` carries a `ShipfrError`) as its outcome, anything else as `internal`. */
/**
 * A thrown error as a log line describes it (`errorText`): a parser's error, or one that carries a parser's error as
 * its cause, loses its message, and then the file it was about is named (SHIP-346.5 review r2).
 */
function logged(error: unknown): string {
	const text = errorText(error);
	const path = (error as { error?: ShipfrError }).error?.details?.path;
	return text.startsWith("(") && typeof path === "string" ? `${text} in ${path}` : text;
}

async function guard<T>(
	run: () => Promise<Outcome<T>>,
	describe?: (error: unknown) => string,
): Promise<Outcome<T>> {
	try {
		return await run();
	} catch (error) {
		const known = (error as { error?: ShipfrError }).error;
		if (known !== undefined && typeof known.code === "string") {
			return {
				ok: false,
				error: describe === undefined ? known : { ...known, message: describe(error) },
			};
		}
		return failure(
			"internal",
			describe === undefined
				? unexpected(error instanceof Error ? error.message : String(error))
				: unexpected(describe(error)),
			{
				hint: "Run `shipfr diagnostics` and include the file in a report; nothing is sent.",
			},
		);
	}
}

/** An unexpected error's message: what it said, then that it is a bug in ShipFR (ADR 0034). */
function unexpected(text: string): string {
	const said = text.trim();
	return `Unexpected error: ${/[.!?]$/.test(said) ? said : `${said}.`} This is a bug in ShipFR.`;
}

/** Under read-only, what to ask for: the read-only CLI refuses `service stop` (ADR 0035). */
export const READ_ONLY_RESTART_HINT =
	"Ask the person you work with to run `shipfr service stop`; the next call starts the service of this version.";

/**
 * A running service whose record has no read token: one from before ADR 0035, which a read-only caller never uses with
 * the token.
 */
export function noReadToken(running: string, mine: string): Outcome<never> {
	return {
		ok: false,
		error: {
			code: "service.version_mismatch",
			message: `The running ShipFR service (version ${running}) has no read token, so this read-only connection can't use it and the call was not sent. Nothing was written.`,
			hint: READ_ONLY_RESTART_HINT,
			details: { service_version: running, version: mine, reason: "no_read_token" },
		},
	};
}
