import { answerLost } from "@shipfr/client";
import type { EditIssueInput, IssueEdit, IssueShow, Outcome } from "@shipfr/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { issueQuery, issuesQuery, NO_FOLDER, service } from "./api.ts";
import { newKey, unreachableText } from "./edits.ts";
import { beginSave } from "./saves.ts";
import { enqueueWrite } from "./write-queue.ts";

/**
 * A change to an issue's related issues or duplicate (ADR 0031), as the issue page and the palette ask for it: an issue
 * by its readable ID (WEB-7 for another project's) or UID. Marking a duplicate moves an open issue to its workflow's
 * first canceled state, unless `keepStatus`; null clears it.
 */
export type LinkChange =
	| { readonly kind: "relate"; readonly ref: string }
	| { readonly kind: "unrelate"; readonly ref: string }
	| { readonly kind: "duplicate"; readonly ref: string | null; readonly keepStatus?: boolean };

/** The edit's own keys for a link change, as `editIssue` takes them. */
export function linkInput(change: LinkChange): Partial<EditIssueInput> {
	switch (change.kind) {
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
	readonly message: string;
}

/** The sentence for an answered link change that wrote nothing: already so, from either side. */
export function unchangedText(edit: IssueEdit, change: LinkChange): string | null {
	if (edit.change !== "unchanged" || (edit.other_sides ?? []).length > 0) return null;
	const name = edit.issue.id ?? "The issue";
	const other = edit.related?.already[0];
	const otherName = other === undefined ? (change.ref ?? "") : (other.id ?? other.uid);
	if (change.kind === "relate") return `${name} is already related to ${otherName}.`;
	if (change.kind === "unrelate") return `${name} isn't related to ${otherName}.`;
	return change.ref === null
		? `${name} isn't marked a duplicate.`
		: `${name} is already a duplicate of ${otherName}.`;
}

/**
 * Sends a link change for the issue a URL names, one write at a time for the issue (`enqueueWrite`, shared with field
 * edits and box ticks), under the revision the page shows. A link names other issues, not a value the person saw, so
 * a file changed since the page read it is read again and the change sent once more. A lost answer is sent again
 * with the same key, so it lands at most once. The issue is read again after, and its project's list, since a
 * duplicate moves it; the other side refreshes from its own change event.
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
			answered(text === null ? null : { kind: "unchanged", message: text });
			return;
		}
		const message = unreachableText(outcome.error) ?? outcome.error.message;
		save.failed(message, answerLost(outcome));
		answered({ kind: "refused", message });
	});
}
