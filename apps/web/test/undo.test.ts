import type { WorkflowState } from "@shipfr/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { movedLastBy, noteChange } from "../src/changes.ts";
import { applyMove } from "../src/order.ts";
import { PRESET_STATES } from "../src/statuses.ts";
import {
	askMove,
	beginMove,
	changeMoves,
	type Direction,
	history,
	type MoveEntry,
	type MoveStep,
	movedSince,
	movesMade,
	moveText,
	NO_MOVES,
	placeBack,
	reopens,
	reportLink,
	reversed,
	takeMove,
	UNDO_STEPS,
	undoReport,
} from "../src/undo.ts";

const states: readonly WorkflowState[] = PRESET_STATES;

/** A status move of `issue` that left its rank at `rank`. */
const status = (
	issue: string,
	from: string,
	to: string,
	over: Partial<MoveStep> = {},
	rank: string | null = null,
): MoveStep => ({
	issue,
	uid: issue,
	label: issue,
	from: { status: from, rank },
	to: { status: to, rank },
	order: null,
	reopened: null,
	...over,
});

/** A move of `issue` in the order, in To Do. */
const ranked = (issue: string, from: string | null, to: string | null): MoveStep => ({
	...status(issue, "todo", "todo"),
	from: { status: "todo", rank: from },
	to: { status: "todo", rank: to },
	order: { from: ["A", "B", "C"], to: ["B", "C", "A"] },
});

/** An entry of its own turn, each later than the last. */
let turn = 0;
const entry = (...steps: MoveStep[]): MoveEntry => {
	turn += 1;
	return { steps, turn };
};
const issues = (entries: readonly MoveEntry[]): string[] =>
	entries.map((each) => each.steps.map((step) => step.issue).join("+"));

describe("the history of moves", () => {
	it("undoes the last move first, redoes the last undone first, and a new move leaves nothing to redo", () => {
		let now = history.record(NO_MOVES, "p", entry(status("A", "todo", "review")));
		now = history.record(now, "p", entry(status("B", "todo", "done")));
		const [afterB, b] = history.take(now, "undo");
		expect(b?.steps[0]?.issue).toBe("B");
		now = history.put(afterB, "redo", b as MoveEntry);
		const [afterA, a] = history.take(now, "undo");
		now = history.put(afterA, "redo", a as MoveEntry);
		expect(history.take(now, "undo")[1]).toBeNull();
		expect(issues(now.undone)).toStrictEqual(["B", "A"]);
		expect(history.take(now, "redo")[1]?.steps[0]?.issue).toBe("A");
		now = history.record(now, "p", entry(status("C", "todo", "done")));
		expect([issues(now.done), issues(now.undone)]).toStrictEqual([["C"], []]);
	});

	it("keeps the last 50 moves, of one project at a time, and nothing for a move that changed nothing", () => {
		let now = NO_MOVES;
		for (let i = 0; i < UNDO_STEPS + 3; i += 1) {
			now = history.record(now, "p", entry(status(`I${i}`, "todo", "done")));
		}
		expect(now.done).toHaveLength(UNDO_STEPS);
		expect(now.done[0]?.steps[0]?.issue).toBe("I3");
		expect(history.record(now, "p", entry())).toBe(now);
		now = history.record(now, "q", entry(status("X", "todo", "done")));
		expect([now.projectUid, issues(now.done)]).toStrictEqual(["q", ["X"]]);
	});

	it("forgets every move of an issue that isn't where they left it, and only that issue's", () => {
		let now = history.record(NO_MOVES, "p", entry(status("A", "todo", "review")));
		now = history.record(
			now,
			"p",
			entry(status("A", "review", "done"), status("B", "review", "done")),
		);
		now = history.record(now, "p", entry(status("A", "done", "todo")));
		expect(issues(history.forget(now, "A").done)).toStrictEqual(["B"]);
	});

	it("gives an issue's moves the rank an undo or a rebalance left, in both directions, and no other issue's", () => {
		let now = history.record(NO_MOVES, "p", entry(ranked("A", "a", "b")));
		now = history.record(now, "p", entry(status("A", "todo", "done", {}, "b")));
		now = history.record(now, "p", entry(ranked("B", "b", "c")));
		now = history.rerank(now, "A", "b", "b5");
		expect(now.done[0]?.steps[0]?.to.rank).toBe("b5");
		expect(now.done[0]?.steps[0]?.from.rank).toBe("a");
		expect(now.done[1]?.steps[0]?.from.rank).toBe("b5");
		expect(now.done[2]?.steps[0]?.from.rank).toBe("b");
		// An issue that had no rank gets one when its first move is undone.
		now = history.record(now, "p", entry(ranked("C", null, "x")));
		expect(history.rerank(now, "C", null, "w").done[3]?.steps[0]?.from.rank).toBe("w");
	});
});

