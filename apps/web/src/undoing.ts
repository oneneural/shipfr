import type { IssueList, IssueListItem, WorkflowState } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { issuesQuery } from "./api.ts";
import { movedLastBy } from "./changes.ts";
import type { StatusMoves } from "./moving.ts";
import type { Ranking } from "./ranking.ts";
import {
	askMove,
	changeMoves,
	type Direction,
	history,
	type MoveEnd,
	type MoveStep,
	movedSince,
	moveKey,
	movesMade,
	moveText,
	placeBack,
	type Reversal,
	reportLink,
	reversed,
	type Stayed,
	type UndoReport,
	undoReport,
	useMoveHistory,
} from "./undo.ts";

/** What the page offers to undo and redo, and what the last one did. */
export interface Undoing {
	/** Whether this tab has moved an issue in the project: the buttons stay from then on, so focus on one isn't lost. */
	readonly offered: boolean;
	/** The next move back in words (`moving ATL-44 to Review`), or null when there is none. */
	readonly undo: string | null;
	/** The next move to make again, or null. */
	readonly redo: string | null;
	/**
	 * Takes the last move back, or makes the last undone one again, once the moves on their way are answered.
	 * `started` hears which issue it is about to move, when it is one, before the page shows it. With `turn`, it is
	 * that move and no other.
	 */
	readonly run: (
		direction: Direction,
		started?: (row: IssueListItem) => void,
		turn?: number,
	) => void;
	readonly report: UndoReport | null;
	/** What the report's notice offers to do with the moves it is about, or null (`reportLink`). */
	readonly link: Direction | null;
	readonly dismiss: () => void;
}

/** How one issue's undo or redo went. */
interface Gone {
	readonly end: MoveEnd;
	/** Whether it is exactly where it was, not beside neighbours that have moved. */
	readonly exact: boolean;
	/** The page already says how it ended, as a move's notice. */
	readonly said: boolean;
}

/** The undos and redos asked for, one at a time in the order asked, whichever list asked. */
let queue: Promise<void> = Promise.resolve();

/**
 * Undo and redo of the moves this tab made (SHIP-240, `undo.ts`): each is a new move through the page's own two,
 * `moveStatus` (`moving.ts`) and `moveRank` (`ranking.ts`), so it goes under the revision the page read, meets the
 * workflow's gates and claims, and is refused in a move's words where a move is. It goes only while the issue's status
 * and place are what the move left. One that is refused is forgotten with the issue's older moves, which need it
 * undone first; one the service never got stays, to try again.
 */
