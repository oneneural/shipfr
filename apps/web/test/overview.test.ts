import {
	type ClaimView,
	type IssueListItem,
	type MilestoneSummary,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { openGoals, recentProgress, statusCounts, statusLinks } from "../src/overview.ts";

// SHIP-299.5: a project's goals, status and recent progress on its Overview.

const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const SIMPLE = SIMPLE_WORKFLOW.states;
const SOFTWARE = SOFTWARE_WORKFLOW.states;

function claim(actor: string, expires: string): ClaimView {
	return {
		actor,
		via: "cli",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: "2026-12-05T11:00:00.000Z",
		renewed_at: "2026-12-05T11:00:00.000Z",
		expires_at: expires,
	};
}

function issue(n: number, fields: Partial<IssueListItem> = {}): IssueListItem {
	return {
		uid: `uid-${n}`,
		id: `ATL-${n}`,
		title: `Issue ${n}`,
		status: "todo",
		priority: null,
		blocked: false,
		blocked_type: null,
		blocked_reason: null,
		blocked_owner: null,
		blocked_next_action: null,
		assignee: null,
		delegate: null,
		labels: [],
		criteria_progress: null,
		file: `.shipfr/issues/ATL-${n}.md`,
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: "sha256:00",
		updated_at: "2026-12-05T09:00:00.000Z",
		claim: null,
		...fields,
	};
}

function milestone(n: number, fields: Partial<MilestoneSummary> = {}): MilestoneSummary {
	return {
		uid: `mu-${n}`,
		id: `m-${n}`,
		title: `Milestone ${n}`,
		status: "open",
		due: null,
		rank: null,
		file: `.shipfr/milestones/m-${n}.md`,
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: "sha256:00",
		updated_at: "2026-12-05T09:00:00.000Z",
		progress: { done: 0, open: 0, total: 0, canceled: 0, by_status: [] },
		...fields,
	};
}

describe("openGoals", () => {
	it("keeps the milestones not marked done, in the list's order, and a file whose status can't be read", () => {
		const goals = openGoals([
			milestone(1, { status: "done" }),
			milestone(2, { due: "2026-12-20" }),
			milestone(3, { status: null, state: "invalid", valid: false }),
			milestone(4),
		]);
		expect(goals.map((each) => each.id)).toStrictEqual(["m-2", "m-3", "m-4"]);
	});

	it("is empty when every milestone is done, or there is none", () => {
		expect(openGoals([milestone(1, { status: "done" })])).toStrictEqual([]);
		expect(openGoals([])).toStrictEqual([]);
	});
});

describe("statusCounts", () => {
	it("counts every workflow state in its order, zero included, then blocked and live claims", () => {
		const counts = statusCounts(
			{
				states: SIMPLE,
				issues: [
					issue(1),
					issue(2, { status: "in_progress", claim: claim("dana", "2026-12-05T13:00:00.000Z") }),
					issue(3, { status: "in_progress", blocked: true }),
					issue(4, { status: "done" }),
					issue(5, { blocked: true, claim: claim("kim", "2026-12-05T11:59:00.000Z") }),
				],
			},
			NOW,
		);
		expect(counts.states.map(({ slug, label, count }) => [slug, label, count])).toStrictEqual([
			["todo", "To Do", 2],
			["in_progress", "In Progress", 2],
			["review", "Review", 0],
			["done", "Done", 1],
			["canceled", "Canceled", 0],
		]);
		expect(counts.unreadable).toBe(0);
		expect(counts.blocked).toBe(2);
		// Kim's lease ran out by this clock.
		expect(counts.claimed).toBe(1);
		expect(counts.total).toBe(5);
	});

	it("adds a status the workflow doesn't have after its states, and counts files whose status can't be read", () => {
		const counts = statusCounts(
			{
				states: SOFTWARE,
				issues: [
					issue(1, { status: "triage" }),
					issue(2, { status: "parked" }),
					issue(3, { status: "parked" }),
					issue(4, { status: null, state: "invalid", valid: false }),
				],
			},
			NOW,
		);
		expect(counts.states.map(({ slug, count }) => [slug, count])).toStrictEqual([
			["triage", 1],
			["specification", 0],
			["ready", 0],
			["in_progress", 0],
			["review", 0],
			["validation", 0],
			["done", 0],
			["canceled", 0],
			["parked", 2],
		]);
		expect(counts.states.at(-1)?.label).toBe("parked");
		expect(counts.states.at(-1)?.category).toBeNull();
		expect(counts.unreadable).toBe(1);
		expect(counts.total).toBe(4);
	});

	it("uses the presets' states when the workflow lists none (an invalid workflow)", () => {
		const counts = statusCounts({ states: [], issues: [issue(1)] }, NOW);
		expect(counts.states.map(({ slug }) => slug)).toContain("todo");
		expect(counts.states.find((state) => state.slug === "todo")?.count).toBe(1);
	});
});

describe("statusLinks", () => {
	it("opens the list filtered to a state, the Blocked view, and the list filtered to live claims", () => {
		expect(statusLinks.state("in_progress")).toStrictEqual({
			to: "/projects/$ref",
			search: { state: "in_progress" },
		});
		expect(statusLinks.blocked).toStrictEqual({ to: "/projects/$ref/blocked", search: {} });
		expect(statusLinks.claimed).toStrictEqual({ to: "/projects/$ref", search: { claimed: "yes" } });
	});
});

describe("recentProgress", () => {
	const states = SIMPLE;
	const at = (minute: number): string => `2026-12-05T10:${String(minute).padStart(2, "0")}:00.000Z`;

	it("lists the issues done last, then the other changes, each newest first", () => {
		const progress = recentProgress({
			states,
			issues: [
				issue(1, { status: "done", updated_at: at(10) }),
				issue(2, { status: "in_progress", updated_at: at(40) }),
				issue(3, { status: "done", updated_at: at(30) }),
				issue(4, { status: "canceled", updated_at: at(20) }),
				issue(5, { updated_at: at(50) }),
				// No time: left out of both.
				issue(6, { status: "done", updated_at: null }),
			],
		});
		expect(progress.done.map((each) => each.id)).toStrictEqual(["ATL-3", "ATL-1"]);
		expect(progress.changed.map((each) => each.id)).toStrictEqual(["ATL-5", "ATL-2", "ATL-4"]);
		expect(progress.doneTotal).toBe(2);
		expect(progress.changedTotal).toBe(3);
	});

	it("is bounded: at most the given rows of each, with the totals counted", () => {
		const many = Array.from({ length: 12 }, (_, n) =>
			issue(n + 1, { status: n % 2 === 0 ? "done" : "todo", updated_at: at(n) }),
		);
		const progress = recentProgress({ states, issues: many }, 3);
		expect(progress.done.map((each) => each.id)).toStrictEqual(["ATL-11", "ATL-9", "ATL-7"]);
		expect(progress.changed.map((each) => each.id)).toStrictEqual(["ATL-12", "ATL-10", "ATL-8"]);
		expect(progress.doneTotal).toBe(6);
		expect(progress.changedTotal).toBe(6);
	});

	it("counts a project's own done-category states as done (Software's Done, not Validation)", () => {
		const progress = recentProgress({
			states: SOFTWARE,
			issues: [
				issue(1, { status: "validation", updated_at: at(10) }),
				issue(2, { status: "done", updated_at: at(5) }),
			],
		});
		expect(progress.done.map((each) => each.id)).toStrictEqual(["ATL-2"]);
		expect(progress.changed.map((each) => each.id)).toStrictEqual(["ATL-1"]);
	});
});
