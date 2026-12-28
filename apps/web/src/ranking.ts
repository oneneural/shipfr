import { answerLost } from "@shipfr/client";
import type {
	IssueList,
	IssueListItem,
	MilestoneList,
	MilestoneSummary,
	Outcome,
	RankIssueInput,
	RankMilestoneInput,
} from "@shipfr/contracts";
import { isRetryable } from "@shipfr/contracts";
import { hashKey, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	issueQuery,
	issuesQuery,
	milestoneQuery,
	milestonesQuery,
	NO_FOLDER,
	service,
} from "./api.ts";
import { newKey } from "./edits.ts";
import { applyMove, type OrderMove, rankRefusal, restoreOrder } from "./order.ts";
import { beginSave } from "./saves.ts";
import { beginMove, changeMoves, history, type MoveEnd, moveKey, type Reversal } from "./undo.ts";
import { enqueueWrite } from "./write-queue.ts";

/** How long a failed move's notice stays: long enough to read why. */
const NOTICE_MS = 10_000;
/** How many times a move goes again after a stale revision with its rank unchanged, before it stops. */
const MAX_RESENDS = 3;

/** A move sent or waiting to be, until it is answered: laid over any read of the list that lands meanwhile. */
interface Pending {
	readonly ref: string;
	readonly move: OrderMove;
	/** The row's rank as the person saw it when they moved it (null: none); the move's own earlier answers update it. */
	seen: string | null;
}

export interface Ranking<R> {
	/**
	 * Puts the row in its new place at once and writes the move under the revision the page read (ADR 0018, ADR 0020).
	 * `reversal` is an undo's or a redo's (`undoing.ts`): its check takes the rank's place, and it is told how it ended.
	 */
	readonly move: (row: R, move: OrderMove, reversal?: Reversal) => void;
	/** Why the last move failed; the list has gone back to the stored order. */
	readonly notice: string | null;
	readonly dismiss: () => void;
}

/** A row of the stored order: enough to find it and move it. */
interface Stored {
	readonly file: string;
	readonly id: string | null;
	readonly uid: string | null;
}

/** A row a move can put elsewhere: an issue's, or a milestone's. */
interface Ranked extends Stored {
	readonly rank?: string | null;
	readonly status?: string | null;
	readonly revision: string | null;
}

/** What a move sends, but the record's own shape: `issue rank`'s and `milestone rank`'s inputs are alike. */
type MoveInput = Omit<RankIssueInput & RankMilestoneInput, "holder" | "actor">;

/** A row's rank and revision, as a read or a move gives them. */
interface Placed {
	readonly rank: string | null;
	readonly revision: string | null;
	/** An issue's status, for an undo's check. */
	readonly status?: string | null;
}

/** One of a project's orders (ADR 0018): its list in the query cache, and how a row of it is read again and moved. */
interface Order<L, R extends Ranked> {
	readonly queryKey: readonly unknown[];
	/**
	 * The write queue every move of the order shares: moves name each other as anchors, so they go in the order the person
	 * made them. An edit of the row in between only makes the move's revision stale, and it goes again.
	 */
	readonly queue: string;
	/** What the rows are, for a conflict's link in the status bar; issues when left out. */
	readonly record?: "milestone";
	/** Its moves go into the page's history, so they can be undone (`undo.ts`): issues' only. */
	readonly undoable?: true;
	readonly rows: (list: L) => readonly R[];
	readonly withRows: (list: L, rows: R[]) => L;
	/** The row as the service has it now, after a stale revision; rejects when it can't be read. */
	readonly read: (queryClient: QueryClient, ref: string) => Promise<Placed>;
	readonly send: (input: MoveInput) => Promise<
		Outcome<{
			/** The issue as it is now; a milestone's answer has none. */
			readonly issue?: { readonly status: string | null };
			readonly change: "replaced" | "unchanged";
			readonly rank: string | null;
			readonly revision: string;
			readonly rebalanced: readonly { readonly uid: string | null; readonly rank: string | null }[];
		}>
	>;
}

function storedRow({ file, id, uid }: Stored): Stored {
	return { file, id, uid };
}

