import { randomBytes } from "node:crypto";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { platform } from "node:os";
import { createAdaptorServer } from "@hono/node-server";
import {
	API_VERSION,
	type ImageReader,
	type LogSink,
	type ServiceSettings,
	type ServiceStatus,
	type ShipfrApi,
	type ShipfrError,
	type StoppedReason,
} from "@shipfr/contracts";
import {
	type BrowserKey,
	type CalledOff,
	type ServiceFiles,
	type ServiceHandover,
	type ServiceLock,
	type ServiceStarted,
	serviceLockFor,
} from "@shipfr/store";
import { createServiceApp } from "./app.ts";
import { createEventLog, type EventLog } from "./event-log.ts";
import { ANY_IPV4, machineAddresses } from "./network.ts";
import {
	type ConnectionEnds,
	createConnectionEnds,
	createOwnerCheck,
	type OwnerCheck,
	windowsAccount,
} from "./owner.ts";
import type { StallWatch } from "./stall.ts";
import type { ProjectWatching } from "./watch.ts";
import type { WebApp } from "./web.ts";

/**
 * The address the service listens on, and the one this machine's clients use. Nothing listens on another interface
 * unless the network setting is on (ADR 0022).
 */
export const LOOPBACK = "127.0.0.1";

/** The idle timeout when none is set: 30 minutes with no request. */
export const DEFAULT_IDLE_MS = 30 * 60 * 1000;

/** How long a stop waits for event streams to send `stopped` and end, and then for connections to close. */
const STOP_GRACE_MS = 2000;

/**
 * How long a stop waits for the calls in flight to answer before it closes their connections. Longer than a client's
 * 30 s answer timeout, so a client never takes a call cut here for one that never ran (SHIP-326).
 */
const CALLS_GRACE_MS = 60_000;

/** What the log and the `stopped` event say for each way of stopping. */
const STOP_REASON: Readonly<Record<StoppedReason, string>> = {
	asked: "asked to stop",
	idle: "idle",
	signal: "signal",
};

