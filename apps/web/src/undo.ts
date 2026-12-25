import type { IssueStatus, WorkflowState } from "@shipfr/contracts";
import { useSyncExternalStore } from "react";
import type { OrderMove } from "./order.ts";
import { statusCategory, statusLabel } from "./statuses.ts";

/**
 * The moves this tab made in a project's issues, so one can be undone and redone (SHIP-240): each status change and
 * each move in the manual order, with where the issue was before and after. Nothing is stored: an undo is a new move
 * through `moving.ts` or `ranking.ts` (`undoing.ts` runs it), made only while the issue is still where the move left
 * it. Kept in memory for one project at a time, so a reload or a move in another project starts it again.
 */

/** How many moves back the page keeps. */
export const UNDO_STEPS = 50;

/** Where an issue is: its status, and its rank in the project's order (null: none). */
export interface Place {
	readonly status: IssueStatus | null;
	readonly rank: string | null;
}

/** One issue's move, from one place to another: of its status, or in the order when `order` is given. */
export interface MoveStep {
	/** The issue, across reads and renames (`moveKey`). */
	readonly issue: string;
	readonly uid: string | null;
	/** Its ID as the page names it. */
	readonly label: string;
	readonly from: Place;
	readonly to: Place;
	/** For a move in the order: the project's issues in order, by `moveKey`, before it and after it. */
	readonly order: { readonly from: readonly string[]; readonly to: readonly string[] } | null;
	/** Its last move reopened the issue (ADR 0026): the review written, by ID when known. Moving it back undoes neither. */
	readonly reopened: { readonly review: string | null } | null;
}

/** What one undo takes back: one issue's move, or every issue a bulk edit moved. */
export interface MoveEntry {
	readonly steps: readonly MoveStep[];
	/** When the person made it, counted up: moves can be answered in another order than they were made. */
	readonly turn: number;
}

export type Direction = "undo" | "redo";

export interface MoveHistory {
	readonly projectUid: string | null;
	/** The moves an undo takes back, the last first to go; as they were made. */
	readonly done: readonly MoveEntry[];
	/** The undone moves a redo makes again, the last undone first; as they were made. */
	readonly undone: readonly MoveEntry[];
	/** Counts the moves recorded, so an undo that ends after a newer move leaves nothing to redo over it. */
	readonly made: number;
}

export const NO_MOVES: MoveHistory = { projectUid: null, done: [], undone: [], made: 0 };

/** An issue's identity across reads: its UID, which a renamed file keeps, else its file. */
export function moveKey(row: { readonly uid: string | null; readonly file: string }): string {
	return row.uid ?? `file:${row.file}`;
}

/** The step the other way. */
export function reversed(step: MoveStep): MoveStep {
	return {
		...step,
		from: step.to,
		to: step.from,
		order: step.order === null ? null : { from: step.order.to, to: step.order.from },
	};
}

/** Whether a status change reopens an issue (ADR 0026): out of a done state into one neither done nor canceled. */
export function reopens(
	states: readonly WorkflowState[],
	from: IssueStatus | null,
	to: IssueStatus | null,
): boolean {
	if (from === null || to === null || statusCategory(from, states) !== "done") return false;
	const category = statusCategory(to, states);
	return category !== "done" && category !== "canceled";
}

