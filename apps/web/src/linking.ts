import {
	type Blocker,
	type EditIssueInput,
	type IssueEdit,
	type IssueList,
	type IssueShow,
	isRetryable,
} from "@shipfr/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { issueQuery, issuesQuery, NO_FOLDER } from "./api.ts";
import { newKey, unreachableText } from "./edits.ts";
import {
	isRepeat,
	lostText,
	readSoon,
	type SentAnswer,
	type SentEdit,
	sendEdit,
} from "./lost-edits.ts";
import { beginSave } from "./saves.ts";
import { enqueueWrite } from "./write-queue.ts";

/**
 * A change to what an issue names: its related issues or duplicate (ADR 0031), what it waits on (ADR 0013) or its
 * documents (ADR 0010), as the issue page and the palette ask for it. An issue by its readable ID (WEB-7 for another
 * project's) or UID, a document by its path. Marking a duplicate moves an open issue to its workflow's first canceled
 * state, unless `keepStatus`; null clears it.
 */
export type LinkChange =
	| { readonly kind: "wait"; readonly ref: string }
	| { readonly kind: "unwait"; readonly ref: string }
	| { readonly kind: "document"; readonly ref: string }
	| { readonly kind: "undocument"; readonly ref: string }
	| { readonly kind: "relate"; readonly ref: string }
	| { readonly kind: "unrelate"; readonly ref: string }
	| { readonly kind: "duplicate"; readonly ref: string | null; readonly keepStatus?: boolean };

/** The property a link change belongs to: its notice is said there. */
export type LinkLine = "related" | "duplicate" | "waits" | "documents";

export const LINK_LINE: Readonly<Record<LinkChange["kind"], LinkLine>> = {
	relate: "related",
	unrelate: "related",
	duplicate: "duplicate",
	wait: "waits",
	unwait: "waits",
	document: "documents",
	undocument: "documents",
};

/** The edit's own keys for a link change, as `editIssue` takes them. */
export function linkInput(change: LinkChange): Partial<EditIssueInput> {
	switch (change.kind) {
		case "wait":
			return { add_blocked_by: [change.ref] };
		case "unwait":
			return { remove_blocked_by: [change.ref] };
		case "document":
			return { add_documents: [change.ref] };
		case "undocument":
			return { remove_documents: [change.ref] };
		case "relate":
			return { add_related: [change.ref] };
		case "unrelate":
			return { remove_related: [change.ref] };
		case "duplicate":
			return {
				duplicate_of: change.ref,
				...(change.ref !== null && change.keepStatus === true ? { keep_status: true } : {}),
			};
	}
}

/** What a link change said, for the line under the property: why it didn't land, or that nothing changed. */
export interface LinkNotice {
	readonly kind: "refused" | "unchanged";
	readonly line: LinkLine;
	readonly message: string;
	/** The change that wasn't made, when the same one can land as it is (`isRetryable`), and what it names in words. */
	readonly kept?: {
		readonly change: LinkChange;
		readonly text: string;
		/** It is on its way again: the notice stays until the answer, since the line shows no link before it. */
		readonly sending?: boolean;
		/** Set when its answer was lost: what it went under, and what the status bar says of it. */
		readonly lost?: { readonly sent: SentLink; readonly said: string };
	};
}

/** What a link change went under, and what the issue was marked a duplicate of (a UID) when the person made it. */
export interface SentLink extends SentEdit {
	/** Undefined when the page hadn't read the issue. */
	readonly duplicateOf: string | null | undefined;
}

/** Whether the issue, as it was read, is as the change would leave it. */
export function linkMade(show: IssueShow, { kind, ref }: LinkChange): boolean {
	const named = (issue: Blocker): boolean =>
		issue.uid === ref || (issue.id !== null && issue.id.toUpperCase() === ref?.toUpperCase());
	switch (kind) {
		case "wait":
			return show.blockers.some(named);
		case "unwait":
			return !show.blockers.some(named);
		case "document":
			return show.documents.some(({ path }) => path === ref);
		case "undocument":
			return !show.documents.some(({ path }) => path === ref);
		case "relate":
			return (show.related ?? []).some(named);
		case "unrelate":
			return !(show.related ?? []).some(named);
		case "duplicate":
			return show.duplicate_of === undefined ? ref === null : named(show.duplicate_of);
	}
}

/** The sentence for an answered link change that wrote nothing: already so, from either side. */
export function unchangedText(edit: IssueEdit, change: LinkChange): string | null {
	if (edit.change !== "unchanged" || (edit.other_sides ?? []).length > 0) return null;
	const name = edit.issue.id ?? "The issue";
	if (change.kind === "document") return `${name} already links ${change.ref}.`;
	if (change.kind === "undocument") return `${name} doesn't link ${change.ref}.`;
	const other = (edit.related ?? edit.dependencies)?.already[0];
	const otherName = other === undefined ? (change.ref ?? "") : (other.id ?? other.uid);
	if (change.kind === "wait") return `${name} already waits on ${otherName}.`;
	if (change.kind === "unwait") return `${name} doesn't wait on ${otherName}.`;
	if (change.kind === "relate") return `${name} is already related to ${otherName}.`;
	if (change.kind === "unrelate") return `${name} isn't related to ${otherName}.`;
	return change.ref === null
		? `${name} isn't marked a duplicate.`
		: `${name} is already a duplicate of ${otherName}.`;
}

