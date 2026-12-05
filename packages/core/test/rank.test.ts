import { describe, expect, it } from "vitest";
import { compareIssueIds } from "../src/issue-ids.ts";
import {
	isRank,
	numberKey,
	planRank,
	RANK_DIGITS,
	RANK_WRITE_MAX,
	rankBetween,
	rebalanceOrder,
	spreadRanks,
} from "../src/rank.ts";

// SHIP-289.1 (ADR 0018): the rank strings, number keys, the rank a move picks and the rebalance's write order.

/** A small seeded generator, so a failing case repeats. */
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

function randomRank(next: () => number, max = 6): string {
	const length = 1 + Math.floor(next() * max);
	let text = "";
	for (let i = 0; i < length; i += 1) text += RANK_DIGITS[Math.floor(next() * 62)];
	return text.endsWith("0") ? `${text.slice(0, -1)}1` : text;
}

// The property loops below make up to a million checks. Each runs as a plain comparison, and expect() is called on a
// failure (with its message built then) or once per case: an expect() with a message per check made them CPU-bound
// enough to pass Vitest's 5 s default on a loaded machine (SHIP-313). The seeds, cases and checks are unchanged.

/** Whether `list` never goes down. */
function ascending(list: readonly string[]): boolean {
	for (let k = 0; k + 1 < list.length; k += 1) {
		if ((list[k] as string) > (list[k + 1] as string)) return false;
	}
	return true;
}

describe("rank strings", () => {
	it("are 1 to 64 base-62 digits not ending in 0", () => {
		expect(isRank("V")).toBe(true);
		expect(isRank("a0V")).toBe(true);
		expect(isRank("z".repeat(64))).toBe(true);
		expect(isRank("z".repeat(65))).toBe(false);
		expect(isRank("")).toBe(false);
		expect(isRank("50")).toBe(false);
		expect(isRank("a-b")).toBe(false);
		expect(isRank(5)).toBe(false);
		expect(isRank(null)).toBe(false);
	});

	it("digits are in byte order", () => {
		expect([...RANK_DIGITS].sort().join("")).toBe(RANK_DIGITS);
	});
});

describe("number keys", () => {
	it("match ADR 0018's table", () => {
		expect(numberKey("SHIP-7")).toBe("A71");
		expect(numberKey("SHIP-10")).toBe("AA1");
		expect(numberKey("SHIP-42")).toBe("Ag1");
		expect(numberKey("SHIP-62")).toBe("B101");
		expect(numberKey("SHIP-289")).toBe("B4f1");
		expect(numberKey("SHIP-289.1")).toBe("B4fA11");
		expect(numberKey("SHIP-289.3")).toBe("B4fA31");
		expect(numberKey("SHIP-290")).toBe("B4g1");
	});

	it("sort exactly as readable IDs do, and are valid ranks", () => {
		const next = random(7);
		const ids = [
			"X-1",
			"X-61",
			"X-62",
			"X-3843",
			"X-3844",
			"X-282",
			"X-282.9",
			"X-282.10",
			"X-283",
		];
		for (let i = 0; i < 2000; i += 1) {
			const parts = 1 + Math.floor(next() * 3);
			const numbers = Array.from({ length: parts }, () =>
				String(1 + Math.floor(next() ** 3 * 10 ** (1 + Math.floor(next() * 12)))),
			);
			ids.push(`X-${numbers.join(".")}`);
		}
		const byId = [...ids].sort(compareIssueIds);
		const byKey = [...ids].sort((a, b) => {
			const x = numberKey(a) as string;
			const y = numberKey(b) as string;
			return x === y ? 0 : x < y ? -1 : 1;
		});
		expect(byKey).toEqual(byId);
		for (const id of ids) expect(isRank(numberKey(id))).toBe(true);
	});

	it("are null for a number too long to write", () => {
		expect(numberKey(`X-${"9".repeat(60)}`)).toBeNull();
	});
});

describe("the rank between two places", () => {
	it("is strictly between, valid, and the same every time", () => {
		const next = random(11);
		for (let i = 0; i < 20000; i += 1) {
			let a = randomRank(next);
			let b = randomRank(next);
			if (a === b) continue;
			if (a > b) [a, b] = [b, a];
			const mid = rankBetween(a, b);
			const fits = (mid as string) > a && (mid as string) < b && isRank(mid);
			if (!fits || rankBetween(a, b) !== mid) {
				expect.fail(`${a} < ${mid} < ${b}, valid, the same twice`);
			}
		}
	});

	it("steps one digit toward the ends while there is room", () => {
		expect(rankBetween(null, null)).toBe("V");
		expect(rankBetween(null, "A71")).toBe("9");
		expect(rankBetween("A71", null)).toBe("B");
		const next = random(13);
		for (let i = 0; i < 5000; i += 1) {
			const k = randomRank(next);
			const before = rankBetween(null, k);
			const after = rankBetween(k, null);
			if (!((before as string) < k && isRank(before))) expect.fail(`${before} < ${k}`);
			if (!((after as string) > k && isRank(after))) expect.fail(`${after} > ${k}`);
		}
	});

	it("keeps ranks short over many moves to the top", () => {
		let top = "V";
		for (let i = 0; i < 30; i += 1) top = rankBetween(null, top) as string;
		expect(top).toBe("1");
		for (let i = 0; i < 60; i += 1) top = rankBetween(null, top) as string;
		expect(top.length).toBe(2);
		let bottom = "V";
		for (let i = 0; i < 90; i += 1) bottom = rankBetween(bottom, null) as string;
		expect(bottom.length).toBe(2);
	});

	it("is null when nothing fits", () => {
		expect(rankBetween("A71", "A71")).toBeNull();
		expect(rankBetween("B", "A")).toBeNull();
	});
});

