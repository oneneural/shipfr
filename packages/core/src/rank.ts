// Manual order (ADR 0018, SHIP-289.1): rank strings, the number key an issue with no rank sorts by, the rank a move
// picks between two neighbours, and the rebalance that makes room when none fits. Pure: no files, no clock.

import { numbersOfId } from "./issue-ids.ts";

/** The 62 digits of a rank, in byte order, so ranks compare as plain strings. */
export const RANK_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** The longest rank ShipFR reads; a longer one is `rank.invalid`. */
export const RANK_READ_MAX = 64;

/** The longest rank a move writes; a longer one is made room for by a rebalance. */
export const RANK_WRITE_MAX = 32;

const RANK = new RegExp(`^[0-9A-Za-z]{1,${RANK_READ_MAX}}$`);

/** The end mark of a number key: below every length digit (`A` to `Z`), so a parent sorts before its children. */
const NUMBER_END = "1";

/** The most base-62 digits one number of a number key can have: one length digit each, `A` to `Z`. */
const NUMBER_DIGITS_MAX = 26;

/** True for a rank as ADR 0018 writes it: 1 to 64 base-62 digits, not ending in `0`. */
export function isRank(value: unknown): value is string {
	return typeof value === "string" && RANK.test(value) && !value.endsWith("0");
}

/**
 * Where an issue with no rank sorts (ADR 0018): each number of its readable ID as a length digit (`A` for one base-62
 * digit, `B` for two) and the number in base 62, then the end mark `1`. `SHIP-289.1` is `B4fA11`. Null for an ID none
 * of whose numbers can be written so (more than 26 base-62 digits).
 */
export function numberKey(id: string): string | null {
	let key = "";
	for (const number of numbersOfId(id)) {
		const digits = base62(BigInt(number));
		if (digits.length > NUMBER_DIGITS_MAX) return null;
		key += String.fromCharCode("A".charCodeAt(0) + digits.length - 1) + digits;
	}
	return key + NUMBER_END;
}

function base62(value: bigint): string {
	let rest = value;
	let digits = "";
	do {
		digits = (RANK_DIGITS[Number(rest % 62n)] as string) + digits;
		rest /= 62n;
	} while (rest > 0n);
	return digits;
}

function digit(char: string | undefined): number {
	return char === undefined ? 0 : RANK_DIGITS.indexOf(char);
}

/**
 * The rank between `low` and `high`, read as base-62 fractions (`""` is 0, null is 1): the rule of "Implementing
 * Fractional Indexing" (David Greenspan, 2020). Both have no trailing `0`, and `low` < `high`.
 */
function midpoint(low: string, high: string | null): string {
	if (high !== null) {
		let n = 0;
		while (n < high.length && (low[n] ?? "0") === high[n]) n += 1;
		if (n > 0) return high.slice(0, n) + midpoint(low.slice(n), high.slice(n));
	}
	const a = digit(low[0]);
	const b = high === null ? 62 : digit(high[0]);
	if (b - a > 1) return RANK_DIGITS[Math.floor((a + b) / 2)] as string;
	if (high !== null && high.length > 1) return high[0] as string;
	return (RANK_DIGITS[a] as string) + midpoint(low.slice(1), null);
}

/**
 * The rank a move takes between two places, chosen from those two alone, so the same move on the same files always
 * writes the same rank. Null for the start or the end: before the first place it steps one digit down while there is
 * room, after the last one digit up, so repeated moves to the top or bottom keep ranks short. Null when nothing fits:
 * `low` is not below `high`.
 */
export function rankBetween(low: string | null, high: string | null): string | null {
	if (low !== null && high !== null) return low < high ? midpoint(low, high) : null;
	if (low === null && high === null) return midpoint("", null);
	return low === null ? stepDown(high as string) : stepUp(low);
}

/** A rank below `rank`, one digit down at the first place there is room: `9` below `A71`, `0z` below `1`. */
function stepDown(rank: string): string {
	const first = digit(rank[0]);
	if (first > 1) return RANK_DIGITS[first - 1] as string;
	if (first === 1) return rank.length > 1 ? "1" : "0z";
	return `0${stepDown(rank.slice(1))}`;
}

/** A rank above `rank`, one digit up at the first place there is room: `B` above `A71`, `z1` above `z`. */
function stepUp(rank: string): string {
	if (rank === "") return "1";
	const first = digit(rank[0]);
	return first < 61 ? (RANK_DIGITS[first + 1] as string) : `z${stepUp(rank.slice(1))}`;
}

/**
 * `count` ranks evenly spaced between `low` and `high` (null: the start and the end), increasing, by halving the room
 * again and again, so they stay short: a rebalance's new ranks. `low` is below `high`.
 */
