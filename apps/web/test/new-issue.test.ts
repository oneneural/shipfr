import {
	type Blocker,
	type IssueList,
	type LinkedDocument,
	type ProjectSummary,
	type ShipfrError,
	SIMPLE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	draftText,
	emptyDraft,
	issueNamed,
	type NewIssueDraft,
	newIssueInput,
	placeOf,
	withLink,
	withoutLink,
	withProperty,
} from "../src/new-issue.ts";

// The full form's draft (SHIP-430.2): what it sends, what it would lose, and where a refusal is said.

const P = "019b3fa1-2ce8-7000-8000-000000000001";
const { states } = SIMPLE_WORKFLOW;
const noName = (): null => null;
const start = (): NewIssueDraft => emptyDraft(P, "", "todo");
const input = (draft: NewIssueDraft) => {
	const { scope: _scope, ...rest } = newIssueInput(P, draft);
	return rest;
};
const here = (n: number): Blocker => ({
	uid: `uid-${n}`,
	resolved: true,
	id: `ATL-${n}`,
	title: `Issue ${n}`,
	status: "todo",
});
const there: Blocker = { ...here(7), uid: "uid-web-7", id: "WEB-7", project_uid: "web" };
const guide: LinkedDocument = {
	path: "docs/guide.md",
	resolved: true,
	mount: "docs",
	title: "Guide",
	reason: null,
};

describe("what the form sends", () => {
	it("is the title and the status alone when nothing else is set", () => {
		expect(input({ ...start(), title: "  Two\n words " })).toStrictEqual({
			title: "Two words",
			status: "todo",
		});
	});

	it("has every property under the key an edit of it has, and only a block's parts that are given", () => {
		let draft: NewIssueDraft = {
			...start(),
			title: "All",
			description: "Why.\n",
			criteria: [
				{ key: 1, text: " It works. " },
				{ key: 2, text: " " },
			],
		};
		const set: Parameters<typeof withProperty>[1][] = [];
		const put = (
			...[field, value]: [Parameters<typeof withProperty>[1], Parameters<typeof withProperty>[2]]
		) => {
			set.push(field);
			draft = withProperty(draft, field, value);
		};
		put("status", "in_progress");
		put("priority", "high");
		put("assignee", "dana");
		put("delegate", "agent-1");
		put("labels", ["cli"]);
		put("type", "bug");
		put("parent", "uid-1");
		put("milestone", "uid-m");
		put("epic", "uid-e");
		put("cycle", "uid-c");
		put("release", "uid-r");
		put("due", "2027-01-31");
		put("estimate", { value: 2, unit: "days" });
		put("blocked", { type: "decision", reason: "Which?", owner: null, next: null });
		draft = withLink(draft, { kind: "wait", ref: "" }, { issue: here(2) }, states);
		draft = withLink(draft, { kind: "wait", ref: "" }, { issue: there }, states);
		draft = withLink(draft, { kind: "relate", ref: "" }, { issue: here(3) }, states);
		draft = withLink(draft, { kind: "document", ref: "" }, { document: guide }, states);
		draft = withLink(
			draft,
			{ kind: "duplicate", ref: "", keepStatus: true },
			{ issue: there },
			states,
		);
		expect(input(draft)).toStrictEqual({
			title: "All",
			status: "in_progress",
			priority: "high",
			assignee: "dana",
			delegate: "agent-1",
			labels: ["cli"],
			type: "bug",
			parent: "uid-1",
			milestone: "uid-m",
			epic: "uid-e",
			cycle: "uid-c",
			release: "uid-r",
			due: "2027-01-31",
			estimate: { value: 2, unit: "days" },
			blocked: true,
			blocked_type: "decision",
			blocked_reason: "Which?",
			description: "Why.\n",
			acceptance_criteria: ["It works."],
			// Another project's by its ID, which its key resolves.
			blocked_by: ["uid-2", "WEB-7"],
			related: ["uid-3"],
			duplicate_of: "WEB-7",
			documents: ["docs/guide.md"],
		});
	});

	it("leaves a child's epic to core until the person chooses, and says it when they choose none", () => {
		const epicOf = (parent: string) => (parent === "uid-1" ? "uid-e" : null);
		const child = withProperty(start(), "parent", "uid-1", epicOf);
		expect(child.issue.epic_uid).toBe("uid-e");
		expect(input(child)).not.toHaveProperty("epic");
		// Another parent's takes its place, and with no parent there is none.
		expect(withProperty(child, "parent", "uid-2", epicOf).issue).not.toHaveProperty("epic_uid");
		expect(withProperty(child, "parent", null, epicOf).issue).not.toHaveProperty("epic_uid");
		expect(input(withProperty(child, "epic", null))).toHaveProperty("epic", null);
		const chosen = withProperty(start(), "epic", "uid-x");
		expect(input(withProperty(chosen, "parent", "uid-1", epicOf))).toHaveProperty("epic", "uid-x");
		expect(input(withProperty(chosen, "epic", null))).not.toHaveProperty("epic");
	});
});

