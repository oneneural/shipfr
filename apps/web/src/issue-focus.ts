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

/**
 * The issues picked in a project's list or board (ADR 0031, SHIP-337.10), by the list's refs in the order shown: what
 * the palette's bulk commands and S, P and A act on while the list is in view. The list publishes it as it changes
 * and clears it when it goes or nothing is picked.
 */
export interface PickedIssues {
	readonly projectUid: string;
	readonly refs: readonly string[];
}

let picked: PickedIssues | null = null;

/** Sets the picked issues; null, or no refs, when there are none. */
export function setPickedIssues(next: PickedIssues | null): void {
	const value = next === null || next.refs.length === 0 ? null : next;
	if (
		value?.projectUid === picked?.projectUid &&
		value?.refs.length === picked?.refs.length &&
		(value?.refs ?? []).every((ref, index) => picked?.refs[index] === ref)
	) {
		return;
	}
	picked = value;
	notify();
}

/** Clears the picked issues only if they are still this project's: a list that goes never clears its successor's. */
export function clearPickedIssues(projectUid: string): void {
	if (picked?.projectUid !== projectUid) return;
	picked = null;
	notify();
}

export function usePickedIssues(): PickedIssues | null {
	return useSyncExternalStore(subscribe, () => picked);
}
