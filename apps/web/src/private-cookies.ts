import type { Outcome, WebKey } from "@shipfr/contracts";
import { useSyncExternalStore } from "react";
import { cookieText, cookieValue, writeCookie } from "./lib/cookies.ts";
import { canSeal, importSealKey, openValue, sealValue } from "./lib/sealed.ts";

/**
 * The page's private preferences (ADR 0033): the names you go by (`me.ts`) and where you were in each project
 * (`recent-views.ts`). A browser sends its cookies for 127.0.0.1 to every server there, another user's included, so
 * these two are kept sealed with the browser key (`lib/sealed.ts`) under `<name>_sealed`, and read here once into
 * memory. The key comes from `GET /v1/web/key` and stays in memory. The theme and layout cookies say nothing
 * private and stay plain.
 *
 * Each private cookie's text is the value its plain cookie held before (so `me.ts` and `recent-views.ts` keep their
 * formats). A change shows at once from memory, then is sealed and written in turn; a cookie another tab changed
 * meanwhile is opened first and the change applied to it, so two tabs don't undo each other's.
 */
export type PrivateCookie =
	| "shipfr_me"
	| "shipfr_recent_views"
	| "shipfr_open_in"
	| "shipfr_prompt";

const NAMES: readonly PrivateCookie[] = [
	"shipfr_me",
	"shipfr_recent_views",
	"shipfr_open_in",
	"shipfr_prompt",
];

/**
 * The preferences that had a plain cookie before ADR 0033, whose value is sealed once. A plain cookie of another's name
 * was never ShipFR's: any program on this host can set one, so it is cleared and never read, or it could write the
 * prompt an agent opens with (SHIP-420).
 */
const HAD_PLAIN: readonly PrivateCookie[] = ["shipfr_me", "shipfr_recent_views"];

/** The cookie that holds a private preference sealed. */
function sealedName(name: PrivateCookie): `${PrivateCookie}_sealed` {
	return `${name}_sealed`;
}

/** How the page keeps its private preferences: sealed in cookies, or in memory only (no key, or no WebCrypto). */
export type PrivateMode =
	| { readonly kind: "loading" }
	| { readonly kind: "sealed" }
	| { readonly kind: "memory"; readonly why: string };

let mode: PrivateMode = { kind: "loading" };
let key: CryptoKey | null = null;
const values = new Map<PrivateCookie, string>();
/** Each sealed cookie as this page last read or wrote it: another value there is another tab's. */
const seen = new Map<PrivateCookie, string | undefined>();
const listeners = new Set<() => void>();
let turn: Promise<void> = Promise.resolve();

function changed(): void {
	for (const listener of listeners) listener();
}

/** How each preference's owner keeps an old plain value within its own bounds: `me.ts`, `recent-views.ts`. */
const legacyBounds = new Map<PrivateCookie, (text: string) => string | null>();

/**
 * Keeps an old plain cookie's text (from before ADR 0033, under older limits) within the preference's bounds now, so
 * what is sealed from it stays under 4,000 bytes. Null drops it.
 */
export function boundLegacy(name: PrivateCookie, bound: (text: string) => string | null): void {
	legacyBounds.set(name, bound);
}

/** An old plain cookie's text as kept: within its bounds, or undefined when there is nothing to keep. */
function legacyText(name: PrivateCookie, plain: string | undefined): string | undefined {
	if (plain === undefined || plain === "" || !HAD_PLAIN.includes(name)) return undefined;
	const bound = legacyBounds.get(name);
	return (bound === undefined ? plain : bound(plain)) ?? undefined;
}

/** Runs `work` after every sealing before it, one at a time. */
function inTurn(work: () => Promise<void>): Promise<void> {
	turn = turn.then(work).catch(() => undefined);
	return turn;
}

/** How long the first render waits for the key before the page goes on with its preferences in memory. */
const KEY_WAIT_MS = 2500;

/**
 * Opens the private cookies with the browser key, before the app's first render. The old plain cookies (from before
 * ADR 0033) are read once, sealed under the new names and cleared. A sealed value that doesn't open reads as absent
 * and is cleared. Without a key (refused, not given within `waitMs`, or opening the cookies failed) the preferences
 * live in memory only, and the status bar says so.
 */
export async function loadPrivateCookies(
	fetchKey: () => Promise<Outcome<WebKey>>,
	waitMs = KEY_WAIT_MS,
): Promise<void> {
	if (!canSeal()) {
		keepInMemory(
			"This address isn't one where the browser can seal cookies, so the names you go by and your recent lists last only while this page is open.",
		);
		return;
	}
	let why: string;
	try {
		const pending = fetchKey();
		const answer = await withinTime(pending, waitMs);
		if (answer === undefined) {
			why = `ShipFR didn't give this page its browser key within ${waitMs / 1000} s, so the names you go by and your recent lists last only while this page is open.`;
			// A key that comes later still seals them, from then on.
			void pending.then(lateKey, () => undefined);
		} else if (answer.ok) {
			key = await importSealKey(answer.value.key);
			// The queue swallows a failure, so it is kept here: a page that couldn't open its cookies isn't sealed.
			const opened: { failure?: { readonly error: unknown } } = {};
			await inTurn(async () => {
				try {
					for (const name of NAMES) await adopt(name);
				} catch (error) {
					opened.failure = { error };
				}
			});
			if (opened.failure === undefined) {
				mode = { kind: "sealed" };
				changed();
				return;
			}
			why = messageOf(opened.failure.error);
		} else {
			why = answer.error.message;
		}
	} catch (error) {
		why = messageOf(error);
	}
	keepInMemory(why);
}