describe("the page's moves", () => {
	beforeEach(() => {
		// Another project's move starts the page's history again.
		beginMove("elsewhere").landed([status("Z", "todo", "done")]);
	});
	afterEach(() => {
		while (takeMove("p", "undo") !== null);
	});

	it("records a move once it lands, nothing for one that is refused, and an undo waits for those on their way", async () => {
		const first = beginMove("p");
		const second = beginMove("p");
		let answered = false;
		// Asked while both are on their way: it is the second's, which is refused, so it leaves the first alone.
		const asked = askMove("p", "undo")
			.take()
			.then((taken) => {
				answered = true;
				return taken;
			});
		second.dropped();
		await Promise.resolve();
		expect(answered).toBe(false);
		first.landed([status("A", "todo", "review")]);
		// Only its first end counts.
		first.landed([status("A", "todo", "review")]);
		expect(await asked).toBeNull();
		expect(takeMove("p", "undo")?.steps[0]?.issue).toBe("A");
		expect(takeMove("p", "undo")).toBeNull();
	});

	it("undoes moves in the order they were made, whichever is answered first", async () => {
		const first = beginMove("p");
		const second = beginMove("p");
		// Asked twice at once: the second move's, then the first's.
		const asked = [askMove("p", "undo"), askMove("p", "undo")];
		second.landed([status("B", "todo", "review")]);
		// Made and answered after both were asked for: neither is for it.
		beginMove("p").landed([status("C", "todo", "review")]);
		first.landed([status("A", "todo", "review")]);
		const taken: (string | undefined)[] = [];
		for (const each of asked) taken.push((await each.take())?.steps[0]?.issue);
		expect(taken).toStrictEqual(["B", "A"]);
		expect(takeMove("p", "undo")?.steps[0]?.issue).toBe("C");
	});

	it("gives a report's link its own move, whatever was made or is on its way since", async () => {
		beginMove("p").landed([status("A", "todo", "review")]);
		const own = takeMove("p", "undo") as MoveEntry;
		changeMoves("p", (now) => history.put(now, "undo", own));
		const later = beginMove("p");
		const asked = askMove("p", "undo", own.turn);
		later.landed([status("B", "todo", "review")]);
		expect((await asked.take())?.steps[0]?.issue).toBe("A");
		expect(await askMove("p", "undo", own.turn).take()).toBeNull();
		// Put back, it keeps its place under the newer one.
		changeMoves("p", (now) => history.put(now, "undo", own));
		expect(takeMove("p", "undo")?.steps[0]?.issue).toBe("B");
	});

	it("never gives or changes another project's moves", () => {
		beginMove("p").landed([status("A", "todo", "review")]);
		const made = movesMade();
		expect(takeMove("q", "undo")).toBeNull();
		changeMoves("q", () => NO_MOVES);
		expect(movesMade()).toBe(made);
		expect(takeMove("p", "undo")?.steps[0]?.issue).toBe("A");
	});
});

