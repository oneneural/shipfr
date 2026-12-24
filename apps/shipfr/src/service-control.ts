import { type SpawnOptions, spawn } from "node:child_process";
import { platform } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { createServiceClient, neverSent } from "@shipfr/client";
import type {
	ImageReader,
	LogSink,
	Outcome,
	ServiceControl,
	ServiceSet,
	ServiceSettings,
	ServiceStart,
	ServiceStartInput,
	ServiceStatus,
	ShipfrApi,
	ShipfrError,
	WebOpen,
} from "@shipfr/contracts";
import { errorText } from "@shipfr/core";
import {
	ANY_IPV4,
	createEventLog,
	DEFAULT_IDLE_MS,
	type EventLog,
	LOOPBACK,
	type ProjectWatching,
	portInUse,
	portReserved,
	runService,
	type WebApp,
} from "@shipfr/service";
import {
	createBrowserKey,
	type ExaminedServiceFiles,
	elsewhere,
	isProcessAlive,
	type ServiceFiles,
	type ServiceLock,
	type ServiceRecord,
	type ServiceSettingsFile,
	staleFiles,
} from "@shipfr/store";

export interface ServiceControlDeps {
	readonly files: ServiceFiles;
	/** The service's settings in the data folder's `config.json` (ADR 0022), read at every start. */
	readonly settings: ServiceSettingsFile;
	readonly version: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The Node binary and the shipfr script, to start the service as a new process. */
	readonly execPath?: string;
	readonly entry?: string;
	readonly pid: number;
	/**
	 * What the service runs: ShipFR in-process, publishing each change to `events`, and the watching of the projects'
	 * files that publishes the changes made outside ShipFR to the same log.
	 */
	readonly serving: (events: EventLog) => {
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
	/** The built web app the service serves. */
	readonly web?: WebApp;
	/** The OS user's name: who a signed-in browser's edits are by (SHIP-271.8). */
	readonly user?: string;
	/** The OS user's home: a place a page on the network is never told (ADR 0034). */
	readonly home?: string;
	/** The OS user's UID: only their connections from this machine reach the service (ADR 0033). None on Windows. */
	readonly ownerUid?: number;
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
/** How long a status check waits for the service to answer. */
const PROBE_TIMEOUT_MS = 2_000;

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
	  };

/** A read-only probe's (ADR 0035): a running service whose record has no read token, which it never sends the token. */
type NoReadToken = { readonly kind: "no_read_token"; readonly record: ServiceRecord };

/** `shipfr service start`, `status` and `stop`, and the service itself with `start --foreground`. */
export function createServiceControl(deps: ServiceControlDeps): ServiceControl {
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
		const client = createServiceClient({
			address: record.address,
			token,
			timeoutMs: PROBE_TIMEOUT_MS,
		});
		const outcome = await client.status();
		if (outcome.ok) return { kind: "running", record, status: fromAnyVersion(outcome.value) };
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

	const already = (status: ServiceStatus): Outcome<ServiceStart> =>
		success({ outcome: "already_running", status });

	const control: ServiceControl = {
		async status() {
			return guard(async () => {
				const now = await settle();
				if (now.kind === "no_read_token") return noRead(now.record);
				if (now.kind === "busy") return unresponsive(now, files);
				// The settings the next start uses, read now: a running service reports the ones it started with.
				const saved = await settings.read();
				if (now.kind === "running") return success({ ...now.status, settings: saved });
				return success(notRunning(now.state, now.unreachable, saved));
			});
		},

		async start(input) {
			return guard(async () => {
				const saved = await settings.read();
				const port = portOf(input, deps.env, saved);
				if (!port.ok) return port;
				const before = await settle();
				if (before.kind === "no_read_token") return noRead(before.record);
				if (before.kind === "running") return already(before.status);
				if (before.kind === "busy") return unresponsive(before, files);
				if (deps.execPath === undefined || deps.entry === undefined) {
					return failure("internal", "This shipfr can't start a background service.");
				}
				await files.removeStale({ unreachable: before.unreachable });
				const log = await files.openLog();
				let exited: number | null | undefined;
				let child: ReturnType<typeof spawn>;
				try {
					child = spawn(
						deps.execPath,
						[
							deps.entry,
							"service",
							"start",
							"--foreground",
							...(port.value === 0 ? [] : ["--port", String(port.value)]),
						],
						serviceSpawnOptions(log.fd, files.dataFolder, deps.env),
					);
				} finally {
					await log.close();
				}
				child.once("exit", (code) => {
					exited = code;
				});
				child.once("error", () => {
					exited = null;
				});
				child.unref();
				const deadline = Date.now() + WAIT_MS;
				while (Date.now() < deadline) {
					await sleep(POLL_MS);
					const now = await probe();
					// Another start won the race with a service from before the read token.
					if (now.kind === "no_read_token") return noRead(now.record);
					if (now.kind === "running") {
						return success({
							outcome: now.status.pid === child.pid ? "started" : "already_running",
							status: now.status,
						} satisfies ServiceStart);
					}
					if (exited !== undefined) break;
				}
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
				return failure(
					"service.start_failed",
					exited === undefined
						? `The service did not answer within ${WAIT_MS / 1000} s.`
						: `The service exited before it answered${exited === null ? "" : ` (exit ${exited})`}.`,
					{
						hint: `Its log is ${files.logPath}.`,
						details: { log: files.logPath, ...(tail === "" ? {} : { log_tail: tail }) },
					},
				);
			});
		},

		async serve(input) {
			return guard(
				async () => {
					const saved = await settings.read();
					const port = portOf(input, deps.env, saved);
					if (!port.ok) return port;
					const idle = idleOf(deps.env);
					if (!idle.ok) return idle;
					const before = await settle();
					if (before.kind === "no_read_token") return noRead(before.record);
					if (before.kind === "running") return already(before.status);
					if (before.kind === "busy") return unresponsive(before, files);
					await files.removeStale({ unreachable: before.unreachable });
					const events = createEventLog();
					const { api, images, watching, recover, close, requestBytes } = deps.serving(events);
					const result = await runService({
						api,
						...(requestBytes === undefined ? {} : { requestBytes }),
						...(images === undefined ? {} : { images }),
						events,
						...(watching === undefined ? {} : { watching }),
						...(recover === undefined ? {} : { recover }),
						files,
						port: port.value,
						network: saved.network,
						settings: saved,
						idleMs: idle.value,
						version: deps.version,
						pid: deps.pid,
						platform: os,
						log: deps.log,
						...(deps.hold === undefined ? {} : { hold: deps.hold }),
						...(deps.web === undefined ? {} : { web: deps.web }),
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
					if (result.kind !== "started") close?.();
					else void result.stopped.finally(() => close?.());
					if (result.kind === "failed") return { ok: false, error: result.error };
					if (result.kind === "held") {
						// Another start won the lock a moment ago.
						const now = await settle();
						if (now.kind === "no_read_token") return noRead(now.record);
						if (now.kind === "running") return already(now.status);
						return now.kind === "busy"
							? unresponsive(now, files)
							: failure(
									"service.start_failed",
									"Another service took the lock and then went away.",
								);
					}
					return success({ outcome: "started", status: result.status } satisfies ServiceStart);
				},
				// The foreground service's stderr is its log: a thrown failure is said as the log says an error (ADR 0033).
				logged,
			);
		},

		async stop() {
			// The read-only CLI refuses it first; a read-only control never sends the token a stop needs.
			if (readOnly) return refused("service stop");
			return guard(async () => {
				const before = await settle();
				if (before.kind === "busy") return unresponsive(before, files);
				if (before.kind === "stopped") {
					const removed = await files.removeStale({ unreachable: before.unreachable });
					return success({
						outcome: "not_running",
						pid: null,
						address: null,
						removed_stale: removed,
					} as const);
				}
				const client = createServiceClient({
					address: before.record.address,
					token: before.record.token,
					timeoutMs: WAIT_MS,
				});
				const asked = await client.stop();
				if (!asked.ok) return asked;
				// Stopped means the process has exited: its lock released first, then the pid gone.
				const { pid, session } = before.record;
				const deadline = Date.now() + STOP_WAIT_MS;
				while (Date.now() < deadline) {
					const { lock } = await files.read();
					if (lock?.session !== session && !alive(pid)) return asked;
					await sleep(POLL_MS);
				}
				return failure(
					"service.unavailable",
					`The service (pid ${before.record.pid}) was asked to stop but is still running after ${STOP_WAIT_MS / 1000} s.`,
					{ hint: "Run `shipfr service status` in a moment." },
				);
			});
		},

		async open({ scope }) {
			return guard(async () => {
				const start = await control.start({});
				if (!start.ok) return start;
				const now = await probe();
				if (now.kind === "no_read_token") return noRead(now.record);
				if (now.kind !== "running") {
					return failure("service.unavailable", "The service stopped right after it started.", {
						hint: "Run `shipfr open` again.",
					});
				}
				const { record } = now;
				if (now.status.version !== deps.version) {
					return failure(
						"service.version_mismatch",
						`The running service is shipfr ${now.status.version ?? "?"}, not ${deps.version}, so it can't open this version's app.`,
						{ hint: "Run `shipfr service stop`, then `shipfr open` again." },
					);
				}
				const token = tokenOf(record);
				if (token === undefined) return noRead(record);
				const client = createServiceClient({ address: record.address, token });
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
				return success({
					url: `${record.address}${to}`,
					address: record.address,
					network_urls: (now.status.network ?? []).map((address) => `${address}${to}`),
					project,
					started: start.value.outcome === "started",
					opened: false,
				} satisfies WebOpen);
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

function unresponsive(
	{ state, message }: Extract<Probe, { kind: "busy" }>,
	files: ServiceFiles,
): Outcome<never> {
	const { lock, lockFrom, present } = state;
	const unless =
		lock === null || lockFrom === null || lockFrom === "here"
			? "If no ShipFR service is running"
			: elsewhere(lock, lockFrom, "service").unless;
	return failure("service.unavailable", message, {
		hint: `${unless}, delete ${present.join(" and ")}, then try again.`,
		details: { pid: lock?.pid ?? null, host: lock?.host ?? null, lock: files.lockPath },
	});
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
