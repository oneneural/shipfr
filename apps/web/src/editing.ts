import {
	type IssueList,
	type IssueShow,
	type IssueStatus,
	type IssueSummary,
	isRetryable,
} from "@shipfr/contracts";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { issueQuery, issuesQuery, NO_FOLDER } from "./api.ts";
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
	holdsValue,
	newKey,
	reopenNotice,
	sameValue,
	withField,
} from "./edits.ts";
import {
	isRepeat,
	lostText,
	readSoon,
	type SentAnswer,
	type SentEdit,
	sendEdit,
} from "./lost-edits.ts";
import {
	beginSave,
	type FieldConflict,
	foundSaved,
	issueKey,
	resolveConflict,
	useFieldConflict,
} from "./saves.ts";
import { beginMove, moveKey } from "./undo.ts";
import { enqueueWrite } from "./write-queue.ts";

/** How long a refusal's notice stays: long enough to read its reasons. One that keeps a value stays until settled. */
const NOTICE_MS = 8_000;
/** How many times a write goes again after a stale revision with its field unchanged, before it stops. */
const MAX_RESENDS = 3;

/** Why the last edit of a field didn't land, beside that field. */
export interface FieldNotice extends EditRefusal {
	readonly field: EditField;
	/** What wasn't saved, or may not have been, when the same edit can land as it is, and the value the person saw. */
	readonly kept?: {
		readonly value: FieldValue;
		readonly seen: FieldValue;
		/** Set when its answer was lost: what it went under, and what the status bar says of it. */
		readonly lost?: { readonly sent: SentEdit; readonly said: string };
	};
}

