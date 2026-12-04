import { useSyncExternalStore } from "react";

/**
 * The issue the command palette (SHIP-299.1) and S, P and A (SHIP-299.2) act on: the one open in a project's list
 * (page or pane), else its selected row. The project's list publishes it as it changes and clears it when it goes, so
 * every other screen has none. `ref` is the list's own ref for it (the URL's, for an open issue), which its editors, write queue and
 * conflicts use too.
 */
export interface FocusedIssue {
	readonly projectUid: string;
	readonly ref: string;
}

let focused: FocusedIssue | null = null;
/** A project whose list should open its quick create row once it shows (New issue from another screen). */
let createIn: string | null = null;
const listeners = new Set<() => void>();

function notify(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Sets the issue in focus; null when there is none. A no-op when it is the same one. */
export function setFocusedIssue(next: FocusedIssue | null): void {
	if (next?.projectUid === focused?.projectUid && next?.ref === focused?.ref) return;
	focused = next;
	notify();
}

/** Clears the issue in focus only if it is still the one given: a list that goes never clears its successor's. */
export function clearFocusedIssue(was: FocusedIssue): void {
	if (focused?.projectUid === was.projectUid && focused.ref === was.ref) {
		focused = null;
		notify();
	}
}

export function useFocusedIssue(): FocusedIssue | null {
	return useSyncExternalStore(subscribe, () => focused);
}

/** Asks the project's issue list to open its quick create row, now or as soon as it shows. */
export function requestCreate(projectUid: string): void {
	createIn = projectUid;
	notify();
}

/** Whether a create was asked for this project; answering true takes the request, so it opens once. */
export function takeCreateRequest(projectUid: string): boolean {
	if (createIn !== projectUid) return false;
	createIn = null;
	return true;
}

/** The project a create waits for, kept current. */
export function useCreateRequest(): string | null {
	return useSyncExternalStore(subscribe, () => createIn);
}

/** An issue a project's list should select and focus once it shows (B, back to the previous selection). */
let selectIn: FocusedIssue | null = null;

/** Asks the issue's list to select and focus it, now or as soon as it shows. */
export function requestSelect(issue: FocusedIssue): void {
	selectIn = issue;
	notify();
}

/** The issue a select waits for, kept current. */
export function useSelectRequest(): FocusedIssue | null {
	return useSyncExternalStore(subscribe, () => selectIn);
}

/** Takes the request when it is this project's, so it is done once; answers it, or null. */
export function takeSelectRequest(projectUid: string): FocusedIssue | null {
	if (selectIn?.projectUid !== projectUid) return null;
	const taken = selectIn;
	selectIn = null;
	return taken;
}