/** The pure steps of the history, so its rules are tested without a page. */
export const history = {
	/**
	 * A move that landed: undone in its turn, the last made first, and nothing is left to redo. A move in another
	 * project starts afresh.
	 */
	record: (now: MoveHistory, projectUid: string, entry: MoveEntry): MoveHistory =>
		entry.steps.length === 0
			? now
			: {
					projectUid,
					done: [...(now.projectUid === projectUid ? now.done : []), entry]
						.sort((a, b) => a.turn - b.turn)
						.slice(-UNDO_STEPS),
					undone: [],
					made: now.made + 1,
				},
	/** The entry the direction goes next, or the one of `turn`, taken out; null when there is none. */
	take: (
		now: MoveHistory,
		direction: Direction,
		turn?: number,
	): [MoveHistory, MoveEntry | null] => {
		const from = direction === "undo" ? now.done : now.undone;
		const entry = turn === undefined ? from.at(-1) : from.find((each) => each.turn === turn);
		if (entry === undefined) return [now, null];
		const rest = from.filter((each) => each !== entry);
		return [direction === "undo" ? { ...now, done: rest } : { ...now, undone: rest }, entry];
	},
	/** Puts an entry back among what can be undone (`undo`), in its turn, or on top of what can be redone (`redo`). */
	put: (now: MoveHistory, onto: Direction, entry: MoveEntry): MoveHistory => {
		if (entry.steps.length === 0) return now;
		return onto === "undo"
			? {
					...now,
					done: [...now.done, entry].sort((a, b) => a.turn - b.turn).slice(-UNDO_STEPS),
				}
			: { ...now, undone: [...now.undone, entry] };
	},
	/** An issue that is no longer where the page's moves left it: none of them can be taken back or made again. */
	forget: (now: MoveHistory, issue: string): MoveHistory => {
		const without = (entries: readonly MoveEntry[]): readonly MoveEntry[] =>
			entries.flatMap((entry) => {
				const steps = entry.steps.filter((step) => step.issue !== issue);
				if (steps.length === entry.steps.length) return [entry];
				return steps.length === 0 ? [] : [{ ...entry, steps }];
			});
		return { ...now, done: without(now.done), undone: without(now.undone) };
	},
	/**
	 * The issue's place `was` has another rank now: an undo puts it back beside its neighbours with a new rank, and a
	 * rebalance (ADR 0018) gives new ranks in the same order. Its other moves then expect the new one.
	 */
	rerank: (
		now: MoveHistory,
		issue: string,
		was: string | null,
		rank: string | null,
	): MoveHistory => {
		if (was === rank) return now;
		const place = (each: Place): Place => (each.rank === was ? { ...each, rank } : each);
		const each = (entry: MoveEntry): MoveEntry =>
			entry.steps.some((step) => step.issue === issue)
				? {
						...entry,
						steps: entry.steps.map((step) =>
							step.issue === issue ? { ...step, from: place(step.from), to: place(step.to) } : step,
						),
					}
				: entry;
		return { ...now, done: now.done.map(each), undone: now.undone.map(each) };
	},
};

interface Row {
	readonly id: string | null;
	readonly uid: string | null;
	readonly file: string;
}

/**
 * The move that puts `issue` back where it was in the order `was`, among the project's rows as they are `now`: the
 * place with the fewest of them on the wrong side of it, so exactly its old place while its neighbours stand, and the
 * place most of the others agree on when some have moved (`exact` false). Issues added since count for neither side.
 * Null when there is no other row to name it by.
 */
export function placeBack(
	was: readonly string[],
	issue: string,
	now: readonly Row[],
): { readonly move: OrderMove; readonly exact: boolean } | null {
	const at = was.indexOf(issue);
	if (at < 0) return null;
	const above = new Set(was.slice(0, at));
	const below = new Set(was.slice(at + 1));
	const others = now.filter((row) => moveKey(row) !== issue);
	let wrong = others.filter((row) => above.has(moveKey(row))).length;
	let fewest = wrong;
	let index = 0;
	others.forEach((row, i) => {
		const key = moveKey(row);
		if (above.has(key)) wrong -= 1;
		else if (below.has(key)) wrong += 1;
		// Between places as good, the one nearest where it was in the list.
		if (wrong < fewest || (wrong === fewest && Math.abs(i + 1 - at) < Math.abs(index - at))) {
			fewest = wrong;
			index = i + 1;
		}
	});
	const refOf = (row: Row | undefined): string | null => row?.id ?? row?.uid ?? null;
	const previous = refOf(others[index - 1]);
	const next = refOf(others[index]);
	const exact = fewest === 0;
	if (previous !== null) return { move: { to: "after", anchor: previous }, exact };
	if (next !== null) return { move: { to: "before", anchor: next }, exact };
	return null;
}

/** A status in a sentence. */
const inWords = (status: IssueStatus | null, states: readonly WorkflowState[]): string =>
	status === null ? "no status" : statusLabel(status, states);

/**
 * Why the issue can't be moved back or again: its status or its place in the order isn't the one the page's move left
 * (`left`), with who changed it when `by` knows. Null when it is where it was left; other fields don't count.
 */
export function movedSince(
	direction: Direction,
	label: string,
	left: Place,
	now: Place,
	states: readonly WorkflowState[],
	by: (field: "status" | "rank") => string | null = () => null,
): string | null {
	const stopped = `so the ${direction} didn't move it.`;
	if (now.status !== left.status) {
		const who = by("status");
		const to = inWords(now.status, states);
		return who === null
			? `${label} was moved to ${to} since, ${stopped}`
			: `${who} moved ${label} to ${to} since, ${stopped}`;
	}
	if (now.rank !== left.rank) {
		const who = by("rank");
		return who === null
			? `${label} was put elsewhere in the order since, ${stopped}`
			: `${who} put ${label} elsewhere in the order since, ${stopped}`;
	}
	return null;
}

