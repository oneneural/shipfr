import type { ServiceEvent } from "@shipfr/contracts";
import type { EventLog } from "./event-log.ts";

/** How often an idle stream sends a comment line, so a dead peer is found and a live one knows the service is there. */
export const DEFAULT_HEARTBEAT_MS = 15_000;

/** What the client waits before reconnecting, sent once at the start of each stream. */
const RETRY_MS = 1000;

export interface EventStreamOptions {
	readonly log: EventLog;
	readonly lastEventId: string | undefined;
	readonly heartbeatMs: number;
	/** Told when the stream opens and when it closes, for the idle timer: an open stream is a connected client. */
	readonly activity?: { begin(): void; end(): void };
	/** What this client is told of each event: a page off loopback no place on this machine (ADR 0034). All by default. */
	readonly shown?: (event: ServiceEvent) => ServiceEvent;
}

/**
 * One client's event stream as an SSE body. Events wait in this stream's own queue until the client reads them; a
 * client more than the log's `keep` events behind gets `resync` in place of the backlog. The stream ends after a
 * `stopped` event, or when the client goes away.
 */
export function eventStream(options: EventStreamOptions): ReadableStream<Uint8Array> {
	const { log, heartbeatMs, activity } = options;
	const shown = options.shown ?? ((event: ServiceEvent) => event);
	const encoder = new TextEncoder();
	const queue: string[] = [`retry: ${RETRY_MS}\n\n`];
	let wake: (() => void) | undefined;
	let ending = false;
	let closed = false;
	let heartbeat: ReturnType<typeof setInterval> | undefined;

	const push = (frame: string): void => {
		queue.push(frame);
		const resume = wake;
		wake = undefined;
		resume?.();
	};

	const deliver = (event: ServiceEvent): void => {
		if (ending) return;
		if (event.type === "change" && queue.length >= log.keep) {
			// Too far behind to catch up from this queue: read everything again instead.
			queue.length = 0;
			push(frameOf({ type: "resync", cursor: event.cursor, reason: "too_old" }));
			return;
		}
		if (event.type === "stopped") ending = true;
		push(frameOf(shown(event)));
	};

	activity?.begin();
	const subscription = log.subscribe(options.lastEventId, deliver);
	for (const event of subscription.initial) deliver(event);

	const finish = (): void => {
		if (closed) return;
		closed = true;
		if (heartbeat !== undefined) clearInterval(heartbeat);
		subscription.close();
		activity?.end();
		const resume = wake;
		wake = undefined;
		resume?.();
	};

	heartbeat = setInterval(() => {
		if (queue.length === 0) push(": ping\n\n");
	}, heartbeatMs);

	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				while (queue.length === 0 && !ending && !closed) {
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
				}
				const frame = queue.shift();
				if (frame !== undefined) controller.enqueue(encoder.encode(frame));
				if (queue.length === 0 && (ending || closed)) {
					finish();
					controller.close();
				}
			},
			cancel() {
				// The client went away.
				finish();
			},
		},
		{ highWaterMark: 0 },
	);
}

/** One SSE frame: the event's cursor as its id, its type as the event name, and the event as one line of JSON. */
function frameOf(event: ServiceEvent): string {
	return `id: ${event.cursor}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
