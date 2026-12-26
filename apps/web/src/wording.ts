import { useSyncExternalStore } from "react";
import { DEFAULT_WORDING, wordingProblem } from "./issue-prompt.ts";
import { privateValue, subscribePrivate, updatePrivate } from "./private-cookies.ts";

// SHIP-420: the person's own wording of the short prompt, as this browser keeps it. It can name a client or a project,
// so it is sealed like the page's other private preferences (ADR 0033). What it may hold and what it becomes for an
// issue are in `issue-prompt.ts`.

const COOKIE = "shipfr_prompt";

/** The wording kept, as it was saved; null when it is ShipFR's own. */
export function keptWording(): string | null {
	return privateValue(COOKIE) ?? null;
}

/**
 * The wording a prompt is made with now: the person's, or null for ShipFR's own. `problem` says why the kept one isn't
 * used: a newer ShipFR may have kept a placeholder this one doesn't know, which must not be sent as typed.
 */
export function usedWording(): {
	readonly wording: string | null;
	readonly problem: string | null;
} {
	const wording = keptWording();
	const problem = wording === null ? null : wordingProblem(wording);
	return { wording: problem === null ? wording : null, problem };
}

/** The wording kept, kept current. */
export function useKeptWording(): string | null {
	return useSyncExternalStore(subscribePrivate, keptWording);
}

/** Keeps the person's wording; null for ShipFR's own. Only one that `wordingProblem` has nothing against is kept. */
export function keepWording(wording: string | null): void {
	const text = wording?.toWellFormed() ?? "";
	if (wordingProblem(text) !== null) return;
	void updatePrivate(COOKIE, () => (text.trim() === "" || text === DEFAULT_WORDING ? null : text));
}

/** What is typed on the Settings screen and not saved yet, so going to another screen and back doesn't lose it. */
let draft: string | null = null;

export const wordingDraft = {
	get: (): string | null => draft,
	set: (text: string | null): void => {
		draft = text;
	},
};
