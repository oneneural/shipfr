import { answerLost } from "@shipfr/client";
import { CRITERIA_SECTION_LABEL, type CriteriaSection, type Outcome } from "@shipfr/contracts";
import { newKey } from "./edits.ts";
import type { EntryProblem } from "./entry-draft.ts";
import { keyedStore } from "./lib/keyed-store.ts";
import type { Save } from "./saves.ts";
import { everywhere, holdUnsaved, typedIn } from "./unsaved.ts";

// Criteria being added (SHIP-429): Enter takes the line out of the field, so the next one can be typed at once, and
// each is sent in its turn under a key of its own. Like an entry's draft it is kept for the page's life, by issue.

/** The section of an issue that criteria are added to. */
export interface AddingTo {
	readonly projectUid: string;
	/** Its UID, never its ID: an item lands on an issue that was renamed meanwhile. */
	readonly issueUid: string;
	/** What it goes by: its ID, else its UID. */
	readonly name: string;
	readonly section: CriteriaSection;
}

/** An item taken from the field and not known to be written yet, with the one key it is ever sent under. */
interface WaitingItem {
	readonly key: string;
	readonly text: string;
}

export interface Adding {
	/** What is in the field. */
	readonly text: string;
	/** Oldest first; the first is the one being sent. */
	readonly waiting: readonly WaitingItem[];
	readonly sending: boolean;
	/** What happened to the last send: of the first one waiting, or of the one put back in the field. */
	readonly problem: EntryProblem | null;
	/** The ID the last one got, until something else is typed; null for none yet. */
	readonly added: string | null;
}

const EMPTY: Adding = { text: "", waiting: [], sending: false, problem: null, added: null };

/** An empty press this soon after an item was taken is the second of a double one. */
const DOUBLE_PRESS_MS = 1000;

const store = keyedStore<Adding>(EMPTY);
/** When each field's last item was taken (`Date.now()`). */
const takenAt = new Map<string, number>();

export const addingKey = (section: CriteriaSection, projectUid: string, issueUid: string): string =>
	`${section} ${projectUid} ${issueUid}`;

const keyOf = ({ section, projectUid, issueUid }: AddingTo): string =>
	addingKey(section, projectUid, issueUid);

export const adding = store.get;

/** What is being added to a section, live; nothing for no issue. */
export const useAdding = store.use;

/** Whether anything of the person's is in it that the file doesn't have. */
export const isAdding = ({ text, waiting }: Adding): boolean =>
	waiting.length > 0 || text.trim() !== "";

function change(to: AddingTo, next: Partial<Adding>): Adding {
	const now = { ...store.get(keyOf(to)), ...next };
	store.set(keyOf(to), now);
	holdAdding(to, false);
	return now;
}

/** Holds what isn't written yet as unsaved, wherever the person goes; `leaves` when its issue is gone. */
export function holdAdding(to: AddingTo, leaves: boolean): void {
	const { text, waiting } = store.get(keyOf(to));
	const all = [...waiting.map((item) => item.text), text].filter((each) => each.trim() !== "");
	const typed = typedIn(`${CRITERIA_SECTION_LABEL[to.section]} of ${to.name}`, all.join("\n"));
	holdUnsaved(keyOf(to), typed === null || leaves ? typed : { ...typed, staysAt: everywhere });
}

export function typeItem(to: AddingTo, text: string): void {
	const now = store.get(keyOf(to));
	if (text === now.text) return;
	// A problem with one that still waits is told until that one is settled.
	change(to, { text, problem: now.waiting.length > 0 ? now.problem : null, added: null });
}

/** Drops everything that isn't written: the person left the page of an issue that is gone. */
export function dropAdding(to: AddingTo): void {
	store.set(keyOf(to), EMPTY);
	holdAdding(to, false);
}

/** How an item is written. */
export interface ItemSend {
	/** Answers the ID it got. */
	readonly write: (text: string, idempotencyKey: string) => Promise<Outcome<string | null>>;
	/** Starts the write's line in the status bar. */
	readonly begin: () => Pick<Save, "saved" | "failed">;
}

/** Takes the field's line and sends it after those that wait. A second quick press finds the field empty. */
export function addItem(to: AddingTo, send: ItemSend): Promise<void> {
	const key = keyOf(to);
	const { text, waiting } = store.get(key);
	const item = text.trim();
	if (item === "") {
		const again = Date.now() - (takenAt.get(key) ?? 0) < DOUBLE_PRESS_MS;
		if (!again && waiting.length === 0) {
			change(to, { problem: { message: "Write something first.", hint: null }, added: null });
		}
		return Promise.resolve();
	}
	takenAt.set(key, Date.now());
	change(to, { text: "", waiting: [...waiting, { key: newKey(), text: item }] });
	return sendWaiting(to, send);
}

/**
 * Sends those that wait, one at a time. One whose answer was lost goes once more at once under the same key, and stays
 * waiting under it after that, so it is written once however often it is tried. One that is refused goes back into the
 * field with why, and the next goes on.
 */
export async function sendWaiting(to: AddingTo, send: ItemSend): Promise<void> {
	const key = keyOf(to);
	if (store.get(key).sending) return;
	change(to, { sending: true, problem: null, added: null });
	let problem: EntryProblem | null = null;
	for (;;) {
		const [item] = store.get(key).waiting;
		if (item === undefined) break;
		const save = send.begin();
		let outcome: Outcome<string | null>;
		try {
			outcome = await send.write(item.text, item.key);
			if (answerLost(outcome)) outcome = await send.write(item.text, item.key);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			save.failed(message);
			change(to, { sending: false, problem: { message, hint: null } });
			return;
		}
		const now = store.get(key);
		// Dropped while it was on its way: whatever became of it, it isn't in this field any more.
		const rest = now.waiting.filter((each) => each !== item);
		if (outcome.ok) {
			save.saved();
			change(to, { waiting: rest, added: outcome.value });
			continue;
		}
		const { code, message, hint } = outcome.error;
		const lost = answerLost(outcome) || code === "conflict.idempotency_pending";
		if (lost || code === "service.unavailable" || code === "service.refused") {
			const told = lost
				? {
						message: "ShipFR's answer was lost, so this may have been added.",
						hint: "Try again: it is added once.",
					}
				: { message, hint: hint ?? null };
			save.failed(told.message, lost);
			change(to, { sending: false, problem: told });
			return;
		}
		problem = code.startsWith("not_found")
			? { message: `${to.name} isn't in this project any more, so nothing was sent.`, hint: null }
			: { message, hint: hint ?? null };
		save.failed(problem.message);
		const text = now.waiting.includes(item)
			? [item.text, now.text].filter((each) => each !== "").join(" ")
			: now.text;
		change(to, { waiting: rest, text });
	}
	change(to, { sending: false, problem });
}

/**
 * Drops the first one waiting, which the problem is about, and sends those behind it under their own keys. What is in
 * the field stays. For one that can't be known to be written, this is the way on.
 */
export function dropFirst(to: AddingTo, send: ItemSend): Promise<void> {
	const { waiting, sending } = store.get(keyOf(to));
	if (sending) return Promise.resolve();
	change(to, { waiting: waiting.slice(1), problem: null });
	return sendWaiting(to, send);
}
