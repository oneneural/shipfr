import {
	type ClaimView,
	type ExecutionSummary,
	type IssueListItem,
	type ProjectListItem,
	type ReadyIssue,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	blockedOnPerson,
	expiredClaims,
	leaseEnded,
	myWork,
	needsAttention,
	nextReady,
	recentChanges,
	soonestExpiry,
	untilTick,
} from "../src/home.ts";

const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const SOFTWARE = SOFTWARE_WORKFLOW.states;
const SIMPLE = SIMPLE_WORKFLOW.states;

function project(key: string): ProjectListItem {
	return {
		uid: `uid-${key}`,
		key,
		name: key,
		path: `/home/${key}`,
		added_at: "2026-12-01T00:00:00.000Z",
		state: "ok",
		diagnostics: [],
		issue_count: 0,
		git: null,
		archived_at: null,
		location: "home",
	};
}

function claim(actor: string, expires: string): ClaimView {
	return {
		actor,
		via: "cli",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: "2026-12-05T10:00:00.000Z",
		renewed_at: "2026-12-05T10:00:00.000Z",
		expires_at: expires,
	};
}

function issue(key: string, n: number, fields: Partial<IssueListItem> = {}): IssueListItem {
	return {
		uid: `${key}-uid-${n}`,
		id: `${key}-${n}`,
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
		file: `.shipfr/issues/${key}-${n}.md`,
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: "sha256:00",
		updated_at: "2026-12-05T09:00:00.000Z",
		claim: null,
		...fields,
	};
}

function execution(
	issueUid: string,
	state: ExecutionSummary["state"],
	started: string,
	fields: Partial<ExecutionSummary> = {},
): ExecutionSummary {
	return {
		uid: `e-${issueUid}-${started}`,
		id: `${issueUid}-e1`,
		file: `.shipfr/executions/${issueUid}.md`,
		issue: { uid: issueUid, id: null },
		agent: null,
		actor: "ship-cl",
		via: "mcp",
		session: null,
		generation: 1,
		started_at: started,
		ended_at: "2026-12-05T11:00:00.000Z",
		state,
		last_update: null,
		entries: 0,
		phase: null,
		latest: null,
		blocker: null,
		runner: null,
		workspace: null,
		dispatch_key: null,
		retry_of: null,
		worktree_path: null,
		overlaps: [],
		revision: "sha256:00",
		diagnostics: [],
		...fields,
	};
}

function ready(key: string, n: number, priority: ReadyIssue["priority"]): ReadyIssue {
	return {
		uid: `${key}-uid-${n}`,
		id: `${key}-${n}`,
		title: `Issue ${n}`,
		status: "todo",
		status_label: "To Do",
		priority,
		labels: [],
		criteria_progress: null,
		revision: "sha256:00",
		prerequisites: 0,
	};
}

describe("blockedOnPerson", () => {
	const agents = ["ship-cl", "Codex"];
	it("counts a blocked decision, whoever acts next", () => {
		expect(
			blockedOnPerson(
				{ blocked: true, blocked_type: "decision", blocked_owner: "ship-cl" },
				agents,
			),
		).toBe(true);
	});

	it("counts an owner who isn't an agent profile, ignoring case", () => {
		expect(
			blockedOnPerson({ blocked: true, blocked_type: "external", blocked_owner: "Kim" }, agents),
		).toBe(true);
		expect(
			blockedOnPerson({ blocked: true, blocked_type: "external", blocked_owner: "codex" }, agents),
		).toBe(false);
	});

	it("leaves out an issue that isn't blocked, and a blocked one with no owner and no decision", () => {
		expect(
			blockedOnPerson({ blocked: false, blocked_type: "decision", blocked_owner: "Kim" }, agents),
		).toBe(false);
		expect(
			blockedOnPerson({ blocked: true, blocked_type: "prerequisite", blocked_owner: null }, agents),
		).toBe(false);
	});
});

