import { answerLost } from "@shipfr/client";
import type {
	IssueList,
	IssueListItem,
	IssueRank,
	Outcome,
	RankIssueInput,
} from "@shipfr/contracts";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { issueQuery, issuesQuery, NO_FOLDER, service } from "./api.ts";
import { newKey } from "./edits.ts";
import { applyMove, type OrderMove, rankRefusal, restoreOrder } from "./order.ts";
import { beginSave } from "./saves.ts";
import { enqueueWrite } from "./write-queue.ts";

/** How long a failed move's notice stays: long enough to read why. */
const NOTICE_MS = 10_000;
/**
 * The write queue every move of a project shares: moves name each other as anchors, so they go in the order the person
 * made them. An edit of the issue in between only makes the move's revision stale, and it goes again.
 */
const ORDER_QUEUE = "#order";
/** How many times a move goes again after a stale revision with its rank unchanged, before it stops. */
const MAX_RESENDS = 3;

/** A move sent or waiting to be, until it is answered: laid over any read of the list that lands meanwhile. */
interface Pending {
	readonly ref: string;
	readonly move: OrderMove;
	/** The issue's rank as the person saw it when they moved it (null: none); the move's own earlier answers update it. */
	seen: string | null;
}

export interface Ranking {
	/** Puts the issue in its new place at once and writes the move under the revision the page read (ADR 0018, ADR 0020). */
	readonly move: (row: IssueListItem, move: OrderMove) => void;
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

function storedRow({ file, id, uid }: IssueListItem): Stored {
	return { file, id, uid };
}

/** The ID or UID a move names an issue by; null when it has neither. */
export function rankRef(row: Pick<IssueListItem, "id" | "uid">): string | null {
	return row.id ?? row.uid;
}

/**
 * Moving issues in the project's one manual order from the browser (SHIP-289.3, ADR 0018, ADR 0020), as in Linear: the
 * list shows the new order at once and the move follows through the project's queue of moves, one at a time, with a
 * new idempotency key and the revision of the issue as the server last gave it, the same `rankIssue` the CLI's
 * `issue rank` calls. The rank is the field the person saw: a move is sent only while the issue's rank is still the one
 * they saw, and a stale revision with the rank unchanged (an agent's note, say) goes again with the new revision. A
 * lost answer goes once more with the same key. A move that fails for any reason drops out of the list, which goes
 * back to the stored order and is read again, and `notice` says why.
 */
export function useRanking(projectUid: string): Ranking {
	const queryClient = useQueryClient();
	const [notice, setNotice] = useState<string | null>(null);
	const pending = useRef<Pending[]>([]);
	/** The list in the order the server last gave it: its reads and this page's answered moves. */
	const stored = useRef<readonly Stored[] | null>(null);
	const listKey = useMemo(() => issuesQuery(projectUid).queryKey, [projectUid]);

	useEffect(() => {
		if (notice === null) return;
		const timer = setTimeout(() => setNotice(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice]);

	const setList = useCallback(
		(change: (rows: readonly IssueListItem[]) => readonly IssueListItem[]): void => {
			queryClient.setQueryData<IssueList>(listKey, (list) =>
				list === undefined ? list : { ...list, issues: [...change(list.issues)] },
			);
		},
		[queryClient, listKey],
	);

	/** The pending moves laid over `rows`, oldest first. */
	const overlay = useCallback(
		(rows: readonly IssueListItem[]): readonly IssueListItem[] =>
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
			const data = event.query.state.data as IssueList | undefined;
			if (data === undefined) return;
			stored.current = data.issues.map(storedRow);
			if (pending.current.length > 0) setList(overlay);
		});
	}, [queryClient, listKey, setList, overlay]);

	const send = useCallback(async (input: RankIssueInput): Promise<Outcome<IssueRank>> => {
		const outcome = await service.rankIssue(input);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		return answerLost(outcome) ? service.rankIssue(input) : outcome;
	}, []);

