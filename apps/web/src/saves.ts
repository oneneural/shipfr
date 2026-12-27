import { useSyncExternalStore } from "react";
import type { EditField, FieldValue } from "./edits.ts";
import { stepText } from "./next-step.ts";
import type { Connection } from "./state.ts";

/**
 * The browser's own writes as the status bar shows them (SHIP-289.7, SHIP-135): how many are on their way, when the
 * last was answered, the last that failed, and the conflicts waiting for the person. Every write (a field edit, a
 * box tick, a board move, a move in the order, a quick create, a reset of claims) takes a `Save` when the person makes
 * the change and ends it once, from the service's answer, so "saved" is never shown before ShipFR answered.
 */

/** A field changed in the file since the page showed it (ADR 0020): theirs is in the file, the person's value is not. */
export interface FieldConflict {
	readonly field: EditField;
	readonly yours: FieldValue;
}

/** A write refused because the issue changed since the page read it, until the person settles or dismisses it. */
export interface SaveConflict {
	/** The issue's key (`issueKey`) for a field's conflict; with ` write` after it for a move's or a tick's. */
	readonly key: string;
	readonly projectUid: string;
	/** The ID (or UID) the link to the issue, or to the milestone, names. */
	readonly issue: string;
	/** What `issue` names; an issue when left out. */
	readonly record?: "milestone";
	/** What happened, in a sentence. */
	readonly message: string;
	/** A field edit's conflict, settled in place on the issue (Keep mine or Take theirs); null for a move or a tick. */
	readonly field: FieldConflict | null;
}

/** The last write that didn't land. */
export interface SaveFailure {
	readonly message: string;
	/** The answer was lost, so it may have been saved. */
	readonly lost: boolean;
}

export interface Saves {
	/** Writes made and not yet answered: queued behind another, or sent. */
	readonly pending: number;
	/** When the last write that saved was answered (`Date.now()`); null when none has, or one failed since. */
	readonly savedAt: number | null;
	readonly failure: SaveFailure | null;
	readonly conflicts: readonly SaveConflict[];
}

export const NO_SAVES: Saves = { pending: 0, savedAt: null, failure: null, conflicts: [] };

/** One write, from the person's change to the service's answer. Only its first end counts. */
export interface Save {
	/** The service answered and the change is in the file. */
	readonly saved: () => void;
	/** It wasn't saved: `message` says why. `lost` when the answer never came, so it may have been. */
	readonly failed: (message: string, lost?: boolean) => void;
	/** It wasn't saved because the issue changed since the page read it. */
	readonly conflict: (message: string, field?: FieldConflict) => void;
	/** It ended with nothing to send: a later change of the same thing took its place. */
	readonly settled: () => void;
}

/** An issue's key in the store: its project and its ID or UID, in any case. */
export function issueKey(projectUid: string, issue: string): string {
	return `${projectUid}:${issue.toUpperCase()}`;
}

/** The pure steps of the store, so its rules are tested without a page. */
export const step = {
	begin: (state: Saves): Saves => ({ ...state, pending: state.pending + 1, failure: null }),
	saved: (state: Saves, at: number): Saves => ({ ...ended(state), savedAt: at }),
	failed: (state: Saves, failure: SaveFailure): Saves => ({
		...ended(state),
		savedAt: null,
		failure,
	}),
	conflict: (state: Saves, conflict: SaveConflict): Saves => ({
		...ended(state),
		conflicts: [...state.conflicts.filter((each) => each.key !== conflict.key), conflict],
	}),
	settled: (state: Saves): Saves => ended(state),
	foundSaved: (state: Saves, message: string, at: number): Saves =>
		state.failure?.lost === true && state.failure.message === message
			? { ...state, failure: null, savedAt: at }
			: state,
	resolve: (state: Saves, key: string): Saves =>
		state.conflicts.some((each) => each.key === key)
			? { ...state, conflicts: state.conflicts.filter((each) => each.key !== key) }
			: state,
	dismissFailure: (state: Saves): Saves =>
		state.failure === null ? state : { ...state, failure: null },
};

function ended(state: Saves): Saves {
	return { ...state, pending: Math.max(0, state.pending - 1) };
}

let state: Saves = NO_SAVES;
const listeners = new Set<() => void>();

function set(next: Saves): void {
	if (next === state) return;
	state = next;
	for (const listener of listeners) listener();
}

/** Ends a write only once, whichever end comes first. */
function onceOnly(): <A extends unknown[]>(end: (...args: A) => void) => (...args: A) => void {
	let done = false;
	return (end) =>
		(...args) => {
			if (done) return;
			done = true;
			end(...args);
		};
}

