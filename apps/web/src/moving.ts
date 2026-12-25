import { answerLost } from "@shipfr/client";
import {
	type EditIssueInput,
	type IssueEdit,
	type IssueList,
	type IssueListItem,
	type IssueShow,
	type IssueStatus,
	isRetryable,
	type Outcome,
} from "@shipfr/contracts";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { issueQuery, issuesQuery, NO_FOLDER, service } from "./api.ts";
import {
	afterStale,
	type EditRefusal,
	editRefusal,
	firstSend,
	newKey,
	reopenNotice,
} from "./edits.ts";
import { issueRef } from "./issues.ts";
import { beginSave } from "./saves.ts";
import { statusLabel } from "./statuses.ts";
import { beginMove, moveKey as keyOf, type MoveEnd, type Place, type Reversal } from "./undo.ts";
import { enqueueWrite } from "./write-queue.ts";

/** How long a refused move's notice stays: long enough to read its reasons. */
const NOTICE_MS = 10_000;
/** How many times a move goes again after a stale revision with the status unchanged, before it stops. */
const MAX_RESENDS = 3;

/** Why a card's last move to another column didn't land, shown under the card (wireframe 02). */
export interface MoveNotice extends EditRefusal {
	/** The card's ref (`issueRef`). */
	readonly ref: string;
}

export interface StatusMoves {
	/**
	 * Puts the card in the column of `status` at once and writes the status under the revision the page read (ADR
	 * 0020). `seen` is the status the person saw when they moved it: a change that landed since is never written over.
	 * `reversal` is an undo's or a redo's (`undoing.ts`): its own check stops it too, and it is told how it ended.
	 */
	readonly move: (
		row: IssueListItem,
		status: IssueStatus,
		seen: IssueStatus | null,
		reversal?: Reversal,
	) => void;
	readonly notice: MoveNotice | null;
	readonly dismiss: () => void;
}

/** A move sent or waiting to be, until it is answered: laid over any read of the list that lands meanwhile. */
interface Pending {
	readonly key: string;
	readonly status: IssueStatus;
}

/**
 * Moving cards between the board's columns (SHIP-289.4): a column move is the status edit the pane's status menu makes
 * (`editIssue` with `status`, ADR 0020), so it follows the same rules as `editing.ts`. The card moves at once, and the
 * write goes through the issue's write queue (shared with its other edits) with a new idempotency key and the revision
 * of the issue as the service last gave it, only while the status there is the one the person saw. A stale revision
 * reads the issue again: with the status unchanged it goes again (answer 1-A); otherwise the move stops. A lost answer
 * goes once more with the same key. A move that fails for any reason puts the card back in the column the service
 * gives, and `notice` says why, with each reason a gate gave. Nothing is ever written over a status the page hasn't
 * shown. A move that lands goes into the page's history, so it can be undone (`undo.ts`).
 */