export interface RunServiceOptions {
	/** ShipFR in-process over the real adapters, as the CLI runs it, publishing its changes to `events`. */
	readonly api: ShipfrApi;
	/** The changes the event stream sends; give the same log to the api as its sink. A new one by default. */
	readonly events?: EventLog;
	/**
	 * Watching the projects' files for changes made outside ShipFR, which publishes to `events`: started before the
	 * record is written, so a running service is already watching, and closed first on stop. None: no watching.
	 */
	readonly watching?: ProjectWatching;
	/**
	 * Settles the writes that processes left open when they died (SHIP-262): run once it listens and before it
	 * watches or writes its record, so no client reaches it before, and watching starts from the settled files. A
	 * failure is logged and the service starts anyway: each project's next write settles what is left.
	 */
	readonly recover?: () => Promise<void>;
	/** How often an idle event stream sends a comment line (default 15 s). */
	readonly heartbeatMs?: number;
	/** The built web app to serve at the service's root. None: a page saying it isn't built. */
	readonly web?: WebApp;
	/** The local user the service runs as: who a signed-in browser's edits are by. */
	readonly user?: string;
	/** The OS user's home, a place a page off loopback is never told (ADR 0034). */
	readonly home?: string;
	/**
	 * The OS user the service runs as, by UID, read in `apps/shipfr/src/bin.ts`: only their connections from this
	 * machine are answered (ADR 0033). On Windows `ownerAccount` names them instead, or without it the service asks
	 * `whoami` as it starts (`windowsAccount`). Neither: no owner check, and the status says `owner_check: "unavailable"`.
	 */
	readonly ownerUid?: number;
	/** On Windows, the account the service runs as (`HOST\\dana`); its owner check names it (ADR 0036). */
	readonly ownerAccount?: string;
	/** Finds who holds a connection's other end; this platform's check for the owner by default (tests fake it). */
	readonly ownerCheck?: OwnerCheck;
	/** Keeps each connection's ends as it opens, for the owner check; a new one by default (tests watch it). */
	readonly connections?: ConnectionEnds;
	/** Reads the images documents and issue bodies show (SHIP-305.3), for `GET /v1/image`. None: no images. */
	readonly images?: ImageReader;
	/** The key the web app seals its private cookies with, for `GET /v1/web/key` (ADR 0033). */
	readonly browserKey?: BrowserKey;
	/** The largest request body, `limits.request_bytes` as the service read it when it started (ADR 0033). */
	readonly requestBytes?: number;
	/** Says which file keeps the service busy (SHIP-707): started once it holds the lock, before it reads a project. */
	readonly stalls?: Pick<StallWatch, "start" | "close">;
	readonly files: ServiceFiles;
	/** How it was started, for its record: what a restart keeps, and whether ShipFR may restart it (SHIP-421). */
	readonly started?: ServiceStarted;
	/**
	 * For a service ShipFR starts in the background: the stop mark its starter read (`ServiceFiles.stopMark`). It then runs
	 * only when no stop was asked for since and its folder is still there (SHIP-757).
	 */
	readonly after?: string;
	/** The service this one replaces, for its log. */
	readonly replaces?: Pick<ServiceHandover, "version" | "pid" | "asked_by">;
	/** 0 lets the OS pick a free port. */
	readonly port: number;
	/**
	 * Listen on the local network too (ADR 0022): on every IPv4 interface, answering for this machine's own addresses
	 * from private peers, and never stopping when idle. False by default: 127.0.0.1 only.
	 */
	readonly network?: boolean;
	/** This machine's network addresses the service answers for; read from its interfaces by default (tests fake it). */
	readonly addresses?: () => readonly string[];
	/** The settings in `config.json` it started with, for its status (ADR 0022). The defaults when left out. */
	readonly settings?: ServiceSettings;
	/** With `network` off, how long with no request before it stops itself. */
	readonly idleMs: number;
	readonly version: string;
	readonly pid: number;
	readonly now?: () => Date;
	/** Registers the stop to run on SIGTERM or SIGINT. */
	readonly onShutdownSignal?: (stop: () => void) => void;
	/** One line for the service's log, through the funnel (ADR 0033): start, stop and errors, never a request body. */
	readonly log?: LogSink;
	/** Hands the funnel each token this run made, the read token too (ADR 0035), so no log line ever shows one (ADR 0033). */
	readonly hold?: (credential: string) => void;
	/** The system it runs on, for Windows' own port rules (ADR 0036); this one by default (tests fake it). */
	readonly platform?: NodeJS.Platform;
}

export type RunServiceResult =
	| {
			readonly kind: "started";
			readonly status: ServiceStatus;
			/** Resolves once the service has stopped and removed its files. */
			readonly stopped: Promise<void>;
			readonly stop: (reason: StoppedReason) => void;
	  }
	/** Another service holds the lock (null: its lock file can't be read yet). */
	| { readonly kind: "held"; readonly holder: ServiceLock | null }
	/** Its start was called off before it had the lock: nothing ran. */
	| { readonly kind: "called_off"; readonly why: CalledOff }
	| { readonly kind: "failed"; readonly error: ShipfrError };

/**
 * Runs the service: takes the lock, listens on 127.0.0.1 (or with `network`, on every IPv4 interface), settles
 * interrupted writes, starts watching, then writes the record clients find it by. It stops on request, on a signal,
 * or (with `network` off) after `idleMs` with no request: it removes its record first (so a record with nothing
 * listening is always stale), refuses every call from then on unrun, waits for the calls in flight to answer, closes,
 * and releases its lock. So a call cut off by a clean stop never ran.
 */