/** The ID or UID a move names a row by; null when it has neither. */
export function rankRef(row: Pick<Stored, "id" | "uid">): string | null {
	return row.id ?? row.uid;
}

/** Moving issues in the project's one manual order from the browser (SHIP-289.3), as the CLI's `issue rank` does. */
export function useRanking(projectUid: string): Ranking<IssueListItem> {
	return useOrder(
		projectUid,
		useMemo(
			(): Order<IssueList, IssueListItem> => ({
				queryKey: issuesQuery(projectUid).queryKey,
				queue: "#order",
				undoable: true,
				rows: (list) => list.issues,
				withRows: (list, issues) => ({ ...list, issues }),
				read: async (queryClient, ref) => {
					const { issue } = await queryClient.fetchQuery({
						...issueQuery(projectUid, ref),
						staleTime: 0,
					});
					return { rank: issue.rank ?? null, revision: issue.revision, status: issue.status };
				},
				send: (input) => service.rankIssue(input),
			}),
			[projectUid],
		),
	);
}

/** Moving milestones in the project's order of them from the browser (SHIP-347.2), as the CLI's `milestone rank` does. */
export function useMilestoneRanking(projectUid: string): Ranking<MilestoneSummary> {
	return useOrder(
		projectUid,
		useMemo(
			(): Order<MilestoneList, MilestoneSummary> => ({
				queryKey: milestonesQuery(projectUid).queryKey,
				queue: "#milestone-order",
				record: "milestone",
				rows: (list) => list.milestones,
				withRows: (list, milestones) => ({ ...list, milestones }),
				read: async (queryClient, ref) => {
					const { milestone } = await queryClient.fetchQuery({
						...milestoneQuery(projectUid, ref),
						staleTime: 0,
					});
					return { rank: milestone.rank, revision: milestone.revision };
				},
				send: (input) => service.rankMilestone(input),
			}),
			[projectUid],
		),
	);
}

/**
 * Moving rows in one of a project's manual orders from the browser (ADR 0018, ADR 0020), as in Linear: the list shows
 * the new order at once and the move follows through the order's queue of moves, one at a time, with a new idempotency
 * key and the revision of the row as the server last gave it. The rank is the field the person saw: a move is sent only
 * while the row's rank is still the one they saw, and a stale revision with the rank unchanged (an agent's note, say)
 * goes again with the new revision. A lost answer goes once more with the same key. A move that fails for any reason
 * drops out of the list, which goes back to the stored order and is read again, and `notice` says why. An issue's
 * move that lands goes into the page's history, so it can be undone (`undo.ts`).
 *
 * `order` must keep its identity between renders.
 */
