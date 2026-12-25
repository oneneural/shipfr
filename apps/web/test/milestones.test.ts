import type { MilestoneStatus } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { byWork, inWorkOrder } from "../src/milestones.ts";
import { applyMove, placeInGroup } from "../src/order.ts";

// SHIP-347.2: the one rule for how the app lists milestones, and moves made among the open ones it shows.

interface Row {
	readonly id: string;
	readonly uid: string;
	readonly status: MilestoneStatus | null;
}

/** Milestones in the project's order: `m-1 open`, `m-2 done`. */
const project = (...rows: readonly string[]): readonly Row[] =>
	rows.map((row) => {
		const [id = "", status] = row.split(" ");
		return {
			id,
			uid: `uid-${id}`,
			status: status === "open" || status === "done" ? status : null,
		};
	});
const ids = (rows: readonly Row[]): readonly string[] => rows.map((row) => row.id);

/** Done ones before, between and after the open ones, as a project worked for a while has. */
const MIXED = project(
	"m-1 done",
	"m-5 open",
	"m-2 done",
	"m-3 open",
	"m-4 done",
	"m-6 open",
	"m-7 done",
);

describe("byWork: how the app lists milestones", () => {
	it("puts the open ones apart from the done ones, each in the project's order", () => {
		const { open, done, current } = byWork(MIXED);
		expect(ids(open)).toStrictEqual(["m-5", "m-3", "m-6"]);
		expect(ids(done)).toStrictEqual(["m-1", "m-2", "m-4", "m-7"]);
		expect(current?.id).toBe("m-5");
	});

	it("lists a file whose status can't be read with the open ones, but never as the current one", () => {
		const { open, current } = byWork(project("m-1 done", "m-2 ?", "m-3 open"));
		expect(ids(open)).toStrictEqual(["m-2", "m-3"]);
		expect(current?.id).toBe("m-3");
	});

	it("has no current one when every milestone is done, or there is none", () => {
		expect(byWork(project("m-1 done"))).toMatchObject({ open: [], current: null });
		expect(byWork([])).toStrictEqual({ open: [], done: [], current: null });
	});
});

it("inWorkOrder: a picker offers the open ones, then the done ones", () => {
	expect(ids(inWorkOrder(MIXED))).toStrictEqual(["m-5", "m-3", "m-6", "m-1", "m-2", "m-4", "m-7"]);
});

describe("a move among the open ones, with done ones in between", () => {
	const shown = ids(byWork(MIXED).open);
	const cases = shown.flatMap((id, from) =>
		shown.flatMap((_, to) => (from === to ? [] : [[id, from, to] as const])),
	);

	it.each(cases)("%s from %i lands at %i among the rows shown", (id, from, to) => {
		const move = placeInGroup(shown, from, to);
		if (move === null) throw new Error("no move");
		const after = byWork(applyMove(MIXED, id, move));
		const wanted = shown.filter((each) => each !== id);
		wanted.splice(to, 0, id);
		expect(ids(after.open)).toStrictEqual(wanted);
		// The done ones keep their own order.
		expect(ids(after.done)).toStrictEqual(["m-1", "m-2", "m-4", "m-7"]);
	});
});
