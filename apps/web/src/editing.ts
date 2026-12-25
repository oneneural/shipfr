import { answerLost } from "@shipfr/client";
import type {
	EditIssueInput,
	IssueEdit,
	IssueList,
	IssueShow,
	IssueStatus,
	IssueSummary,
	Outcome,
} from "@shipfr/contracts";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { issueQuery, issuesQuery, NO_FOLDER, service } from "./api.ts";
import {
	afterStale,
	type EditField,
	type EditRefusal,
	editInput,
	editRefusal,
	FIELD_LABEL,
	type FieldValue,
	fieldValue,
	firstSend,
	newKey,
	reopenNotice,
	sameValue,
	withField,
} from "./edits.ts";
import {
	beginSave,
	type FieldConflict,
	issueKey,
	resolveConflict,
	useFieldConflict,
} from "./saves.ts";
import { beginMove, moveKey } from "./undo.ts";
import { enqueueWrite } from "./write-queue.ts";

/** How long a refusal's notice stays: long enough to read its reasons. */
const NOTICE_MS = 8_000;
/** How many times a write goes again after a stale revision with its field unchanged, before it stops. */
const MAX_RESENDS = 3;

/** Why the last edit of a field didn't land, beside that field. */
export interface FieldNotice extends EditRefusal {
	readonly field: EditField;
}

export interface IssueEdits {
	/**
	 * Shows `value` at once and writes it under the revision the page read (ADR 0020). `seen` is the field's value the
	 * person saw when they opened its editor; a change that landed since (a live update under the open editor) is then
	 * a conflict, never written over. Left out, it is the value the page shows now.
	 */
	readonly edit: (field: EditField, value: FieldValue, seen?: FieldValue) => void;
	readonly conflict: FieldConflict | null;
	readonly notice: FieldNotice | null;
	/** Writes the person's value over theirs, under the revision the page now shows. */
	readonly keepMine: () => void;
	/** Drops the person's value. */
	readonly takeTheirs: () => void;
	readonly dismiss: () => void;
}

/** An edit sent or waiting to be, until it is answered: laid over any read that lands meanwhile. */
interface Pending {
	readonly field: EditField;
	readonly value: FieldValue;
}

/**
 * Editing one issue's fields in place (ADR 0020), as in Linear: the field shows its new value at once, in the pane or
 * page and in the list's row, and the write follows through the issue's write queue with a new idempotency key and
 * the revision of the issue as the server last gave it (`server`: its reads and this page's answered writes, never a
 * pending value), and only when the field there is what the person saw (`firstSend`); an edit is never sent without a
 * revision. A lost answer is sent once more with the same key. A stale revision, or a field the server changed under
 * a pending value, reads the issue again: the edit goes again when its field is as the person saw it, and otherwise
 * becomes a conflict for them to settle. A refusal puts the value back and says why. Each edit reports its end to the
 * status bar (`saves.ts`, SHIP-289.7), and its conflict lives there too, so it waits for the person when the issue is
 * closed and opened again.
 */
