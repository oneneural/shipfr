import {
	API_VERSION_HEADER,
	EVENTS_ROUTE,
	SERVICE_EVENT_TYPES,
	type ServiceEvent,
	type ShipfrError,
} from "@shipfr/contracts";
import { createSseParser } from "./sse.ts";

export interface SubscribeOptions {
	/** The cursor of the last event this client saw; without one, the stream starts now. */
	readonly cursor?: string;
	/** Each event in order: changes, `ready` on every connect, `resync`, and `stopped` last. */
	readonly onEvent: (event: ServiceEvent) => void;
	/** Told each time the connection drops and the subscription is about to reconnect; `ready` follows once it has. */
	readonly onDrop?: () => void;
	/** Ends the subscription. */
	readonly signal?: AbortSignal;
	/** The first wait before reconnecting, doubled after each failed try up to `maxRetryMs`. Default 500 ms. */
	readonly retryMs?: number;
	readonly maxRetryMs?: number;
	/**
	 * Reconnect when nothing, not even the service's heartbeat comment, has come for this long. Default 45 s, three
	 * of the service's 15 s heartbeats.
	 */
	readonly silenceMs?: number;
}

/**
 * Why a subscription ended, with the cursor of the last event it saw:
 * - `stopped`: the service sent `stopped`; a new service has a new address and token, so find it again.
 * - `refused`: the service turned the stream away (401, 403, or another 4xx such as `api.version_unsupported`), with its
 *   error.
 * - `unavailable`: nothing listens at the address any more, it failed with a 5xx (its error, when it gave one), or it
 *   answered without an event stream.
 * - `aborted`: the caller's signal.
 */
export type SubscriptionEnd =
	| {
			readonly reason: "stopped";
			readonly cursor: string | undefined;
			readonly event: Extract<ServiceEvent, { type: "stopped" }>;
	  }
	| {
			readonly reason: "refused" | "unavailable";
			readonly cursor: string | undefined;
			readonly error: ShipfrError;
	  }
	| { readonly reason: "aborted"; readonly cursor: string | undefined };

const RETRY_MS = 500;
const MAX_RETRY_MS = 5000;
const SILENCE_MS = 45_000;

/** How one connection ended. */
type Drop =
	| { readonly kind: "stopped"; readonly event: Extract<ServiceEvent, { type: "stopped" }> }
	| { readonly kind: "dropped" };

/**
 * Follows the service's event stream until it stops, refuses, goes away or the signal aborts. A dropped connection
 * (a reset, a timeout, silence) is opened again with `Last-Event-ID`, so the caller gets what it missed once each,
 * or one `resync`. Rejects only when `onEvent` throws.
 */
export async function subscribeEvents(
	target: {
		readonly address: string;
		readonly token?: string;
		readonly apiVersion: string;
		readonly fetch: typeof fetch;
	},
	options: SubscribeOptions,
): Promise<SubscriptionEnd> {
	const { signal } = options;
	let cursor = options.cursor;
	let base = options.retryMs ?? RETRY_MS;
	const max = options.maxRetryMs ?? MAX_RETRY_MS;
	const silenceMs = options.silenceMs ?? SILENCE_MS;
	let wait = base;
	const end = (reason: "refused" | "unavailable", error: ShipfrError): SubscriptionEnd => ({
		reason,
		cursor,
		error,
	});

	for (;;) {
		if (signal?.aborted) return { reason: "aborted", cursor };
		const attempt = new AbortController();
		const abort = (): void => attempt.abort();
		signal?.addEventListener("abort", abort, { once: true });
		try {
			let response: Response;
			try {
				response = await target.fetch(`${target.address}${EVENTS_ROUTE}`, {
					headers: {
						...(target.token === undefined ? {} : { authorization: `Bearer ${target.token}` }),
						accept: "text/event-stream",
						// The API version this client was written for (ADR 0035), as on every request.
						[API_VERSION_HEADER]: target.apiVersion,
						...(cursor === undefined ? {} : { "last-event-id": cursor }),
					},
					credentials: "same-origin",
					signal: attempt.signal,
				});
			} catch (error) {
				if (signal?.aborted) return { reason: "aborted", cursor };
				if (causeCode(error) === "ECONNREFUSED") {
					return end("unavailable", {
						code: "service.unavailable",
						message: `Nothing is listening at ${target.address}.`,
						hint: "Run `shipfr service status`; a new service has a new address and token.",
						details: { sent: false },
					});
				}
				options.onDrop?.();
				await pause(wait, signal);
				wait = Math.min(wait * 2, max);
				continue;
			}

			if (response.status === 401 || response.status === 403) {
				return end("refused", await refusal(response));
			}
			// Any other failure the service explains with an outcome keeps its code and hint: a refusal of the request
			// (4xx, such as `api.version_unsupported` for a version it doesn't serve) ends it as refused, and the service's
			// own failure (5xx) as unavailable.
			const told = response.ok ? undefined : await outcomeError(response);
			if (told !== undefined) return end(response.status < 500 ? "refused" : "unavailable", told);
			const type = response.headers.get("content-type") ?? "";
			if (!response.ok || !type.startsWith("text/event-stream") || response.body === null) {
				await response.body?.cancel().catch(() => undefined);
				return end("unavailable", {
					code: "service.unavailable",
					message: `The service at ${target.address} answered HTTP ${response.status} without an event stream.`,
					hint: "Restart it with `shipfr service stop` and `shipfr service start`.",
					details: { sent: true },
				});
			}

			wait = base;
			const drop = await read(response.body, attempt, silenceMs, {
				onEvent: (event) => {
					cursor = event.cursor;
					options.onEvent(event);
				},
				onRetry: (ms) => {
					base = ms;
					wait = ms;
				},
			});
			if (drop.kind === "stopped") return { reason: "stopped", cursor, event: drop.event };
			if (signal?.aborted) return { reason: "aborted", cursor };
			options.onDrop?.();
			await pause(wait, signal);
			wait = Math.min(wait * 2, max);
		} finally {
			signal?.removeEventListener("abort", abort);
			attempt.abort();
		}
	}
}