/** The one status every step moved to, or undefined when they differ or it was a move in the order. */
function targetOf(steps: readonly MoveStep[]): IssueStatus | null | undefined {
	const first = steps[0];
	if (first === undefined || first.order !== null) return undefined;
	return steps.every((step) => step.to.status === first.to.status) ? first.to.status : undefined;
}

/** The move in words, after "Undo" or "Redo": `moving ATL-44 to Review`. */
export function moveText(entry: MoveEntry, states: readonly WorkflowState[]): string {
	const only = entry.steps.length === 1 ? entry.steps[0] : undefined;
	const what = only === undefined ? `${entry.steps.length} issues` : only.label;
	if (only !== undefined && only.order !== null) return `moving ${what} in the order`;
	const to = targetOf(entry.steps);
	return `moving ${what}${to === undefined ? "" : ` to ${inWords(to, states)}`}`;
}

/** What an undo or redo did, for the line above the list and the live region. */
export interface UndoReport {
	readonly direction: Direction;
	readonly message: string;
	/** What it couldn't bring back, or each issue of several that stayed, with why. */
	readonly details: readonly string[];
	/** Some issue stayed where it was. */
	readonly failed: boolean;
	/** The move it is about (its entry's `turn`), for the notice to take the other way; null when nothing moved. */
	readonly turn: number | null;
}

/**
 * What the report's notice offers: the other direction, while the move the report is about is what that direction
 * takes next. Null when nothing moved, or when another move is next: the link never acts on a move it doesn't name.
 */
export function reportLink(report: UndoReport, now: MoveHistory): Direction | null {
	const back: Direction = report.direction === "undo" ? "redo" : "undo";
	const next = (back === "undo" ? now.done : now.undone).at(-1);
	return report.turn !== null && next?.turn === report.turn ? back : null;
}

/** An issue of a run that stayed where it was. */
export interface Stayed {
	readonly message: string;
	readonly reasons: readonly string[];
}

/** What undoing a reopen leaves (ADR 0026): records are never deleted, and evidence made stale stays so. */
function leftText(step: MoveStep): string | null {
	if (step.reopened === null) return null;
	const { review } = step.reopened;
	return `${step.label}'s reopen stays on record${review === null ? "" : ` (${review})`}, and evidence from before it stays stale.`;
}

/**
 * The words for a run: `entry` as the moves were first made, the steps that `landed` (as they were made too), whether
 * each went exactly where it was, and why the others `stayed`.
 */
export function undoReport(
	direction: Direction,
	entry: MoveEntry,
	landed: readonly MoveStep[],
	stayed: readonly Stayed[],
	exact: boolean,
	states: readonly WorkflowState[],
): UndoReport {
	const left = landed.map(leftText).filter((text): text is string => text !== null);
	const details = [...left, ...stayed.map((each) => [each.message, ...each.reasons].join(" "))];
	const failed = stayed.length > 0;
	const base = { direction, details, failed, turn: landed.length === 0 ? null : entry.turn };
	const only = entry.steps.length === 1 ? landed[0] : undefined;
	if (only !== undefined) {
		const home = inWords(only.from.status, states);
		if (only.order !== null) {
			if (direction === "redo") {
				return { ...base, message: `Moved ${only.label} in the order again.` };
			}
			const where = exact
				? `It's back where it was in ${home}.`
				: `Issues around it have moved since, so it's beside the ones that haven't, in ${home}.`;
			return { ...base, message: `Undid ${only.label}'s move in the order. ${where}` };
		}
		const to = inWords(only.to.status, states);
		return {
			...base,
			message:
				direction === "redo"
					? `Moved ${only.label} to ${to} again.`
					: `Undid ${only.label}'s move to ${to}. It's back in ${home}.`,
		};
	}
	const total = entry.steps.length;
	const to = targetOf(entry.steps);
	const target = to === undefined ? "" : ` to ${inWords(to, states)}`;
	const count = failed ? `${landed.length} of ${total} issues` : `${total} issues`;
	if (landed.length === 0) {
		return { ...base, message: `Couldn't ${direction} ${moveText(entry, states)}.` };
	}
	return {
		...base,
		message:
			direction === "redo"
				? `Moved ${count}${target} again.`
				: `Undid moving ${count}${target}. ${landed.length === 1 ? "It's" : "They're"} back where ${landed.length === 1 ? "it was" : "they were"}.`,
	};
}

/** How a move that takes one back, or makes it again, ended. */
export type MoveEnd =
	| {
			readonly landed: true;
			/** The issue's rank now. */
			readonly rank: string | null;
			readonly reopened: MoveStep["reopened"];
	  }
	| {
			readonly landed: false;
			/**
			 * `changed`: the issue isn't where the move left it. `refused`: trying again changes nothing. `unsent`: the
			 * service couldn't be reached or didn't answer, so the same undo may still work.
			 */
			readonly why: "changed" | "refused" | "unsent";
			readonly message: string;
			readonly reasons: readonly string[];
	  };

