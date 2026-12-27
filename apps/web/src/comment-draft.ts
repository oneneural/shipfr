import { answerLost } from "@shipfr/client";
import type { CommentAdd, Outcome, ShipfrError } from "@shipfr/contracts";
import { useSyncExternalStore } from "react";
import { newKey } from "./edits.ts";
import type { Save } from "./saves.ts";
import { everywhere, holdUnsaved, typedIn } from "./unsaved.ts";

// A comment being written (SHIP-428). It depends on nothing the page has read, so it is kept for as long as the page is
// open, by issue: going to another issue and back finds it as it was. Sending belongs to the draft, not to the field
// that shows it, so it ends rightly when the person has gone elsewhere meanwhile.

/** The issue a comment is written on. */
export interface CommentedIssue {
	readonly projectUid: string;
	/** Its UID, never its ID: a comment lands on an issue that was renamed meanwhile. */
	readonly issueUid: string;
	/** What it goes by: its ID, else its UID. */
	readonly name: string;
}

/** Why a comment wasn't written, or may not have been. */
interface CommentProblem {
	readonly message: string;
	readonly hint: string | null;
}

export interface CommentDraft {
	readonly text: string;
	readonly sending: boolean;
	/** What happened to the last send, until the text is changed or sent again. */
	readonly problem: CommentProblem | null;
	/** How many comments landed from this field, and whether nothing was typed since the last. */
	readonly sent: number;
	readonly justSent: boolean;
}

const EMPTY: CommentDraft = { text: "", sending: false, problem: null, sent: 0, justSent: false };

/**
 * The key of a send whose answer was lost. It may have been written, so while its text is still in the field the next
 * send is the same comment. Every other send is a new one, whatever it says: "+1" twice is two.
 */
interface Attempt {
	readonly text: string;
	readonly key: string;
}

const drafts = new Map<string, CommentDraft>();
const lost = new Map<string, Attempt>();
/** When each field's last comment landed (`Date.now()`). */
const landedAt = new Map<string, number>();
const listeners = new Set<() => void>();

/** A press this soon after a comment landed is the second of a double one. */
const DOUBLE_PRESS_MS = 1000;

export function commentKey(projectUid: string, issueUid: string): string {
	return `comment ${projectUid} ${issueUid}`;
}

export function commentDraft(key: string): CommentDraft {
	return drafts.get(key) ?? EMPTY;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The draft of an issue's comment, live; the empty one for no issue. */
export function useCommentDraft(key: string | null): CommentDraft {
	return useSyncExternalStore(subscribe, () => (key === null ? EMPTY : commentDraft(key)));
}

function change(issue: CommentedIssue, next: Partial<CommentDraft>): void {
	const key = commentKey(issue.projectUid, issue.issueUid);
	const draft = { ...commentDraft(key), ...next };
	drafts.set(key, draft);
	holdComment(issue, draft.text, false);
	for (const listener of listeners) listener();
}

/**
 * Holds a comment's text as unsaved. It stays on the page wherever the person goes, so only closing or reloading asks;
 * `leaves` when it doesn't, because its issue is gone and no page shows it again.
 */
export function holdComment(issue: CommentedIssue, text: string, leaves: boolean): void {
	const typed = typedIn(`Comment on ${issue.name}`, text);
	holdUnsaved(
		commentKey(issue.projectUid, issue.issueUid),
		typed === null || leaves ? typed : { ...typed, staysAt: everywhere },
	);
}

export function typeComment(issue: CommentedIssue, text: string): void {
	const key = commentKey(issue.projectUid, issue.issueUid);
	if (text === commentDraft(key).text) return;
	// Emptied, the field is done with the comment that was lost: the same words written again are another.
	if (text.trim() === "") lost.delete(key);
	change(issue, { text, problem: null, justSent: false });
}

/** Drops what was typed: the person left the page of an issue that is gone. */
export function dropComment(issue: CommentedIssue): void {
	typeComment(issue, "");
}

/** How a comment is written, and what follows. */
export interface CommentSend {
	readonly write: (body: string, idempotencyKey: string) => Promise<Outcome<CommentAdd>>;
	/** Puts the comment that landed in the thread. */
	readonly landed: (value: CommentAdd) => void;
	/** Starts the write's line in the status bar. */
	readonly begin: () => Pick<Save, "saved" | "failed">;
}

const LOST: CommentProblem = {
	message: "ShipFR's answer was lost, so the comment may have been added.",
	hint: "Send it again: it is added once.",
};

function problemOf(issue: CommentedIssue, error: ShipfrError): CommentProblem {
	const { code, message, hint, details } = error;
	if (code.startsWith("not_found")) {
		return {
			// The field says beside it what to do with the text, once the page has read that the issue is gone.
			message: `${issue.name} isn't in this project any more, so nothing was sent.`,
			hint: null,
		};
	}
	if (code === "invalid_input" && typeof details?.max_bytes === "number") {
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
 * Sends an issue's comment, one at a time, so a second press never writes it twice. A lost answer is asked for once more
 * at once, under the same key. The text leaves the field only when the service answered that the comment is written.
 */
export async function sendComment(issue: CommentedIssue, send: CommentSend): Promise<void> {
	const key = commentKey(issue.projectUid, issue.issueUid);
	const { text, sending } = commentDraft(key);
	if (sending) return;
	if (text.trim() === "") {
		if (Date.now() - (landedAt.get(key) ?? 0) < DOUBLE_PRESS_MS) return;
		change(issue, { problem: { message: "Write something first.", hint: null }, justSent: false });
		return;
	}
	const before = lost.get(key);
	const again = before?.text === text;
	const attempt = again ? before : { text, key: newKey() };
	change(issue, { sending: true, problem: null, justSent: false });
	const save = send.begin();
	let outcome: Outcome<CommentAdd>;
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
		change(issue, { sending: false, problem: { message, hint: null } });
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
		const problem = maybe ? LOST : problemOf(issue, error);
		change(issue, { sending: false, problem });
		save.failed(problem.message, maybe);
		return;
	}
	lost.delete(key);
	landedAt.set(key, Date.now());
	const now = commentDraft(key);
	send.landed(outcome.value);
	change(issue, {
		text: leftOver(now.text, text),
		sending: false,
		problem: null,
		sent: now.sent + 1,
		justSent: true,
	});
	save.saved();
}
