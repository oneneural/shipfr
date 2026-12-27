import { answerLost, type ServiceClient } from "@shipfr/client";
import {
	type EditIssueInput,
	isOwnerUnchecked,
	type Outcome,
	type ServiceEvent,
	type ServiceStatus,
	type ShipfrError,
	type WebKey,
} from "@shipfr/contracts";
import { useSyncExternalStore } from "react";
import { accessOf, type Connection } from "./state.ts";

// Whether this page's ShipFR answers, in one place (SHIP-517). A service can go away under an open page: it is stopped,
// or a newer ShipFR replaces it (SHIP-421). The page then stays as it is, with what was typed in it, and only its reads
// and writes stop until its service answers at the same address again.
//
// What answers there next may be another program: another user's, or a ShipFR with another data folder. So after any
// gap the page first asks for the browser key (ADR 0033) and compares it with the one it was opened with: the same key
// is the same data folder and owner. Until then no call, image or code is asked for, since those name projects,
// documents and searches.

/**
 * Why nothing can be read or saved now:
 * - `stopped`: the service said it is stopping;
 * - `unreachable`: nothing that is ShipFR answers;
 * - `refused`: the service turned this page away (its address, origin or network);
 * - `unchecked`: the service couldn't check who is calling (ADR 0033), as on a busy machine;
 * - `incompatible`: a service answers that doesn't serve this page's API version, so the page must be loaded again;
 * - `other`: what answers doesn't have this page's browser key;
 * - `unsure`: a ShipFR answers, and this page never had a key to know it by, so the person says whether to go on.
 */
export type Away =
	| "stopped"
	| "unreachable"
	| "refused"
	| "unchecked"
	| "incompatible"
	| "other"
	| "unsure";

export interface ServiceConnection {
	/** The connection as the status bar shows it. */
	readonly connection: Connection;
	readonly away: Away | null;
	/** Whether a service has answered this page's event stream since it was loaded. */
	readonly answered: boolean;
	/** The version that answers now, when it isn't the one this page is from. */
	readonly replacedBy: string | null;
}

let state: ServiceConnection = {
	connection: "connecting",
	away: null,
	answered: false,
	replacedBy: null,
};
const listeners = new Set<() => void>();

function set(change: Partial<ServiceConnection>): void {
	const next = { ...state, ...change };
	if (
		next.connection === state.connection &&
		next.away === state.away &&
		next.answered === state.answered &&
		next.replacedBy === state.replacedBy
	) {
		return;
	}
	state = next;
	for (const listener of listeners) listener();
}

