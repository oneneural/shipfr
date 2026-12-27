import {
	type IssueDetail,
	type IssueSummary,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import {
	afterStale,
	allowedMoves,
	type Block,
	editInput,
	editRefusal,
	fieldValue,
	firstSend,
	newKey,
	sameValue,
	suggestions,
	typeChoices,
	typeSlug,
	valueText,
	withField,
} from "../src/edits.ts";

const issue = (over: Partial<IssueSummary> = {}): IssueSummary => ({
	uid: "01a",
	id: "ATL-1",
	title: "Show dates",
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
	file: ".shipfr/issues/ATL-1-show-dates.md",
	state: "ok",
	valid: true,
	diagnostics: [],
	revision: "sha256:aaa",
	updated_at: null,
	...over,
});

describe("a field's value", () => {
	it("reads and sets each editable field", () => {
		const one = issue({ priority: "high", labels: ["web"] });
		expect(fieldValue(one, "title")).toBe("Show dates");
		expect(fieldValue(one, "priority")).toBe("high");
		expect(fieldValue(one, "labels")).toStrictEqual(["web"]);
		expect(withField(one, "assignee", "dana").assignee).toBe("dana");
		expect(withField(one, "labels", ["a", "b"]).labels).toStrictEqual(["a", "b"]);
		expect(withField(one, "priority", null).priority).toBeNull();
	});

	it("compares lists by their entries in order", () => {
		expect(sameValue(["a", "b"], ["a", "b"])).toBe(true);
		expect(sameValue(["a", "b"], ["b", "a"])).toBe(false);
		expect(sameValue(null, null)).toBe(true);
		expect(sameValue("x", null)).toBe(false);
		expect(sameValue([], null)).toBe(false);
	});

	it("is sent as the edit's own key: the whole list of labels, null to clear", () => {
		expect(editInput("title", "New")).toStrictEqual({ title: "New" });
		expect(editInput("priority", null)).toStrictEqual({ priority: null });
		expect(editInput("labels", [])).toStrictEqual({ labels: [] });
		expect(editInput("status", "done")).toStrictEqual({ status: "done" });
	});

	it("reads as words in the conflict view", () => {
		const states = SIMPLE_WORKFLOW.states;
		expect(valueText("status", "in_progress", states)).toBe("In Progress");
		expect(valueText("priority", null, states)).toBe("No priority");
		expect(valueText("priority", "urgent", states)).toBe("Urgent");
		expect(valueText("assignee", null, states)).toBe("Unassigned");
		expect(valueText("labels", [], states)).toBe("No labels");
		expect(valueText("labels", ["web", "ui"], states)).toBe("web, ui");
		expect(valueText("title", "Hi", states)).toBe("Hi");
	});
});

describe("the moves a status menu offers", () => {
	it("offers every state when the workflow lets any state move to any other", () => {
		expect(allowedMoves(SIMPLE_WORKFLOW.states, "todo").map((s) => s.slug)).toStrictEqual([
			"todo",
			"in_progress",
			"review",
			"done",
			"canceled",
		]);
	});

	it("offers only the current state and its next ones, in workflow order", () => {
		expect(allowedMoves(SOFTWARE_WORKFLOW.states, "ready").map((s) => s.slug)).toStrictEqual([
			"specification",
			"ready",
			"in_progress",
			"canceled",
		]);
		expect(allowedMoves(SOFTWARE_WORKFLOW.states, "done").map((s) => s.slug)).toStrictEqual([
			"ready",
			"done",
		]);
	});

	it("offers every state for a status the workflow doesn't have, so it can be moved back in", () => {
		expect(allowedMoves(SOFTWARE_WORKFLOW.states, "todo")).toHaveLength(8);
		expect(allowedMoves(SOFTWARE_WORKFLOW.states, null)).toHaveLength(8);
	});
});

describe("after a stale revision", () => {
	it("sends again when the field still has the value the person saw (answer 1-A)", () => {
		expect(afterStale("high", "low", "high")).toBe("resend");
		expect(afterStale(["a"], ["a", "b"], ["a"])).toBe("resend");
	});

	it("is done when the file already has the person's value", () => {
		expect(afterStale("high", "low", "low")).toBe("done");
	});

	it("is a conflict when the field changed to something else", () => {
		expect(afterStale("high", "low", "medium")).toBe("conflict");
		expect(afterStale(["a"], ["a", "b"], ["c"])).toBe("conflict");
	});
});

describe("an edit's first send", () => {
	it("goes with the server's revision when the field there is what the person saw", () => {
		expect(firstSend(issue({ priority: "high" }), "priority", "high")).toStrictEqual({
			kind: "send",
			revision: "sha256:aaa",
		});
	});

	it("is checked against a fresh read when the field changed under the page's own pending value", () => {
		// The person saw High (their own pending edit); a read since brought Low from someone else.
		expect(firstSend(issue({ priority: "low" }), "priority", "high")).toStrictEqual({
			kind: "recheck",
		});
		expect(firstSend(issue({ labels: ["a", "b"] }), "labels", ["a"])).toStrictEqual({
			kind: "recheck",
		});
	});

	it("is never sent without a revision", () => {
		expect(firstSend(issue({ revision: null }), "title", "Show dates")).toStrictEqual({
			kind: "no_revision",
		});
		expect(firstSend(null, "title", "Show dates")).toStrictEqual({ kind: "no_revision" });
	});
});

describe("a refused edit's words", () => {
	it("lists every reason a gate gave", () => {
		const text = editRefusal(
			{
				code: "workflow.transition_refused",
				message: "ATL-1 can't move to Review.",
				details: {
					reasons: [
						{ code: "acceptance_criteria", message: "AC-1 is not checked.", id: "AC-1", text: "x" },
						{ code: "acceptance_criteria", message: "AC-2 is not checked.", id: "AC-2", text: "y" },
					],
				},
			},
			"ATL-1",
		);
		expect(text).toStrictEqual({
			kind: "refused",
			message: "ATL-1 can't move to Review.",
			reasons: ["AC-1 is not checked.", "AC-2 is not checked."],
		});
	});

	it("leaves out a reason the message already says", () => {
		const text = editRefusal(
			{
				code: "workflow.transition_refused",
				message:
					"ATL-1 can't move from Ready to In Progress: Moving to In Progress needs your live claim. Nothing was written.",
				details: {
					reasons: [{ code: "claim", message: "Moving to In Progress needs your live claim" }],
				},
			},
			"ATL-1",
		);
		expect(text.reasons).toStrictEqual([]);
	});

	it("names who holds the claim and how to override from the CLI", () => {
		const text = editRefusal(
			{
				code: "conflict.claim_held",
				message: "held",
				details: { actor: "agent-a", via: "mcp claude-code" },
			},
			"ATL-1",
		);
		expect(text.kind).toBe("claimed");
		expect(text.message).toBe(
			"agent-a (mcp claude-code) holds ATL-1's claim, so only they can change its status.",
		);
		expect(text.reasons).toStrictEqual([]);
	});

	it("says anything else as the service said it", () => {
		expect(editRefusal({ code: "invalid_input", message: "Bad title." }, "ATL-1")).toStrictEqual({
			kind: "failed",
			message: "Bad title.",
			reasons: [],
		});
	});
});

describe("idempotency keys", () => {
	it("are new each time, web- and a UUID, within the service's rule", () => {
		const a = newKey();
		const b = newKey();
		expect(a).not.toBe(b);
		expect(a).toMatch(/^web-[0-9a-f-]{36}$/);
		expect(/^[A-Za-z0-9._:-]{1,128}$/.test(a)).toBe(true);
	});

	it("are made where crypto.randomUUID is missing, as on a board opened at a network address", () => {
		const real = globalThis.crypto;
		vi.stubGlobal("crypto", {
			getRandomValues: (array: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> =>
				real.getRandomValues(array),
		});
		try {
			const a = newKey();
			expect(a).toMatch(
				/^web-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
			);
			expect(newKey()).not.toBe(a);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("suggestions", () => {
	it("are the project's values and the agents' names, once each, sorted, without the ones chosen", () => {
		const issues = [
			issue({ assignee: "dana", labels: ["web", "ui"] }),
			issue({ assignee: "ship-cl", labels: ["web"] }),
			issue({ assignee: null, labels: [] }),
		];
		expect(suggestions(issues, "assignee", ["ship-cx", "ship-cl"], [])).toStrictEqual([
			"dana",
			"ship-cl",
			"ship-cx",
		]);
		expect(suggestions(issues, "labels", [], ["web"])).toStrictEqual(["ui"]);
	});
});

// SHIP-430.1: the fields only the CLI and MCP could change before.

const full = (over: Partial<IssueDetail> = {}): IssueDetail => ({
	...issue(),
	project_uid: "p",
	created_at: null,
	type: "bug",
	parent_uid: "parent-1",
	milestone_uid: "m-uid",
	estimate: { value: 3, unit: "points" },
	due: "2026-12-31",
	blocked_by: [],
	documents: [],
	body: "",
	body_line: 1,
	criteria: null,
	...over,
});

const block: Block = { type: "decision", reason: "No answer", owner: "dana", next: "Ask again" };
const blockedIssue = (over: Partial<IssueDetail> = {}): IssueDetail =>
	full({
		blocked: true,
		blocked_type: "decision",
		blocked_reason: "No answer",
		blocked_owner: "dana",
		blocked_next_action: "Ask again",
		...over,
	});

describe("the type, parent, milestone, due date, estimate and block", () => {
	it("are read from the issue, and set in it as the file will have them", () => {
		const one = full();
		expect(fieldValue(one, "type")).toBe("bug");
		expect(fieldValue(one, "parent")).toBe("parent-1");
		expect(fieldValue(one, "milestone")).toBe("m-uid");
		expect(fieldValue(one, "due")).toBe("2026-12-31");
		expect(fieldValue(one, "estimate")).toStrictEqual({ value: 3, unit: "points" });
		expect(fieldValue(one, "blocked")).toBeNull();
		expect(fieldValue(blockedIssue(), "blocked")).toStrictEqual(block);
		expect(withField(one, "parent", null).parent_uid).toBeNull();
		expect(withField(one, "milestone", "other").milestone_uid).toBe("other");
		expect(withField(one, "due", "2027-01-02").due).toBe("2027-01-02");
		expect(withField(one, "blocked", block)).toStrictEqual(blockedIssue());
		expect(fieldValue(withField(blockedIssue(), "blocked", null), "blocked")).toBeNull();
	});

	it("say nothing of what an issue that isn't blocked still has in its file", () => {
		expect(fieldValue(full({ blocked: false, blocked_owner: "sam" }), "blocked")).toBeNull();
	});

	it("compare a block and an estimate by what they hold", () => {
		expect(sameValue(block, { ...block })).toBe(true);
		expect(sameValue(block, { ...block, owner: null })).toBe(false);
		expect(sameValue(block, null)).toBe(false);
		expect(sameValue({ value: 3, unit: "points" }, { value: 3, unit: "points" })).toBe(true);
		expect(sameValue({ value: 3, unit: "points" }, { value: 3, unit: "days" })).toBe(false);
	});

	it("send a new block whole, and of a block that changed only the parts that did", () => {
		expect(editInput("blocked", { ...block, owner: null }, null)).toStrictEqual({
			blocked: true,
			blocked_type: "decision",
			blocked_reason: "No answer",
			// Said to be nobody, or an owner left in the file from an earlier block would come back unseen.
			blocked_owner: null,
			blocked_next_action: "Ask again",
		});
		expect(editInput("blocked", { ...block, next: "Call them" }, block)).toStrictEqual({
			blocked: true,
			blocked_next_action: "Call them",
		});
		expect(editInput("blocked", null, block)).toStrictEqual({ blocked: false });
		expect(editInput("estimate", { value: 2.5, unit: "days" }, null)).toStrictEqual({
			estimate: { value: 2.5, unit: "days" },
		});
		expect(editInput("due", null, "2026-12-31")).toStrictEqual({ due: null });
	});

	it("aren't known from a list's row, which has no due date or estimate: read again, never taken for none", () => {
		const row = issue();
		expect(firstSend(row, "due", null)).toStrictEqual({ kind: "recheck" });
		expect(firstSend(row, "estimate", null)).toStrictEqual({ kind: "recheck" });
		expect(firstSend(full({ due: null }), "due", null)).toStrictEqual({
			kind: "send",
			revision: "sha256:aaa",
		});
		// And a row isn't given one it would then seem to know.
		expect("due" in withField(row, "due", "2026-12-31")).toBe(false);
		expect("estimate" in withField(row, "estimate", null)).toBe(false);
	});

	it("read as words, a record by its name when it is known", () => {
		const { states } = SIMPLE_WORKFLOW;
		expect(valueText("type", null, states)).toBe("No type");
		expect(valueText("parent", null, states)).toBe("No parent");
		expect(valueText("milestone", null, states)).toBe("No milestone");
		expect(valueText("due", null, states)).toBe("No due date");
		expect(valueText("estimate", null, states)).toBe("No estimate");
		expect(valueText("estimate", { value: 3, unit: "points" }, states)).toBe("3 points");
		expect(valueText("blocked", null, states)).toBe("Not blocked");
		expect(valueText("blocked", block, states)).toBe(
			"Decision: No answer. Next action: Ask again. Next by: dana",
		);
		expect(
			valueText("blocked", { type: null, reason: null, owner: null, next: null }, states),
		).toBe("Type unspecified");
		const name = (uid: string) => (uid === "m-uid" ? "Public beta" : null);
		expect(valueText("milestone", "m-uid", states, name)).toBe("Public beta");
		expect(valueText("milestone", "gone", states, name)).toBe("gone");
	});

	it("say who holds the claim that keeps a block as it is", () => {
		const refusal = editRefusal(
			{ code: "conflict.claim_held", message: "x", details: { actor: "agent-1", via: "mcp" } },
			"ATL-1",
			"blocked",
		);
		expect(refusal.message).toBe(
			"agent-1 (mcp) holds ATL-1's claim, so only they can block or unblock it.",
		);
	});
});

describe("a type as it is typed", () => {
	it("is what the file will hold: lowercase, without spaces around it", () => {
		expect(typeSlug("  Bug ")).toBe("bug");
	});

	it("is offered from the types in use, the most used first, then the usual ones", () => {
		const rows = [{ type: "spike" }, { type: "bug" }, { type: "spike" }, { type: null }, {}];
		expect(typeChoices(rows)).toStrictEqual(["spike", "bug", "feature", "chore", "docs"]);
		expect(typeChoices([])).toStrictEqual(["feature", "bug", "chore", "docs"]);
	});
});
