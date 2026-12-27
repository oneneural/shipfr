import { useCallback, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";

// Every text a person typed and hasn't saved (SHIP-517), in one place, so that nothing leaves the page without a
// question: a link, Back, a closed tab, a reload. Each form holds its text here while it has any. It is kept in this
// page's memory only, never in the browser's storage: what a person typed can be private, and other programs on
// 127.0.0.1 share that storage.

export interface Unsaved {
	/** What it is, as the question names it: "New issue", a document's path. */
	readonly what: string;
	readonly text: string;
	/** Whether it is still on the page at that address, so going there asks nothing. Left out: only where it is now. */
	readonly staysAt?: (pathname: string) => boolean;
}

export interface HeldText extends Unsaved {
	readonly key: string;
}

let held: readonly HeldText[] = [];
const listeners = new Set<() => void>();

function set(next: readonly HeldText[]): void {
	held = next;
	for (const listener of listeners) listener();
}

/**
 * Holds one text under `key`, or lets it go (null). A form does this with `useUnsaved`; a draft that outlives its
 * screen, kept in a module, calls it itself.
 */
export function holdUnsaved(key: string, entry: Unsaved | null): void {
	const at = held.findIndex((each) => each.key === key);
	if (entry === null) {
		if (at !== -1) set(held.filter((each) => each.key !== key));
		return;
	}
	const was = held[at];
	if (was === undefined) set([...held, { ...entry, key }]);
	else if (was.what !== entry.what || was.text !== entry.text || was.staysAt !== entry.staysAt) {
		set(held.map((each) => (each.key === key ? { ...entry, key } : each)));
	}
}

/** Every unsaved text now, oldest first. */
export const unsavedNow = (): readonly HeldText[] => held;

/** The unsaved texts that going to `pathname` would drop. */
export function lostAt(pathname: string): readonly HeldText[] {
	return held.filter((each) => each.staysAt?.(pathname) !== true);
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useUnsavedTexts(): readonly HeldText[] {
	return useSyncExternalStore(subscribe, unsavedNow);
}

/** Whether anything is unsaved: drawn again only when that changes, not on each key. */
export function useAnyUnsaved(): boolean {
	return useSyncExternalStore(subscribe, () => held.length > 0);
}

/** Whether anything unsaved goes with the view it is typed in: a draft kept for the page's life doesn't. */
export function useAnyUnsavedHere(): boolean {
	return useSyncExternalStore(subscribe, () => held.some((each) => each.staysAt === undefined));
}

/**
 * Holds a form's text while it is typed and not saved; null while there is none. It is let go as the form closes.
 *
 * The answer settles it: call it once the text is saved, before the form goes somewhere else, since what is held
 * otherwise changes only when the form is next drawn. `settle(false)` takes it back, after a save that was refused.
 */
export function useUnsaved(entry: Unsaved | null): (settled?: boolean) => void {
	const key = useId();
	const now = useRef(entry);
	now.current = entry;
	/** The text that was saved: the same text drawn once more isn't unsaved again. */
	const settledText = useRef<string | null>(null);
	useLayoutEffect(() => {
		if (entry === null || entry.text !== settledText.current) settledText.current = null;
		holdUnsaved(key, settledText.current === null ? entry : null);
	});
	useLayoutEffect(() => () => holdUnsaved(key, null), [key]);
	return useCallback(
		(settled = true): void => {
			settledText.current = settled ? (now.current?.text ?? null) : null;
			holdUnsaved(key, settled ? null : now.current);
		},
		[key],
	);
}

/** A form's fields as one text to keep or copy: a lone value as it is, else a line for each, named. Null when empty. */
export function fieldsText(fields: Readonly<Record<string, string>>): string | null {
	const typed = Object.entries(fields).filter(([, value]) => value.trim() !== "");
	const [only] = typed;
	if (only === undefined) return null;
	if (Object.keys(fields).length === 1) return only[1];
	return typed.map(([name, value]) => `${name}: ${value}`).join("\n");
}

/** `entry` for a form: what it is and its text, or null when there is none. */
export function typedIn(what: string, text: string | null): Unsaved | null {
	return text === null || text.trim() === "" ? null : { what, text };
}

/** A draft kept for the page's life: no address drops it, only closing or reloading the page. */
export const everywhere = (): boolean => true;
