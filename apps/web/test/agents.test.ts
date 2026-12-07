import {
	type ClaimView,
	type ExecutionSummary,
	type IssueListItem,
	type ProjectListItem,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { agentRows, heartbeatAgo, QUIET_MS, quietFor, recentRows } from "../src/agents.ts";

const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const at = (msAgo: number): string => new Date(NOW - msAgo).toISOString();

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

function claim(actor: string, renewedMsAgo: number, expiresIn = 30 * 60_000): ClaimView {
	return {
		actor,
		via: "mcp claude-code",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: at(renewedMsAgo),
		renewed_at: at(renewedMsAgo),
		expires_at: new Date(NOW + expiresIn).toISOString(),
	};
}

function issue(n: number, fields: Partial<IssueListItem> = {}): IssueListItem {
	return {
		uid: `issue-${n}`,
		id: `ATL-${n}`,
		title: `Issue ${n}`,
		status: "in_progress",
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

function execution(n: number, fields: Partial<ExecutionSummary> = {}): ExecutionSummary {
	return {
		uid: `e-${n}`,
		id: `ATL-${n}-e1`,
		file: `.shipfr/executions/ATL-${n}-e1.md`,
		issue: { uid: `issue-${n}`, id: `ATL-${n}` },
		agent: "ship-cl",
		actor: "dana",
		via: "mcp claude-code",
		session: null,
		generation: 1,
		started_at: at(60 * 60_000),
		ended_at: null,
		state: "running",
		last_update: at(12_000),
		entries: 1,
		phase: "build",
		latest: { kind: "progress", n: 1, at: at(12_000), text: "Built it." },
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

const ATL = project("ATL");
const STATES = SOFTWARE_WORKFLOW.states;

describe("agentRows", () => {
	it("joins each live claim with its holder's live execution, waiting first, then by holder", () => {
		const lists = [
			{
				project: ATL,
				list: {
					states: STATES,
					issues: [
						issue(1, { claim: claim("dana", 20 * 60_000) }),
						issue(2, { claim: claim("ada", 60_000) }),
						issue(3, { claim: claim("bo", 30 * 60_000) }),
						// A lease that ended is no one's work.
						issue(4, { claim: claim("cy", 90 * 60_000, -1) }),
						issue(5),
					],
				},
			},
		];
		const live = new Map([
			[
				ATL.uid,
				[
					execution(1),
					execution(3, {
						actor: "bo",
						state: "waiting",
						last_update: at(40 * 60_000),
						blocker: "Which page first?",
					}),
				],
			],
		]);
		const rows = agentRows(lists, live, [], NOW);
		expect(
			rows.map((row) => [row.issue.id, row.claim.actor, row.waiting, row.quiet]),
		).toStrictEqual([
			["ATL-3", "bo", true, false],
			["ATL-2", "ada", false, false],
			["ATL-1", "dana", false, false],
		]);
		// The heartbeat is the later of the execution's last update and the claim's renewal.
		expect(rows[2]?.heartbeat).toBe(at(12_000));
		expect(rows[1]).toMatchObject({ execution: null, heartbeat: at(60_000), question: null });
		expect(rows[0]).toMatchObject({ question: "Which page first?" });
	});

	it("calls a running agent quiet after ten minutes with no word, never one that waits", () => {
		const lists = [
			{
				project: ATL,
				list: {
					states: STATES,
					issues: [
						issue(1, { claim: claim("dana", QUIET_MS) }),
						issue(2, { claim: claim("ada", QUIET_MS - 1000) }),
					],
				},
			},
		];
		const live = new Map([
			[
				ATL.uid,
				[
					execution(1, { last_update: at(QUIET_MS) }),
					execution(2, { actor: "ada", last_update: null }),
				],
			],
		]);
		const rows = agentRows(lists, live, [], NOW);
		expect(rows.map((row) => [row.claim.actor, row.quiet])).toStrictEqual([
			["ada", false],
			["dana", true],
		]);
	});

	it("waits on a person when the issue is blocked on one, and leaves out another holder's execution", () => {
		const lists = [
			{
				project: ATL,
				list: {
					states: STATES,
					issues: [
						issue(1, {
							claim: claim("dana", 1000),
							blocked: true,
							blocked_type: "decision",
							blocked_reason: "Pick a host.",
						}),
					],
				},
			},
		];
		const live = new Map([[ATL.uid, [execution(1, { actor: "someone-else" })]]]);
		const [row] = agentRows(lists, live, [], NOW);
		expect(row).toMatchObject({ execution: null, waiting: true, question: "Pick a host." });
	});
});

describe("recentRows", () => {
	it("lists ended submits and handoffs, newest first", () => {
		const STU = project("STU");
		const ended = new Map([
			[
				ATL.uid,
				[
					execution(1, { state: "submitted", ended_at: at(4 * 60_000) }),
					execution(2, {
						state: "released",
						ended_at: at(2 * 60_000),
						latest: { kind: "handoff", n: 1, at: at(2 * 60_000), text: "Over to you." },
					}),
					execution(3, { state: "expired", ended_at: at(60_000) }),
				],
			],
			[STU.uid, [execution(9, { state: "submitted", ended_at: at(8 * 60_000) })]],
		]);
		expect(
			recentRows([ATL, STU], ended).map((row) => [row.execution.id, row.kind, row.project.key]),
		).toStrictEqual([
			["ATL-2-e1", "handoff", "ATL"],
			["ATL-1-e1", "submitted", "ATL"],
			["ATL-9-e1", "submitted", "STU"],
		]);
	});
});

describe("heartbeatAgo", () => {
	it("says seconds while recent, then minutes, hours and days", () => {
		expect(heartbeatAgo(at(12_400), NOW)).toBe("12 s ago");
		expect(heartbeatAgo(at(-5_000), NOW)).toBe("0 s ago");
		expect(heartbeatAgo(at(4 * 60_000 + 59_000), NOW)).toBe("4 m ago");
		expect(heartbeatAgo(at(2 * 3_600_000), NOW)).toBe("2 h ago");
		expect(heartbeatAgo(at(3 * 86_400_000), NOW)).toBe("3 d ago");
		expect(quietFor(at(14 * 60_000), NOW)).toBe("No word for 14 m");
	});
});