describe("spreading ranks", () => {
	it("gives evenly spaced short ranks between the bounds", () => {
		const next = random(17);
		for (let i = 0; i < 300; i += 1) {
			let lo: string | null = next() < 0.3 ? null : randomRank(next, 4);
			let hi: string | null = next() < 0.3 ? null : randomRank(next, 4);
			if (lo !== null && hi !== null) {
				if (lo === hi) continue;
				if (lo > hi) [lo, hi] = [hi, lo];
			}
			const count = 1 + Math.floor(next() * 400);
			const ranks = spreadRanks(lo, hi, count);
			expect(ranks).toHaveLength(count);
			for (let k = 0; k < ranks.length; k += 1) {
				const rank = ranks[k] as string;
				const fits =
					isRank(rank) &&
					rank.length <= RANK_WRITE_MAX &&
					(k === 0 || rank > (ranks[k - 1] as string)) &&
					(lo === null || rank > lo) &&
					(hi === null || rank < hi);
				if (!fits) expect.fail(`rank ${k} of ${count} between ${lo} and ${hi}: ${ranks.join(" ")}`);
			}
		}
		expect(spreadRanks(null, null, 3)).toEqual(["F", "V", "k"]);
	});
});

describe("the rebalance's write order", () => {
	it("keeps the relative order after every single write", () => {
		const next = random(19);
		for (let i = 0; i < 20000; i += 1) {
			const n = 2 + Math.floor(next() * 10);
			// Old ranks may tie (a merge); the order between ties is the index's.
			const old = Array.from({ length: n }, () => randomRank(next, 2)).sort();
			const fresh = spreadRanks(null, null, n);
			const current = [...old];
			for (const index of rebalanceOrder(old, fresh)) {
				current[index] = fresh[index] as string;
				if (!ascending(current)) expect.fail(`${old} ${current}`);
			}
			expect(current).toEqual(fresh);
		}
	});

	it("leaves out ranks that don't change", () => {
		expect(rebalanceOrder(["A", "B", "C"], ["9", "B", "D"])).toEqual([0, 2]);
	});
});