describe("expiredClaims", () => {
	it("finds an unfinished issue whose newest execution expired and that no one holds now", () => {
		const open = issue("ATL", 1, { status: "in_progress" });
		const list = { issues: [open], states: SOFTWARE };
		const found = expiredClaims(
			list,
			[execution(open.uid ?? "", "expired", "2026-12-05T08:00:00.000Z")],
			NOW,
		);
		expect(found.map(({ issue }) => issue.id)).toStrictEqual(["ATL-1"]);
	});

	it("leaves out a done issue, a held one, and one whose newest execution didn't expire", () => {
		const done = issue("ATL", 1, { status: "done" });
		const held = issue("ATL", 2, {
			status: "in_progress",
			claim: claim("ann", "2026-12-05T13:00:00.000Z"),
		});
		const resumed = issue("ATL", 3, { status: "in_progress" });
		const list = { issues: [done, held, resumed], states: SOFTWARE };
		const found = expiredClaims(
			list,
			[
				execution(done.uid ?? "", "expired", "2026-12-05T08:00:00.000Z"),
				execution(held.uid ?? "", "expired", "2026-12-05T08:00:00.000Z"),
				execution(resumed.uid ?? "", "submitted", "2026-12-05T10:00:00.000Z"),
				execution(resumed.uid ?? "", "expired", "2026-12-05T08:00:00.000Z"),
			],
			NOW,
		);
		expect(found).toStrictEqual([]);
	});

	it("counts a claim whose lease ended by this browser's clock as no claim", () => {
		const lapsed = issue("ATL", 1, {
			status: "in_progress",
			claim: claim("ann", "2026-12-05T11:59:00.000Z"),
		});
		const found = expiredClaims(
			{ issues: [lapsed], states: SOFTWARE },
			[execution(lapsed.uid ?? "", "expired", "2026-12-05T08:00:00.000Z")],
			NOW,
		);
		expect(found).toHaveLength(1);
	});
});

describe("needsAttention", () => {
	it("puts unavailable projects first, then blocked, expired and review issues, each newest first", () => {
		const atl = project("ATL");
		const bad = { ...project("BAD"), state: "invalid" as const };
		const blocked = issue("ATL", 1, {
			blocked: true,
			blocked_type: "decision",
			blocked_next_action: "Pick a threshold",
			updated_at: "2026-12-05T08:00:00.000Z",
		});
		const reviewOld = issue("ATL", 2, { status: "review", updated_at: "2026-12-04T08:00:00.000Z" });
		const reviewNew = issue("ATL", 3, {
			status: "review",
			updated_at: "2026-12-05T10:00:00.000Z",
			claim: claim("ship-cl", "2026-12-05T13:00:00.000Z"),
		});
		const expired = issue("ATL", 4, { status: "in_progress" });
		const items = needsAttention({
			lists: [
				{
					project: atl,
					list: { issues: [blocked, reviewOld, reviewNew, expired], states: SOFTWARE },
				},
			],
			executions: new Map([
				[atl.uid, [execution(expired.uid ?? "", "expired", "2026-12-05T08:00:00.000Z")]],
			]),
			unavailable: [{ project: bad, message: "Its descriptor breaks the file format." }],
			agents: [],
			now: NOW,
		});
		expect(
			items.map((item) => [item.kind, "issue" in item ? item.issue.id : item.project.key]),
		).toStrictEqual([
			["unavailable", "BAD"],
			["blocked", "ATL-1"],
			["expired", "ATL-4"],
			["review", "ATL-3"],
			["review", "ATL-2"],
		]);
		expect(items.map((item) => item.detail)).toStrictEqual([
			"Its descriptor breaks the file format.",
			"Blocked on a decision: Pick a threshold",
			"ship-cl's claim ran out with the work unfinished",
			"In review, claimed by ship-cl",
			"In review",
		]);
	});

	it("lists an issue once, under its first kind", () => {
		const atl = project("ATL");
		const both = issue("ATL", 1, { status: "review", blocked: true, blocked_owner: "Kim" });
		const items = needsAttention({
			lists: [{ project: atl, list: { issues: [both], states: SOFTWARE } }],
			executions: new Map(),
			unavailable: [],
			agents: [],
			now: NOW,
		});
		expect(items.map((item) => [item.kind, item.detail])).toStrictEqual([
			["blocked", "Waits on Kim"],
		]);
	});

	it("finds nothing in projects with nothing waiting", () => {
		expect(
			needsAttention({
				lists: [{ project: project("ATL"), list: { issues: [issue("ATL", 1)], states: SIMPLE } }],
				executions: new Map(),
				unavailable: [],
				agents: [],
				now: NOW,
			}),
		).toStrictEqual([]);
	});
});

describe("nextReady", () => {
	it("merges every project's ready work by priority, then project order, then each project's order", () => {
		const atl = project("ATL");
		const stu = project("STU");
		const { rows, total } = nextReady([
			{
				project: atl,
				list: {
					issues: [ready("ATL", 1, null), ready("ATL", 2, "high")],
					ready: 7,
					states: SIMPLE,
				},
			},
			{
				project: stu,
				list: {
					issues: [ready("STU", 1, "urgent"), ready("STU", 2, "high")],
					ready: 2,
					states: SIMPLE,
				},
			},
		]);
		expect(rows.map(({ issue }) => issue.id)).toStrictEqual(["STU-1", "ATL-2", "STU-2", "ATL-1"]);
		expect(total).toBe(9);
	});
});