describe("a duplicate", () => {
	const mark = { kind: "duplicate", ref: "ATL-1" } as const;
	it("moves an open draft to the first canceled state, and back when it is none after all", () => {
		const marked = withLink(start(), mark, { issue: here(1) }, states);
		expect(marked.issue.status).toBe("canceled");
		const cleared = withoutLink(marked, { kind: "duplicate", ref: null });
		expect(cleared).toMatchObject({ duplicate: null, issue: { status: "todo" } });
	});

	it("leaves a status the person chose since, one they keep, and a workflow with no canceled state", () => {
		const marked = withLink(start(), mark, { issue: here(1) }, states);
		const chosen = withProperty(marked, "status", "done");
		expect(withoutLink(chosen, { kind: "duplicate", ref: null }).issue.status).toBe("done");
		const kept = withLink(start(), { ...mark, keepStatus: true }, { issue: here(1) }, states);
		expect(kept.issue.status).toBe("todo");
		const none = states.filter(({ category }) => category !== "canceled");
		expect(withLink(start(), mark, { issue: here(1) }, none).issue.status).toBe("todo");
	});
});

describe("links", () => {
	it("are each there once, and go by what their line names them by", () => {
		const one = withLink(start(), { kind: "wait", ref: "" }, { issue: there }, states);
		expect(withLink(one, { kind: "wait", ref: "" }, { issue: there }, states)).toBe(one);
		expect(withoutLink(one, { kind: "unwait", ref: "uid-web-7" }).waits).toStrictEqual([]);
		const related = withLink(start(), { kind: "relate", ref: "" }, { issue: here(3) }, states);
		expect(withoutLink(related, { kind: "unrelate", ref: "ATL-3" }).related).toStrictEqual([]);
	});

	it("name an issue by its ID in any case or its UID, another project's with its project", () => {
		const list = {
			issues: [{ uid: "uid-7", id: "WEB-7", title: "Seven", status: "todo" }],
			states,
		} as unknown as IssueList;
		const project = {
			uid: "web",
			key: "WEB",
			name: "Web",
			path: "/w",
			archived_at: "2026-12-01T00:00:00Z",
		} as ProjectSummary;
		expect(issueNamed(list, "web-7", null)).toStrictEqual({
			uid: "uid-7",
			resolved: true,
			id: "WEB-7",
			title: "Seven",
			status: "todo",
		});
		expect(issueNamed(list, "uid-7", project)).toMatchObject({
			project_uid: "web",
			project_key: "WEB",
			disclosure: "archived",
			status_label: "To Do",
		});
		expect(issueNamed(list, "WEB-8", project)).toBeNull();
	});
});

describe("what leaving would drop", () => {
	it("is nothing while only the status is set, and everything the person put in after", () => {
		expect(draftText(start(), states, noName)).toBeNull();
		expect(draftText(withProperty(start(), "status", "done"), states, noName)).toBeNull();
		let draft: NewIssueDraft = { ...start(), criteria: [{ key: 1, text: "It works." }] };
		draft = withProperty(draft, "milestone", "uid-m");
		draft = withLink(draft, { kind: "wait", ref: "" }, { issue: there }, states);
		expect(draftText(draft, states, (_, uid) => (uid === "uid-m" ? "m-1 Beta" : null))).toBe(
			"Acceptance criteria: \n- It works.\nMilestone: m-1 Beta\nWaits on: WEB-7",
		);
	});
});

describe("where a refusal is said", () => {
	const error = (field: string | null, code = "invalid_input"): ShipfrError => ({
		code: code as ShipfrError["code"],
		message: "",
		...(field === null ? {} : { details: { field } }),
	});
	it.each([
		["title", { kind: "title" }],
		["description", { kind: "description" }],
		["acceptance_criteria", { kind: "criteria" }],
		["milestone", { kind: "property", field: "milestone" }],
		["blocked", { kind: "property", field: "blocked" }],
		["blocked_next_action", { kind: "property", field: "blocked" }],
		["blocked_by", { kind: "links", line: "waits" }],
		["duplicate_of", { kind: "links", line: "duplicate" }],
		["constructor", { kind: "form" }],
		[null, { kind: "form" }],
	])("for %s", (field, place) => {
		expect(placeOf(error(field))).toStrictEqual(place);
	});
	it("is the status for a gate", () => {
		expect(placeOf(error(null, "workflow.transition_refused"))).toStrictEqual({
			kind: "property",
			field: "status",
		});
	});
});