describe("planning a move", () => {
	const ranked = (place: string) => ({ place, ranked: true });
	const unranked = (place: string | null) => ({ place, ranked: false });
	/** The plan, where one is expected. */
	const planned = (...args: Parameters<typeof planRank>) => {
		const plan = planRank(...args);
		if (plan === null) throw new Error(`no plan for ${JSON.stringify(args)}`);
		return plan;
	};

	it("takes one rank between the neighbours", () => {
		const plan = planRank([unranked("A11"), unranked("A21")], 1, "A31");
		expect(plan).toEqual({ kind: "rank", rank: "A2" });
	});

	it("at the bottom, stays below the number the next new issue gets", () => {
		const plan = planned([unranked("A11"), unranked("Az1")], 2, "B101");
		expect(plan.kind).toBe("rank");
		const rank = plan.kind === "rank" ? plan.rank : "";
		expect(rank > "Az1" && rank < "B101").toBe(true);
	});

	it("rebalances the run of ranked issues between unranked ones when neighbours tie", () => {
		const others = [unranked("A11"), ranked("A1V"), ranked("A1V"), ranked("A1k"), unranked("A21")];
		const plan = planned(others, 2, "A31");
		expect(plan.kind).toBe("rebalance");
		if (plan.kind !== "rebalance") return;
		// Only the run (indexes 1 to 3) is touched, and the order holds with the moved issue at 2.
		const ranks = new Map(plan.writes.map(({ index, rank }) => [index, rank]));
		const final = others.map((entry, i) => ranks.get(i) ?? entry.place);
		const order = [final[0], final[1], plan.rank, final[2], final[3], final[4]] as string[];
		expect([...order].sort()).toEqual(order);
		expect(new Set(order).size).toBe(order.length);
		expect(plan.writes.every(({ index }) => index >= 1 && index <= 3)).toBe(true);
	});

	it("rebalances when the rank would pass the length bound", () => {
		const lo = `A1${"V".repeat(RANK_WRITE_MAX)}`;
		const hi = `A1${"V".repeat(RANK_WRITE_MAX)}1`;
		const plan = planned([unranked("A11"), ranked(lo), ranked(hi), unranked("A21")], 2, null);
		expect(plan.kind).toBe("rebalance");
		if (plan.kind !== "rebalance") return;
		for (const { rank } of plan.writes) expect(rank.length).toBeLessThanOrEqual(6);
	});

	it("places before issues with no place", () => {
		const plan = planRank([unranked("A11"), unranked(null)], 2, "A21");
		expect(plan).toEqual({ kind: "rank", rank: "A2" });
	});

	/** Every rank a plan writes, the moved issue's last. */
	const written = (plan: ReturnType<typeof planRank>): string[] =>
		plan === null
			? []
			: [...(plan.kind === "rebalance" ? plan.writes.map(({ rank }) => rank) : []), plan.rank];

	it("writes a valid rank next to a 64-character rank, or rebalances (SHIP-292)", () => {
		const longest = (fill: string, last = fill) => `${fill.repeat(63)}${last}`;
		const cases: { order: { place: string | null; ranked: boolean }[]; at: number }[] = [
			// Below the lowest rank there is: stepping down passes 64 characters.
			{ order: [ranked(longest("0", "1")), unranked("A11")], at: 0 },
			// Above the highest: stepping up passes 64 characters.
			{ order: [unranked("A11"), ranked(longest("z"))], at: 2 },
			// Between two 64-character ranks one apart, and next to one before an unranked issue.
			{ order: [ranked(longest("V", "1")), ranked(longest("V", "2")), unranked("A11")], at: 1 },
			{ order: [unranked("A11"), ranked(`A1${"z".repeat(62)}`), unranked("A21")], at: 2 },
			{ order: [unranked("A11"), ranked(`A11${"0".repeat(60)}1`), unranked("A21")], at: 1 },
		];
		for (const { order, at } of cases) {
			const plan = planRank(order, at, "A31");
			expect(plan).not.toBeNull();
			for (const rank of written(plan)) expect(isRank(rank), rank).toBe(true);
		}
		// Any order of ranks up to 64 characters and issues with no rank: every rank a move writes is valid, and the
		// order holds with the moved issue in its place.
		const next = random(292);
		for (let round = 0; round < 3000; round += 1) {
			const order = Array.from({ length: 1 + Math.floor(next() * 7) }, () =>
				next() < 0.6
					? ranked(randomRank(next, next() < 0.5 ? 64 : 8))
					: unranked(numberKey(`ATL-${1 + Math.floor(next() * 40)}`)),
			).sort((a, b) => ((a.place as string) < (b.place as string) ? -1 : 1));
			const at = Math.floor(next() * (order.length + 1));
			const plan = planRank(order, at, numberKey("ATL-41"));
			if (plan === null) throw new Error(`no plan for ${JSON.stringify({ order, at })}`);
			for (const rank of written(plan)) expect(isRank(rank), rank).toBe(true);
			const ranks = new Map(
				plan.kind === "rebalance" ? plan.writes.map(({ index, rank }) => [index, rank]) : [],
			);
			const final = order.map((entry, i) => ranks.get(i) ?? (entry.place as string));
			final.splice(at, 0, plan.rank);
			expect([...final].sort()).toEqual(final);
		}
	});

	it("is null where no rank of 64 characters fits: between number keys longer than that (SHIP-292)", () => {
		const big = 10n ** 40n;
		const deep = (n: bigint) => numberKey(`ATL-${big}.${big}.${big + n}`) as string;
		expect(deep(1n).length).toBeGreaterThan(64);
		// Between two such issues with no rank, after one at the end, and on the duplicate-number tie.
		const after = (n: bigint) => numberKey(`ATL-${big + n}`);
		expect(planRank([unranked(deep(1n)), unranked(deep(2n))], 1, after(1n))).toBeNull();
		expect(
			planRank([unranked(deep(1n))], 1, numberKey(`ATL-${big}.${big}.${big + 2n}`)),
		).toBeNull();
		expect(planRank([unranked(deep(1n)), unranked(deep(1n))], 1, null)).toBeNull();
		// A rebalance whose bounds are such issues: the run between them can't be re-spaced.
		const tied = `${deep(1n).slice(0, 40)}z`;
		expect(
			planRank([unranked("A11"), ranked(tied), ranked(tied), unranked("A21")], 2, null)?.kind,
		).toBe("rebalance");
		// Moves elsewhere in the same project still plan.
		const plan = planRank([unranked("A11"), unranked(deep(1n))], 1, null);
		expect(plan?.kind).toBe("rank");
		expect(isRank(plan?.rank)).toBe(true);
	});
});