	const move = useCallback(
		(row: IssueListItem, place: OrderMove): void => {
			const ref = rankRef(row);
			if (ref === null) return;
			const label = row.id ?? ref;
			const list = queryClient.getQueryData<IssueList>(listKey);
			if (list === undefined) return;
			if (pending.current.length === 0) stored.current = list.issues.map(storedRow);
			// A read on its way would put the old order back over the new one.
			void queryClient.cancelQueries({ queryKey: listKey });
			const entry: Pending = { ref, move: place, seen: row.rank ?? null };
			pending.current.push(entry);
			setList((rows) => applyMove(rows, ref, place));
			setNotice(null);
			const save = beginSave(projectUid, label);

			const answered = (): void => {
				pending.current = pending.current.filter((each) => each !== entry);
			};
			/**
			 * Drops the move, puts the list back in the stored order with the other moves over it, reads it again, and says
			 * why above the list and in the status bar: as a conflict when the issue was moved since the page showed it.
			 */
			const putBack = (message: string, end: "failed" | "lost" | "conflict" = "failed"): void => {
				answered();
				const order = stored.current?.map((each) => each.file);
				if (order !== undefined) setList((rows) => overlay(restoreOrder(rows, order)));
				void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
				setNotice(message);
				if (end === "conflict") save.conflict(message);
				else save.failed(message, end === "lost");
			};
			const movedSince = `${label} was moved elsewhere since this page showed it, so it wasn't moved. This is the order now.`;
			/** The moved issue's row: by UID, which a renamed file keeps, else by file. */
			const isThis = (each: IssueListItem): boolean =>
				row.uid === null ? each.file === row.file : each.uid === row.uid;
			/** The issue's row as the server last gave it: rank and revision are never laid over. */
			const serverRow = (): IssueListItem | undefined =>
				queryClient.getQueryData<IssueList>(listKey)?.issues.find(isThis);

			enqueueWrite(projectUid, ORDER_QUEUE, async () => {
				const now = serverRow();
				if (now === undefined || now.revision === null) {
					putBack(
						`ShipFR can't tell which version of ${label} this page shows, so it wasn't moved.`,
					);
					return;
				}
				if ((now.rank ?? null) !== entry.seen) {
					putBack(movedSince, "conflict");
					return;
				}
				let revision: string = now.revision;
				for (let attempt = 0; attempt <= MAX_RESENDS; attempt += 1) {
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
						const { issue, revision: written } = outcome.value;
						const rank = issue.rank ?? null;
						for (const later of pending.current) if (later.ref === ref) later.seen = rank;
						if (stored.current !== null) stored.current = applyMove(stored.current, ref, place);
						setList((rows) =>
							rows.map((each) => (isThis(each) ? { ...each, rank, revision: written } : each)),
						);
						save.saved();
						return;
					}
					const { error } = outcome;
					if (error.code === "conflict.stale_revision") {
						// The rank is the field: the move goes again only while it is the one the person saw.
						const fresh = await queryClient
							.fetchQuery({ ...issueQuery(projectUid, ref), staleTime: 0 })
							.catch(() => undefined);
						if (fresh === undefined) {
							putBack(
								`${label} changed since this page read it, and ShipFR couldn't read it again, so it wasn't moved.`,
							);
							return;
						}
						if ((fresh.issue.rank ?? null) !== entry.seen) {
							putBack(movedSince, "conflict");
							return;
						}
						if (fresh.issue.revision === null) {
							putBack(
								`ShipFR can't tell which version of ${label} this page shows, so it wasn't moved.`,
							);
							return;
						}
						revision = fresh.issue.revision;
						continue;
					}
					if (answerLost(outcome) || error.code === "conflict.idempotency_pending") {
						putBack(
							`ShipFR didn't answer, so ${label}'s move may have been saved. This shows the order now.`,
							"lost",
						);
						return;
					}
					putBack(rankRefusal(error, label));
					return;
				}
				putBack(`${label} kept changing while it was moved, so it wasn't. Try again.`);
			});
		},
		[queryClient, projectUid, listKey, setList, overlay, send],
	);

	return { move, notice, dismiss: () => setNotice(null) };
}
