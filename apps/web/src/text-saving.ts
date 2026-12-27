import { answerLost } from "@shipfr/client";
import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { newKey, unreachableText } from "./edits.ts";
import type { Save } from "./saves.ts";
import {
	type Draft,
	draftStep,
	isDirty,
	type SaveRefusal,
	type TextVersion,
} from "./text-draft.ts";

/**
 * Saving a text a person edits (SHIP-305.5, SHIP-427): one way for a document and for an issue's description, kept
 * free of the page so it is tested without one. Whoever shows the text says how to send and how to read it (`TextFile`);
 * what happens to a lost answer, a file changed since and a file that is gone is decided here.
 */

/** Where a text is kept, and how it is sent there and read again. */
export interface TextFile {
	/** What is edited, as a sentence names it: `docs/guide.md`, `ATL-1's description`. */
	readonly what: string;
	/** What is gone when it can't be found: `docs/guide.md`, `ATL-1`. */
	readonly record: string;
	/** Sends `text` in place of `base`, under its revision. The answer is the text as the file has it then. */
	readonly send: (base: TextVersion, text: string, key: string) => Promise<Outcome<TextVersion>>;
	/** Reads it again; null when it can't be read now. */
	readonly read: () => Promise<TextVersion | "gone" | null>;
	/** What an error says of the file, when it is more than a save that failed. */
	readonly refusal: (error: ShipfrError) => "gone" | "read_only" | null;
	/** Starts one write in the status bar. */
	readonly begin: () => Pick<Save, "saved" | "failed">;
}

/** The draft a saver works on, as the page holds it. */
export interface DraftHolder {
	readonly now: () => Draft;
	readonly step: (step: (draft: Draft) => Draft) => Draft;
}

/** How often one save is sent again because something else in the file changed meanwhile. */
const RESENDS = 5;

/** Whether the draft has something to save, and may. */
export function canSave(draft: Draft): boolean {
	const { kind } = draft.phase;
	return isDirty(draft) && kind !== "gone" && kind !== "read_only";
}

/**
 * Saves the draft; true once it landed. A lost answer is sent once more with the same key, so it lands once. A file
 * that changed since is read again: when the text is still the one the person started from, something else in the file
 * changed, and the save is sent again at the new revision (ADR 0020, answer 1-A); when it isn't, theirs is a conflict.
 * One save runs at a time: one asked for meanwhile goes out after it, and only when it landed (SHIP-705).
 */
export function textSaver(draft: DraftHolder, file: () => TextFile): () => Promise<boolean> {
	const send = async (text: string): Promise<boolean> => {
		const { what, record, ...to } = file();
		const status = to.begin();
		const refuse = (refusal: SaveRefusal, message: string, lost = false): false => {
			draft.step((each) => draftStep.refused(each, refusal));
			status.failed(message, lost);
			return false;
		};
		const gone = (): false =>
			refuse({ kind: "gone" }, `${record} was removed or moved, so it wasn't saved.`);
		const landed = (version: TextVersion): true => {
			draft.step((each) => draftStep.saved(each, version, Date.now()));
			status.saved();
			return true;
		};
		draft.step(draftStep.saving);
		for (let sent = 1; ; sent += 1) {
			const { base } = draft.now();
			const key = newKey();
			let outcome = await to.send(base, text, key);
			if (answerLost(outcome)) outcome = await to.send(base, text, key);
			if (outcome.ok) return landed(outcome.value);
			const { error } = outcome;
			if (answerLost(outcome) || error.code === "conflict.idempotency_pending") {
				const now = await to.read();
				if (now !== null && now !== "gone" && now.source === text) return landed(now);
				const message = "ShipFR didn't answer, so this may not have been saved. Your text is kept.";
				return refuse({ kind: "failed", message, lost: true }, message, true);
			}
			if (error.code === "conflict.stale_revision") {
				const now = await to.read();
				if (now === "gone") return gone();
				if (now !== null) {
					if (now.source === text) return landed(now);
					if (now.source === base.source && sent <= RESENDS) {
						draft.step((each) => draftStep.read(each, now));
						continue;
					}
					return refuse(
						{ kind: "conflict", theirs: now },
						`${what} changed since you opened it, so it wasn't saved.`,
					);
				}
			}
			const refusal = to.refusal(error);
			if (refusal === "gone") return gone();
			const message = unreachableText(error) ?? error.message;
			if (refusal === "read_only") return refuse({ kind: "read_only", message }, message);
			return refuse({ kind: "failed", message, lost: false }, message);
		}
	};
	// The save under way, and the text another one was asked for meanwhile: it goes out when this one lands.
	let running: Promise<boolean> | null = null;
	let asked: string | null = null;
	const run = async (first: string): Promise<boolean> => {
		for (let text = first; ; text = asked) {
			asked = null;
			if (!(await send(text))) return false;
			if (asked === null || asked === draft.now().base.source) return true;
		}
	};
	return () => {
		const now = draft.now();
		if (running !== null) {
			asked = now.text;
			return running;
		}
		if (!canSave(now)) return Promise.resolve(false);
		running = run(now.text).finally(() => {
			running = null;
		});
		return running;
	};
}
