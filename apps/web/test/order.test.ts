import type { ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	applyMove,
	dropIndex,
	keyTarget,
	movedText,
	placeInGroup,
	rankRefusal,
	restoreOrder,
} from "../src/order.ts";

describe("placeInGroup: where a drop or a key puts an issue, as issue rank says it (ADR 0018)", () => {
	const group = ["A-1", "A-2", "A-3", "A-4"];

	it("sends top for the group's first place and bottom for its last", () => {
		expect(placeInGroup(group, 2, 0)).toStrictEqual({ to: "top" });
		expect(placeInGroup(group, 1, 3)).toStrictEqual({ to: "bottom" });
	});

	it("sends before the row it passed when it moved up, after the row it passed when it moved down", () => {
		// A-4 to the second place: the others are A-1, A-2, A-3, and it lands before A-2.
		expect(placeInGroup(group, 3, 1)).toStrictEqual({ to: "before", anchor: "A-2" });
		// A-1 to the third place: the others are A-2, A-3, A-4, and it lands after A-3.
		expect(placeInGroup(group, 0, 2)).toStrictEqual({ to: "after", anchor: "A-3" });
	});

	it("sends nothing for a drop where it was, an issue alone in its group, or one with no ID or UID", () => {
		expect(placeInGroup(group, 2, 2)).toBeNull();
		expect(placeInGroup(["A-1"], 0, 0)).toBeNull();
		expect(placeInGroup([null, "A-2"], 0, 1)).toBeNull();
	});

	it("sends nothing when the row it would go next to has no ID or UID", () => {
		expect(placeInGroup(["A-1", null, "A-3", "A-4"], 3, 1)).toBeNull();
		// The ends need no anchor.
		expect(placeInGroup(["A-1", null, "A-3"], 2, 0)).toStrictEqual({ to: "top" });
	});
});

describe("keyTarget: the keyboard's moves within a group", () => {
	it("moves one place with Alt and an arrow, and to the ends with Shift too", () => {
		expect(keyTarget("ArrowUp", false, 2, 4)).toBe(1);
		expect(keyTarget("ArrowDown", false, 2, 4)).toBe(3);
		expect(keyTarget("ArrowUp", true, 2, 4)).toBe(0);
		expect(keyTarget("ArrowDown", true, 1, 4)).toBe(3);
	});

	it("does nothing at an edge, or for another key", () => {
		expect(keyTarget("ArrowUp", false, 0, 4)).toBeNull();
		expect(keyTarget("ArrowDown", true, 3, 4)).toBeNull();
		expect(keyTarget("Home", false, 2, 4)).toBeNull();
	});
});

describe("dropIndex: where a drag lands, from the other rows' middles", () => {
	it("counts the other rows whose middle is above the pointer", () => {
		const middles = [10, 30, 50];
		expect(dropIndex(middles, 0)).toBe(0);
		expect(dropIndex(middles, 20)).toBe(1);
		expect(dropIndex(middles, 49)).toBe(2);
		expect(dropIndex(middles, 400)).toBe(3);
	});
});

describe("applyMove: the list as it reads with a move made, before the answer", () => {
	const row = (id: string) => ({ id, uid: `u-${id}`, file: `${id}.md` });
	const list = ["A-1", "A-2", "A-3", "A-4"].map(row);
	const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

	it("puts the issue first, last, or beside its anchor, found by ID or UID", () => {
		expect(ids(applyMove(list, "A-3", { to: "top" }))).toStrictEqual(["A-3", "A-1", "A-2", "A-4"]);
		expect(ids(applyMove(list, "a-2", { to: "bottom" }))).toStrictEqual([
			"A-1",
			"A-3",
			"A-4",
			"A-2",
		]);
		expect(ids(applyMove(list, "A-4", { to: "before", anchor: "A-2" }))).toStrictEqual([
			"A-1",
			"A-4",
			"A-2",
			"A-3",
		]);
		expect(ids(applyMove(list, "u-A-1", { to: "after", anchor: "u-A-3" }))).toStrictEqual([
			"A-2",
			"A-3",
			"A-1",
			"A-4",
		]);
	});

	it("is the same when applied twice, so a read that lands meanwhile can take it again", () => {
		const once = applyMove(list, "A-4", { to: "before", anchor: "A-2" });
		expect(applyMove(once, "A-4", { to: "before", anchor: "A-2" })).toStrictEqual(once);
	});

	it("leaves the list as it is when the issue or its anchor is gone", () => {
		expect(applyMove(list, "A-9", { to: "top" })).toBe(list);
		expect(applyMove(list, "A-1", { to: "after", anchor: "A-9" })).toBe(list);
	});
});

describe("restoreOrder: back to the stored order, keeping the rows as they are now", () => {
	it("orders the rows by the stored list's files, any new one after them", () => {
		const now = [
			{ file: "c.md", title: "C edited" },
			{ file: "a.md", title: "A" },
			{ file: "n.md", title: "New" },
			{ file: "b.md", title: "B" },
		];
		expect(restoreOrder(now, ["a.md", "b.md", "c.md"])).toStrictEqual([
			{ file: "a.md", title: "A" },
			{ file: "b.md", title: "B" },
			{ file: "c.md", title: "C edited" },
			{ file: "n.md", title: "New" },
		]);
	});
});

describe("words for a move", () => {
	it("says where the issue is now in its group", () => {
		expect(movedText("ATL-43", 2, 4, "To Do")).toBe("ATL-43 moved to 2 of 4 in To Do.");
	});

	it("says why a move was refused, naming the issue", () => {
		const error = (code: string, message: string): ShipfrError =>
			({ code, message }) as ShipfrError;
		expect(rankRefusal(error("validation.failed", "ATL-43 is invalid."), "ATL-43")).toBe(
			"ATL-43 wasn't moved: ATL-43 is invalid.",
		);
		expect(rankRefusal(error("service.unavailable", "ShipFR isn't running."), "ATL-43")).toBe(
			"ATL-43 wasn't moved: ShipFR isn't running.",
		);
	});
});
