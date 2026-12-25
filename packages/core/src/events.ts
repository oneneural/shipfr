import type { Change } from "@shipfr/contracts";
import type { EventSink } from "./ports.ts";

/**
 * Tells the sink about a write that has landed. A sink that throws is ignored: the change is on disk and the caller
 * gets its result, whatever happens to the clients being told.
 */
export function publish(sink: EventSink | undefined, change: Change): void {
	if (sink === undefined) return;
	try {
		sink.publish(change);
	} catch {
		// Nothing to do: the write stands, and a client that missed the event resyncs or reads again.
	}
}

/** Who made a write, as a change event names them (ADR 0014). */
export interface Attribution {
	readonly actor?: string;
	readonly agent?: string;
	readonly session?: string;
}

/**
 * A write's ports whose sink names `by` on each change it publishes that names no one, so the event and its activity
 * entry say who made it (ADR 0024). A change that names someone already keeps them. A claims reset names its actor
 * itself, so one that names no one is a recovery's, which the write only met: it stays so.
 */
export function attributed<P extends { readonly events?: EventSink | undefined }>(
	ports: P,
	by: Attribution,
): P {
	const { events } = ports;
	if (events === undefined || by.actor === undefined) return ports;
	return {
		...ports,
		events: {
			publish: (change: Change): void =>
				events.publish(
					change.kind === "settings.changed" ||
						change.kind === "project.claims_reset" ||
						change.actor !== undefined
						? change
						: { ...change, ...by },
				),
		},
	};
}