describe("whether a move can be taken back", () => {
	const left = { status: "review", rank: "b" };
	const since = (now: { status: string | null; rank: string | null }, direction: Direction) =>
		movedSince(direction, "ATL-44", left, now, states);

	it("goes while the status and the place are what the move left, and otherwise says what changed", () => {
		expect(since({ status: "review", rank: "b" }, "undo")).toBeNull();
		expect(since({ status: "done", rank: "b" }, "undo")).toBe(
			"ATL-44 was moved to Done since, so the undo didn't move it.",
		);
		expect(since({ status: null, rank: "b" }, "redo")).toBe(
			"ATL-44 was moved to no status since, so the redo didn't move it.",
		);
		expect(since({ status: "review", rank: null }, "undo")).toBe(
			"ATL-44 was put elsewhere in the order since, so the undo didn't move it.",
		);
	});

	it("names who moved it, by what they changed", () => {
		const by = (field: "status" | "rank") => (field === "status" ? "dana" : "ship-cl9");
		expect(movedSince("undo", "ATL-44", left, { status: "done", rank: "c" }, states, by)).toBe(
			"dana moved ATL-44 to Done since, so the undo didn't move it.",
		);
		expect(movedSince("undo", "ATL-44", left, { status: "review", rank: "c" }, states, by)).toBe(
			"ship-cl9 put ATL-44 elsewhere in the order since, so the undo didn't move it.",
		);
	});

	it("knows who only from events up to the revision read", () => {
		const event = (fields: string[] | null, actor: string, revision: string, origin = "shipfr") =>
			noteChange({
				type: "change",
				kind: "issue.edited",
				origin,
				issue: { uid: "u1", id: "ATL-44" },
				fields,
				actor,
				revision,
			} as unknown as Parameters<typeof noteChange>[0]);
		event(["status"], "dana", "r1");
		event(["labels"], "ship-cl9", "r2");
		// The label's change is the last, but dana moved it.
		expect(movedLastBy("u1", "status", "r2")).toBe("dana");
		expect(movedLastBy("u1", "rank", "r2")).toBeNull();
		// The file has changed again, and the page hasn't heard by whom.
		expect(movedLastBy("u1", "status", "r3")).toBeNull();
		// An editor may have changed anything: nobody is named.
		event(null, "dana", "r3", "external");
		expect(movedLastBy("u1", "status", "r3")).toBeNull();
		event(["rank"], "dana", "r4");
		noteChange({ type: "resync" } as unknown as Parameters<typeof noteChange>[0]);
		expect(movedLastBy("u1", "rank", "r4")).toBeNull();
		expect(movedLastBy(null, "rank", "r4")).toBeNull();
	});

	it("knows a reopen by the workflow's categories", () => {
		expect(reopens(states, "done", "todo")).toBe(true);
		expect(reopens(states, "done", "canceled")).toBe(false);
		expect(reopens(states, "review", "todo")).toBe(false);
		expect(reopens(states, null, "todo")).toBe(false);
	});
});

describe("the place an undone move in the order goes back to", () => {
	const rows = (names: string) =>
		[...names].map((name) => ({ id: name, uid: `uid-${name}`, file: `${name}.md` }));
	const was = (names: string) => [...names].map((name) => `uid-${name}`);
	/** The order after `moved` goes back from `now` to its place in `before`, and whether it is exactly there. */
	const back = (before: string, moved: string, now: string): [string, boolean] | null => {
		const place = placeBack(was(before), `uid-${moved}`, rows(now));
		if (place === null) return null;
		const after = applyMove(rows(now), moved, place.move);
		return [after.map((row) => row.id).join(""), place.exact];
	};

	it("is exactly the old one while the others keep their order, wherever the issue went", () => {
		for (const now of ["ABCD", "BACD", "BCAD", "BCDA"]) {
			expect(back("ABCD", "A", now)).toStrictEqual(["ABCD", true]);
		}
		expect(back("ABCD", "D", "DABC")).toStrictEqual(["ABCD", true]);
		expect(back("ABCD", "C", "CABD")).toStrictEqual(["ABCD", true]);
	});

	it("goes by the others when a neighbour has moved, and says it isn't exact when they disagree", () => {
		// B, above C before, went to the end: C still goes between A and D.
		expect(back("ABCDE", "C", "CADEB")).toStrictEqual(["ACDEB", false]);
		// Both neighbours moved to the ends: A and E still say where.
		expect(back("ABCDE", "C", "DCAEB")).toStrictEqual(["DACEB", false]);
	});

	it("counts issues added or gone since for neither side", () => {
		expect(back("ABC", "B", "ANCB")).toStrictEqual(["ABNC", true]);
		expect(back("ABCD", "B", "DB")).toStrictEqual(["BD", true]);
	});

	it("names no place without another issue, or for one that wasn't there", () => {
		expect(back("AB", "A", "A")).toBeNull();
		expect(back("AB", "C", "ABC")).toBeNull();
	});

	it("names a neighbour that has an ID or a UID, on either side", () => {
		const nameless = { id: null, uid: null, file: "a.md" };
		const c = { id: "C", uid: "uid-C", file: "C.md" };
		const b = { id: "B", uid: "uid-B", file: "B.md" };
		expect(
			placeBack(["file:a.md", "uid-B", "uid-C"], "uid-B", [nameless, c, b])?.move,
		).toStrictEqual({ to: "before", anchor: "C" });
	});
});

