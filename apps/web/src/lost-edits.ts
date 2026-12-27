import { answerLost } from "@shipfr/client";
import {
	type EditIssueInput,
	type IssueEdit,
	type IssueShow,
	isRetryable,
	type Outcome,
} from "@shipfr/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { issueQuery, service } from "./api.ts";

// An edit of an issue whose answer was lost may have been saved (ADR 0020). The page keeps it until it knows.

/** How long the page waits to read the file before it says what it knows; a later read still settles it. */
const READ_MS = 2_000;

/** What an edit went under. Sent again the same, it is done at most once: core answers a finished key with its result. */
export interface SentEdit {
	readonly revision: string | null;
	readonly key: string;
}

export interface SentAnswer {
	readonly outcome: Outcome<IssueEdit>;
	/** No answer says whether it was saved. */
	readonly unsure: boolean;
	/** Its key's write stopped halfway and nobody can finish it, so only the file tells, and only a new key goes on. */
	readonly stuck: boolean;
}

/**
 * Sends an edit, and once more with the same key when its answer is lost. `before` says that an earlier try was lost
 * too: a try that never ran (a locked store, a service that couldn't check who calls) then says nothing of that one.
 */
export async function sendEdit(input: EditIssueInput, before = false): Promise<SentAnswer> {
	let lost = before;
	let outcome = await service.editIssue(input);
	if (answerLost(outcome)) {
		lost = true;
		outcome = await service.editIssue(input);
	}
	const stuck = !outcome.ok && outcome.error.code === "conflict.idempotency_pending";
	const unsure =
		!outcome.ok && (stuck || answerLost(outcome) || (lost && isRetryable(outcome.error)));
	return { outcome, unsure, stuck };
}

/** Whether the answer is an earlier try's, so the file may have changed since. */
export function isRepeat(outcome: Outcome<IssueEdit>): boolean {
	return outcome.ok && outcome.warnings.some(({ code }) => code === "idempotency.replayed");
}

/** The issue's file as it is now; undefined when no read answers soon. */
export function readSoon(
	queryClient: QueryClient,
	projectUid: string,
	issueRef: string,
): Promise<IssueShow | undefined> {
	const read = queryClient
		.fetchQuery({ ...issueQuery(projectUid, issueRef), staleTime: 0 })
		.catch(() => undefined);
	const late = new Promise<undefined>((resolve) => setTimeout(resolve, READ_MS, undefined));
	return Promise.race([read, late]);
}

/** What the page says of such an edit; `read` when it shows the file as it is now. */
export function lostText(read: boolean): string {
	const text = "ShipFR didn't answer, so the change may have been saved.";
	return read ? `${text} This shows the file now.` : text;
}
