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
