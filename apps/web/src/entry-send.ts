import type { IssueShow } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { commentsQuery, issueQuery, NO_FOLDER, service } from "./api.ts";
import { addedTo } from "./comments.ts";
import { addingKey, isAdding, useAdding } from "./criteria-adding.ts";
import { type EntrySubject, entryKey, sendEntry, useEntryDraft } from "./entry-draft.ts";
import { readIssueAgain } from "./issue-again.ts";
import { beginSave } from "./saves.ts";
import type { Shown } from "./screens/issue-detail.tsx";
import { enqueueWrite } from "./write-queue.ts";

type FullShown = Extract<Shown, { kind: "full" }>;

/** Sends an issue's comment, and puts it in every read of its thread the page has. */
export function useSendComment(issueRef: string): (entry: EntrySubject) => void {
	const queryClient = useQueryClient();
	return useCallback(
		(entry): void => {
			const { projectUid, issueUid, name } = entry;
			const { queryKey } = issueQuery(projectUid, issueRef);
			const all = commentsQuery(projectUid, issueRef).queryKey;
			void sendEntry(entry, {
				write: (body, idempotency_key) =>
					service.addComment({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref: issueUid,
						body,
						idempotency_key,
					}),
				landed: ({ comment }) => {
					// A read under way may be from before the comment.
					void queryClient.cancelQueries({ queryKey }).then(() => {
						queryClient.setQueryData<IssueShow>(queryKey, (read) =>
							read?.comments === undefined
								? read
								: { ...read, comments: addedTo(read.comments, comment) },
						);
						queryClient.setQueryData(all, (read) =>
							read === undefined || read.some((each) => each.id === comment.id)
								? read
								: [...read, comment],
						);
						return queryClient.invalidateQueries({ queryKey });
					});
				},
				begin: () => beginSave(projectUid, name),
			});
		},
		[queryClient, issueRef],
	);
}

/** Runs one write to an issue's body in its queue, and reads the issue again before the next one goes. */
export function useBodyWrite(
	projectUid: string,
	issueRef: string,
): <T extends { readonly ok: boolean }>(write: () => Promise<T>) => Promise<T> {
	const queryClient = useQueryClient();
	return useCallback(
		(write) =>
			new Promise((resolve, reject) => {
				enqueueWrite(projectUid, issueRef, async () => {
					try {
						const outcome = await write();
						if (outcome.ok) await readIssueAgain(queryClient, projectUid, issueRef);
						resolve(outcome);
					} catch (error) {
						reject(error);
					}
				});
			}),
		[queryClient, projectUid, issueRef],
	);
}

/**
 * Adds an issue's note (SHIP-429): an entry the service dates and signs with the local user's name, after whatever the
 * notes hold then. It replaces nothing, so it names no revision.
 */
export function useSendNote(projectUid: string, issueRef: string): (entry: EntrySubject) => void {
	const inTurn = useBodyWrite(projectUid, issueRef);
	return useCallback(
		(entry): void => {
			void sendEntry(entry, {
				write: (text, idempotency_key) =>
					inTurn(() =>
						service.editIssue({
							scope: { cwd: NO_FOLDER, project: projectUid },
							ref: entry.issueUid,
							section: { name: "notes", mode: "append", text },
							idempotency_key,
						}),
					),
				landed: () => undefined,
				begin: () => beginSave(projectUid, entry.name),
			});
		},
		[inTurn, projectUid],
	);
}

/**
 * The issue as it was read last, while something typed on it isn't sent (a comment, a note, a criterion): an issue that
 * is gone, or that can't be read now, never takes the text off the page. Null while the issue is there, or with nothing
 * typed.
 */
export function useTypedKept(projectUid: string, known: Shown | null): FullShown | null {
	const last = useRef<FullShown | null>(null);
	if (known?.kind === "full") last.current = known;
	const uid = last.current?.issue.uid ?? null;
	const key = (of: (projectUid: string, uid: string) => string): string | null =>
		uid === null ? null : of(projectUid, uid);
	const comment = useEntryDraft(key((...of) => entryKey("comment", ...of)));
	const note = useEntryDraft(key((...of) => entryKey("note", ...of)));
	const criteria = useAdding(key((...of) => addingKey("acceptance_criteria", ...of)));
	const done = useAdding(key((...of) => addingKey("definition_of_done", ...of)));
	const typed =
		comment.text.trim() !== "" || note.text.trim() !== "" || isAdding(criteria) || isAdding(done);
	return known === null && typed ? last.current : null;
}
