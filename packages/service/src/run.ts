import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import type { ServiceStatus, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { type ServiceFiles, type ServiceLock, serviceLockFor } from "@shipfr/store";
import { createServiceApp } from "./app.ts";

/** The address the service listens on; nothing listens on any other interface. */
export const LOOPBACK = "127.0.0.1";

/** The idle timeout when none is set: 30 minutes with no request. */
export const DEFAULT_IDLE_MS = 30 * 60 * 1000;

export interface RunServiceOptions {
	/** ShipFR in-process over the real adapters, as the CLI runs it. */
	readonly api: ShipfrApi;
	readonly files: ServiceFiles;
	/** 0 lets the OS pick a free port. */
	readonly port: number;
	readonly idleMs: number;
	readonly version: string;
	readonly pid: number;
	readonly now?: () => Date;
	/** Registers the stop to run on SIGTERM or SIGINT. */
	readonly onShutdownSignal?: (stop: () => void) => void;
	/** One line for the service's log: start, stop and errors, never a request body or the token. */
	readonly log?: (line: string) => void;
}

export type RunServiceResult =
	| {
			readonly kind: "started";
			readonly status: ServiceStatus;
			/** Resolves once the service has stopped and removed its files. */
			readonly stopped: Promise<void>;
			readonly stop: (why: string) => void;
	  }
	/** Another service holds the lock (null: its lock file can't be read yet). */
	| { readonly kind: "held"; readonly holder: ServiceLock | null }
	| { readonly kind: "failed"; readonly error: ShipfrError };

/**
 * Runs the service: takes the lock, listens on 127.0.0.1, then writes the record clients find it by. It stops on
 * request, on a signal, or after `idleMs` with no request: it removes its record first (so a record with nothing
 * listening is always stale), finishes requests in flight, closes, and releases its lock.
 */
export async function runService(options: RunServiceOptions): Promise<RunServiceResult> {
	const { files, version, pid } = options;
	const now = options.now ?? (() => new Date());
	const log = options.log ?? (() => undefined);
	const session = randomBytes(16).toString("hex");
	const token = randomBytes(32).toString("base64url");
	const startedAt = now();

	const claim = await files.claim(serviceLockFor(session, pid, startedAt));
	if (!claim.claimed) return { kind: "held", holder: claim.holder };

	let port = 0;
	let inFlight = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopping = false;
	let markStopped = (): void => undefined;
	const stopped = new Promise<void>((resolve) => {
		markStopped = resolve;
	});
	const address = (): string => `http://${LOOPBACK}:${port}`;
	const status = (requests: number): ServiceStatus => ({
		running: true,
		stale: false,
		data_folder: files.dataFolder,
		pid,
		address: address(),
		version,
		started_at: startedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
		uptime_seconds: Math.max(0, Math.floor((now().getTime() - startedAt.getTime()) / 1000)),
		requests,
	});

	const armIdle = (): void => {
		if (timer !== undefined) clearTimeout(timer);
		timer =
			inFlight === 0 && !stopping ? setTimeout(() => stop("idle"), options.idleMs) : undefined;
	};

	const app = createServiceApp({
		api: options.api,
		token,
		port: () => port,
		status,
		onStop: () => stop("asked to stop"),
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
	});
	const server = createAdaptorServer({ fetch: app.fetch });

	function stop(why: string): void {
		if (stopping) return;
		stopping = true;
		if (timer !== undefined) clearTimeout(timer);
		void (async () => {
			await files.removeRecord(session).catch(() => undefined);
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				if ("closeIdleConnections" in server) server.closeIdleConnections();
			});
			await files.releaseLock(session).catch(() => undefined);
			log(`${now().toISOString()} stopped: ${why}`);
			markStopped();
		})();
	}

	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(options.port, LOOPBACK, () => {
				server.off("error", reject);
				resolve();
			});
		});
	} catch (error) {
		await files.releaseLock(session).catch(() => undefined);
		const reason = error instanceof Error ? error.message : String(error);
		log(`${now().toISOString()} could not listen: ${reason}`);
		return {
			kind: "failed",
			error: {
				code: "service.start_failed",
				message: `The service could not listen on ${LOOPBACK}:${options.port}: ${reason}`,
				hint:
					options.port === 0
						? "Try again in a moment."
						: "Choose another port with --port, or leave it out so the OS picks a free one.",
				details: { port: options.port },
			},
		};
	}
	port = (server.address() as AddressInfo).port;

	try {
		await files.writeRecord({
			...serviceLockFor(session, pid, startedAt),
			schema_version: 1,
			address: address(),
			port,
			token,
			version,
		});
	} catch (error) {
		await new Promise<void>((resolve) => server.close(() => resolve()));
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
	log(`${now().toISOString()} started at ${address()} (pid ${pid}, shipfr ${version})`);
	return { kind: "started", status: status(0), stopped, stop };
}