export function useUndoing(
	projectUid: string,
	states: readonly WorkflowState[],
	moveStatus: StatusMoves["move"],
	moveRank: Ranking<IssueListItem>["move"],
): Undoing {
	const queryClient = useQueryClient();
	const moves = useMoveHistory(projectUid);
	const [report, setReport] = useState<UndoReport | null>(null);
	useEffect(() => {
		// A newer move, or another project's list, leaves the last report behind.
		void [projectUid, moves.made];
		setReport(null);
	}, [projectUid, moves.made]);
	const latest = useRef({ states, moveStatus, moveRank });
	latest.current = { states, moveStatus, moveRank };

	// While a run has its moves out of the history the link stays as it was, so it keeps the focus it was pressed with.
	const running = useRef(false);
	const link = useRef<Direction | null>(null);
	if (!running.current) link.current = report === null ? null : reportLink(report, moves);

	/** Moves one issue from where `step` left it to where it goes. */
	const go = useCallback(
		(step: MoveStep, direction: Direction, several: boolean): Promise<Gone> =>
			new Promise((resolve) => {
				const { states, moveStatus, moveRank } = latest.current;
				/** It ends here, with nothing sent and no notice of a move's. */
				const stay = (why: "changed" | "refused", because: string): void => {
					const message = `${because}, so the ${direction} didn't move it.`;
					resolve({ end: { landed: false, why, message, reasons: [] }, exact: false, said: false });
				};
				const list = queryClient.getQueryData<IssueList>(issuesQuery(projectUid).queryKey);
				const row = list?.issues.find((each) => moveKey(each) === step.issue);
				if (list === undefined || row === undefined) {
					stay("changed", `${step.label} isn't in this project's list any more`);
					return;
				}
				const place =
					step.order === null ? null : placeBack(step.order.to, step.issue, list.issues);
				const reversal: Reversal = {
					stop: (now) =>
						movedSince(direction, step.label, step.from, now, states, (field) =>
							movedLastBy(step.uid, field, now.revision),
						),
					several,
					end: (end) => resolve({ end, exact: place?.exact ?? true, said: !several }),
				};
				if (step.order === null) {
					// Only a file changed by hand has no status.
					if (step.to.status === null) {
						stay("refused", `${step.label} had no status before, and no move takes one away`);
					} else moveStatus(row, step.to.status, step.from.status, reversal);
				} else if (place === null) {
					stay("refused", `${step.label} has no other issue to go beside`);
				} else moveRank(row, place.move, reversal);
			}),
		[queryClient, projectUid],
	);

	const run = useCallback(
		(direction: Direction, started?: (row: IssueListItem) => void, turn?: number): void => {
			const before = queue;
			queue = (async () => {
				// Asked now, while it is known which move on its way this is for; taken in turn.
				const asked = askMove(projectUid, direction, turn);
				await before.catch(() => undefined);
				running.current = true;
				const entry = await asked.take();
				if (entry === null) return;
				const made = movesMade();
				const several = entry.steps.length > 1;
				if (!several) {
					const list = queryClient.getQueryData<IssueList>(issuesQuery(projectUid).queryKey);
					const row = list?.issues.find((each) => moveKey(each) === entry.steps[0]?.issue);
					if (row !== undefined) started?.(row);
				}
				/** The steps that landed, as they were; and as they are now, for the other direction to take. */
				const landed: MoveStep[] = [];
				const next: MoveStep[] = [];
				const unsent: MoveStep[] = [];
				const stayed: Stayed[] = [];
				let exact = true;
				let said = false;
				for (const step of entry.steps) {
					const leg = direction === "undo" ? reversed(step) : step;
					const gone = await go(leg, direction, several);
					const { end } = gone;
					if (end.landed) {
						exact &&= gone.exact;
						landed.push(step);
						const went = {
							...leg,
							to: { ...leg.to, rank: end.rank },
							reopened: end.reopened,
						};
						next.push(direction === "undo" ? reversed(went) : went);
						changeMoves(projectUid, (now) =>
							history.rerank(now, step.issue, leg.to.rank, end.rank),
						);
						continue;
					}
					said = gone.said;
					stayed.push({ message: end.message, reasons: end.reasons });
					if (end.why === "unsent") unsent.push(step);
					else changeMoves(projectUid, (now) => history.forget(now, step.issue));
				}
				changeMoves(projectUid, (now) => {
					const kept = history.put(now, direction, { ...entry, steps: unsent });
					if (direction === "redo") return history.put(kept, "undo", { ...entry, steps: next });
					// A move made meanwhile is the last one: nothing is redone over it.
					const newer = kept.made !== made || kept.done.some((each) => each.turn > entry.turn);
					return newer ? kept : history.put(kept, "redo", { ...entry, steps: next });
				});
				running.current = false;
				// One issue's refusal is said where a move's is: under its card, or above the list.
				setReport(
					said ? null : undoReport(direction, entry, landed, stayed, exact, latest.current.states),
				);
			})().finally(() => {
				running.current = false;
			});
		},
		[queryClient, projectUid, go],
	);

	const next = (direction: Direction): string | null => {
		const entry = (direction === "undo" ? moves.done : moves.undone).at(-1);
		return entry === undefined ? null : moveText(entry, states);
	};
	const dismiss = useCallback(() => setReport(null), []);
	return {
		offered: moves.made > 0,
		undo: next("undo"),
		redo: next("redo"),
		run,
		report,
		link: link.current,
		dismiss,
	};
}