/**
 * Why a duplicate isn't marked or cleared after a stale revision: an issue has one, and somebody else changed it since
 * the person saw it. Null when nobody did, and for a change to a list, which writes over nothing.
 */
export function duplicateChanged(
	show: IssueShow,
	change: LinkChange,
	seen: string | null | undefined,
): string | null {
	const now = show.duplicate_of;
	if (change.kind !== "duplicate" || seen === undefined || (now?.uid ?? null) === seen) return null;
	if (linkMade(show, change)) return null;
	const name = show.issue.id ?? "The issue";
	return now === undefined
		? `${name} was unmarked as a duplicate meanwhile, so this wasn't saved.`
		: `${name} was marked a duplicate of ${now.id ?? now.uid} meanwhile, so this wasn't saved.`;
}

/** What a change that wasn't made was to do, for its notice: the link to add by `name`, or the one to remove. */
export function keptText({ kind }: LinkChange, name: string | null): string {
	if (name === null) return "None";
	return kind === "unwait" || kind === "undocument" || kind === "unrelate"
		? `without ${name}`
		: name;
}

/**
 * Sends a link change for the issue a URL names, one write at a time for the issue (`enqueueWrite`, shared with field
 * edits and box ticks), under the revision the page shows. A link names an issue or a document, not a value the person
 * saw, so a file changed since the page read it is read again and the change sent once more; only a duplicate that
 * somebody else changed meanwhile stops it, and is kept to send again knowingly. A lost answer is sent again
 * with the same key, so it lands at most once; lost again, the file tells whether it was saved, and until it does the
 * change is kept, to send again as it went (`lost`). The issue is read again after, and its project's list, since a
 * duplicate moves it and a row says what it waits on; the other side refreshes from its own change event.
 */
export function sendLink(
	queryClient: QueryClient,
	projectUid: string,
	issueRef: string,
	change: LinkChange,
	answered: (notice: LinkNotice | null) => void,
	lost?: SentLink,
): void {
	const { queryKey } = issueQuery(projectUid, issueRef);
	const shown = queryClient.getQueryData<IssueShow>(queryKey);
	const label = shown?.issue.id ?? issueRef;
	const duplicateOf =
		lost === undefined ? shown && (shown.duplicate_of?.uid ?? null) : lost.duplicateOf;
	const save = beginSave(projectUid, label);
	enqueueWrite(projectUid, issueRef, async () => {
		const readAgain = (): Promise<unknown> =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey }),
				queryClient.invalidateQueries({ queryKey: issuesQuery(projectUid).queryKey }),
			]);
		const saved = async (text: string | null): Promise<void> => {
			await readAgain();
			save.saved();
			answered(
				text === null ? null : { kind: "unchanged", line: LINK_LINE[change.kind], message: text },
			);
		};
		const refused = (message: string, keep: boolean, sentLost?: SentLink): void => {
			const said = sentLost === undefined ? message : `${label}: ${message}`;
			save.failed(said, sentLost !== undefined);
			const rows = queryClient.getQueryData<IssueList>(issuesQuery(projectUid).queryKey)?.issues;
			const text = keptText(change, rows?.find((row) => row.uid === change.ref)?.id ?? change.ref);
			const kept = {
				change,
				text,
				...(sentLost === undefined ? {} : { lost: { sent: sentLost, said } }),
			};
			answered({
				kind: "refused",
				line: LINK_LINE[change.kind],
				message,
				...(keep ? { kept } : {}),
			});
		};
		let sent: SentLink = lost ?? {
			duplicateOf,
			revision: queryClient.getQueryData<IssueShow>(queryKey)?.issue.revision ?? null,
			key: newKey(),
		};
		const send = (before: boolean): Promise<SentAnswer> =>
			sendEdit(
				{
					scope: { cwd: NO_FOLDER, project: projectUid },
					ref: issueRef,
					...linkInput(change),
					idempotency_key: sent.key,
					...(sent.revision === null ? {} : { expected_revision: sent.revision }),
				},
				before,
			);
		let answer = await send(lost !== undefined);
		const stale = !answer.outcome.ok && answer.outcome.error.code === "conflict.stale_revision";
		// Stuck, asked for again: the file says whether it was saved, and what is left to do goes under a new key.
		if (stale || (answer.stuck && lost !== undefined)) {
			const fresh = await queryClient
				.fetchQuery({ ...issueQuery(projectUid, issueRef), staleTime: 0 })
				.catch(() => undefined);
			if (fresh === undefined) {
				if (answer.stuck) refused(lostText(false), true, sent);
				else
					refused(
						"The issue changed and ShipFR couldn't read it again, so this wasn't saved.",
						true,
					);
				return;
			}
			if (lost !== undefined && linkMade(fresh, change)) return saved(null);
			const changed = duplicateChanged(fresh, change, duplicateOf);
			if (changed !== null) return refused(changed, true);
			sent = { duplicateOf, revision: fresh.issue.revision, key: newKey() };
			answer = await send(false);
		}
		const { outcome, unsure } = answer;
		if (outcome.ok) return saved(isRepeat(outcome) ? null : unchangedText(outcome.value, change));
		if (unsure) {
			const fresh = await readSoon(queryClient, projectUid, issueRef);
			if (fresh !== undefined && linkMade(fresh, change)) return saved(null);
			refused(lostText(fresh !== undefined), true, sent);
			void readAgain();
			return;
		}
		await readAgain();
		refused(unreachableText(outcome.error) ?? outcome.error.message, isRetryable(outcome.error));
	});
}
