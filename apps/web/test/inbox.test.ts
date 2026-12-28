import {
	INBOX_RESOLVED_DAYS,
	type IssueListItem,
	type ProjectListItem,
	type RequestView,
	type ResolutionView,
	requestIsFor,
	resolvedRecently,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	answeredBy,
	askedBy,
	askerExecution,
	changedSince,
	inboxGaps,
	inboxParams,
	liveStates,
	type ProjectRequests,
	pendingCount,
	preview,
	requestProblem,
	requestRows,
	reviewCandidates,
	viaLabel,
	waitsForReview,
} from "../src/inbox.ts";

// The inbox's derivation (SHIP-333.3, ADR 0029 call 9): which requests a tab and scope list, in what order, where the
// asker is, and which issues in review have a plan to read.

const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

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

function resolution(at: string, fields: Partial<ResolutionView> = {}): ResolutionView {
	return {
		id: "x-resolution",
		uid: null,
		file: ".shipfr/requests/x-resolution.md",
		outcome: "answered",
		option: null,
		option_label: null,
		request_revision: "sha256:00",
		request_changed: false,
		actor: "dana",
		agent: null,
		via: "web",
		session: null,
		created_at: at,
		body: "Yes",
		counts: true,
		fault: null,
		revision: "sha256:01",
		diagnostics: [],
		...fields,
	};
}

function request(id: string, created: string, fields: Partial<RequestView> = {}): RequestView {
	return {
		id,
		uid: `uid-${id}`,
		file: `.shipfr/requests/${id}.md`,
		issue: { uid: "issue-uid", id: id.replace(/-q\d+$/, "") },
		kind: "question",
		title: `Title of ${id}`,
		options: [],
		answer_by: "person",
		to: null,
		execution: null,
		actor: "claude-1",
		agent: null,
		via: "mcp claude-code",
		session: null,
		created_at: created,
		body: "",
		state: "pending",
		resolution: null,
		valid: true,
		revision: "sha256:00",
		diagnostics: [],
		...fields,
	};
}