/** The work's answer, or undefined when it doesn't come within `ms`. */
async function withinTime<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => resolve(undefined), ms);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * A key that came after the first render gave up waiting: the page seals from then on. What it holds in memory is
 * newer than the sealed cookies, so it is sealed over them; what it doesn't hold is opened from them. A refusal, or a
 * failure while sealing, leaves the page in memory.
 */
async function lateKey(answer: Outcome<WebKey>): Promise<void> {
	if (!answer.ok || mode.kind !== "memory") return;
	let late: CryptoKey;
	try {
		late = await importSealKey(answer.value.key);
	} catch {
		return;
	}
	const sealed: { ok?: true } = {};
	await inTurn(async () => {
		key = late;
		try {
			for (const name of NAMES) {
				const held = values.get(name);
				if (held !== undefined) await seal(name, held);
				else {
					const text = await openCookie(name);
					if (text !== undefined) values.set(name, text);
				}
			}
			sealed.ok = true;
		} catch {
			key = null;
		}
	});
	if (sealed.ok !== true) return;
	mode = { kind: "sealed" };
	changed();
}

function keepInMemory(why: string): void {
	key = null;
	// The old plain cookies are read into memory and cleared: every server on this host receives them, and without a
	// key they can't be sealed. A sealed cookie is left as it is, for when the key comes back.
	for (const name of NAMES) {
		const plain = cookieValue(document.cookie, name);
		if (plain === undefined) continue;
		const text = legacyText(name, plain);
		if (text !== undefined) values.set(name, text);
		writeCookie(cookieText(name, null));
	}
	mode = { kind: "memory", why };
	changed();
}

/** Reads one private cookie into memory: the sealed one, else the old plain one, which is sealed and cleared. */
async function adopt(name: PrivateCookie): Promise<void> {
	const text = await openCookie(name);
	const plain = cookieValue(document.cookie, name);
	if (plain !== undefined) {
		const legacy = legacyText(name, plain);
		if (text === undefined && legacy !== undefined) {
			values.set(name, legacy);
			await seal(name, legacy);
		} else if (text !== undefined) values.set(name, text);
		writeCookie(cookieText(name, null));
	} else if (text !== undefined) values.set(name, text);
}

/** The text of a sealed cookie; undefined when there is none, or it doesn't open (then it is cleared). */
async function openCookie(name: PrivateCookie): Promise<string | undefined> {
	const value = cookieValue(document.cookie, sealedName(name));
	if (key === null || value === undefined || value === "") {
		seen.set(name, value);
		return undefined;
	}
	const text = await openValue(key, sealedName(name), value);
	if (text === null) {
		writeCookie(cookieText(sealedName(name), null));
		seen.set(name, undefined);
		return undefined;
	}
	seen.set(name, value);
	return text;
}

async function seal(name: PrivateCookie, text: string | undefined): Promise<void> {
	if (key === null) return;
	const value = text === undefined ? null : await sealValue(key, sealedName(name), text);
	writeCookie(cookieText(sealedName(name), value));
	seen.set(name, value ?? undefined);
}

/** A private preference's text as this page holds it. */
export function privateValue(name: PrivateCookie): string | undefined {
	return values.get(name);
}

/**
 * Changes a private preference: at once in memory, then sealed into its cookie. `change` gets the current text and
 * answers the new one (null clears it); it runs again on another tab's newer value if there is one.
 */
export function updatePrivate(
	name: PrivateCookie,
	change: (text: string | undefined) => string | null,
): Promise<void> {
	const apply = (text: string | undefined): string | undefined => {
		const next = change(text) ?? undefined;
		if (next === undefined) values.delete(name);
		else values.set(name, next);
		return next;
	};
	apply(values.get(name));
	changed();
	if (key === null) return Promise.resolve();
	return inTurn(async () => {
		let text = values.get(name);
		if (cookieValue(document.cookie, sealedName(name)) !== seen.get(name)) {
			text = apply(await openCookie(name));
			changed();
		}
		await seal(name, text);
	});
}

/** Reads the private cookies again if another tab changed them: as the page comes back into view. */
export function refreshPrivate(): Promise<void> {
	if (key === null) return Promise.resolve();
	return inTurn(async () => {
		let any = false;
		for (const name of NAMES) {
			if (cookieValue(document.cookie, sealedName(name)) === seen.get(name)) continue;
			const text = await openCookie(name);
			if (text === undefined) values.delete(name);
			else values.set(name, text);
			any = true;
		}
		if (any) changed();
	});
}

/** Waits for every change made so far to be sealed into its cookie (tests and a page about to go). */
export function privateWritten(): Promise<void> {
	return turn;
}

/** Calls `listener` whenever a private preference or the mode changes. */
export function subscribePrivate(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** How the page keeps its private preferences now. */
export function privateMode(): PrivateMode {
	return mode;
}

/** How the page keeps its private preferences, kept current. */
export function usePrivateMode(): PrivateMode {
	return useSyncExternalStore(subscribePrivate, privateMode);
}

if (typeof document !== "undefined") {
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") void refreshPrivate();
	});
}