export function useStatusMoves(projectUid: string): StatusMoves {
	const queryClient = useQueryClient();
	const [notice, setNotice] = useState<MoveNotice | null>(null);
	const pending = useRef<Pending[]>([]);
	/** Each issue as the service last gave it (its reads and this page's answered moves), without pending moves. */
	const server = useRef(new Map<string, IssueListItem>());
	const listKey = useMemo(() => issuesQuery(projectUid).queryKey, [projectUid]);

	useEffect(() => {
		if (notice === null) return;
		const timer = setTimeout(() => setNotice(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice]);

	/** Sets a row's status (and revision, when given) in the list and in its own read, if the page has one. */
	const setRow = useCallback(
		(
			row: IssueListItem,
			change: { status?: IssueStatus | null; revision?: string | null },
		): void => {
			const key = keyOf(row);
			queryClient.setQueryData<IssueList>(listKey, (list) =>
				list === undefined
					? list
					: {
							...list,
							issues: list.issues.map((each) =>
								keyOf(each) === key ? { ...each, ...change } : each,
							),
						},
			);
			queryClient.setQueryData<IssueShow>(issueQuery(projectUid, issueRef(row)).queryKey, (show) =>
				show === undefined ? show : { ...show, issue: { ...show.issue, ...change } },
			);
		},
		[queryClient, listKey, projectUid],
	);

	// A read from the service is what the service has; one that lands while moves are on their way gets them laid over
	// it again, so a card never jumps back before its move is answered.
	useEffect(() => {
		const hash = hashKey(listKey);
		return queryClient.getQueryCache().subscribe((event) => {
			if (event.type !== "updated" || event.query.queryHash !== hash) return;
			if (event.action.type !== "success" || event.action.manual === true) return;
			const data = event.query.state.data as IssueList | undefined;
			if (data === undefined) return;
			server.current = new Map(data.issues.map((row) => [keyOf(row), row]));
			if (pending.current.length === 0) return;
			const over = new Map(pending.current.map(({ key, status }) => [key, status]));
			queryClient.setQueryData<IssueList>(listKey, (list) =>
				list === undefined
					? list
					: {
							...list,
							issues: list.issues.map((row) => {
								const status = over.get(keyOf(row));
								return status === undefined ? row : { ...row, status };
							}),
						},
			);
		});
	}, [queryClient, listKey]);

	const send = useCallback(async (input: EditIssueInput): Promise<Outcome<IssueEdit>> => {
		const outcome = await service.editIssue(input);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		return answerLost(outcome) ? service.editIssue(input) : outcome;
	}, []);

	const move = useCallback(
		(
			row: IssueListItem,
			status: IssueStatus,
			seen: IssueStatus | null,
			reversal?: Reversal,
		): void => {
			const ref = row.id ?? row.uid;
			const list = queryClient.getQueryData<IssueList>(listKey);
			if (ref === null || status === seen || list === undefined) {
				reversal?.end({ landed: false, why: "refused", message: "", reasons: [] });
				return;
			}
			const label = row.id ?? ref;
			const key = keyOf(row);
			// With nothing pending, the page shows the service's list as it is.
			if (pending.current.length === 0) {
				server.current = new Map(list.issues.map((each) => [keyOf(each), each]));
			}
			// A read on its way would put the old status back over the new one.
			void queryClient.cancelQueries({ queryKey: listKey });
			/** The issue's rank as the page has it: its moves in the order patch the list with their answers. */
			const rankNow = (): string | null =>
				queryClient.getQueryData<IssueList>(listKey)?.issues.find((each) => keyOf(each) === key)
					?.rank ?? null;
			/** Why a reversal must stop, by the row the service last gave: read again before it is believed. */
			const stopped = (): string | null => {
				const now = server.current.get(key);
				if (reversal === undefined || now === undefined) return null;
				return reversal.stop({ status: now.status, rank: rankNow(), revision: now.revision });
			};
			const entry: Pending = { key, status };
			// A card the page already shows elsewhere stays there until a fresh read says the reversal may go.
			const waits = stopped() !== null;
			if (!waits) {
				pending.current.push(entry);
				setRow(row, { status });
			}
			setNotice(null);
			const tracked = reversal === undefined ? beginMove(projectUid) : null;
			let ended = false;
			const end = (how: MoveEnd): void => {
				if (ended) return;
				ended = true;
				reversal?.end(how);
			};
			const save = beginSave(projectUid, label);
			const states = list.states;
			const target = statusLabel(status, states);

			const answered = (): void => {
				pending.current = pending.current.filter((each) => each !== entry);
			};
			/** Whether a later move of this card is still on its way: it settles the column, so this one leaves it. */
			const superseded = (): boolean => pending.current.some((each) => each.key === key);
			/**
			 * Drops the move, puts the card in the column the service gives, reads the project again and says why, under the
			 * card and in the status bar: as a conflict when the card was moved since the page showed it.
			 */
			const putBack = (
				refusal: EditRefusal,
				how: "failed" | "lost" | "conflict" | "refused" = "failed",
			): void => {
				answered();
				if (!superseded()) setRow(row, { status: server.current.get(key)?.status ?? seen });
				void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
				if (reversal?.several !== true) setNotice({ ref: issueRef(row), ...refusal });
				if (how === "conflict") save.conflict(refusal.message);
				else save.failed(refusal.message, how === "lost");
				end({
					landed: false,
					why: how === "conflict" ? "changed" : how === "refused" ? "refused" : "unsent",
					message: refusal.message,
					reasons: refusal.reasons,
				});
			};
			const failed = (message: string): EditRefusal => ({ kind: "failed", message, reasons: [] });

			const write = async (): Promise<void> => {
				/** After a stale revision: the revision to send again, or null when the move stopped. */
				const recheck = async (): Promise<string | null> => {
					const fresh = await queryClient
						.fetchQuery({ ...issueQuery(projectUid, ref), staleTime: 0 })
						.catch(() => undefined);
					if (fresh === undefined) {
						putBack(
							failed(
								`${label} changed since this page read it, and ShipFR couldn't read it again, so it wasn't moved.`,
							),
						);
						return null;
					}
					const before = server.current.get(key);
					if (before !== undefined) server.current.set(key, { ...before, ...fresh.issue });
					const place: Place = { status: fresh.issue.status, rank: fresh.issue.rank ?? null };
					const why = reversal?.stop({ ...place, revision: fresh.issue.revision }) ?? null;
					if (why !== null) {
						putBack(failed(why), "conflict");
						return null;
					}
					const next = afterStale(seen, status, fresh.issue.status);
					if (next === "resend" && fresh.issue.revision !== null) return fresh.issue.revision;
					if (next === "done") {
						answered();
						if (!superseded()) setRow(row, { status, revision: fresh.issue.revision });
						save.saved();
						return null;
					}
					const now = fresh.issue.status;
					if (now === seen) {
						putBack(
							failed(
								`ShipFR can't tell which version of ${label} this page shows, so it wasn't moved.`,
							),
						);
					} else {
						putBack(
							failed(
								`${label} was moved to ${now === null ? "no status" : statusLabel(now, states)} since this page showed it, so it wasn't moved.`,
							),
							"conflict",
						);
					}
					return null;
				};

				const start =
					stopped() === null
						? firstSend(server.current.get(key) ?? null, "status", seen)
						: ({ kind: "recheck" } as const);
				if (start.kind === "no_revision") {
					putBack(
						failed(
							`ShipFR can't tell which version of ${label} this page shows, so it wasn't moved.`,
						),
						"refused",
					);
					return;
				}
				let revision = start.kind === "send" ? start.revision : await recheck();
				for (let attempt = 0; attempt <= MAX_RESENDS && revision !== null; attempt += 1) {
					const outcome = await send({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref,
						status,
						expected_revision: revision,
						idempotency_key: newKey(),
					});
					if (outcome.ok) {
						answered();
						const written = outcome.value.revision;
						const before = server.current.get(key);
						if (before !== undefined)
							server.current.set(key, { ...before, status, revision: written });
						setRow(
							row,
							waits && !superseded() ? { status, revision: written } : { revision: written },
						);
						save.saved();
						// A move out of Done reopened it (ADR 0026): the notice says what that did.
						const { reopen } = outcome.value;
						if (reopen !== undefined && reversal?.several !== true) {
							setNotice({ ref: issueRef(row), ...reopenNotice(reopen, label, target) });
						}
						const reopened = reopen === undefined ? null : { review: reopen.review };
						const rank = outcome.value.issue.rank ?? null;
						tracked?.landed([
							{
								issue: key,
								uid: row.uid,
								label,
								from: { status: seen, rank },
								to: { status, rank },
								order: null,
								reopened,
							},
						]);
						end({ landed: true, rank, reopened });
						return;
					}
					const { error } = outcome;
					if (error.code === "conflict.stale_revision") {
						revision = await recheck();
						continue;
					}
					if (answerLost(outcome) || error.code === "conflict.idempotency_pending") {
						putBack(
							failed(
								`ShipFR didn't answer, so ${label}'s move to ${target} may have been saved. This shows the board now.`,
							),
							"lost",
						);
						return;
					}
					putBack(editRefusal(error, label), isRetryable(error.code) ? "failed" : "refused");
					return;
				}
				if (revision !== null) {
					putBack(failed(`${label} kept changing while it was moved, so it wasn't. Try again.`));
				}
			};
			enqueueWrite(projectUid, ref, () =>
				write().finally(() => {
					// Whatever ended it, what waits for this move goes on.
					tracked?.dropped();
					end({ landed: false, why: "unsent", message: "", reasons: [] });
				}),
			);
		},
		[queryClient, projectUid, listKey, setRow, send],
	);

	return { move, notice, dismiss: () => setNotice(null) };
}