/**
 * Starts one write of a whole project, not of one issue (resetting its claims, SHIP-289.9): it saves or fails, and
 * never conflicts, since it sends no revision.
 */
export function beginProjectSave(): Pick<Save, "saved" | "failed"> {
	set(step.begin(state));
	const once = onceOnly();
	return {
		saved: once(() => set(step.saved(state, Date.now()))),
		failed: once((message: string, lost = false) => set(step.failed(state, { message, lost }))),
	};
}

/** Starts one write of `issue` (its ID or UID) in `projectUid`, or of the milestone it names. */
export function beginSave(projectUid: string, issue: string, record?: "milestone"): Save {
	set(step.begin(state));
	const once = onceOnly();
	return {
		saved: once(() => set(step.saved(state, Date.now()))),
		failed: once((message: string, lost = false) => set(step.failed(state, { message, lost }))),
		conflict: once((message: string, field?: FieldConflict) =>
			set(
				step.conflict(state, {
					// A field's conflict keeps the person's value, so a later move's or tick's conflict never replaces it.
					key:
						field === undefined
							? `${issueKey(projectUid, issue)} write`
							: issueKey(projectUid, issue),
					projectUid,
					issue,
					...(record === undefined ? {} : { record }),
					message,
					field: field ?? null,
				}),
			),
		),
		settled: once(() => set(step.settled(state))),
	};
}

/** Drops an issue's conflict: settled on the issue, opened from the status bar, or dismissed. */
export function resolveConflict(key: string): void {
	set(step.resolve(state, key));
}

export function dismissFailure(): void {
	set(step.dismissFailure(state));
}

/** The write that failed as lost with `message` was saved after all: the file has it. */
export function foundSaved(message: string): void {
	set(step.foundSaved(state, message, Date.now()));
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The writes' state, kept current. */
export function useSaves(): Saves {
	return useSyncExternalStore(subscribe, () => state);
}

/** An issue's field conflict, if it has one: the conflict view shows it until the person settles it. */
export function useFieldConflict(projectUid: string, issue: string): FieldConflict | null {
	const key = issueKey(projectUid, issue);
	return useSyncExternalStore(
		subscribe,
		() => state.conflicts.find((each) => each.key === key)?.field ?? null,
	);
}

/** How long "Saved" shows with its check before it rests as "All saved" (design guide: a check that fades). */
export const SAVED_MS = 2_000;

/** The status bar's save state, one at a time. */
export type SaveShown =
	/** `unsaved`: every write was answered, and a text a person typed is still only on the page. */
	| { readonly kind: "idle" | "unsaved" | "saving" | "saved" }
	/** Writes on their way while the page isn't connected to the service. */
	| { readonly kind: "waiting"; readonly count: number }
	| { readonly kind: "failed" | "lost"; readonly message: string };

/**
 * What the status bar's save slot shows for `saves`, with the live connection, at `now`; `unsaved` when the page holds a
 * text that isn't saved (`unsaved.ts`).
 */
export function saveShown(
	saves: Saves,
	connection: Connection,
	now: number,
	unsaved = false,
): SaveShown {
	if (saves.pending > 0) {
		return connection === "live" ? { kind: "saving" } : { kind: "waiting", count: saves.pending };
	}
	if (saves.failure !== null) {
		return { kind: saves.failure.lost ? "lost" : "failed", message: saves.failure.message };
	}
	if (saves.savedAt !== null && now - saves.savedAt < SAVED_MS) return { kind: "saved" };
	return { kind: unsaved ? "unsaved" : "idle" };
}

/** The slot's words. */
export function saveLabel(shown: SaveShown): string {
	switch (shown.kind) {
		case "idle":
			return "All saved";
		case "unsaved":
			return "Unsaved text";
		case "saving":
			return "Saving…";
		case "saved":
			return "Saved";
		case "waiting":
			return `Not connected · ${shown.count === 1 ? "1 change" : `${shown.count} changes`} waiting`;
		case "failed":
			return "Not saved";
		case "lost":
			return "Save unconfirmed";
	}
}

/**
 * What a screen reader hears, politely: "Saved" stays "Saved" as the check fades, so the rest is not announced again.
 * Empty until the first write. Typing announces nothing.
 */
export function saveAnnouncement(shown: SaveShown, saves: Saves): string {
	if (shown.kind === "idle" || shown.kind === "unsaved")
		return saves.savedAt === null ? "" : "Saved";
	if (shown.kind === "failed" || shown.kind === "lost") {
		return `${saveLabel(shown)}: ${stepText(shown.message)}`;
	}
	return saveLabel(shown);
}