/** What `moving.ts` and `ranking.ts` are given for a move that takes one back or makes it again. */
export interface Reversal {
	/** Why the move must stop, given the issue as the service has it, or null (`movedSince`). */
	readonly stop: (now: Place & { readonly revision: string | null }) => string | null;
	/** One of several: the report says how each went, so the move shows no notice of its own. */
	readonly several: boolean;
	/** Told once how it ended. */
	readonly end: (end: MoveEnd) => void;
}

let state: MoveHistory = NO_MOVES;
/** A move on its way. */
interface Sending {
	readonly projectUid: string;
	readonly turn: number;
	readonly answered: Promise<void>;
	/** An undo asked for already is this move's. */
	taken: boolean;
}
/** The moves on their way, in the order made: an undo waits for those made before it. */
const inFlight = new Set<Sending>();
let turns = 0;
const listeners = new Set<() => void>();

function set(next: MoveHistory): void {
	if (next === state) return;
	state = next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** A move the person made, until it is answered. Only its first end counts. */
export interface TrackedMove {
	/** It landed: these steps can be undone. */
	readonly landed: (steps: readonly MoveStep[]) => void;
	/** It didn't, or changed nothing. */
	readonly dropped: () => void;
}

/** Starts following a move in the project, from the person's change to the service's answer. */
export function beginMove(projectUid: string): TrackedMove {
	let settle: () => void = () => undefined;
	const answered = new Promise<void>((resolve) => {
		settle = resolve;
	});
	turns += 1;
	const move: Sending = { projectUid, turn: turns, answered, taken: false };
	inFlight.add(move);
	const end = (steps: readonly MoveStep[]): void => {
		if (!inFlight.delete(move)) return;
		set(history.record(state, projectUid, { steps, turn: move.turn }));
		settle();
	};
	return { landed: end, dropped: () => end([]) };
}

/** Whether a move is on its way, which an undo would wait for. */
export function movesOnTheirWay(): boolean {
	return inFlight.size > 0;
}

/**
 * What an undo or redo asked for now goes on: `take` waits for every move on its way and takes the entry out of the
 * history, or answers null when there is none. An undo asked for while moves are on their way is the last made one's:
 * if the service refuses that move, the undo does nothing, never an older move's. With `turn`, it is that move's and no
 * other's: a report's link names one.
 */
export function askMove(
	projectUid: string,
	direction: Direction,
	turn?: number,
): { readonly take: () => Promise<MoveEntry | null> } {
	const sending = [...inFlight];
	const own =
		direction === "undo" && turn === undefined
			? sending.findLast((each) => each.projectUid === projectUid && !each.taken)
			: undefined;
	if (own !== undefined) own.taken = true;
	return {
		take: async () => {
			await Promise.all(sending.map((each) => each.answered));
			return takeMove(projectUid, direction, turn ?? own?.turn);
		},
	};
}

/** Takes the project's next entry to undo or redo, or the one of `turn`, out of the history; null for none. */
export function takeMove(
	projectUid: string,
	direction: Direction,
	turn?: number,
): MoveEntry | null {
	if (state.projectUid !== projectUid) return null;
	const [next, entry] = history.take(state, direction, turn);
	set(next);
	return entry;
}

/** Changes the project's history; nothing when it is another project's by now. */
export function changeMoves(projectUid: string, change: (now: MoveHistory) => MoveHistory): void {
	if (state.projectUid === projectUid) set(change(state));
}

/** How many moves have been recorded, to tell whether one was made since. */
export function movesMade(): number {
	return state.made;
}

/** The project's history, kept current: empty when the moves kept are another project's. */
export function useMoveHistory(projectUid: string | null): MoveHistory {
	const now = useSyncExternalStore(subscribe, () => state);
	return projectUid !== null && now.projectUid === projectUid ? now : NO_MOVES;
}

/** What runs an undo or redo in the list or board in view, for the palette; null when none is. */
export interface UndoRunner {
	readonly projectUid: string;
	readonly run: (direction: Direction) => void;
}

let runner: UndoRunner | null = null;

/** The list in view offers its undo to the palette; the answer takes the offer back. */
export function offerUndo(next: UndoRunner): () => void {
	runner = next;
	for (const listener of listeners) listener();
	return () => {
		if (runner !== next) return;
		runner = null;
		for (const listener of listeners) listener();
	};
}

export function useUndoRunner(): UndoRunner | null {
	return useSyncExternalStore(subscribe, () => runner);
}