export function spreadRanks(low: string | null, high: string | null, count: number): string[] {
	if (count <= 0) return [];
	const mid = midpoint(low ?? "", high);
	const below = Math.floor((count - 1) / 2);
	return [...spreadRanks(low, mid, below), mid, ...spreadRanks(mid, high, count - 1 - below)];
}

/**
 * The order to write a rebalance's ranks in, as indexes into the run (ADR 0018): first those whose rank goes down,
 * from the top, then those whose rank goes up, from the bottom; one whose rank stays is left out. Each write then
 * lands between its neighbours as they are, so the run keeps its order after every single write, and a process
 * stopped part-way leaves a correct order. `old` is in the run's order (ties allowed); `fresh` is increasing.
 */
export function rebalanceOrder(old: readonly string[], fresh: readonly string[]): number[] {
	const down: number[] = [];
	const up: number[] = [];
	old.forEach((rank, index) => {
		const next = fresh[index] as string;
		if (next < rank) down.push(index);
		else if (next > rank) up.push(index);
	});
	return [...down, ...up.reverse()];
}

/** Orders two strings byte by byte, null last: two places in the order, or what settles a tie. */
export function nullLast(a: string | null, b: string | null): number {
	if (a === b) return 0;
	if (a === null) return 1;
	if (b === null) return -1;
	return a < b ? -1 : 1;
}

/** One issue of the project's order, the moved one left out: where it sorts, and whether that is a stored rank. */
export interface OrderEntry {
	/** Its rank, else its number key; null when it has neither, so it sorts last. */
	readonly place: string | null;
	/** True when `place` is its stored rank. */
	readonly ranked: boolean;
}

/** What a move writes: one rank, or a rebalance of the run around it and then the rank. */
export type RankPlan =
	| { readonly kind: "rank"; readonly rank: string }
	| {
			readonly kind: "rebalance";
			readonly rank: string;
			/** The run's issues whose rank changes, as indexes into the order, in the order to write them. */
			readonly writes: readonly { readonly index: number; readonly rank: string }[];
	  };

/**
 * The rank of an issue moved to index `at` of `order` (the project's order without it: it goes between `at - 1` and
 * `at`), ADR 0018. An issue with no place sorts last, so a move never lands after one. `nextNumber` is the number key
 * the next new issue gets: a move to the end stays below it, so new issues still arrive after it. When the rank would
 * pass `RANK_WRITE_MAX` or the neighbours tie, the run of ranked issues around `at`, up to the nearest issue without a
 * rank on each side, gets evenly spaced ranks in its order with the moved issue in its place. Null when a rank it
 * would write isn't valid (SHIP-292): only beside issues with no rank whose number keys pass `RANK_READ_MAX`
 * characters (IDs of several numbers of twenty-odd digits), between which no rank fits.
 */
export function planRank(
	order: readonly OrderEntry[],
	at: number,
	nextNumber: string | null,
): RankPlan | null {
	const plan = planAnyRank(order, at, nextNumber);
	const ranks =
		plan.kind === "rebalance" ? [...plan.writes.map(({ rank }) => rank), plan.rank] : [plan.rank];
	return ranks.every(isRank) ? plan : null;
}

function planAnyRank(
	order: readonly OrderEntry[],
	at: number,
	nextNumber: string | null,
): RankPlan {
	const placed = order.findIndex((entry) => entry.place === null);
	const end = placed === -1 ? order.length : placed;
	const index = Math.min(Math.max(at, 0), end);
	const capped = (low: string | null, high: string | null): string | null =>
		high !== null || nextNumber === null || (low !== null && low >= nextNumber) ? high : nextNumber;
	const low = index > 0 ? (order[index - 1]?.place ?? null) : null;
	const high = capped(low, index < end ? (order[index]?.place ?? null) : null);
	const rank = rankBetween(low, high);
	if (rank !== null && rank.length <= RANK_WRITE_MAX) return { kind: "rank", rank };

	let start = index;
	while (start > 0 && order[start - 1]?.ranked === true) start -= 1;
	let stop = index;
	while (stop < end && order[stop]?.ranked === true) stop += 1;
	const lowBound = start > 0 ? (order[start - 1]?.place ?? null) : null;
	const highBound = capped(lowBound, stop < end ? (order[stop]?.place ?? null) : null);
	// Two issues with no rank and the same number key (a duplicate ID): nothing fits, so the issue ties with them.
	if (lowBound !== null && highBound !== null && lowBound >= highBound) {
		return { kind: "rank", rank: lowBound };
	}
	const fresh = spreadRanks(lowBound, highBound, stop - start + 1);
	const run = order.slice(start, stop);
	const runRanks = [...fresh.slice(0, index - start), ...fresh.slice(index - start + 1)];
	const writes = rebalanceOrder(
		run.map((entry) => entry.place as string),
		runRanks,
	).map((i) => ({ index: start + i, rank: runRanks[i] as string }));
	return { kind: "rebalance", rank: fresh[index - start] as string, writes };
}