describe("what an undo says", () => {
	const report = (direction: Direction, step: MoveStep, exact = true) =>
		undoReport(direction, entry(step), [step], [], exact, states);

	it("names the move it takes", () => {
		expect(moveText(entry(status("ATL-44", "todo", "review")), states)).toBe(
			"moving ATL-44 to Review",
		);
		expect(moveText(entry(ranked("ATL-44", "a", "b")), states)).toBe("moving ATL-44 in the order");
		const bulk = entry(status("A", "todo", "done"), status("B", "review", "done"));
		expect(moveText(bulk, states)).toBe("moving 2 issues to Done");
		expect(moveText(entry(...bulk.steps.map(reversed)), states)).toBe("moving 2 issues");
	});

	it("says what was undone and where the issue is", () => {
		const move = status("ATL-44", "todo", "review");
		expect(report("undo", move).message).toBe("Undid ATL-44's move to Review. It's back in To Do.");
		expect(report("redo", move).message).toBe("Moved ATL-44 to Review again.");
		const place = ranked("ATL-44", "a", "b");
		expect(report("undo", place).message).toBe(
			"Undid ATL-44's move in the order. It's back where it was in To Do.",
		);
		expect(report("undo", place, false).message).toBe(
			"Undid ATL-44's move in the order. Issues around it have moved since, so it's beside the ones that haven't, in To Do.",
		);
		expect(report("redo", place).message).toBe("Moved ATL-44 in the order again.");
	});

	it("says what it can't bring back after a reopen", () => {
		const reopened = status("ATL-41", "done", "todo", { reopened: { review: "ATL-41-r1" } });
		expect(report("undo", reopened).details).toStrictEqual([
			"ATL-41's reopen stays on record (ATL-41-r1), and evidence from before it stays stale.",
		]);
		expect(report("undo", { ...reopened, reopened: { review: null } }).details[0]).toMatch(
			/^ATL-41's reopen stays on record, and/,
		);
		expect(report("undo", status("ATL-41", "todo", "done")).details).toStrictEqual([]);
	});

	it("offers the other way only for the moves it is about, in both directions", () => {
		const older = entry(status("C", "todo", "done"));
		const both = entry(status("A", "todo", "done"), status("B", "todo", "done"));
		const why = {
			message: "dana moved B to Review since, so the undo didn't move it.",
			reasons: [],
		};
		const now = (done: MoveEntry[], undone: MoveEntry[]) => ({ ...NO_MOVES, done, undone });
		for (const [direction, back] of [
			["undo", "redo"],
			["redo", "undo"],
		] as const) {
			const next = (entries: MoveEntry[]) =>
				direction === "undo" ? now([], entries) : now(entries, []);
			const all = undoReport(direction, both, both.steps, [], true, states);
			expect(reportLink(all, next([older, both]))).toBe(back);
			// Some landed: the link takes those back, which are what the history holds of the move.
			const some = undoReport(direction, both, both.steps.slice(0, 1), [why], true, states);
			expect(reportLink(some, next([older, { ...both, steps: both.steps.slice(0, 1) }]))).toBe(
				back,
			);
			// None did, or another move is next, or nothing is: no link.
			const none = undoReport(direction, both, [], [why, why], true, states);
			expect(reportLink(none, next([older]))).toBeNull();
			expect(reportLink(none, next([both]))).toBeNull();
			expect(reportLink(all, next([older]))).toBeNull();
			expect(reportLink(all, next([]))).toBeNull();
		}
	});

	it("counts several issues, and lists each that stayed with why", () => {
		const a = status("A", "todo", "done");
		const b = status("B", "review", "done");
		const both = entry(a, b);
		expect(undoReport("undo", both, [a, b], [], true, states)).toStrictEqual({
			direction: "undo",
			message: "Undid moving 2 issues to Done. They're back where they were.",
			details: [],
			failed: false,
			turn: both.turn,
		});
		const why = {
			message: "dana moved B to To Do since, so the undo didn't move it.",
			reasons: [],
		};
		expect(undoReport("undo", both, [a], [why], true, states)).toStrictEqual({
			direction: "undo",
			message: "Undid moving 1 of 2 issues to Done. It's back where it was.",
			details: [why.message],
			failed: true,
			turn: both.turn,
		});
		expect(undoReport("undo", both, [], [why, why], true, states).message).toBe(
			"Couldn't undo moving 2 issues to Done.",
		);
	});
});