export interface IssueEdits {
	/**
	 * Shows `value` at once and writes it under the revision the page read (ADR 0020). `seen` is the field's value the
	 * person saw when they opened its editor; a change that landed since (a live update under the open editor) is then
	 * a conflict, never written over. Left out, it is the value the page shows now.
	 */
	readonly edit: (field: EditField, value: FieldValue, seen?: FieldValue) => void;
	readonly conflict: FieldConflict | null;
	/** The last edit that didn't land, and any other field's that still keeps a value. */
	readonly notices: readonly FieldNotice[];
	/** Sends the value a field's notice keeps again, under the same rules as the first time. */
	readonly tryAgain: (field: EditField) => void;
	/** Writes the person's value over theirs, under the revision the page now shows. */
	readonly keepMine: () => void;
	/** Drops the person's value. */
	readonly takeTheirs: () => void;
	readonly dismiss: (field: EditField) => void;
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
 * revision. A lost answer is sent once more with the same key; lost again, the file tells whether it was saved, and
 * until it does the value is kept, to send again as it went (`lost-edits.ts`). A stale revision, or a field the server changed under
 * a pending value, reads the issue again: the edit goes again when its field is as the person saw it, and otherwise
 * becomes a conflict for them to settle. A refusal puts the value back and says why; one that may pass (a service that
 * couldn't check who calls, a locked store) keeps the value beside its words, to send again. Each edit reports its end to the
 * status bar (`saves.ts`, SHIP-289.7), and its conflict lives there too, so it waits for the person when the issue is
 * closed and opened again.
 */
export function useIssueEdits(projectUid: string, issueRef: string): IssueEdits {
	const queryClient = useQueryClient();
	const conflict = useFieldConflict(projectUid, issueRef);
	const conflictKey = issueKey(projectUid, issueRef);
	const [notices, setNotices] = useState<readonly FieldNotice[]>([]);
	/** The same, for what happens outside a render. */
	const told = useRef<readonly FieldNotice[]>([]);
	const keepNotices = useCallback((kept: (notice: FieldNotice) => boolean, more?: FieldNotice) => {
		const next = told.current.filter(kept);
		if (more === undefined && next.length === told.current.length) return;
		told.current = more === undefined ? next : [...next, more];
		setNotices(told.current);
	}, []);
	const pending = useRef<Pending[]>([]);
	/** The issue as the server last gave it: its reads and this page's answered writes, without pending values. */
	const server = useRef<IssueSummary | null>(null);
	const showKey = useMemo(() => issueQuery(projectUid, issueRef).queryKey, [projectUid, issueRef]);
	const listKey = useMemo(() => issuesQuery(projectUid).queryKey, [projectUid]);

	useEffect(() => {
		if (notices.every(({ kept }) => kept !== undefined)) return;
		const timer = setTimeout(() => keepNotices(({ kept }) => kept !== undefined), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notices, keepNotices]);

	/** Says `notice`, or with null nothing, of `field`, beside what other fields keep. */
	const tell = useCallback(
		(field: EditField, notice: FieldNotice | null): void =>
			keepNotices((each) => each.field !== field && each.kept !== undefined, notice ?? undefined),
		[keepNotices],
	);

	/** The file as it was just read: an edit that may have been saved, and was, is no longer offered. */
	const settle = useCallback(
		(read: IssueSummary): void =>
			keepNotices(({ field, kept }) => {
				if (kept?.lost === undefined || !holdsValue(read, field, kept.value)) return true;
				foundSaved(kept.lost.said);
				return false;
			}),
		[keepNotices],
	);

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
			if (read !== undefined) {
				server.current = read;
				settle(read);
			}
			if (pending.current.length === 0) return;
			const overlay = <T extends IssueSummary>(issue: T): T =>
				pending.current.reduce((now, { field, value }) => withField(now, field, value), issue);
			setBoth(overlay);
		});
	}, [queryClient, showKey, listKey, setBoth, isThis, settle]);

	/** The issue as the page shows it now: the full read, else the list's row. */
	const shown = useCallback((): IssueSummary | undefined => {
		const show = queryClient.getQueryData<IssueShow>(showKey);
		if (show !== undefined) return show.issue;
		return queryClient.getQueryData<IssueList>(listKey)?.issues.find(isThis);
	}, [queryClient, showKey, listKey, isThis]);

	const edit = useCallback(
		/** `lost` is what the same edit went under before, when its answer was lost: it goes under that first. */
		(field: EditField, value: FieldValue, saw?: FieldValue, lost?: SentEdit): void => {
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
			tell(field, null);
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
			const putBack = (to: FieldValue): void => {
				answered();
				if (!superseded()) setBoth((issue) => withField(issue, field, to));
				void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
			};
			/** Shows the file's value in place of the person's; false when a later edit of the field settles it instead. */
			const showFile = (file: IssueSummary): boolean => {
				answered();
				if (superseded()) return false;
				const now = fieldValue(file, field);
				setBoth((issue) => withField({ ...issue, revision: file.revision }, field, now));
				return true;
			};
			/** Puts the value back and says why, beside the field and in the status bar. */
			const refused = (
				refusal: EditRefusal,
				{
					keep = false,
					sent,
					now = showing,
				}: {
					/** Keeps the value, to send again. */
					readonly keep?: boolean;
					/** What it went under, when its answer was lost. */
					readonly sent?: SentEdit;
					/** The file's value, when it was just read. */
					readonly now?: FieldValue;
				} = {},
			): void => {
				// The status bar names the issue, unless the sentence already does.
				const said = refusal.message.includes(label)
					? refusal.message
					: `${label}: ${refusal.message}`;
				// A later edit of the field on its way is what the person wants now, not this one.
				const keeps = keep && !pending.current.some((p) => p !== entry && p.field === field);
				putBack(now);
				const kept = { value, seen, ...(sent === undefined ? {} : { lost: { sent, said } }) };
				tell(field, { field, ...refusal, ...(keeps ? { kept } : {}) });
				save.failed(said, sent !== undefined);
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
					if (!showFile(fresh.issue)) save.settled();
					else if (next === "conflict") {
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
				/** What the lost try went under, until it is answered. */
				let tried = lost;
				const start =
					tried?.revision == null
						? firstSend(server.current, field, seen)
						: ({ kind: "send", revision: tried.revision } as const);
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
					const sent: SentEdit = tried ?? { revision, key: newKey() };
					const { outcome, unsure, stuck }: SentAnswer = await sendEdit(
						{
							scope: { cwd: NO_FOLDER, project: projectUid },
							ref: issueRef,
							...editInput(field, value, seen),
							expected_revision: revision,
							idempotency_key: sent.key,
						},
						tried !== undefined,
					);
					const resumed = tried !== undefined;
					tried = undefined;
					if (outcome.ok) {
						// It was saved by an earlier try, and somebody may have changed the field since: the file says.
						const fresh = isRepeat(outcome)
							? await readSoon(queryClient, projectUid, issueRef)
							: undefined;
						if (fresh !== undefined && !holdsValue(fresh.issue, field, value)) {
							showFile(fresh.issue);
							save.saved();
							return;
						}
						answered();
						const now = fresh?.issue.revision ?? outcome.value.revision;
						const base = server.current;
						if (base !== null) server.current = { ...withField(base, field, value), revision: now };
						setBoth((issue) => ({ ...issue, revision: now }));
						save.saved();
						// A status out of Done reopened it (ADR 0026): the notice beside the status says what that did.
						const { reopen } = outcome.value;
						if (reopen !== undefined) tell(field, { field, ...reopenNotice(reopen, label) });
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
					// Stuck, asked for again: the file says whether it was saved, and what is left to do goes under a new key.
					if (error.code === "conflict.stale_revision" || (stuck && resumed)) {
						// Compared with what the person saw, never with a read that landed since: that may hold a change they never saw.
						revision = await recheck(seen);
						if (revision === "failed" && stuck) {
							refused(failed(lostText(false)), { keep: true, sent });
							return;
						}
						continue;
					}
					if (unsure) {
						const fresh = await readSoon(queryClient, projectUid, issueRef);
						if (fresh !== undefined && holdsValue(fresh.issue, field, value)) {
							showFile(fresh.issue);
							save.saved();
							return;
						}
						refused(failed(lostText(fresh !== undefined)), {
							keep: true,
							sent,
							...(fresh === undefined ? {} : { now: fieldValue(fresh.issue, field) }),
						});
						return;
					}
					refused(editRefusal(error, label, field), { keep: isRetryable(error) });
					return;
				}
				if (revision === null) return;
				refused(
					revision === "failed"
						? failed("The issue changed and ShipFR couldn't read it again, so this wasn't saved.")
						: failed("The issue kept changing while this was saved, so it wasn't. Try again."),
					{ keep: true },
				);
			};
			enqueueWrite(projectUid, issueRef, () => write().finally(() => tracked?.dropped()));
		},
		[queryClient, projectUid, issueRef, showKey, shown, setBoth, tell, conflict, conflictKey],
	);

	const keepMine = useCallback((): void => {
		if (conflict === null) return;
		resolveConflict(conflictKey);
		edit(conflict.field, conflict.yours);
	}, [conflict, conflictKey, edit]);

	const tryAgain = useCallback(
		(field: EditField): void => {
			const kept = notices.find((each) => each.field === field)?.kept;
			if (kept !== undefined) edit(field, kept.value, kept.seen, kept.lost?.sent);
		},
		[notices, edit],
	);

	return {
		edit,
		conflict,
		notices,
		tryAgain,
		keepMine,
		takeTheirs: () => resolveConflict(conflictKey),
		dismiss: (field) => tell(field, null),
	};
}