describe("recentChanges", () => {
	it("orders every project's issues by their last change, leaving out those with no time", () => {
		const atl = project("ATL");
		const stu = project("STU");
		const rows = recentChanges([
			{
				project: atl,
				list: {
					issues: [
						issue("ATL", 1, { updated_at: "2026-12-05T08:00:00.000Z" }),
						issue("ATL", 2, { updated_at: null }),
					],
					states: SIMPLE,
				},
			},
			{
				project: stu,
				list: {
					issues: [issue("STU", 1, { updated_at: "2026-12-05T11:00:00.000Z" })],
					states: SIMPLE,
				},
			},
		]);
		expect(rows.map(({ issue }) => issue.id)).toStrictEqual(["STU-1", "ATL-1"]);
	});
});

describe("myWork", () => {
	const atl = project("ATL");
	const stu = project("STU");
	const lists = [
		{
			project: atl,
			list: {
				issues: [
					issue("ATL", 1, { assignee: "Kim", status: "in_progress", priority: "low" }),
					issue("ATL", 2, { assignee: "kim ", status: "in_progress", priority: "urgent" }),
					issue("ATL", 3, {
						status: "review",
						claim: claim("ship-kim", "2026-12-05T13:00:00.000Z"),
					}),
					issue("ATL", 4, { assignee: "Kim", status: "canceled" }),
					issue("ATL", 5, { assignee: "Lee", status: "todo" }),
					issue("ATL", 6, { status: "todo", claim: claim("Kim", "2026-12-05T11:00:00.000Z") }),
				],
				states: SOFTWARE,
			},
		},
		{
			project: stu,
			list: {
				issues: [
					issue("STU", 1, {
						assignee: "Kim",
						status: "done",
						claim: claim("kim", "2026-12-05T13:00:00.000Z"),
					}),
					issue("STU", 2, { assignee: "Kim", status: "mystery" }),
				],
				states: SIMPLE,
			},
		},
	];

	it("groups the issues assigned to or claimed by any of the names, ignoring case, in work order", () => {
		const groups = myWork(lists, ["Kim", "ship-kim"], NOW);
		expect(
			groups.map(({ group, rows }) => [
				group,
				rows.map(({ issue, mine }) => `${issue.id} ${mine}`),
			]),
		).toStrictEqual([
			["started", ["ATL-2 assigned", "ATL-1 assigned"]],
			["review", ["ATL-3 claimed"]],
			["done", ["STU-1 both"]],
			["none", ["STU-2 assigned"]],
		]);
	});

	it("leaves out canceled issues, others' issues and claims whose lease ended", () => {
		const ids = myWork(lists, ["Kim"], NOW).flatMap(({ rows }) =>
			rows.map(({ issue }) => issue.id),
		);
		expect(ids).not.toContain("ATL-4");
		expect(ids).not.toContain("ATL-5");
		expect(ids).not.toContain("ATL-6");
	});

	it("has nothing without a name", () => {
		expect(myWork(lists, [], NOW)).toStrictEqual([]);
	});
});

describe("soonestExpiry", () => {
	it("is the end of the soonest live claim, or null", () => {
		const list = {
			issues: [
				issue("ATL", 1, { claim: claim("a", "2026-12-05T14:00:00.000Z") }),
				issue("ATL", 2, { claim: claim("b", "2026-12-05T13:00:00.000Z") }),
				issue("ATL", 3, { claim: claim("c", "2026-12-05T11:00:00.000Z") }),
			],
			states: SIMPLE,
		};
		expect(soonestExpiry([{ project: project("ATL"), list }], NOW)).toBe(
			Date.parse("2026-12-05T13:00:00.000Z"),
		);
		expect(soonestExpiry([], NOW)).toBeNull();
	});
});

// The page's clock: a lease's end makes no event, so the tick that passes it says so, once.
describe("untilTick and leaseEnded", () => {
	it.each([1, 30_000, 59_949, 59_951, 60_000, 60_001, 60_051, 119_990, 150_000])(
		"notice the end of a lease with %d ms left, once and within 50 ms",
		(left) => {
			const end = NOW + left;
			const noticed: number[] = [];
			for (let now = NOW, tick = 0; tick < 6; tick++) {
				const soonest = end > now ? end : null; // what `soonestExpiry` gives at `now`
				now += untilTick(soonest, now);
				if (leaseEnded(soonest, now)) noticed.push(now - end);
			}
			expect(noticed).toHaveLength(1);
			expect(noticed[0]).toBeLessThanOrEqual(50);
		},
	);

	it("move on each minute with no lease to end", () => {
		expect(untilTick(null, NOW)).toBe(60_000);
		expect(leaseEnded(null, NOW)).toBe(false);
	});
});