export async function runService(options: RunServiceOptions): Promise<RunServiceResult> {
	const { files, version, pid } = options;
	const now = options.now ?? (() => new Date());
	const log: LogSink = options.log ?? (() => undefined);
	const events = options.events ?? createEventLog({ now });
	const session = randomBytes(16).toString("hex");
	const token = randomBytes(32).toString("base64url");
	// The read token (ADR 0035): a request that carries it may call only the read methods.
	const readToken = randomBytes(32).toString("base64url");
	options.hold?.(token);
	options.hold?.(readToken);
	const startedAt = now();

	const claim = await files.claim(serviceLockFor(session, pid, startedAt), options.after);
	if (!claim.claimed) {
		return "calledOff" in claim
			? { kind: "called_off", why: claim.calledOff }
			: { kind: "held", holder: claim.holder };
	}
	options.stalls?.start(session);

	let port = 0;
	let inFlight = 0;
	// ShipFR methods running now (not event streams), and who waits for them to answer during a stop.
	let calling = 0;
	let callsDone = (): void => undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopping = false;
	let markStopped = (): void => undefined;
	const stopped = new Promise<void>((resolve) => {
		markStopped = resolve;
	});
	const network = options.network === true;
	const addresses = options.addresses ?? machineAddresses;
	const settings = options.settings ?? { port: null, network: false };
	// On Windows, which has no UID, the service asks for its own account once as it starts (ADR 0036).
	const account =
		options.ownerAccount ??
		(options.ownerCheck === undefined && options.ownerUid === undefined && platform() === "win32"
			? await windowsAccount()
			: undefined);
	const ownerCheck = options.ownerCheck ?? createOwnerCheck({ uid: options.ownerUid, account });
	const address = (): string => `http://${LOOPBACK}:${port}`;
	const status = (requests: number): ServiceStatus => ({
		running: true,
		stale: false,
		data_folder: files.dataFolder,
		pid,
		address: address(),
		version,
		api_version: API_VERSION,
		started_at: startedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
		uptime_seconds: Math.max(0, Math.floor((now().getTime() - startedAt.getTime()) / 1000)),
		requests,
		network: network ? addresses().map((host) => `http://${host}:${port}`) : [],
		settings,
		owner_check: ownerCheck === undefined ? "unavailable" : "enforced",
	});

	// On the network the service is there to be reached from other machines, so it never stops when idle (ADR 0022).
	const armIdle = (): void => {
		if (timer !== undefined) clearTimeout(timer);
		timer =
			inFlight === 0 && !stopping && !network
				? setTimeout(() => stop("idle"), options.idleMs)
				: undefined;
	};

	const { watching } = options;
	const connections = options.connections ?? createConnectionEnds();
	const app = createServiceApp({
		api: watching === undefined ? options.api : followProjects(options.api, watching),
		token,
		readToken,
		port: () => port,
		status,
		onStop: () => stop("asked"),
		events,
		...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
		...(options.web === undefined ? {} : { web: options.web }),
		...(options.user === undefined ? {} : { user: options.user }),
		places: {
			dataFolder: files.dataFolder,
			...(options.home === undefined ? {} : { home: options.home }),
		},
		...(options.images === undefined ? {} : { images: options.images }),
		...(options.browserKey === undefined ? {} : { browserKey: options.browserKey }),
		...(options.requestBytes === undefined ? {} : { requestBytes: options.requestBytes }),
		...(network ? { network: { addresses } } : {}),
		...(ownerCheck === undefined ? {} : { ownerCheck, connections }),
		log,
		activity: {
			begin: () => {
				inFlight += 1;
				armIdle();
			},
			end: () => {
				inFlight -= 1;
				armIdle();
			},
		},
		// Once a stop begins no call runs, and the stop waits for those already running, so a clean stop never cuts a
		// call it ran: a client that gets no answer from it may run the call another way (SHIP-326).
		calls: {
			begin: () => {
				if (stopping) return false;
				calling += 1;
				return true;
			},
			end: () => {
				calling -= 1;
				if (calling === 0) callsDone();
			},
		},
	});
	const server = createAdaptorServer({ fetch: app.fetch });
	// Each connection's ends, kept as it opens, so a peer that resets it can't hide who it was (ADR 0033).
	server.on("connection", (socket: Socket) => connections.opened(socket));

	function stop(reason: StoppedReason): void {
		if (stopping) return;
		stopping = true;
		if (timer !== undefined) clearTimeout(timer);
		void (async () => {
			// The record goes first, so a client that is refused for the stop finds no service when it looks again and
			// runs its call another way. The lock stays until the end: no other service starts before this one is gone.
			await files.removeRecord(session).catch(() => undefined);
			// After the stop request is answered (its answer is written within this turn): on macOS closing a file
			// watcher blocks the event loop while the process's FSEvents stream is rebuilt, up to seconds each when
			// fseventsd is busy (ADR 0006), and the answer mustn't wait for that.
			await new Promise<void>((resolve) => setImmediate(resolve));
			await watching?.close().catch(() => undefined);
			// Every open event stream gets `stopped` and ends; a client that doesn't read it is cut off after the grace.
			events.stop(reason);
			await withGrace(events.drained());
			// No connection closes while a call runs on it, so every call that ran gets its answer.
			if (calling > 0) {
				log("service", `stopping: waiting for ${calling} call(s) in flight`);
				await withGrace(
					new Promise<void>((resolve) => {
						callsDone = resolve;
					}),
					CALLS_GRACE_MS,
				);
			}
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				// A stream that just ended still finishes its response; its connection is closed once it is idle.
				const closeIdle = (): void => {
					if ("closeIdleConnections" in server) server.closeIdleConnections();
				};
				closeIdle();
				const sweep = setInterval(closeIdle, 20);
				const cut = setTimeout(() => {
					if ("closeAllConnections" in server) server.closeAllConnections();
				}, STOP_GRACE_MS);
				server.once("close", () => {
					clearInterval(sweep);
					clearTimeout(cut);
				});
			});
			await options.stalls?.close();
			await files.releaseLock(session).catch(() => undefined);
			log("service", `stopped: ${STOP_REASON[reason]}`);
			markStopped();
		})();
	}

	const host = network ? ANY_IPV4 : LOOPBACK;
	const os = options.platform ?? platform();
	try {
		// Windows and macOS let a bind on every interface succeed beside another program's on loopback alone, which then
		// keeps the port's loopback connections, the board's own: a loopback bind of the port first, closed at once, finds
		// it (ADR 0036). On macOS it is SO_REUSEADDR, which libuv sets on every socket and Node can't drop: BSD then
		// refuses only a bind to the very same address. Linux refuses the bind below as it is.
		if (network && (os === "win32" || os === "darwin") && options.port !== 0) {
			const probe = createServer();
			await listen(probe, options.port, LOOPBACK);
			await new Promise<void>((resolve) => probe.close(() => resolve()));
		}
		await listen(server, options.port, host);
	} catch (error) {
		await options.stalls?.close();
		await files.releaseLock(session).catch(() => undefined);
		const reason = error instanceof Error ? error.message : String(error);
		log("service", "could not listen", error);
		// A port that is taken is never swapped for another: the address must stay what the settings say (ADR 0022).
		const code = (error as { code?: unknown }).code;
		return {
			kind: "failed",
			error:
				code === "EADDRINUSE"
					? portInUse(options.port, host)
					: code === "EACCES" && options.port !== 0
						? portReserved(options.port, host, os)
						: {
								code: "service.start_failed",
								message: `The service could not listen on ${host}:${options.port}: ${reason}`,
								hint:
									options.port === 0
										? "Try again in a moment."
										: "Choose another port with `shipfr service set --port <port>` or `--port`, or let the OS pick one: `shipfr service set --port auto`.",
								details: { port: options.port, host },
							},
		};
	}
	port = (server.address() as AddressInfo).port;
	await options.recover?.().catch((error: unknown) => {
		log("service", "could not settle interrupted writes", error);
	});
	await watching?.start().catch((error: unknown) => {
		log("service", "could not watch the projects", error);
	});

	try {
		await files.writeRecord({
			...serviceLockFor(session, pid, startedAt),
			schema_version: 1,
			address: address(),
			port,
			token,
			read_token: readToken,
			version,
			api_version: API_VERSION,
			...(options.started === undefined ? {} : { started: options.started }),
		});
	} catch (error) {
		await watching?.close().catch(() => undefined);
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await options.stalls?.close();
		await files.releaseLock(session).catch(() => undefined);
		const shipfr = (error as { error?: ShipfrError }).error;
		return {
			kind: "failed",
			error: shipfr ?? {
				code: "service.start_failed",
				message: `The service could not write its record: ${String(error)}`,
			},
		};
	}

	options.onShutdownSignal?.(() => stop("signal"));
	armIdle();
	log("service", `started at ${address()} (pid ${pid}, shipfr ${version})`);
	if (options.replaces !== undefined) {
		const { version: old, pid: gone, asked_by } = options.replaces;
		log("service", `replaced shipfr ${old} (pid ${gone}), asked for by ${asked_by}`);
	}
	if (network) {
		const reached = status(0).network ?? [];
		log(
			"service",
			`listening on the local network${reached.length === 0 ? " (this machine has no network address yet)" : ` at ${reached.join(", ")}`}`,
		);
	}
	return { kind: "started", status: status(0), stopped, stop };
}

