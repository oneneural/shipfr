import { answerLost } from "@shipfr/client";
import {
	type CreateIssueInput,
	type IssueCreate,
	type IssueDetail,
	isRetryable,
	type Outcome,
	type ShipfrError,
} from "@shipfr/contracts";
import { newKey, unreachableText } from "./edits.ts";
import type { Save } from "./saves.ts";

// Sending a new issue (ADR 0020), for the quick-create row and the full form alike. Pure but for what it is given, so
// its rules are tested without a page.

/** What the person asks for: everything but the key, which belongs to the draft. */
export type NewIssueInput = Omit<
	CreateIssueInput,
	"idempotency_key" | "actor" | "dry_run" | "allow_secret"
>;

/** How a send ended. */
export type CreateEnd =
	| { readonly kind: "created"; readonly issue: IssueDetail }
	/** An earlier version of the draft, whose answer was lost, had landed: this one wasn't written. Null when unread. */
	| { readonly kind: "earlier"; readonly issue: IssueDetail | null }
	/** It may have been created. `stopped`: its write stopped half way, so asking again never says more. */
	| { readonly kind: "unsure"; readonly stopped: boolean }
	| { readonly kind: "refused"; readonly error: ShipfrError };

/** One draft's way to one issue. */
export interface Creation {
	/** Sends the draft as it is now; null when it is already on its way. */
	readonly send: (input: NewIssueInput) => Promise<CreateEnd | null>;
	/** Makes the next send a new issue, whatever became of the one before: only when the person asks for that. */
	readonly startOver: () => void;
}

/**
 * Sends one draft, so that it makes one issue however often it is sent. While an answer is lost the draft keeps its key,
 * also when it has changed since: if the lost one didn't land, the changed draft is created under it; if it did, ShipFR
 * says the key was used, and repeating what was sent then answers with the issue it made. A refusal after a lost answer
 * keeps the key too, since it can come before ShipFR looks at the key. A second send while one is on its way does nothing.
 */
export function newCreation(
	write: (input: CreateIssueInput) => Promise<Outcome<IssueCreate>>,
	begin: (key: string) => Pick<Save, "saved" | "failed">,
): Creation {
	let key: string | null = null;
	/** What was sent under the key and may have landed. */
	let lost: readonly NewIssueInput[] = [];
	let sending = false;

	const settle = (): void => {
		key = null;
		lost = [];
	};

	const attempt = async (input: NewIssueInput, under: string): Promise<CreateEnd> => {
		const send = (each: NewIssueInput): Promise<Outcome<IssueCreate>> =>
			write({ ...each, idempotency_key: under });
		const mayHaveLanded = (): void => {
			lost = [...lost.filter((each) => !sameInput(each, input)), input];
		};
		let outcome = await send(input);
		if (answerLost(outcome)) {
			mayHaveLanded();
			outcome = await send(input);
		}
		if (outcome.ok) {
			settle();
			return { kind: "created", issue: outcome.value.issue };
		}
		const { error } = outcome;
		if (answerLost(outcome)) return { kind: "unsure", stopped: false };
		if (error.code === "conflict.idempotency_pending") {
			mayHaveLanded();
			return { kind: "unsure", stopped: true };
		}
		if (error.code === "conflict.idempotency_reused") {
			// The key holds one issue, so none of these writes another: the one that made it answers with it.
			for (const each of [...lost].reverse()) {
				const first = await send(each);
				if (first.ok) return { kind: "earlier", issue: first.value.issue };
			}
			return { kind: "earlier", issue: null };
		}
		// Turned away unread, held up by a lock, or never sent: it says nothing of the lost one before it.
		if (
			lost.length > 0 &&
			(isRetryable(error) ||
				error.code === "service.unavailable" ||
				error.code === "service.refused")
		)
			return { kind: "unsure", stopped: false };
		return { kind: "refused", error };
	};

	return {
		send: async (input) => {
			if (sending) return null;
			sending = true;
			key ??= newKey();
			const save = begin(key);
			try {
				const end = await attempt(input, key);
				if (end.kind === "refused" && lost.length === 0) settle();
				if (end.kind === "created") save.saved();
				else save.failed(endText(end), end.kind === "unsure");
				return end;
			} catch (error) {
				// It may have been sent before it broke.
				lost = [...lost, input];
				const end: CreateEnd = { kind: "unsure", stopped: false };
				save.failed(error instanceof Error ? error.message : String(error), true);
				return end;
			} finally {
				sending = false;
			}
		},
		startOver: settle,
	};
}

/** Two inputs are the same draft when they say the same: they are built by one function, so in one order. */
const sameInput = (a: NewIssueInput, b: NewIssueInput): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

/** Why a send made no issue, or may not have, in a sentence. */
export function endText(end: Exclude<CreateEnd, { readonly kind: "created" }>): string {
	if (end.kind === "refused") return unreachableText(end.error) ?? end.error.message;
	if (end.kind === "earlier") {
		if (end.issue === null) {
			return "An earlier version of this issue was created before its answer was lost, so this one wasn't.";
		}
		const title = end.issue.title === null ? "" : `, “${end.issue.title}”,`;
		return `${end.issue.id ?? "An issue"}${title} was created before its answer was lost, so this version wasn't.`;
	}
	return end.stopped
		? "ShipFR began to create this issue and stopped, so it may have been created. Look for it in the list."
		: "ShipFR didn't answer, so the issue may have been created. Create it again: it is created once.";
}