function useOrder<L, R extends Ranked>(projectUid: string, order: Order<L, R>): Ranking<R> {
	const queryClient = useQueryClient();
	const [notice, setNotice] = useState<string | null>(null);
	const pending = useRef<Pending[]>([]);
	/** For each row this page moved, the rank an answered move of it replaced, and the one it gave. */
	const landed = useRef(new Map<string, Map<string | null, string | null>>());
	/** The list in the order the server last gave it: its reads and this page's answered moves. */
	const stored = useRef<readonly Stored[] | null>(null);
	const listKey = order.queryKey;

	useEffect(() => {
		if (notice === null) return;
		const timer = setTimeout(() => setNotice(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice]);

	const setList = useCallback(
		(change: (rows: readonly R[]) => readonly R[]): void => {
			queryClient.setQueryData<L>(listKey, (list) =>
				list === undefined ? list : order.withRows(list, [...change(order.rows(list))]),
			);
		},
		[queryClient, listKey, order],
	);

	/** The pending moves laid over `rows`, oldest first. */
	const overlay = useCallback(
		(rows: readonly R[]): readonly R[] =>
			pending.current.reduce((now, { ref, move }) => applyMove(now, ref, move), rows),
		[],
	);

	// A read from the service is the stored order; one that lands while moves are on their way gets them laid over it
	// again, so a row never jumps back before its move is answered.
	useEffect(() => {
		const hash = hashKey(listKey);
		return queryClient.getQueryCache().subscribe((event) => {
			if (event.type !== "updated" || event.query.queryHash !== hash) return;
			if (event.action.type !== "success" || event.action.manual === true) return;
			const data = event.query.state.data as L | undefined;
			if (data === undefined) return;
			stored.current = order.rows(data).map(storedRow);
			if (pending.current.length > 0) setList(overlay);
		});
	}, [queryClient, listKey, setList, overlay, order]);

	const send = useCallback(
		async (input: MoveInput): ReturnType<Order<L, R>["send"]> => {
			const outcome = await order.send(input);
			// The answer was lost, so it may have landed: the same key and input are safe to send once more.
			return answerLost(outcome) ? order.send(input) : outcome;
		},
		[order],
	);

	const move = useCallback(
		(row: R, place: OrderMove, reversal?: Reversal): void => {
			const ref = rankRef(row);
			const list = queryClient.getQueryData<L>(listKey);
			if (ref === null || list === undefined) {
				reversal?.end({ landed: false, why: "refused", message: "", reasons: [] });
				return;
			}
			const label = row.id ?? ref;
			if (pending.current.length === 0) stored.current = order.rows(list).map(storedRow);
			// A read on its way would put the old order back over the new one.
			void queryClient.cancelQueries({ queryKey: listKey });
			/** The moved row: by UID, which a renamed file keeps, else by file. */
			const isThis = (each: R): boolean =>
				row.uid === null ? each.file === row.file : each.uid === row.uid;
			/** The row as the server last gave it: rank and revision are never laid over. */
			const serverRow = (): R | undefined => {
				const now = queryClient.getQueryData<L>(listKey);
				return now === undefined ? undefined : order.rows(now).find(isThis);
			};
			const shown = serverRow();
			// `row` is as the page drew it, and an answer is drawn a moment after it is in the list: the person's own earlier
			// moves lead from that rank to the one now. Any other rank there is somebody else's (SHIP-487).
			let seen = row.rank ?? null;
			const ranks = landed.current.get(ref);
			while (seen !== (shown?.rank ?? null) && ranks?.has(seen)) seen = ranks.get(seen) ?? null;
			const entry: Pending = { ref, move: place, seen };
			/** Why the move must stop, given the row as the service has it: moved since, for an undo in any way. */
			const stopped = (now: Pick<Ranked, "rank" | "status" | "revision">): string | null => {
				const rank = now.rank ?? null;
				if (reversal === undefined) return rank === entry.seen ? null : movedSince;
				return reversal.stop({ status: now.status ?? null, rank, revision: now.revision });
			};
			const movedSince = `${label} was moved elsewhere since this page showed it, so it wasn't moved. This is the order now.`;
			// A row the page already shows elsewhere stays there until a fresh read says the reversal may go.
			const waits = reversal !== undefined && shown !== undefined && stopped(shown) !== null;
			if (!waits) {
				pending.current.push(entry);
				setList((rows) => applyMove(rows, ref, place));
			}
			setNotice(null);
			const save = beginSave(projectUid, label, order.record);
			const tracked =
				reversal === undefined && order.undoable === true ? beginMove(projectUid) : null;
			let ended = false;
			const end = (how: MoveEnd): void => {
				if (ended) return;
				ended = true;
				reversal?.end(how);
			};

			const answered = (): void => {
				pending.current = pending.current.filter((each) => each !== entry);
			};
			/**
			 * Drops the move, puts the list back in the stored order with the other moves over it, reads it again, and says
			 * why above the list and in the status bar: as a conflict when the row was moved since the page showed it.
			 */
			const putBack = (
				message: string,
				how: "failed" | "lost" | "conflict" | "refused" = "failed",
			): void => {
				answered();
				const files = stored.current?.map((each) => each.file);
				if (files !== undefined) setList((rows) => overlay(restoreOrder(rows, files)));
				void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
				if (reversal?.several !== true) setNotice(message);
				if (how === "conflict") save.conflict(message);
				else save.failed(message, how === "lost");
				end({
					landed: false,
					why: how === "conflict" ? "changed" : how === "refused" ? "refused" : "unsent",
					message,
					reasons: [],
				});
			};
			const noRevision = `ShipFR can't tell which version of ${label} this page shows, so it wasn't moved.`;
			/** The row read again: the revision to send the move under, or null when it stopped. */
			const recheck = async (): Promise<string | null> => {
				const fresh = await order.read(queryClient, ref).catch(() => undefined);
				if (fresh === undefined) {
					putBack(
						`${label} changed since this page read it, and ShipFR couldn't read it again, so it wasn't moved.`,
					);
					return null;
				}
				// The rank is the field: the move goes again only while it is the one the person saw.
				const why = stopped(fresh);
				if (why !== null) {
					putBack(why, "conflict");
					return null;
				}
				if (fresh.revision === null) putBack(noRevision, "refused");
				return fresh.revision;
			};

			const write = async (): Promise<void> => {
				const now = serverRow();
				if (now === undefined || now.revision === null) {
					putBack(noRevision, "refused");
					return;
				}
				let revision: string | null = now.revision;
				const why = stopped(now);
				if (why !== null) {
					if (reversal === undefined) {
						putBack(why, "conflict");
						return;
					}
					revision = await recheck();
				}
				for (let attempt = 0; attempt <= MAX_RESENDS && revision !== null; attempt += 1) {
					const outcome = await send({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref,
						to: place.to,
						...(place.to === "before" || place.to === "after" ? { anchor: place.anchor } : {}),
						expected_revision: revision,
						idempotency_key: newKey(),
					});
					if (outcome.ok) {
						answered();
						const { change, rank, rebalanced, revision: written } = outcome.value;
						const own = landed.current.get(ref) ?? new Map<string | null, string | null>();
						own.delete(rank);
						if (rank !== entry.seen) own.set(entry.seen, rank);
						landed.current.set(ref, own);
						for (const later of pending.current) if (later.ref === ref) later.seen = rank;
						const before = stored.current;
						if (before !== null) stored.current = applyMove(before, ref, place);
						const server = serverRow();
						const listed = queryClient.getQueryData<L>(listKey);
						if (waits) setList((rows) => applyMove(rows, ref, place));
						setList((rows) =>
							rows.map((each) => (isThis(each) ? { ...each, rank, revision: written } : each)),
						);
						save.saved();
						if (order.undoable === true && listed !== undefined) {
							// A rebalance gave other issues new ranks in the same order (ADR 0018): their moves can still be undone.
							for (const other of rebalanced) {
								const was = order.rows(listed).find((each) => each.uid === other.uid);
								if (was === undefined || other.uid === null) continue;
								const { uid } = other;
								changeMoves(projectUid, (moves) =>
									history.rerank(moves, uid, was.rank ?? null, other.rank),
								);
							}
						}
						if (change === "replaced" && before !== null) {
							const status = outcome.value.issue?.status ?? server?.status ?? null;
							tracked?.landed([
								{
									issue: moveKey(row),
									uid: row.uid,
									label,
									from: { status, rank: server?.rank ?? null },
									to: { status, rank },
									order: {
										from: before.map(moveKey),
										to: (stored.current ?? before).map(moveKey),
									},
									reopened: null,
								},
							]);
						}
						end({ landed: true, rank, reopened: null });
						return;
					}
					const { error } = outcome;
					if (error.code === "conflict.stale_revision") {
						revision = await recheck();
						continue;
					}
					if (answerLost(outcome) || error.code === "conflict.idempotency_pending") {
						putBack(
							`ShipFR didn't answer, so ${label}'s move may have been saved. This shows the order now.`,
							"lost",
						);
						return;
					}
					putBack(rankRefusal(error, label), isRetryable(error) ? "failed" : "refused");
					return;
				}
				if (revision !== null) {
					putBack(`${label} kept changing while it was moved, so it wasn't. Try again.`);
				}
			};
			enqueueWrite(projectUid, order.queue, () =>
				write().finally(() => {
					// Whatever ended it, what waits for this move goes on.
					tracked?.dropped();
					end({ landed: false, why: "unsent", message: "", reasons: [] });
				}),
			);
		},
		[queryClient, projectUid, listKey, setList, overlay, send, order],
	);

	return { move, notice, dismiss: () => setNotice(null) };
}