/**
 * The error for a port another program holds (ADR 0022): the service never moves to another port, so the address
 * stays what the settings say.
 */
export function portInUse(port: number, host: string): ShipfrError {
	return {
		code: "service.start_failed",
		message: `Port ${port} is in use by another program, so the service could not listen on ${host}:${port}.`,
		hint: "Stop the program that uses it, or choose another port: `shipfr service set --port <port>`, or `--port <port>` for one start.",
		details: { reason: "port_in_use", port, host },
	};
}

/**
 * The error for a port the system refuses this user (EACCES, ADR 0036): on Windows one in a range it keeps for itself
 * (Hyper-V, WSL, Docker), or held by a program that asked for it alone; elsewhere one below 1024, which needs
 * privileges. The port is never swapped for another.
 */
export function portReserved(port: number, host: string, os: NodeJS.Platform): ShipfrError {
	const choose = "`shipfr service set --port <port>`, or `--port <port>` for one start";
	return os === "win32"
		? {
				code: "service.start_failed",
				message: `Windows refused port ${port}: it is in a range Windows keeps for itself, or a program holds it alone, so the service could not listen on ${host}:${port}.`,
				hint: `Choose a port outside the excluded ranges, which \`netsh interface ipv4 show excludedportrange protocol=tcp\` lists: ${choose}.`,
				details: { reason: "port_reserved", port, host },
			}
		: {
				code: "service.start_failed",
				message: `Port ${port} needs privileges this user doesn't have, so the service could not listen on ${host}:${port}.`,
				hint: `Choose a port from 1024 up: ${choose}.`,
				details: { reason: "port_reserved", port, host },
			};
}

