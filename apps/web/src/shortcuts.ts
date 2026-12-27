import type { ProjectSummary } from "@shipfr/contracts";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { SHORTCUTS, type ShortcutEntry } from "./commands.ts";
import type { Creation } from "./creating.ts";
import { keyReader } from "./keys.ts";

/**
 * The one place the app's keys are bound (SHIP-299.2). `useShortcutHost`, once in the shell, listens to the window and
 * reads each press against the map (`SHORTCUTS` in `commands.ts`); a screen answers an entry with `useShortcuts`. The
 * newest handler of an entry goes first, and the first that answers true takes the key (its default is prevented);
 * one that answers false lets it go on, to an older handler and then the browser.
 *
 * No key fires while typing in a field, while a menu or dialog is open, or with a key already taken by what has focus
 * (`defaultPrevented`), except the map's `anywhere` entries (⌘K, ⌘⇧P), which are read first, before any menu.
 */

/** Answers whether it took the key. */
export type ShortcutHandler = (event: KeyboardEvent) => boolean;

const handlers = new Map<string, ShortcutHandler[]>();

/** Answers the entries named, while mounted. The latest handlers are used without registering again. */
export function useShortcuts(answers: Readonly<Record<string, ShortcutHandler | null>>): void {
	const latest = useRef(answers);
	latest.current = answers;
	const ids = Object.keys(answers).sort().join(" ");
	useEffect(() => {
		const mine = ids
			.split(" ")
			.map((id): [string, ShortcutHandler] => [
				id,
				(event) => latest.current[id]?.(event) ?? false,
			]);
		for (const [id, handler] of mine) handlers.set(id, [handler, ...(handlers.get(id) ?? [])]);
		return () => {
			for (const [id, handler] of mine) {
				const rest = (handlers.get(id) ?? []).filter((each) => each !== handler);
				if (rest.length === 0) handlers.delete(id);
				else handlers.set(id, rest);
			}
		};
	}, [ids]);
}

/** A menu or dialog that is open: not one on its way out (Base UI marks it while its closing animation runs). */
const OPEN_LAYER = ["menu", "dialog", "alertdialog"]
	.map((role) => `[role="${role}"]:not([data-ending-style]):not([data-closed])`)
	.join(", ");

/** Inputs that take no text and no arrows: a key on one (a task-list box) is a shortcut, as anywhere else. */
const NOT_TYPED = new Set(["checkbox", "button", "submit", "reset"]);

/**
 * What Enter presses itself when it has focus: buttons, links and the controls drawn as them. A list's row (an issue's,
 * or the selected one on Home and Projects) is left to the list, which opens it and keeps focus in the view.
 */
const PRESSED_BY_ENTER = [
	"button",
	"summary",
	"a[href]:not([data-issue]):not([data-selected])",
	'[role="button"]',
	'[role="tab"]',
	'[role="menuitem"]',
	'[role="option"]',
].join(", ");

/**
 * Whether a key belongs to something else: typing in a field (a checkbox or a button input is none); a menu or dialog
 * that is open, wherever focus is (one a key opened may not have taken focus yet, and keys never act behind it); a
 * listbox or the button that opens a popup while it is open. A disclosure that is open (a docs folder, the decisions) is no layer: it has no popup. The arrows
 * on the pane's edge move the edge. Enter on a focused button, link or control presses it, never the list's Open
 * (SHIP-149).
 */
function typingOrInLayer(event: KeyboardEvent): boolean {
	if (document.querySelector(OPEN_LAYER) !== null) return true;
	const target = event.target instanceof HTMLElement ? event.target : null;
	if (target === null) return false;
	if (event.key === "Enter" && target.closest(PRESSED_BY_ENTER) !== null) return true;
	if (target.isContentEditable || /^(TEXTAREA|SELECT)$/.test(target.tagName)) return true;
	if (target instanceof HTMLInputElement && !NOT_TYPED.has(target.type)) return true;
	if (target.closest('[role="separator"]') !== null && event.key.startsWith("Arrow")) return true;
	return target.closest('[role="listbox"], [aria-haspopup][aria-expanded="true"]') !== null;
}

function dispatch(entry: ShortcutEntry, event: KeyboardEvent): boolean {
	if (event.repeat && entry.repeats !== true) return false;
	for (const handler of handlers.get(entry.id) ?? []) {
		if (handler(event)) {
			event.preventDefault();
			return true;
		}
	}
	return false;
}

const anywhere = SHORTCUTS.filter((entry) => entry.anywhere === true);
const elsewhere = SHORTCUTS.filter((entry) => entry.anywhere !== true);

/** Binds the map to the window: mounted once, in the shell. */
export function useShortcutHost(): void {
	useEffect(() => {
		// ⌘K and ⌘⇧P: first, before a menu or field can take them, typing included.
		const global = keyReader(anywhere);
		const onCapture = (event: KeyboardEvent): void => {
			if (event.isComposing) return;
			const reading = global.read(event, Date.now());
			if (reading.kind === "match" && dispatch(reading.entry, event)) event.stopPropagation();
		};
		// The rest: after what has focus had its chance (a field, the docs tree, a menu's own keys).
		const reader = keyReader(elsewhere);
		const onKey = (event: KeyboardEvent): void => {
			if (event.isComposing || event.defaultPrevented || typingOrInLayer(event)) {
				reader.reset();
				return;
			}
			// A modifier alone starts nothing and keeps a chord waiting.
			if (
				event.key === "Shift" ||
				event.key === "Alt" ||
				event.key === "Meta" ||
				event.key === "Control"
			) {
				return;
			}
			const reading = reader.read(event, Date.now());
			if (reading.kind === "match") dispatch(reading.entry, event);
		};
		window.addEventListener("keydown", onCapture, true);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("keydown", onCapture, true);
			window.removeEventListener("keydown", onKey);
		};
	}, []);
}

