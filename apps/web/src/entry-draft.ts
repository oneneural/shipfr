import { answerLost } from "@shipfr/client";
import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { newKey } from "./edits.ts";
import { keyedStore } from "./lib/keyed-store.ts";
import type { Save } from "./saves.ts";
import { everywhere, holdUnsaved, typedIn } from "./unsaved.ts";

// An entry being written: a text added whole to an issue, a comment (SHIP-428) or a note (SHIP-429). It depends on
// nothing the page has read, so it is kept for as long as the page is open, by issue: going to another issue and back
// finds it as it was. Sending belongs to the draft, not to the field that shows it, so it ends rightly when the person
// has gone elsewhere meanwhile.

export type EntryKind = "comment" | "note";

/** What an entry is, and the issue it is written on. */
export interface EntrySubject {
	readonly kind: EntryKind;
	readonly projectUid: string;
	/** Its UID, never its ID: an entry lands on an issue that was renamed meanwhile. */
	readonly issueUid: string;
	/** What it goes by: its ID, else its UID. */
	readonly name: string;
}

/** Why an entry wasn't written, or may not have been. */
export interface EntryProblem {
	readonly message: string;
	readonly hint: string | null;
}

interface EntryDraft {
	readonly text: string;
	readonly sending: boolean;
	/** What happened to the last send, until the text is changed or sent again. */
	readonly problem: EntryProblem | null;
	/** How many entries landed from this field, and whether nothing was typed since the last. */
	readonly sent: number;
	readonly justSent: boolean;
}

const EMPTY: EntryDraft = { text: "", sending: false, problem: null, sent: 0, justSent: false };

/**
 * The key of a send whose answer was lost. It may have been written, so while its text is still in the field the next
 * send is the same entry. Every other send is a new one, whatever it says: "+1" twice is two.
 */
interface Attempt {
	readonly text: string;
	readonly key: string;
}

const drafts = keyedStore<EntryDraft>(EMPTY);
const lost = new Map<string, Attempt>();
/** The entries whose issue is gone, so leaving its page drops them. */
const leaving = new Set<string>();
/** When each field's last entry landed (`Date.now()`). */
const landedAt = new Map<string, number>();

/** A press this soon after an entry landed is the second of a double one. */
const DOUBLE_PRESS_MS = 1000;

export function entryKey(kind: EntryKind, projectUid: string, issueUid: string): string {
	return `${kind} ${projectUid} ${issueUid}`;
}

const keyOf = ({ kind, projectUid, issueUid }: EntrySubject): string =>
	entryKey(kind, projectUid, issueUid);

export const entryDraft = drafts.get;

/** The draft of an issue's entry, live; the empty one for no issue. */
export const useEntryDraft = drafts.use;

function change(entry: EntrySubject, next: Partial<EntryDraft>): void {
	const key = keyOf(entry);
	const draft = { ...entryDraft(key), ...next };
	drafts.set(key, draft);
	// Its issue may be gone before the answer to its send is here: leaving goes on asking.
	holdEntry(entry, draft.text, leaving.has(key));
}

/**
 * Holds an entry's text as unsaved. It stays on the page wherever the person goes, so only closing or reloading asks;
 * `leaves` when it doesn't, because its issue is gone and no page shows it again.
 */
export function holdEntry(entry: EntrySubject, text: string, leaves: boolean): void {
	const key = keyOf(entry);
	if (leaves) leaving.add(key);
	else leaving.delete(key);
	const typed = typedIn(entryName(entry), text);
	holdUnsaved(key, typed === null || leaves ? typed : { ...typed, staysAt: everywhere });
}

export function typeEntry(entry: EntrySubject, text: string): void {
	const key = keyOf(entry);
	if (text === entryDraft(key).text) return;
	// Emptied, the field is done with the entry that was lost: the same words written again are another.
	if (text.trim() === "") lost.delete(key);
	change(entry, { text, problem: null, justSent: false });
}

/** What an entry is, as the question on leaving and its field name it. */
export const entryName = ({ kind, name }: EntrySubject): string =>
	`${kind === "comment" ? "Comment on" : "Note on"} ${name}`;

