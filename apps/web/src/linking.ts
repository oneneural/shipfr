import { answerLost } from "@shipfr/client";
import {
	type EditIssueInput,
	type IssueEdit,
	type IssueList,
	type IssueShow,
	isRetryable,
	type Outcome,
} from "@shipfr/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { issueQuery, issuesQuery, NO_FOLDER, service } from "./api.ts";
import { newKey, unreachableText } from "./edits.ts";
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
	};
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
 * saw, so a file changed since the page read it is read again and the change sent once more. A lost answer is sent again
 * with the same key, so it lands at most once. The issue is read again after, and its project's list, since a
 * duplicate moves it and a row says what it waits on; the other side refreshes from its own change event.
 */
export function sendLink(
	queryClient: QueryClient,
	projectUid: string,
	issueRef: string,
	change: LinkChange,
	answered: (notice: LinkNotice | null) => void,
): void {
	const { queryKey } = issueQuery(projectUid, issueRef);
	const save = beginSave(
		projectUid,
		queryClient.getQueryData<IssueShow>(queryKey)?.issue.id ?? issueRef,
	);
	enqueueWrite(projectUid, issueRef, async () => {
		const send = async (revision: string | null): Promise<Outcome<IssueEdit>> => {
			const input: EditIssueInput = {
				scope: { cwd: NO_FOLDER, project: projectUid },
				ref: issueRef,
				...linkInput(change),
				idempotency_key: newKey(),
				...(revision === null ? {} : { expected_revision: revision }),
			};
			const outcome = await service.editIssue(input);
			return answerLost(outcome) ? service.editIssue(input) : outcome;
		};
		let outcome = await send(queryClient.getQueryData<IssueShow>(queryKey)?.issue.revision ?? null);
		if (!outcome.ok && outcome.error.code === "conflict.stale_revision") {
			const fresh = await queryClient.fetchQuery({
				...issueQuery(projectUid, issueRef),
				staleTime: 0,
			});
			outcome = await send(fresh.issue.revision);
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey }),
			queryClient.invalidateQueries({ queryKey: issuesQuery(projectUid).queryKey }),
		]);
		if (outcome.ok) {
			save.saved();
			const text = unchangedText(outcome.value, change);
			answered(
				text === null ? null : { kind: "unchanged", line: LINK_LINE[change.kind], message: text },
			);
			return;
		}
		const message = unreachableText(outcome.error) ?? outcome.error.message;
		save.failed(message, answerLost(outcome));
		const rows = queryClient.getQueryData<IssueList>(issuesQuery(projectUid).queryKey)?.issues;
		const text = keptText(change, rows?.find((row) => row.uid === change.ref)?.id ?? change.ref);
		answered({
			kind: "refused",
			line: LINK_LINE[change.kind],
			message,
			...(isRetryable(outcome.error) && !answerLost(outcome) ? { kept: { change, text } } : {}),
		});
	});
}
