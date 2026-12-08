import type { IssueBulkEdit, IssueListItem } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	bulkCallFailed,
	bulkCalls,
	bulkReport,
	bulkScope,
	bulkUnread,
	joinReports,
	joinScopes,
	leftOutReport,
	NO_SELECTION,
	pickedInOrder,
	pruneSelection,
	refusalText,
	reportFailed,
	reportText,
	type Selection,
	selectAll,
	selectRange,
	toggle,
} from "../src/selection.ts";

// SHIP-337.10: picking issues in the list and the board for a bulk edit (ADR 0031), and what the bulk edit sends and
// says back.

const ORDER = ["ATL-1", "ATL-2", "ATL-3", "ATL-4", "ATL-5"];
const picked = (selection: Selection): string[] => pickedInOrder(selection, ORDER) as string[];

describe("the selection", () => {
	it("toggles a row and makes it the anchor", () => {
		const one = toggle(NO_SELECTION, "ATL-2");
		expect(picked(one)).toStrictEqual(["ATL-2"]);
		expect(one.anchor).toBe("ATL-2");
		const none = toggle(one, "ATL-2");
		expect(picked(none)).toStrictEqual([]);
	});

	it("picks a range from the anchor, either way, over what was picked before", () => {
		const start = toggle(toggle(NO_SELECTION, "ATL-5"), "ATL-2");
		expect(picked(selectRange(start, ORDER, "ATL-4"))).toStrictEqual([
			"ATL-2",
			"ATL-3",
			"ATL-4",
			"ATL-5",
		]);
		expect(picked(selectRange(start, ORDER, "ATL-1"))).toStrictEqual(["ATL-1", "ATL-2", "ATL-5"]);
	});

	it("grows and shrinks a range from the same anchor, as Shift and an arrow do", () => {
		const down = selectRange(NO_SELECTION, ORDER, "ATL-3", "ATL-2");
		expect(picked(down)).toStrictEqual(["ATL-2", "ATL-3"]);
		const further = selectRange(down, ORDER, "ATL-4");
		expect(picked(further)).toStrictEqual(["ATL-2", "ATL-3", "ATL-4"]);
		const back = selectRange(further, ORDER, "ATL-3");
		expect(picked(back)).toStrictEqual(["ATL-2", "ATL-3"]);
	});

	it("starts a range at the row it is given with no anchor, else at the row itself", () => {
		expect(picked(selectRange(NO_SELECTION, ORDER, "ATL-3"))).toStrictEqual(["ATL-3"]);
		expect(picked(selectRange(NO_SELECTION, ORDER, "ATL-9"))).toStrictEqual([]);
	});

	it("picks every row in view, and keeps only rows still in view", () => {
		const all = selectAll(ORDER);
		expect(picked(all)).toStrictEqual(ORDER);
		const anchored = toggle(all, "ATL-3");
		const pruned = pruneSelection(anchored, ["ATL-1", "ATL-2", "ATL-4"]);
		expect([...pruned.picked]).toStrictEqual(["ATL-1", "ATL-2", "ATL-4"]);
		expect(pruned.anchor).toBeNull();
		// Nothing left the view: the same selection, so a render doesn't loop.
		expect(pruneSelection(all, ORDER)).toBe(all);
	});
});

const row = (
	id: string,
	revision: string | null,
	state: IssueListItem["state"] = "ok",
): IssueListItem =>
	({
		id,
		uid: `uid-${id}`,
		file: `.shipfr/issues/${id}.md`,
		title: id,
		revision,
		state,
		valid: state === "ok",
	}) as IssueListItem;

const REV = `sha256:${"a".repeat(64)}`;

describe("a bulk edit's scope", () => {
	it("sends each row with its project and the revision the view holds, and leaves out a file ShipFR won't write", () => {
		const scope = bulkScope(
			[row("ATL-1", REV), row("ATL-2", null, "invalid"), row("ATL-3", REV, "read_only")],
			"p1",
		);
		expect(scope.items).toStrictEqual([{ ref: "ATL-1", project: "p1", expected_revision: REV }]);
		expect(scope.refs).toStrictEqual(["ATL-1"]);
		expect(scope.skipped.map((each) => each.ref)).toStrictEqual(["ATL-2", "ATL-3"]);
		expect(scope.skipped[1]?.message).toBe("ATL-3 is read-only, so ShipFR doesn't change it.");
	});
});