/** Reads one connection's events until `stopped`, the end of the body, an error, or silence. */
async function read(
	body: ReadableStream<Uint8Array>,
	attempt: AbortController,
	silenceMs: number,
	handlers: { onEvent(event: ServiceEvent): void; onRetry(ms: number): void },
): Promise<Drop> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let stopped: Extract<ServiceEvent, { type: "stopped" }> | undefined;
	let failure: unknown;
	const parser = createSseParser({
		onRetry: handlers.onRetry,
		onMessage: (message) => {
			if (stopped !== undefined || failure !== undefined) return;
			const event = eventOf(message.data);
			if (event === null) return;
			try {
				handlers.onEvent(event);
			} catch (error) {
				failure = error;
				return;
			}
			if (event.type === "stopped") stopped = event;
		},
	});
	let silence: ReturnType<typeof setTimeout> | undefined;
	const listen = (): void => {
		if (silence !== undefined) clearTimeout(silence);
		silence = setTimeout(() => attempt.abort(), silenceMs);
	};
	// Silence or the caller's abort ends the read here too, whatever the fetch does with its signal.
	const stop = (): void => {
		reader.cancel().catch(() => undefined);
	};
	attempt.signal.addEventListener("abort", stop, { once: true });
	try {
		listen();
		for (;;) {
			let chunk: Awaited<ReturnType<typeof reader.read>>;
			try {
				chunk = await reader.read();
			} catch {
				return { kind: "dropped" };
			}
			if (chunk.done)
				return stopped === undefined ? { kind: "dropped" } : { kind: "stopped", event: stopped };
			listen();
			parser.feed(decoder.decode(chunk.value, { stream: true }));
			if (failure !== undefined) throw failure;
			if (stopped !== undefined) return { kind: "stopped", event: stopped };
		}
	} finally {
		attempt.signal.removeEventListener("abort", stop);
		if (silence !== undefined) clearTimeout(silence);
		await reader.cancel().catch(() => undefined);
	}
}

/** The event in one message's data, or null for data that isn't one (ignored, as SSE clients ignore unknown events). */
function eventOf(data: string): ServiceEvent | null {
	try {
		const value = JSON.parse(data) as { type?: unknown; cursor?: unknown };
		return SERVICE_EVENT_TYPES.includes(value.type as ServiceEvent["type"]) &&
			typeof value.cursor === "string"
			? (value as ServiceEvent)
			: null;
	} catch {
		return null;
	}
}

async function refusal(response: Response): Promise<ShipfrError> {
	const told = await outcomeError(response);
	if (told !== undefined) return told;
	return {
		code: "service.refused",
		message: `The service refused the event stream (HTTP ${response.status}).`,
	};
}

/** The error a failed answer's outcome carries, or undefined when its body is no ShipFR outcome (read once). */
async function outcomeError(response: Response): Promise<ShipfrError | undefined> {
	try {
		const body = (await response.json()) as { ok?: boolean; error?: ShipfrError };
		if (body.ok === false && typeof body.error?.code === "string") return body.error;
	} catch {
		// Not an outcome.
	}
	return undefined;
}

/** Waits `ms`, or less if the signal aborts. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve();
		const done = (): void => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal?.addEventListener("abort", done, { once: true });
	});
}

/** The system error code under a failed `fetch` (`fetch failed` wraps it as its cause). */
export function causeCode(error: unknown): string | undefined {
	for (
		let e: unknown = error;
		typeof e === "object" && e !== null;
		e = (e as { cause?: unknown }).cause
	) {
		const code = (e as { code?: unknown }).code;
		if (typeof code === "string") return code;
		if (e === (e as { cause?: unknown }).cause) break;
	}
	return undefined;
}