/** Told of each change, at once. */
export function onConnection(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The connection now, for code that isn't drawing. */
export const connectionNow = (): ServiceConnection => state;

/** Whether nothing can be sent now, so a field that saves as it is left stays open with its text. */
export const isAway = (): boolean => state.away !== null;

export function useConnection(): ServiceConnection {
	return useSyncExternalStore(onConnection, connectionNow);
}

/**
 * Whether a failed read is tried again because the service went away under it, whatever else it retries: the read then
 * waits until one answers (`pauseReadsWhileAway`), and what it had read stays shown. Not on a page no service has
 * answered yet, which says so at once.
 */
export function waitsForService(failures: number, error: Error): boolean {
	return failures < 3 && state.answered && accessOf(error) === "unreachable";
}

// Knowing the service again.

/** The browser key this page was opened with, in memory only; null when it has none (a plain network address). */
let ownKey: string | null = null;
/** Counts each time the service may have become another one: a dropped stream, its end, a lost answer. */
let gaps = 0;
/** Whether there was a gap since the service was last known to be this page's. */
let doubted = false;
let askKey: (() => Promise<Outcome<WebKey>>) | null = null;
let recognising: { readonly gap: number; readonly answer: Promise<Recognised> } | null = null;

/** `same`: this page's service. `keyless`: the page has no key to compare. Otherwise why it isn't known. */
type Recognised = "same" | "keyless" | Exclude<Away, "stopped" | "unsure">;

/**
 * Takes the browser key the page is opened with, from the page's first ask, to know the service by later. A key that
 * comes after a gap isn't taken: it may be another's.
 */
export function openedWith(answer: Promise<Outcome<WebKey>>): void {
	const gap = gaps;
	void answer.then(
		(told) => {
			if (told.ok && gap === gaps && ownKey === null) ownKey = told.value.key;
		},
		() => undefined,
	);
}

function doubt(): void {
	gaps += 1;
	doubted = true;
}

/** Asks what answers now for its key and compares it, one ask at a time for each gap. */
function recognise(): Promise<Recognised> {
	if (recognising?.gap === gaps) return recognising.answer;
	const asked = { gap: gaps, answer: compareKey() };
	recognising = asked;
	const done = (): void => {
		if (recognising === asked) recognising = null;
	};
	void asked.answer.then(done, done);
	return asked.answer;
}

async function compareKey(): Promise<Recognised> {
	if (ownKey === null) return "keyless";
	if (askKey === null) return "unreachable";
	const own = ownKey;
	const told = await askKey();
	if (told.ok) return told.value.key === own ? "same" : "other";
	if (told.error.code === "service.unavailable") return "unreachable";
	if (told.error.code === "api.version_unsupported") return "incompatible";
	// It never looked at the request, so it says nothing of whose ShipFR this is.
	if (isOwnerUnchecked(told.error)) return "unchecked";
	return "other";
}

/**
 * Whether a call may be sent now. In doubt, the service is asked for its key first; a page without one goes by its
 * stream. While the stream lives, a service known again ends the doubt.
 */
async function mayAsk(): Promise<boolean> {
	while (!isAway()) {
		if (!doubted) return true;
		const gap = gaps;
		const told = await recognise();
		// The stream dropped again meanwhile, so the answer is from before that drop: ask again.
		if (gap !== gaps) continue;
		const live = state.connection === "live";
		if (isAway() || (told !== "same" && !(told === "keyless" && live))) return false;
		if (live) doubted = false;
		return true;
	}
	return false;
}

/**
 * Answers once this page's service is known to answer: before the page asks for a part of its own code, which runs with
 * everything the page holds.
 */
export async function whenKnown(): Promise<void> {
	while (!(await mayAsk())) {
		await new Promise<void>((resolve) => {
			const done = (): void => {
				clearTimeout(timer);
				stop();
				resolve();
			};
			const stop = onConnection(done);
			// A doubt can end with no change to tell of.
			const timer = setTimeout(done, 1000);
		});
	}
}

/** Whether the page can ask for an image now, whose address names its project and path. */
export const mayAskNow = (): boolean => !isAway() && !doubted;

// Following the service.

/** What following the service needs of its client, so the rules are tested without one. */
export interface Followed {
	readonly subscribe: ServiceClient["subscribe"];
	readonly webKey: () => Promise<Outcome<WebKey>>;
	readonly status: () => Promise<Outcome<Pick<ServiceStatus, "version">>>;
	/** Each event of this page's service; `again` when changes may have been missed: read everything again. */
	readonly onEvent: (event: ServiceEvent, again: boolean) => void;
	readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const FIRST_WAIT_MS = 500;
const MAX_WAIT_MS = 5000;

/** Goes on with the service that answers, on the person's word (`unsure`); null while nothing is asked. */
let onWord: (() => void) | null = null;

/** The person says the ShipFR that answers is theirs. */
export function goOn(): void {
	onWord?.();
}

/**
 * Follows the service for as long as the page is open. The stream ending is never the end of the page: it is asked for
 * again, at the same address and from the last cursor, and the page goes on when its service answers. An event stream
 * that drops says nothing about the calls beside it, so the service counts as unreachable only once its key can't be
 * read either; a page without a key can't tell, so it waits for the stream.
 */
export async function follow(service: Followed, signal: AbortSignal): Promise<void> {
	const pause = service.pause ?? sleep;
	askKey = service.webKey;
	let cursor: string | undefined;
	let wait = FIRST_WAIT_MS;
	/** The version this page is from: the first that answered it. */
	let ownVersion: string | null = null;
	/** Whether a page without a key needs the person's word: its service stopped, or another run has answered. */
	let needsWord = false;

	const compareVersion = async (): Promise<void> => {
		const gap = gaps;
		const told = await service.status();
		if (signal.aborted || gap !== gaps || !told.ok) return;
		const { version } = told.value;
		if (version === null) return;
		ownVersion ??= version;
		set({ replacedBy: version === ownVersion ? null : version });
	};

	while (!signal.aborted) {
		/** Ends this stream alone, when it isn't this page's service. */
		const stream = new AbortController();
		const stop = (): void => stream.abort();
		signal.addEventListener("abort", stop, { once: true });
		/** Counts this stream's connections. */
		let connects = 0;
		/** Whether this stream's service is known; its events wait in `early` until it is. */
		let known = false;
		let early: ServiceEvent[] = [];

		const settle = (): void => {
			// A short drop loses no event, but a page without a key refused its reads meanwhile.
			const again = state.away !== null || (doubted && ownKey === null);
			known = true;
			needsWord = false;
			doubted = false;
			onWord = null;
			wait = FIRST_WAIT_MS;
			set({ connection: "live", away: null, answered: true });
			void compareVersion();
			const held = early;
			early = [];
			for (const [index, event] of held.entries()) {
				cursor = event.cursor;
				service.onEvent(event, again && index === 0);
			}
		};

		const meet = async (event: ServiceEvent): Promise<void> => {
			const connect = connects;
			let gap: number;
			let told: Recognised;
			do {
				gap = gaps;
				told = await recognise();
				if (signal.aborted || connect !== connects || known) return;
				// A call's answer was lost meanwhile: ask again.
			} while (gap !== gaps);
			if (told === "same") settle();
			else if (told === "keyless") {
				// The same run goes on after a dropped connection. Another run may be anyone's.
				if (event.type === "resync" && event.reason === "other_run") needsWord = true;
				if (!needsWord) settle();
				else {
					onWord = settle;
					set({ connection: "stopped", away: "unsure" });
				}
			} else {
				set({ connection: "stopped", away: told });
				stream.abort();
			}
		};

		const probe = async (): Promise<void> => {
			const gap = gaps;
			const told = await recognise();
			if (signal.aborted || gap !== gaps || known) return;
			if (told === "same") {
				if (state.away !== null) set({ connection: "reconnecting", away: null });
			} else if (told === "keyless") {
				if (state.away === null) set({ connection: "stopped", away: "unreachable" });
			} else if (state.away !== "stopped" || told !== "unreachable") {
				set({ connection: "stopped", away: told });
			}
		};

		const end = await service.subscribe({
			...(cursor === undefined ? {} : { cursor }),
			signal: stream.signal,
			onDrop: () => {
				doubt();
				connects += 1;
				known = false;
				early = [];
				onWord = null;
				if (state.away === null) set({ connection: "reconnecting" });
				else if (state.away === "unsure") set({ away: "unreachable" });
				void probe();
			},
			onEvent: (event) => {
				if (known) {
					cursor = event.cursor;
					service.onEvent(event, false);
					return;
				}
				early.push(event);
				// A `resync` takes the place of `ready` on a connect whose cursor can't be served, so it means live too.
				if (event.type !== "ready" && event.type !== "resync") return;
				if (doubted) void meet(event);
				else settle();
			},
		});
		signal.removeEventListener("abort", stop);
		if (signal.aborted) return;
		const wasKnown = known;
		if (end.reason === "stopped") needsWord = true;
		known = false;
		onWord = null;
		doubt();
		if (end.reason !== "aborted") {
			// The end of another's stream says nothing of this page's service.
			if (end.reason !== "stopped" || wasKnown || state.away === null) {
				set({ connection: "stopped", away: awayOf(end) });
			} else if (state.away === "unsure") set({ away: "unreachable" });
		}
		await pause(wait, signal);
		wait = Math.min(wait * 2, MAX_WAIT_MS);
	}
}

function awayOf(
	end:
		| { readonly reason: "stopped" }
		| { readonly reason: "refused" | "unavailable"; readonly error: ShipfrError },
): Away {
	if (end.reason === "stopped") return "stopped";
	if (end.reason === "unavailable") return "unreachable";
	if (end.error.code === "api.version_unsupported") return "incompatible";
	return isOwnerUnchecked(end.error) ? "unchecked" : "refused";
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = (): void => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

// The gate every call goes through.

/** What a call made while the service is away answers: it never left the page, and nothing sends it later. */
const UNSENT: Outcome<never> = {
	ok: false,
	error: {
		code: "service.unavailable",
		message: "ShipFR can't be reached, so nothing was sent.",
		hint: "What you typed stays on this page. Save it once ShipFR runs again.",
		details: { sent: false },
	},
};

/** The methods that find out what answers, and say nothing private, so they are always sent. */
const ALWAYS: ReadonlySet<string | symbol> = new Set(["status", "webKey", "subscribe"]);

/**
 * Whether a write's form knows better than its input which are the same one, so it goes under the key it gives.
 * What adds a text: "+1" said twice on purpose is two, and only its draft can tell that from a lost one sent again. So
 * it is for a comment (SHIP-428), and for a note and a criterion (SHIP-429), which go through `editIssue`.
 * A new issue (SHIP-430.2): its draft goes under the lost one's key also when it was changed since (`creating.ts`).
 */
function hasOwnKey(method: string | symbol, input: unknown): boolean {
	if (method === "addComment" || method === "createIssue") return true;
	if (method !== "editIssue" || typeof input !== "object" || input === null) return false;
	const { criteria, section } = input as Partial<EditIssueInput>;
	return criteria?.action === "add" || section?.mode === "append";
}

interface LostWrite {
	readonly key: string;
	/** What it answered: it may have been saved. */
	readonly outcome: unknown;
}

/**
 * The service client as the page uses it: a call is sent only to this page's own service. While that is away, or not
 * known again yet, a write is refused and never queued, so nothing goes out by itself later.
 *
 * A write whose answer was lost may have been saved. The same write made again, now or once the service answers, goes
 * under the same idempotency key, so it is never done twice, and until then its answer stays "it may have been".
 * That holds too when the service refuses the next try because it couldn't check who called. A key whose write stopped
 * halfway (`conflict.idempotency_pending`) can answer so for good: a write under a revision then goes under its new key,
 * since one that was saved has changed the revision. A form that keeps its own key for all this (`hasOwnKey`) is left to it.
 */
export function whileAnswering(client: ServiceClient): ServiceClient {
	const lost = new Map<string, LostWrite>();
	return new Proxy(client, {
		get(target, property, receiver) {
			const value: unknown = Reflect.get(target, property, receiver);
			if (typeof value !== "function" || ALWAYS.has(property)) return value;
			return async (input?: unknown, ...rest: unknown[]): Promise<unknown> => {
				const write = hasOwnKey(property, input) ? null : keyed(property, input);
				const before = write === null ? undefined : lost.get(write.same);
				if (!(await mayAsk())) return before?.outcome ?? UNSENT;
				const sent =
					write === null || before === undefined
						? input
						: { ...write.input, idempotency_key: before.key };
				const outcome = (await value.call(target, sent, ...rest)) as Outcome<unknown>;
				const noAnswer = answerLost(outcome);
				// The service may be another by the next call, which can come before the stream says it dropped.
				if (noAnswer && !doubted && askKey !== null) {
					doubt();
					void mayAsk();
				}
				// This try never ran (ADR 0033), which says nothing of the lost one before it: that may have been saved.
				if (before !== undefined && !outcome.ok && isOwnerUnchecked(outcome.error)) {
					return before.outcome;
				}
				if (write !== null) {
					if (noAnswer) lost.set(write.same, { key: before?.key ?? write.key, outcome });
					else if (
						outcome.ok ||
						outcome.error.code !== "conflict.idempotency_pending" ||
						"expected_revision" in write.input
					) {
						lost.delete(write.same);
					}
				}
				return outcome;
			};
		},
	});
}

/** A write's key, and what makes it the same write again: its method and all it says but the key. */
function keyed(
	method: string | symbol,
	input: unknown,
): { readonly input: object; readonly key: string; readonly same: string } | null {
	if (typeof input !== "object" || input === null || !("idempotency_key" in input)) return null;
	const { idempotency_key: key, ...said } = input;
	if (typeof key !== "string") return null;
	return { input: said, key, same: `${String(method)} ${JSON.stringify(said)}` };
}