export function useIssueEdits(projectUid: string, issueRef: string): IssueEdits {
	const queryClient = useQueryClient();
	const conflict = useFieldConflict(projectUid, issueRef);
	const conflictKey = issueKey(projectUid, issueRef);
	const [notice, setNotice] = useState<FieldNotice | null>(null);
	const pending = useRef<Pending[]>([]);
	/** The issue as the server last gave it: its reads and this page's answered writes, without pending values. */
	const server = useRef<IssueSummary | null>(null);
	const showKey = useMemo(() => issueQuery(projectUid, issueRef).queryKey, [projectUid, issueRef]);
	const listKey = useMemo(() => issuesQuery(projectUid).queryKey, [projectUid]);

	useEffect(() => {
		if (notice === null) return;
		const timer = setTimeout(() => setNotice(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice]);

	const isThis = useCallback(
		(issue: IssueSummary): boolean => {
			const wanted = issueRef.toUpperCase();
			return issue.id?.toUpperCase() === wanted || issue.uid === issueRef;
		},
		[issueRef],
	);

	/** Sets the issue's value in both caches: the full read and the list's row. */
	const setBoth = useCallback(
		(change: <T extends IssueSummary>(issue: T) => T): void => {
			queryClient.setQueryData<IssueShow>(showKey, (show) =>
				show === undefined ? show : { ...show, issue: change(show.issue) },
			);
			queryClient.setQueryData<IssueList>(listKey, (list) =>
				list === undefined
					? list
					: { ...list, issues: list.issues.map((row) => (isThis(row) ? change(row) : row)) },
			);
		},
		[queryClient, showKey, listKey, isThis],
	);

	// A read from the service that lands while edits are on their way gets them laid over it again, so a field never
	// flicks back before its write is answered.
	useEffect(() => {
		const hashes = new Set([hashKey(showKey), hashKey(listKey)]);
		return queryClient.getQueryCache().subscribe((event) => {
			if (event.type !== "updated") return;
			if (event.action.type !== "success" || event.action.manual === true) return;
			if (!hashes.has(event.query.queryHash)) return;
			// A read from the service, before any pending value is laid over it.
			const data = event.query.state.data as IssueShow | IssueList | undefined;
			const read =
				data === undefined ? undefined : "issue" in data ? data.issue : data.issues.find(isThis);
			if (read !== undefined) server.current = read;
			if (pending.current.length === 0) return;
			const overlay = <T extends IssueSummary>(issue: T): T =>
				pending.current.reduce((now, { field, value }) => withField(now, field, value), issue);
			setBoth(overlay);
		});
	}, [queryClient, showKey, listKey, setBoth, isThis]);

	/** The issue as the page shows it now: the full read, else the list's row. */
	const shown = useCallback((): IssueSummary | undefined => {
		const show = queryClient.getQueryData<IssueShow>(showKey);
		if (show !== undefined) return show.issue;
		return queryClient.getQueryData<IssueList>(listKey)?.issues.find(isThis);
	}, [queryClient, showKey, listKey, isThis]);

	const send = useCallback(async (input: EditIssueInput): Promise<Outcome<IssueEdit>> => {
		const outcome = await service.editIssue(input);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		return answerLost(outcome) ? service.editIssue(input) : outcome;
	}, []);

	const edit = useCallback(
		(field: EditField, value: FieldValue, saw?: FieldValue): void => {
			const before = shown();
			if (before === undefined) return;
			// What the page shows now: put back if the write is refused.
			const showing = fieldValue(before, field);
			// What the person saw when they opened the editor, which a live update may have changed since.
			const seen = saw === undefined ? showing : saw;
			if (sameValue(seen, value)) return;
			// With nothing pending, the page shows the server's issue as it is.
			if (pending.current.length === 0) server.current = before;
			// A read on its way would put the old value back over the new one.
			void queryClient.cancelQueries({ queryKey: showKey });
			const entry: Pending = { field, value };
			pending.current.push(entry);
			setBoth((issue) => withField(issue, field, value));
			setNotice(null);
			if (conflict?.field === field) resolveConflict(conflictKey);
			const save = beginSave(projectUid, issueRef);
			// A status change is a move, which the list or board can undo (`undo.ts`); it ends dropped unless it landed.
			const tracked = field === "status" ? beginMove(projectUid) : null;
			const label = before.id ?? issueRef;
			const answered = (): void => {
				pending.current = pending.current.filter((p) => p !== entry);
			};
			/** Whether a later edit of this field is still on its way: it settles the field, so this one leaves it. */
			const superseded = (): boolean => pending.current.some((p) => p.field === field);
			const putBack = (): void => {
				answered();
				if (!superseded()) setBoth((issue) => withField(issue, field, showing));
				void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
			};
			/** Puts the value back and says why, beside the field and in the status bar. */
			const refused = (refusal: EditRefusal, lost = false): void => {
				putBack();
				setNotice({ field, ...refusal });
				// The status bar names the issue, unless the sentence already does.
				const message = refusal.message.includes(label)
					? refusal.message
					: `${label}: ${refusal.message}`;
				save.failed(message, lost);
			};
			const failed = (message: string): EditRefusal => ({ kind: "failed", message, reasons: [] });
			const noRevision = (): void =>
				refused(
					failed(
						"ShipFR can't tell which version of the file this page shows, so nothing was sent.",
					),
				);
			const write = async (): Promise<void> => {
				/**
				 * Reads the issue again after a stale revision or a field changed on the server: the edit goes on with the
				 * fresh revision when its field is still as the person saw it, else stops (done, or a conflict). Answers the
				 * revision to send, or null when it stopped.
				 */
				const recheck = async (saw: FieldValue): Promise<string | null | "failed"> => {
					const fresh = await queryClient
						.fetchQuery({ ...issueQuery(projectUid, issueRef), staleTime: 0 })
						.catch(() => undefined);
					if (fresh === undefined) return "failed";
					server.current = fresh.issue;
					const now = fieldValue(fresh.issue, field);
					const next = afterStale(saw, value, now);
					if (next === "resend") {
						if (fresh.issue.revision !== null) return fresh.issue.revision;
						noRevision();
						return null;
					}
					answered();
					if (superseded()) {
						save.settled();
						return null;
					}
					setBoth((issue) => withField({ ...issue, revision: fresh.issue.revision }, field, now));
					if (next === "conflict") {
						save.conflict(
							`${label}'s ${FIELD_LABEL[field].toLowerCase()} changed since you opened it.`,
							{
								field,
								yours: value,
							},
						);
					} else save.saved();
					return null;
				};
				const start = firstSend(server.current, field, seen);
				if (start.kind === "no_revision") {
					noRevision();
					return;
				}
				let revision: string | null | "failed" =
					start.kind === "send" ? start.revision : await recheck(seen);
				for (
					let attempt = 0;
					attempt <= MAX_RESENDS && typeof revision === "string";
					attempt += 1
				) {
					if (revision === "failed") break;
					const outcome = await send({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref: issueRef,
						...editInput(field, value),
						expected_revision: revision,
						idempotency_key: newKey(),
					});
					if (outcome.ok) {
						answered();
						const now = outcome.value.revision;
						const base = server.current;
						if (base !== null) server.current = { ...withField(base, field, value), revision: now };
						setBoth((issue) => ({ ...issue, revision: now }));
						save.saved();
						// A status out of Done reopened it (ADR 0026): the notice beside the status says what that did.
						const { reopen } = outcome.value;
						if (reopen !== undefined) setNotice({ field, ...reopenNotice(reopen, label) });
						const rank = outcome.value.issue.rank ?? null;
						tracked?.landed([
							{
								issue: moveKey(before),
								uid: before.uid,
								label,
								from: { status: seen as IssueStatus | null, rank },
								to: { status: value as IssueStatus | null, rank },
								order: null,
								reopened: reopen === undefined ? null : { review: reopen.review },
							},
						]);
						return;
					}
					const { error } = outcome;
					if (error.code === "conflict.stale_revision") {
						// Compared with what the person saw, never with a read that landed since: that may hold a change they never saw.
						revision = await recheck(seen);
						continue;
					}
					if (answerLost(outcome) || error.code === "conflict.idempotency_pending") {
						refused(
							failed(
								"ShipFR didn't answer, so the change may have been saved. This shows the file now.",
							),
							true,
						);
						return;
					}
					refused(editRefusal(error, label));
					return;
				}
				if (revision === null) return;
				refused(
					revision === "failed"
						? failed("The issue changed and ShipFR couldn't read it again, so this wasn't saved.")
						: failed("The issue kept changing while this was saved, so it wasn't. Try again."),
				);
			};
			enqueueWrite(projectUid, issueRef, () => write().finally(() => tracked?.dropped()));
		},
		[queryClient, projectUid, issueRef, showKey, shown, setBoth, send, conflict, conflictKey],
	);

	const keepMine = useCallback((): void => {
		if (conflict === null) return;
		resolveConflict(conflictKey);
		edit(conflict.field, conflict.yours);
	}, [conflict, conflictKey, edit]);

	return {
		edit,
		conflict,
		notice,
		keepMine,
		takeTheirs: () => resolveConflict(conflictKey),
		dismiss: () => setNotice(null),
	};
}