/** Drops what was typed: the person left the page of an issue that is gone. */
export function dropEntry(entry: EntrySubject): void {
	typeEntry(entry, "");
}

/** How an entry is written, and what follows. */
export interface EntrySend<T> {
	readonly write: (body: string, idempotencyKey: string) => Promise<Outcome<T>>;
	/** Puts the entry that landed on the page. */
	readonly landed: (value: T) => void;
	/** Starts the write's line in the status bar. */
	readonly begin: () => Pick<Save, "saved" | "failed">;
}

const lostProblem = (kind: EntryKind): EntryProblem => ({
	message: `ShipFR's answer was lost, so the ${kind} may have been added.`,
	hint: "Send it again: it is added once.",
});

function problemOf(entry: EntrySubject, error: ShipfrError): EntryProblem {
	const { code, message, hint, details } = error;
	if (code.startsWith("not_found")) {
		return {
			// The field says beside it what to do with the text, once the page has read that the issue is gone.
			message: `${entry.name} isn't in this project any more, so nothing was sent.`,
			hint: null,
		};
	}
	if (
		entry.kind === "comment" &&
		typeof details?.max_bytes === "number" &&
		code === "invalid_input"
	) {
		return {
			message: `This comment is too long: a comment holds at most ${details.max_bytes / 1024} KiB.`,
			hint: "Put the long text in a document and link it here.",
		};
	}
	return { message, hint: hint ?? null };
}

/** What is left in the field once `sent` landed: nothing, or what was typed since. */
function leftOver(text: string, sent: string): string {
	return text.startsWith(sent) ? text.slice(sent.length).replace(/^\s+/, "") : text;
}

/**
 * Sends an issue's entry, one at a time, so a second press never writes it twice. A lost answer is asked for once more
 * at once, under the same key. The text leaves the field only when the service answered that the entry is written.
 */
export async function sendEntry<T>(entry: EntrySubject, send: EntrySend<T>): Promise<void> {
	const key = keyOf(entry);
	const { text, sending } = entryDraft(key);
	if (sending) return;
	if (text.trim() === "") {
		if (Date.now() - (landedAt.get(key) ?? 0) < DOUBLE_PRESS_MS) return;
		change(entry, { problem: { message: "Write something first.", hint: null }, justSent: false });
		return;
	}
	const before = lost.get(key);
	const again = before?.text === text;
	const attempt = again ? before : { text, key: newKey() };
	change(entry, { sending: true, problem: null, justSent: false });
	const save = send.begin();
	let outcome: Outcome<T>;
	/** Whether an earlier try under this key may have landed. */
	let earlier = again;
	try {
		outcome = await send.write(text, attempt.key);
		if (answerLost(outcome)) {
			earlier = true;
			outcome = await send.write(text, attempt.key);
		}
	} catch (error) {
		// It may have been sent before it broke.
		lost.set(key, attempt);
		const message = error instanceof Error ? error.message : String(error);
		change(entry, { sending: false, problem: { message, hint: null } });
		save.failed(message);
		return;
	}
	if (!outcome.ok) {
		const { error } = outcome;
		// A try that never left the page, that the service turned away unread (it couldn't check who calls), or that ShipFR
		// is still at, says nothing of the one that was lost before it.
		const maybe =
			answerLost(outcome) ||
			error.code === "conflict.idempotency_pending" ||
			(earlier && (error.code === "service.unavailable" || error.code === "service.refused"));
		if (maybe) lost.set(key, attempt);
		const problem = maybe ? lostProblem(entry.kind) : problemOf(entry, error);
		change(entry, { sending: false, problem });
		save.failed(problem.message, maybe);
		return;
	}
	lost.delete(key);
	landedAt.set(key, Date.now());
	const now = entryDraft(key);
	send.landed(outcome.value);
	change(entry, {
		text: leftOver(now.text, text),
		sending: false,
		problem: null,
		sent: now.sent + 1,
		justSent: true,
	});
	save.saved();
}
