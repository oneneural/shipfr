import { randomBytes } from "node:crypto";
import type { Change, ServiceEvent, StoppedReason } from "@shipfr/contracts";

/** How many changes the service keeps for clients that reconnect, when none is set. */
export const DEFAULT_KEEP = 1000;

const CURSOR = /^([0-9a-f]{16})\.(\d{1,15})$/;

export interface EventLogOptions {
	/** How many of the latest changes are kept for replay. */
	readonly keep?: number;
	readonly now?: () => Date;
	/** This run's id in every cursor; new and random by default. */
	readonly run?: string;
}

/** A client's place in the log: the events to send first, then each new one through its listener until closed. */
export interface Subscription {
	/** The replay after the client's cursor and `ready`, or one `resync`. */
	readonly initial: readonly ServiceEvent[];
	close(): void;
}

/**
 * The service's changes in memory, for its event stream. Core publishes each change here (it is the `EventSink`); a
 * stream subscribes with the cursor its client last saw. Nothing outlives the run: a cursor from another run gets
 * `resync`.
 */
export interface EventLog {
	/** Assigns the change the next cursor and tells every subscriber. Never throws. */
	publish(change: Change): void;
	/** Opens a subscription after `lastEventId` (none: from now). Replay and live events never overlap or skip. */
	subscribe(lastEventId: string | undefined, listener: (event: ServiceEvent) => void): Subscription;
	/** Tells every subscriber the service is stopping; later subscriptions get `stopped` at once. */
	stop(reason: StoppedReason): void;
	/** Resolves once every subscription has closed (at once when none is open). */
	drained(): Promise<void>;
	/** The cursor of the latest change (`<run>.0` before the first). */
	readonly cursor: string;
	readonly keep: number;
	/** Subscriptions open now. */
	readonly open: number;
}

type ChangeEvent = Extract<ServiceEvent, { type: "change" }>;

export function createEventLog(options: EventLogOptions = {}): EventLog {
	const keep = Math.max(1, options.keep ?? DEFAULT_KEEP);
	const now = options.now ?? (() => new Date());
	const run = options.run ?? randomBytes(8).toString("hex");
	const kept: ChangeEvent[] = [];
	const listeners = new Set<(event: ServiceEvent) => void>();
	let seq = 0;
	// The highest seq no longer kept: a cursor below it has missed changes the log can't give.
	let dropped = 0;
	let stopped: StoppedReason | undefined;
	let onDrained: (() => void) | undefined;
	const cursorAt = (n: number): string => `${run}.${n}`;

	const resync = (reason: Extract<ServiceEvent, { type: "resync" }>["reason"]): ServiceEvent => ({
		type: "resync",
		cursor: cursorAt(seq),
		reason,
	});

	const initialFor = (lastEventId: string | undefined): ServiceEvent[] => {
		const ready: ServiceEvent = { type: "ready", cursor: cursorAt(seq) };
		if (lastEventId === undefined || lastEventId === "") return [ready];
		const match = CURSOR.exec(lastEventId);
		if (match === null) return [resync("malformed")];
		if (match[1] !== run) return [resync("other_run")];
		const after = Number(match[2]);
		if (after > seq) return [resync("ahead")];
		if (after < dropped) return [resync("too_old")];
		return [...kept.filter((event) => Number(event.cursor.slice(run.length + 1)) > after), ready];
	};

	return {
		get cursor() {
			return cursorAt(seq);
		},
		keep,
		get open() {
			return listeners.size;
		},

		publish(change) {
			if (stopped !== undefined) return;
			seq += 1;
			const event: ChangeEvent = {
				...change,
				type: "change",
				cursor: cursorAt(seq),
				at: now()
					.toISOString()
					.replace(/\.\d{3}Z$/, "Z"),
			};
			kept.push(event);
			if (kept.length > keep) {
				kept.shift();
				dropped = seq - keep;
			}
			for (const listener of listeners) {
				try {
					listener(event);
				} catch {
					// One broken stream never stops the others, or the write that published this.
				}
			}
		},

		subscribe(lastEventId, listener) {
			if (stopped !== undefined) {
				return {
					initial: [{ type: "stopped", cursor: cursorAt(seq), reason: stopped }],
					close: () => undefined,
				};
			}
			// Read the replay and add the listener in the same synchronous step, so no change falls between them.
			const initial = initialFor(lastEventId);
			listeners.add(listener);
			let closed = false;
			return {
				initial,
				close: () => {
					if (closed) return;
					closed = true;
					listeners.delete(listener);
					if (listeners.size === 0) onDrained?.();
				},
			};
		},

		stop(reason) {
			if (stopped !== undefined) return;
			stopped = reason;
			const event: ServiceEvent = { type: "stopped", cursor: cursorAt(seq), reason };
			for (const listener of [...listeners]) {
				try {
					listener(event);
				} catch {
					// As in publish.
				}
			}
		},

		drained() {
			if (listeners.size === 0) return Promise.resolve();
			return new Promise<void>((resolve) => {
				const previous = onDrained;
				onDrained = () => {
					previous?.();
					resolve();
				};
			});
		},
	};
}
