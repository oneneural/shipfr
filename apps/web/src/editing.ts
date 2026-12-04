import { answerLost } from "@shipfr/client";
import type {
	EditIssueInput,
	IssueEdit,
	IssueList,
	IssueShow,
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
	type FieldValue,
	fieldValue,
	newKey,
	sameValue,
	withField,
} from "./edits.ts";
import { enqueueWrite } from "./write-queue.ts";

/** How long a refusal's notice stays: long enough to read its reasons. */
const NOTICE_MS = 8_000;
/** How many times a write goes again after a stale revision with its field unchanged, before it stops. */
const MAX_RESENDS = 3;

/** A field whose value changed in the file since the page showed it (ADR 0020): theirs is in the file, yours is not. */
export interface FieldConflict {
	readonly field: EditField;
	readonly yours: FieldValue;
}

/** Why the last edit of a field didn't land, beside that field. */
export interface FieldNotice extends EditRefusal {
	readonly field: EditField;
}

export interface IssueEdits {
	/** Shows `value` at once and writes it under the revision the page read (ADR 0020). */
	readonly edit: (field: EditField, value: FieldValue) => void;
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
 * page and in the list's row, and the write follows through the issue's write queue with the revision the page read
 * and a new idempotency key. A lost answer is sent once more with the same key. A stale revision reads the issue
 * again: the edit goes again when its field is as the person saw it, and otherwise becomes a conflict for them to
 * settle. A refusal puts the value back and says why.
 */
export function useIssueEdits(projectUid: string, issueRef: string): IssueEdits {
	const queryClient = useQueryClient();
	const [conflict, setConflict] = useState<FieldConflict | null>(null);
	const [notice, setNotice] = useState<FieldNotice | null>(null);
	const pending = useRef<Pending[]>([]);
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
			if (pending.current.length === 0 || event.type !== "updated") return;
			if (event.action.type !== "success" || event.action.manual === true) return;
			if (!hashes.has(event.query.queryHash)) return;
			const overlay = <T extends IssueSummary>(issue: T): T =>
				pending.current.reduce((now, { field, value }) => withField(now, field, value), issue);
			setBoth(overlay);
		});
	}, [queryClient, showKey, listKey, setBoth]);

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
		(field: EditField, value: FieldValue): void => {
			const before = shown();
			if (before === undefined) return;
			const seen = fieldValue(before, field);
			if (sameValue(seen, value)) return;
			// A read on its way would put the old value back over the new one.
			void queryClient.cancelQueries({ queryKey: showKey });
			const entry: Pending = { field, value };
			pending.current.push(entry);
			setBoth((issue) => withField(issue, field, value));
			setNotice(null);
			if (conflict?.field === field) setConflict(null);
			const answered = (): void => {
				pending.current = pending.current.filter((p) => p !== entry);
			};
			const putBack = (): void => {
				answered();
				setBoth((issue) => withField(issue, field, seen));
				void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
			};
			enqueueWrite(projectUid, issueRef, async () => {
				let revision = shown()?.revision ?? null;
				let saw = seen;
				for (let attempt = 0; attempt <= MAX_RESENDS; attempt += 1) {
					const outcome = await send({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref: issueRef,
						...editInput(field, value),
						...(revision === null ? {} : { expected_revision: revision }),
						idempotency_key: newKey(),
					});
					if (outcome.ok) {
						answered();
						const now = outcome.value.revision;
						setBoth((issue) => ({ ...issue, revision: now }));
						return;
					}
					const { error } = outcome;
					if (error.code === "conflict.stale_revision") {
						const fresh = await queryClient
							.fetchQuery({ ...issueQuery(projectUid, issueRef), staleTime: 0 })
							.catch(() => undefined);
						if (fresh === undefined) break;
						const now = fieldValue(fresh.issue, field);
						const next = afterStale(saw, value, now);
						if (next === "resend") {
							revision = fresh.issue.revision;
							saw = now;
							continue;
						}
						answered();
						setBoth((issue) => withField({ ...issue, revision: fresh.issue.revision }, field, now));
						if (next === "conflict") setConflict({ field, yours: value });
						return;
					}
					if (answerLost(outcome) || error.code === "conflict.idempotency_pending") {
						putBack();
						setNotice({
							field,
							kind: "failed",
							message:
								"ShipFR didn't answer, so the change may have been saved. This shows the file now.",
							reasons: [],
						});
						return;
					}
					putBack();
					setNotice({ field, ...editRefusal(error, before.id ?? issueRef) });
					return;
				}
				putBack();
				setNotice({
					field,
					kind: "failed",
					message: "The issue kept changing while this was saved, so it wasn't. Try again.",
					reasons: [],
				});
			});
		},
		[queryClient, projectUid, issueRef, showKey, shown, setBoth, send, conflict],
	);

	const keepMine = useCallback((): void => {
		if (conflict === null) return;
		setConflict(null);
		edit(conflict.field, conflict.yours);
	}, [conflict, edit]);

	return {
		edit,
		conflict,
		notice,
		keepMine,
		takeTheirs: () => setConflict(null),
		dismiss: () => setNotice(null),
	};
}