/**
 * After a shortcut that changed the view: when focus fell to the page (its element went), it goes to the main view, so
 * the next key and a screen reader start there, until the person clicks or moves it. Focus somewhere real is left
 * alone.
 */
export function keepFocus(): void {
	const active = document.activeElement;
	if (
		active !== null &&
		active !== document.body &&
		active !== document.documentElement &&
		active.isConnected
	) {
		return;
	}
	focusMain();
}

/** Puts focus on the main view: what a shortcut's view change does, and Skip to content (SHIP-433.3). */
export function focusMain(): void {
	const main = document.querySelector<HTMLElement>("main");
	if (main === null) return;
	// Focusable only while it holds focus: a click on its content later must not focus it, or the keys that scroll a
	// pane would scroll the main view instead.
	main.tabIndex = -1;
	main.focus({ preventScroll: true });
	const done = (): void => {
		main.removeAttribute("tabindex");
		main.removeEventListener("blur", done);
		window.removeEventListener("pointerdown", done, true);
	};
	main.addEventListener("blur", done);
	window.addEventListener("pointerdown", done, true);
}

/** A small store: one value, read with `useSyncExternalStore`. */
function store<T>(initial: T): {
	get: () => T;
	set: (next: T) => void;
	use: () => T;
} {
	let value = initial;
	const listeners = new Set<() => void>();
	const subscribe = (listener: () => void): (() => void) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	};
	return {
		get: () => value,
		set: (next) => {
			if (Object.is(next, value)) return;
			value = next;
			for (const listener of listeners) listener();
		},
		use: () => useSyncExternalStore(subscribe, () => value),
	};
}

/** Whether the shortcut reference is open: `?`, the sidebar's button and the palette's command open it. */
export const reference = store(false);

/** Whether the new-project dialog is open (SHIP-299.3): the projects page's and the sidebar's buttons and the palette open it. */
export const newProject = store(false);

/** Whether the add-a-folder dialog is open (ADR 0034): first run, the new-project dialog and the projects page open it. */
export const addFolder = store(false);

/**
 * The project the mount dialog is open for, or null (ADR 0034). It lives outside the empty state that opens it, so a
 * mount made meanwhile, which ends the empty state, leaves the dialog and its refusal in view.
 */
export const mountDocsFor = store<ProjectSummary | null>(null);

/** The full form of a new issue (SHIP-430.2), as it was asked for. */
export interface NewIssueRequest {
	readonly project: ProjectSummary;
	/** What was typed in the quick-create row, which opens the form with it; empty elsewhere. */
	readonly title: string;
	/** The state it starts in; null for the workflow's first. */
	readonly status: string | null;
	/** The row's own sending, so a create whose answer was lost there is never made twice; null for a new one. */
	readonly creation: Creation | null;
	/** What gets focus back when the form closes without an issue. */
	readonly from: Element | null;
	/** Selects the issue in the list the form was opened from; null where there is none, and the form goes to the list. */
	readonly onCreated: ((ref: string) => void) | null;
}

/**
 * The new issue being filled in, or null. It belongs to the app's frame and not to the list that opens it, so what is
 * typed stays when the project is archived, unavailable or gone meanwhile.
 */
export const newIssue = store<NewIssueRequest | null>(null);

/** The project whose new-epic dialog is open (ADR 0031), or null: the Epics page's button and the palette open it. */
export const newEpic = store<string | null>(null);

/** The project whose new-cycle dialog is open (ADR 0031), or null: the Cycles page's button and the palette open it. */
export const newCycle = store<string | null>(null);

/**
 * The project whose new-release dialog is open (ADR 0031), or null: the Releases page's button and the palette open
 * it.
 */
export const newRelease = store<string | null>(null);

/**
 * A command the palette is asked to open at (S, P or A on the open or selected issue: its choices), with where focus
 * was to give it back; null when none waits.
 */
export const paletteRequest = store<{
	readonly command: string;
	readonly from: Element | null;
} | null>(null);

/**
 * A cancel or retry the palette asks of the open issue's attempt (ADR 0030), by its project and execution ID, or null:
 * the issue's Agent work panel opens its form for it, as its own buttons do.
 */
export const controlForm = store<{
	readonly projectUid: string;
	readonly execution: string;
	readonly kind: "cancel" | "retry";
} | null>(null);

/**
 * The issue whose Open in menu is open (SHIP-418), or null: the issue page, the pane, a row or card and the palette open
 * it. One menu serves them all, drawn beside `anchor`, so a long list draws none of its own.
 */
export const openIn = store<{
	/** The project's ref in URLs. */
	readonly project: string;
	/** The issue's ref, as its list or URL names it. */
	readonly issue: string;
	readonly anchor: HTMLElement;
	/** What gets focus back; left out, the anchor. A key pressed on a row gives it back to the row. */
	readonly from?: HTMLElement;
	/** Asked for the default tool (O, SHIP-420): `tool` while that is looked at, `menu` once the menu opens instead. */
	readonly byDefault?: "tool" | "menu";
} | null>(null);