describe("a bulk edit's report", () => {
	const scope = bulkScope(
		[row("ATL-1", REV), row("ATL-2", REV), row("ATL-3", REV), row("ATL-4", null, "invalid")],
		"p1",
	);
	const counts = { changed: 1, unchanged: 1, failed: 1, not_reached: 0 };
	const result: IssueBulkEdit = {
		dry_run: false,
		change: { status: "done" },
		items: [
			{
				ref: "ATL-1",
				project: null,
				issue: null,
				result: "changed",
				revision: REV,
				error: null,
				warnings: [],
			},
			{
				ref: "ATL-2",
				project: null,
				issue: null,
				result: "unchanged",
				revision: REV,
				error: null,
				warnings: [],
			},
			{
				ref: "ATL-3",
				project: null,
				issue: null,
				result: "failed",
				revision: null,
				error: { code: "conflict.stale_revision", message: "The file changed." },
				warnings: [],
			},
		],
		projects: [{ project: null, ...counts }],
		counts,
	};

	it("lists each failure with its reason, the rows left out too, and retries only what was sent", () => {
		const report = bulkReport(result, scope);
		expect(report.failures.map((each) => [each.ref, each.message])).toStrictEqual([
			["ATL-3", "ATL-3 changed since this page read it."],
			["ATL-4", "ATL-4 has problems ShipFR must not write over, so it wasn't changed."],
		]);
		expect(report.retry).toStrictEqual(["ATL-3"]);
		expect(reportText(report)).toBe("Changed 1 of 4 issues. 1 already had it. 2 failed.");
	});

	it("says a gate's reasons", () => {
		const refused = bulkReport(
			{
				...result,
				items: [
					{
						...result.items[0],
						result: "failed",
						error: {
							code: "workflow.transition_refused",
							message: "ATL-1 can't move to Done.",
							details: { reasons: [{ message: "Its criteria aren't checked." }] },
						},
					} as IssueBulkEdit["items"][number],
				],
				counts: { changed: 0, unchanged: 0, failed: 1, not_reached: 0 },
			},
			bulkScope([row("ATL-1", REV)], "p1"),
		);
		expect(refused.failures[0]?.reasons).toStrictEqual(["Its criteria aren't checked."]);
	});

	it("says a refusal of the whole call once, and retries it only when trying again can work", () => {
		const two = bulkScope(
			[row("ATL-1", REV), row("ATL-2", REV), row("ATL-3", null, "invalid")],
			"p1",
		);
		const lost = bulkCallFailed(two, {
			code: "service.unavailable",
			message: "unreachable",
			details: { sent: false },
		});
		expect(lost.failures.map((each) => each.ref)).toStrictEqual(["ATL-3"]);
		expect(lost.refused.map(refusalText)).toStrictEqual([
			"2 issues weren't changed: ShipFR can't be reached, so nothing was sent.",
		]);
		expect(lost.retry).toStrictEqual(["ATL-1", "ATL-2"]);
		expect(reportText(lost)).toBe("Changed 0 of 3 issues. 3 failed.");
		// Over the limit, or a change the service rejects: the same call would be refused again, so no Retry failed.
		for (const code of ["limit.exceeded", "invalid_input"] as const) {
			const refused = bulkCallFailed(two, { code, message: "The bulk edit can't run." });
			expect(refused.refused).toHaveLength(1);
			expect(refused.failures).toHaveLength(1);
			expect(refused.retry, code).toStrictEqual([]);
			expect(reportFailed(refused)).toBe(true);
		}
	});

	it("keeps every issue to retry when Retry failed couldn't read the project again", () => {
		const unread = bulkUnread(["ATL-1", "ATL-2"], { message: "ShipFR can't be reached." });
		expect(unread.refused.map(refusalText)).toStrictEqual([
			"2 issues weren't changed: ShipFR couldn't read this project's issues again, so nothing was sent. ShipFR can't be reached.",
		]);
		expect(unread.failures).toStrictEqual([]);
		expect(unread.retry).toStrictEqual(["ATL-1", "ATL-2"]);
	});

	it("reports the rows left out when none could be sent", () => {
		const report = leftOutReport(bulkScope([row("ATL-4", null, "invalid")], "p1"));
		expect(report.failures.map((each) => each.ref)).toStrictEqual(["ATL-4"]);
		expect(report.retry).toStrictEqual([]);
		expect(reportText(report)).toBe("Changed 0 of 1 issue. 1 failed.");
	});

	it("says every change in plain words", () => {
		const none = { failures: [], refused: [], retry: [] };
		expect(reportText({ total: 3, changed: 3, unchanged: 0, ...none })).toBe("Changed 3 issues.");
		expect(reportText({ total: 1, changed: 1, unchanged: 0, ...none })).toBe("Changed 1 issue.");
		expect(reportFailed({ total: 1, changed: 1, unchanged: 0, ...none })).toBe(false);
	});
});

describe("a bulk edit of more issues than one call takes", () => {
	const many = bulkScope(
		[
			...Array.from({ length: 1201 }, (_, index) => row(`ATL-${index + 1}`, REV)),
			row("ATL-0", null, "invalid"),
		],
		"p1",
	);

	it("sends them in calls of at most 500, in order, with the rows left out said once, at the end", () => {
		const calls = bulkCalls(many);
		expect(calls.map((call) => call.items.length)).toStrictEqual([500, 500, 201]);
		expect(calls.map((call) => call.refs[0])).toStrictEqual(["ATL-1", "ATL-501", "ATL-1001"]);
		expect(calls.map((call) => call.skipped.length)).toStrictEqual([0, 0, 1]);
		expect(joinScopes(calls)).toStrictEqual(many);
		expect(bulkCalls(many, 1300)).toHaveLength(1);
	});

	it("joins the calls' reports into one notice", () => {
		const [first, second, third] = bulkCalls(many);
		if (first === undefined || second === undefined || third === undefined)
			throw new Error("calls");
		const changed = (call: typeof first): IssueBulkEdit => ({
			dry_run: false,
			change: { priority: "low" },
			items: call.refs.map((ref) => ({
				ref,
				project: null,
				issue: null,
				result: "changed",
				revision: REV,
				error: null,
				warnings: [],
			})),
			projects: [],
			counts: { changed: call.items.length, unchanged: 0, failed: 0, not_reached: 0 },
		});
		// The second call is refused as a whole: it covers the rest, as runBulk sends no more after it.
		const report = joinReports([
			bulkReport(changed(first), first),
			bulkCallFailed(joinScopes([second, third]), {
				code: "service.unavailable",
				message: "unreachable",
				details: { sent: true },
			}),
		]);
		expect(report.total).toBe(1202);
		expect(report.changed).toBe(500);
		expect(report.refused.map((each) => each.count)).toStrictEqual([701]);
		expect(report.failures.map((each) => each.ref)).toStrictEqual(["ATL-0"]);
		expect(report.retry).toHaveLength(701);
		expect(reportText(report)).toBe("Changed 500 of 1202 issues. 702 failed.");
	});
});