function reads(
	key: string,
	requests: readonly RequestView[],
	live?: ReadonlyMap<string, "running" | "waiting">,
): ProjectRequests {
	const p = project(key);
	return {
		project: p,
		list: {
			project: { uid: p.uid, key: p.key, name: p.name, path: p.path, state: p.state },
			requests,
		},
		live,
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

describe("requestIsFor and resolvedRecently (contracts)", () => {
	it("matches `to` trimmed and ignoring case, and never a request for no one", () => {
		expect(requestIsFor({ to: " Dana " }, ["dana"])).toBe(true);
		expect(requestIsFor({ to: "dana" }, ["lee", "DANA"])).toBe(true);
		expect(requestIsFor({ to: "dana" }, ["lee"])).toBe(false);
		expect(requestIsFor({ to: null }, ["dana"])).toBe(false);
		expect(requestIsFor({ to: "" }, [""])).toBe(false);
	});

	it(`keeps a resolution of the last ${INBOX_RESOLVED_DAYS} days, never a pending one or one with no time`, () => {
		const at = (ms: number) => new Date(ms).toISOString();
		const answered = (iso: string) =>
			request("A-1-q1", "2026-11-01T00:00:00Z", { state: "answered", resolution: resolution(iso) });
		expect(resolvedRecently(answered(at(NOW - DAY)), NOW)).toBe(true);
		expect(resolvedRecently(answered(at(NOW - INBOX_RESOLVED_DAYS * DAY)), NOW)).toBe(true);
		expect(resolvedRecently(answered(at(NOW - INBOX_RESOLVED_DAYS * DAY - 1)), NOW)).toBe(false);
		expect(resolvedRecently(answered("not a time"), NOW)).toBe(false);
		expect(resolvedRecently(request("A-1-q2", at(NOW)), NOW)).toBe(false);
	});
});

describe("requestRows", () => {
	const old = request("ATL-1-q1", "2026-12-07T09:00:00Z", { to: "dana", execution: "ATL-1-e1" });
	const newer = request("LST-2-q1", "2026-12-07T10:00:00Z", { execution: "LST-2-e1" });
	const ended = request("ATL-3-q1", "2026-12-07T08:00:00Z", { execution: "ATL-3-e1" });
	const answered = request("ATL-4-q1", "2026-12-06T08:00:00Z", {
		state: "answered",
		resolution: resolution("2026-12-07T11:00:00Z"),
	});
	const longAgo = request("ATL-5-q1", "2026-11-01T08:00:00Z", {
		state: "withdrawn",
		resolution: resolution("2026-11-02T08:00:00Z", { outcome: "withdrawn" }),
	});
	const atlas = reads("ATL", [old, ended, answered, longAgo], new Map([["ATL-1-e1", "waiting"]]));
	const lists = reads("LST", [newer]);

	it("lists the pending ones across projects, newest first, with where each asker is once known", () => {
		const rows = requestRows([atlas, lists], "pending", "all", [], NOW);
		expect(rows.map((row) => [row.request.id, row.execution])).toStrictEqual([
			// Its project's live executions aren't read yet: unknown, never "ended" early.
			["LST-2-q1", null],
			["ATL-1-q1", "waiting"],
			["ATL-3-q1", "ended"],
		]);
	});

	it("keeps those for your names", () => {
		expect(
			requestRows([atlas, lists], "pending", "mine", ["Dana"], NOW).map((row) => row.request.id),
		).toStrictEqual(["ATL-1-q1"]);
		expect(requestRows([atlas, lists], "pending", "mine", [], NOW)).toStrictEqual([]);
	});

	it("lists the resolved ones of the window, latest resolution first, without an execution", () => {
		const rows = requestRows([atlas, lists], "resolved", "all", [], NOW);
		expect(rows.map((row) => [row.request.id, row.execution])).toStrictEqual([["ATL-4-q1", null]]);
	});

	it("counts what waits for the sidebar", () => {
		expect(pendingCount([atlas, lists])).toBe(3);
		expect(pendingCount([])).toBe(0);
	});
});

describe("reviewCandidates", () => {
	const software = {
		project: project("ATL"),
		list: {
			states: SOFTWARE_WORKFLOW.states,
			issues: [
				issue("ATL", 1, { status: "review", assignee: "dana" }),
				issue("ATL", 2, { status: "in_progress", assignee: "dana" }),
				issue("ATL", 3, { status: "review", assignee: "lee" }),
				issue("ATL", 4, { status: "review", id: null, uid: null }),
			],
		},
	};
	const simple = {
		project: project("LST"),
		list: { states: SIMPLE_WORKFLOW.states, issues: [issue("LST", 1, { status: "done" })] },
	};

	it("takes the issues in a review state, and for you those assigned to your names", () => {
		expect(reviewCandidates([software, simple], "all", []).map((c) => c.issue.id)).toStrictEqual([
			"ATL-1",
			"ATL-3",
		]);
		expect(
			reviewCandidates([software, simple], "mine", ["Dana"]).map((c) => c.issue.id),
		).toStrictEqual(["ATL-1"]);
	});

	it("waits for a person while the plan is unreviewed or changed since its review", () => {
		expect(waitsForReview("unreviewed")).toBe(true);
		expect(waitsForReview("stale")).toBe(true);
		expect(waitsForReview("approved")).toBe(false);
		expect(waitsForReview("changes_requested")).toBe(false);
		expect(waitsForReview("no_plan")).toBe(false);
		expect(waitsForReview(undefined)).toBe(false);
	});
});

describe("how a row says it", () => {
	it("previews the body's first lines and names who asked and how it was answered", () => {
		expect(preview("\n# Context\n\nThe draft has a board.\nAnd a list.\nAnd more.")).toBe(
			"# Context The draft has a board.",
		);
		expect(preview(null)).toBe("");
		const mcp = "mcp claude-code";
		expect(askedBy({ actor: "dana", agent: "claude-1", via: mcp })).toBe("dana · claude-1");
		expect(askedBy({ actor: "claude-1", agent: "claude-1", via: mcp })).toBe("claude-1");
		expect(askedBy({ actor: "dana", agent: null, via: mcp })).toBe("dana through MCP");
		expect(askedBy({ actor: "dana", agent: null, via: "cli" })).toBe("dana");
		expect(askedBy({ actor: null, agent: null, via: null })).toBe("Someone");
		// An agent that asked under the person's own name: the row says that the person answered.
		const at = "2026-12-07T11:00:00.000Z";
		const by = (actor: string, fields: Partial<ResolutionView> = {}) =>
			answeredBy({ actor, resolution: resolution(at, fields) });
		expect(by("dana")).toBe("dana, a person,");
		expect(by("claude-1")).toBe("dana");
		expect(by("dana", { outcome: "withdrawn" })).toBe("dana");
		expect(by("dana", { counts: false })).toBe("dana");
		expect(by("dana", { actor: null })).toBe("Someone");
		expect(changedSince({ state: "answered" })).toContain("since it was answered: ");
		expect(changedSince({ state: "withdrawn" })).toContain("since it was withdrawn: ");
		expect(viaLabel("web")).toBe("in the web");
		expect(viaLabel("terminal")).toBe("in a terminal");
		expect(viaLabel("mcp claude-code")).toBe("through MCP");
		expect(viaLabel(null)).toBe("");
	});

	it("reads the tab and scope from the URL, keeping only what it knows", () => {
		expect(inboxParams({})).toStrictEqual({});
		expect(inboxParams({ tab: "resolved", for: "me" })).toStrictEqual({
			tab: "resolved",
			for: "me",
		});
		expect(inboxParams({ tab: "nope", for: "dana" })).toStrictEqual({});
	});
});

describe("a refused answer", () => {
	it("names who won when the winning resolution counts, and gives way to a notice", () => {
		expect(
			requestProblem({
				code: "request.resolved",
				message: "ATL-42-q1 was already answered by codex-1 (terminal) at 2026-12-07T11:00:00Z.",
				details: { state: "answered", resolution: { actor: "codex-1", counts: true } },
			}),
		).toStrictEqual({
			text: "codex-1 answered it first, so yours wasn't recorded.",
			hint: null,
			lost: true,
		});
		expect(
			requestProblem({
				code: "request.resolved",
				message: "x",
				details: { state: "withdrawn", resolution: { actor: null, counts: true } },
			}),
		).toStrictEqual({
			text: "Someone withdrew it first, so yours wasn't recorded.",
			hint: null,
			lost: true,
		});
	});

	it("gives core's words when the resolution file doesn't count, and keeps the request pending", () => {
		const message =
			"ATL-42-q1 already has a resolution file, .shipfr/requests/ATL-42-q1-resolution.md, which doesn't count (no seal). Nothing was written.";
		const hint =
			"ShipFR never removes a file it can't vouch for: move .shipfr/requests/ATL-42-q1-resolution.md out of its folder, then answer or withdraw here.";
		const problem = requestProblem({
			code: "request.resolved",
			message,
			hint,
			details: { state: "pending", resolution: { actor: "dana", counts: false } },
		});
		expect(problem).toStrictEqual({ text: message, hint, lost: false });
		expect(problem.text).not.toContain("first");
	});

	it("asks for a fresh read on a stale revision, and passes anything else through", () => {
		expect(requestProblem({ code: "conflict.stale_revision", message: "x" })).toStrictEqual({
			text: "The request changed since this page showed it, so nothing was written. Read it as it is now, then answer.",
			hint: null,
			lost: false,
		});
		expect(
			requestProblem({ code: "project.archived", message: "Atlas is archived." }),
		).toStrictEqual({ text: "Atlas is archived.", hint: null, lost: false });
		const unarchive =
			"Bring the project back with `shipfr project unarchive`, then run the command again.";
		expect(
			requestProblem({ code: "project.archived", message: "Atlas is archived.", hint: unarchive }),
		).toStrictEqual({ text: "Atlas is archived.", hint: unarchive, lost: false });
	});
});

describe("what the inbox can't list", () => {
	const gap = (key: string, state: ProjectListItem["state"], message = "x") => ({
		project: { ...project(key), state },
		message,
	});

	it("leaves out the requests of an unreadable project or one whose requests failed, once each", () => {
		const gaps = inboxGaps([gap("GONE", "missing")], [gap("ATL", "ok"), gap("GONE", "missing")]);
		expect(gaps.requests.map(({ project }) => project.key)).toStrictEqual(["GONE", "ATL"]);
		expect(gaps.reviews).toStrictEqual([]);
	});

	it("still lists the requests of a project whose issues failed, and says only its reviews are left out", () => {
		const gaps = inboxGaps([gap("WEB", "ok"), gap("OLD", "read_only")], []);
		expect(gaps.requests).toStrictEqual([]);
		expect(gaps.reviews.map(({ project }) => project.key)).toStrictEqual(["WEB", "OLD"]);
		// Both reads failed: its requests are what the warning names.
		const both = inboxGaps([gap("WEB", "ok")], [gap("WEB", "ok")]);
		expect(both.requests.map(({ project }) => project.key)).toStrictEqual(["WEB"]);
		expect(both.reviews).toStrictEqual([]);
	});
});

describe("where the asker is", () => {
	it("is running or waiting while its execution is live, ended after, and unknown until read", () => {
		const live = liveStates([
			{ id: "ATL-1-e1", state: "running" },
			{ id: "ATL-2-e1", state: "waiting" },
			{ id: "ATL-3-e1", state: "submitted" },
		]);
		expect([...live]).toStrictEqual([
			["ATL-1-e1", "running"],
			["ATL-2-e1", "waiting"],
		]);
		const pending = (execution: string | null) => ({ state: "pending" as const, execution });
		expect(askerExecution(pending("ATL-1-e1"), live)).toBe("running");
		expect(askerExecution(pending("ATL-2-e1"), live)).toBe("waiting");
		expect(askerExecution(pending("ATL-3-e1"), live)).toBe("ended");
		expect(askerExecution(pending("ATL-1-e1"), undefined)).toBeNull();
		expect(askerExecution(pending(null), live)).toBeNull();
		expect(askerExecution({ state: "answered", execution: "ATL-1-e1" }, live)).toBeNull();
	});
});