/** Listens on `port` at `host`, or rejects with the system's error (EADDRINUSE, EACCES). */
function listen(server: Server, port: number, host: string): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, host, () => {
			server.off("error", reject);
			resolve();
		});
	});
}

/**
 * The api, with a project add, create, relocate or unregister, and a mount or unmount, answering only once the watching follows it, so a
 * client that changes a file right after can count on the event.
 */
function followProjects(api: ShipfrApi, watching: ProjectWatching): ShipfrApi {
	return {
		...api,
		addProject: async (input) => {
			const result = await api.addProject(input);
			await watching.settled();
			return result;
		},
		relocateProject: async (input) => {
			const result = await api.relocateProject(input);
			await watching.settled();
			return result;
		},
		createProject: async (input) => {
			const result = await api.createProject(input);
			await watching.settled();
			return result;
		},
		// An unregistered project is no longer watched once this answers.
		unregisterProject: async (input) => {
			const result = await api.unregisterProject(input);
			await watching.settled();
			return result;
		},
		// The new mounts are watched, and what they hold taken as seen, before the answer (SHIP-13.12).
		mountDocs: async (input) => {
			const result = await api.mountDocs(input);
			await watching.settled();
			return result;
		},
		unmountDocs: async (input) => {
			const result = await api.unmountDocs(input);
			await watching.settled();
			return result;
		},
	};
}

/** Waits for `done`, or for the grace (the stop grace by default), whichever comes first. */
async function withGrace(done: Promise<void>, graceMs = STOP_GRACE_MS): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		done,
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, graceMs);
		}),
	]);
	if (timer !== undefined) clearTimeout(timer);
}
