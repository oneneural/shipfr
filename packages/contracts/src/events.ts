import type { EditableField } from "./issue.ts";

/** What a write changed. One per successful write that wrote something; none for a failed or unchanged one. */
export type ChangeKind = "issue.created" | "issue.edited" | "project.added" | "project.relocated";

/**
 * What one write did, as core reports it to its `EventSink`. It names what changed and carries no values: a client
 * that shows the record reads it again through the API.
 */
export interface Change {
	readonly kind: ChangeKind;
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		/** The project root, an absolute path on this machine (the new one for `project.relocated`). */
		readonly path: string;
	};
	/** The issue the write changed; null for a project change. */
	readonly issue: { readonly uid: string | null; readonly id: string | null } | null;
	/**
	 * The revision of the file now: the issue file's, or the descriptor's for `project.added`. Null for
	 * `project.relocated`, which writes only the registry.
	 */
	readonly revision: string | null;
	/** The fields whose value changed, in `EDITABLE_FIELDS` order, for `issue.edited`; null otherwise. */
	readonly fields: readonly EditableField[] | null;
}

/** Why a stream got `resync` instead of the events after its cursor. */
export type ResyncReason = "other_run" | "too_old" | "ahead" | "malformed";

/** Why the service ended the stream. */
export type StoppedReason = "asked" | "idle" | "signal";

/**
 * One event on the service's stream (`GET /v1/events`). Each carries a `cursor`, `<run>.<seq>`: the run is new at
 * each service start, and seq counts that run's changes from 1 (0 before the first). It is the SSE `id`, so a client
 * that reconnects with `Last-Event-ID` gets the changes after it.
 * - `change`: one write.
 * - `ready`: the stream is live; any changes after the client's cursor came before it. Sent on every connect.
 * - `resync`: the changes after the client's cursor can't be given (see `ResyncReason`); read everything again.
 * - `stopped`: the service is stopping; the stream ends after this event.
 */
export type ServiceEvent =
	| (Change & { readonly type: "change"; readonly cursor: string; readonly at: string })
	| { readonly type: "ready"; readonly cursor: string }
	| { readonly type: "resync"; readonly cursor: string; readonly reason: ResyncReason }
	| { readonly type: "stopped"; readonly cursor: string; readonly reason: StoppedReason };

export type ServiceEventType = ServiceEvent["type"];

export const SERVICE_EVENT_TYPES: readonly ServiceEventType[] = [
	"change",
	"ready",
	"resync",
	"stopped",
];

/** `GET`: the event stream, `text/event-stream`; the SSE `event` is the event's `type` and `id` its cursor. */
export const EVENTS_ROUTE = "/v1/events";
