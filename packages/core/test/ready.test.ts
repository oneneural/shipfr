import type { ClaimHolder, Outcome, ReadyList, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	RESEARCH_UID,
	uid,
} from "./memory-ports.ts";

// SHIP-273.3: a project's ready work (ADR 0013): only what is free to take, in order, with what was left out and why.

const ROOT = "/dev/atlas";
const A: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };

/** A project with `workflow` (null: none, the simple preset); `ready` is the slug of its unstarted state. */
function atlas(workflow: "simple" | "software" | null = null, extra: string[] = []) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", [
			...(workflow === null ? [] : [`workflow: ${workflow}`]),
			...extra,
		]),
	);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api: ShipfrApi = createShipfr(ports);
	const scope = { cwd: ROOT };
	const t = {
		content,
		ports,
		api,
		ready: workflow === "software" ? "ready" : "todo",
		put: (n: number, changes: Record<string, string | null> = {}, lines: string[] = []) => {
			content.issue(ROOT, `ATL-${n}-i.md`, issueText(n, changes, lines));
			return t;
		},
		list: (ask: { limit?: number; cursor?: string } = {}) => api.readyIssues({ scope, ...ask }),
		claim: (holder: ClaimHolder, ref: string) => api.claimIssue({ scope, ref, holder }),
		release: (holder: ClaimHolder, ref: string) => api.releaseClaim({ scope, ref, holder }),
	};
	return t;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const ids = (list: ReadyList): (string | null)[] => list.issues.map((issue) => issue.id);

/**
 * One issue for each reason to leave it out, and three ready ones: in `workflow`, whose unstarted state is `ready`
 * and whose backlog, started and done states are given.
 */
function everyExclusion(
	workflow: "simple" | "software" | null,
	states: { ready: string; backlog: string | null; started: string; done: string },
) {
	const t = atlas(workflow);
	t.put(1, { status: states.ready, priority: "low" });
	t.put(2, { status: states.ready }); // claimed, below
	t.put(3, { status: states.ready, blocked: "true" }, ['blocked_type: "decision"']);
	t.put(4, { status: states.ready }, ["blocked_by:", `  - "${uid(7)}"`]); // waits on ATL-7, in progress
	t.put(5, { status: states.backlog ?? states.started });
	t.put(6, { status: states.ready, title: null }); // invalid: no title
	t.put(7, { status: states.started });
	t.put(8, { status: states.ready, priority: "urgent" }, ["blocked_by:", `  - "${uid(9)}"`]); // ATL-9 is done
	t.put(9, { status: states.done });
	t.put(10, { status: states.ready });
	return t;
}

describe("ready work", () => {
	it("lists only the ready issues and counts each one left out under its first reason (simple)", async () => {
		const t = everyExclusion(null, {
			ready: "todo",
			backlog: null,
			started: "in_progress",
			done: "done",
		});
		value(await t.claim(A, "ATL-2"));
		const list = value(await t.list());
		expect(ids(list)).toStrictEqual(["ATL-8", "ATL-1", "ATL-10"]);
		expect(list.ready).toBe(3);
		expect(list.excluded).toStrictEqual({
			invalid: 1,
			state: 3,
			blocked: 1,
			waiting: 1,
			sub_issues: 0,
			claimed: 1,
		});
		expect(list.next_cursor).toBeNull();
	});

	it("works the same under software, whose unstarted state is ready and has a backlog", async () => {
		const t = everyExclusion("software", {
			ready: "ready",
			backlog: "triage",
			started: "in_progress",
			done: "done",
		});
		t.put(11, { status: "specification" });
		value(await t.claim(A, "ATL-2"));
		const list = value(await t.list());
		expect(ids(list)).toStrictEqual(["ATL-8", "ATL-1", "ATL-10"]);
		expect(list.issues.map((issue) => issue.status_label)).toStrictEqual([
			"Ready",
			"Ready",
			"Ready",
		]);
		expect(list.excluded).toStrictEqual({
			invalid: 1,
			state: 4,
			blocked: 1,
			waiting: 1,
			sub_issues: 0,
			claimed: 1,
		});
	});

	it("counts an issue once, under the first reason: invalid, state, blocked, waiting, sub_issues, claimed", async () => {
		const t = atlas();
		// Blocked, waiting and claimed: blocked.
		t.put(1, { blocked: "true" }, ["blocked_by:", `  - "${uid(2)}"`]);
		t.put(2, { status: "in_progress" });
		// Waiting and claimed: waiting.
		t.put(3, {}, ["blocked_by:", `  - "${uid(2)}"`]);
		// In progress and claimed: state.
		t.put(4, { status: "in_progress" });
		value(await t.claim(A, "ATL-1"));
		value(await t.claim(A, "ATL-3"));
		value(await t.claim(A, "ATL-4"));
		const list = value(await t.list());
		expect(list.issues).toStrictEqual([]);
		expect(list.excluded).toStrictEqual({
			invalid: 0,
			state: 2,
			blocked: 1,
			waiting: 1,
			sub_issues: 0,
			claimed: 0,
		});
	});

	it("leaves out a parent while any of its sub-issues is open, and lists it once all are done (SHIP-286)", async () => {
		const t = atlas();
		const child = (n: number, id: string, parent: number, status = "todo") =>
			t.content.issue(
				ROOT,
				`ATL-${id}-i.md`,
				issueText(n, { id: `"ATL-${id}"`, status, parent_uid: `"${uid(parent)}"` }),
			);
		t.put(1, { priority: "urgent" });
		child(11, "1.1", 1, "done");
		child(12, "1.2", 1, "in_progress");
		// A parent whose only sub-issue is canceled, and one whose sub-issue waits on a prerequisite.
		t.put(2);
		child(21, "2.1", 2, "canceled");
		t.put(3).put(4, { status: "in_progress" });
		child(31, "3.1", 3);
		t.content.issue(
			ROOT,
			"ATL-3.2-i.md",
			issueText(32, { id: '"ATL-3.2"', parent_uid: `"${uid(3)}"` }, [
				"blocked_by:",
				`  - "${uid(4)}"`,
			]),
		);
		const list = value(await t.list());
		expect(ids(list)).toStrictEqual(["ATL-2", "ATL-3.1"]);
		expect(list.excluded).toStrictEqual({
			invalid: 0,
			state: 4,
			blocked: 0,
			waiting: 1,
			sub_issues: 2,
			claimed: 0,
		});
		// The open sub-issue is done: the parent is ready again, urgent first.
		child(12, "1.2", 1, "done");
		expect(ids(value(await t.list()))).toStrictEqual(["ATL-1", "ATL-2", "ATL-3.1"]);
		// A parent that is blocked counts under blocked, its earlier reason; a claimed one with open sub-issues
		// under sub_issues.
		t.put(1, { priority: "urgent", blocked: "true" }, ['blocked_type: "decision"']);
		child(13, "1.3", 1);
		value(await t.claim(A, "ATL-3"));
		const again = value(await t.list());
		expect(again.excluded).toMatchObject({ blocked: 1, sub_issues: 1, claimed: 0 });
	});

	it("treats a prerequisite that names no issue, or one canceled, by the move gate's rule", async () => {
		const t = atlas();
		t.put(1, {}, ["blocked_by:", `  - "${uid(99)}"`]);
		t.put(2, {}, ["blocked_by:", `  - "${uid(3)}"`]);
		t.put(3, { status: "canceled" });
		const list = value(await t.list());
		expect(ids(list)).toStrictEqual(["ATL-2"]);
		expect(list.issues[0]?.prerequisites).toBe(1);
		expect(list.excluded.waiting).toBe(1);
	});

	it("leaves out the caller's own claims too, and lists an issue again once its claim ends", async () => {
		const t = atlas();
		t.put(1).put(2);
		value(await t.claim(A, "ATL-1"));
		expect(ids(value(await t.list()))).toStrictEqual(["ATL-2"]);
		value(await t.release(A, "ATL-1"));
		expect(ids(value(await t.list()))).toStrictEqual(["ATL-1", "ATL-2"]);
	});

	it("orders by priority (none last), then readable number, then UID", async () => {
		const t = atlas();
		t.put(12, { priority: "low" });
		t.put(3);
		t.put(9, { priority: "high" });
		t.put(100, { priority: "urgent" });
		t.put(20, { priority: "high" });
		t.put(4, { priority: "medium" });
		t.put(2);
		expect(ids(value(await t.list()))).toStrictEqual([
			"ATL-100",
			"ATL-9",
			"ATL-20",
			"ATL-4",
			"ATL-12",
			"ATL-2",
			"ATL-3",
		]);
	});

	it("gives each row the bounded projection, with no body", async () => {
		const t = atlas();
		t.put(5, { priority: "high", labels: "[ux, web]" }, ["blocked_by:", `  - "${uid(6)}"`]);
		t.put(6, { status: "done" });
		const list = value(await t.list());
		const { revision } = value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-5" })).issue;
		expect(JSON.stringify(list)).not.toContain("Body of 5.");
		expect(list.issues).toStrictEqual([
			{
				uid: uid(5),
				id: "ATL-5",
				title: "Issue 5",
				status: "todo",
				status_label: "To Do",
				priority: "high",
				labels: ["ux", "web"],
				criteria_progress: {
					acceptance_criteria: { checked: 0, total: 0 },
					definition_of_done: { checked: 0, total: 0 },
				},
				revision,
				prerequisites: 1,
				rank: null,
			},
		]);
		expect(list.states.map((state) => state.slug)).toStrictEqual([
			"todo",
			"in_progress",
			"review",
			"done",
			"canceled",
		]);
		expect(list.project).toMatchObject({ uid: ATLAS_UID, key: "ATL" });
	});

	it("pages with a keyset cursor: an issue claimed between pages shifts nothing", async () => {
		const t = atlas();
		for (let n = 1; n <= 7; n += 1) t.put(n);
		const first = value(await t.list({ limit: 3 }));
		expect(ids(first)).toStrictEqual(["ATL-1", "ATL-2", "ATL-3"]);
		expect(first.ready).toBe(7);
		const cursor = first.next_cursor;
		if (cursor === null) throw new Error("expected a cursor");
		// Another agent claims one issue from the first page and one from the next before the second page is asked.
		value(await t.claim(B, "ATL-2"));
		value(await t.claim(B, "ATL-5"));
		const second = value(await t.list({ limit: 3, cursor }));
		// An offset cursor would skip ATL-4 here; the keyset goes on after ATL-3.
		expect(ids(second)).toStrictEqual(["ATL-4", "ATL-6", "ATL-7"]);
		expect(second.ready).toBe(5);
		expect(second.excluded.claimed).toBe(2);
		expect(second.next_cursor).toBeNull();
	});

	it("ends a page with no cursor when nothing follows, and gives an empty page after a last key", async () => {
		const t = atlas();
		t.put(1).put(2);
		const first = value(await t.list({ limit: 1 }));
		const cursor = first.next_cursor;
		if (cursor === null) throw new Error("expected a cursor");
		value(await t.claim(A, "ATL-2"));
		const second = value(await t.list({ cursor }));
		expect(second.issues).toStrictEqual([]);
		expect(second.next_cursor).toBeNull();
	});

	it("gives 20 rows when no limit is asked, and takes 1 to 100", async () => {
		const t = atlas();
		for (let n = 1; n <= 25; n += 1) t.put(n);
		const list = value(await t.list());
		expect(list.issues).toHaveLength(20);
		expect(list.next_cursor).not.toBeNull();
		expect(value(await t.list({ limit: 100 })).issues).toHaveLength(25);
		for (const limit of [0, 101, 1.5, -1]) {
			expect(error(await t.list({ limit }))).toMatchObject({
				code: "invalid_input",
				details: { field: "limit" },
			});
		}
	});

	it("pages past an issue whose number key is longer than a rank, and one with no place (SHIP-292)", async () => {
		const t = atlas();
		const big = 10n ** 40n;
		t.put(1);
		// Two IDs whose number keys pass 64 characters, and one whose number has too many digits for a key at all.
		for (const [n, id] of [
			[11, `ATL-${big}.${big}.${big + 1n}`],
			[12, `ATL-${big}.${big}.${big + 2n}`],
			[13, `ATL-${10n ** 50n}`],
		] as const) {
			t.content.issue(ROOT, `${id}-i.md`, issueText(n, { id: `"${id}"` }));
		}
		const seen: (string | null)[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < 5; page += 1) {
			const list = value(await t.list({ limit: 1, ...(cursor === undefined ? {} : { cursor }) }));
			seen.push(...ids(list));
			if (list.next_cursor === null) break;
			cursor = list.next_cursor;
		}
		expect(seen).toStrictEqual([
			"ATL-1",
			`ATL-${big}.${big}.${big + 1n}`,
			`ATL-${big}.${big}.${big + 2n}`,
			`ATL-${10n ** 50n}`,
		]);
		// A place that is neither a rank nor the number key of the cursor's number is still refused.
		const forged = btoa(JSON.stringify({ p: ATLAS_UID, k: [4, "A1".repeat(40), "1", uid(1)] }));
		expect(error(await t.list({ cursor: forged.replace(/=+$/, "") })).code).toBe("invalid_input");
	});

	it("refuses a cursor that doesn't parse, or one from another project", async () => {
		const t = atlas();
		t.put(1).put(2);
		for (const cursor of ["nope!", "e30", btoa("not json"), ""]) {
			expect(error(await t.list({ cursor }))).toMatchObject({
				code: "invalid_input",
				details: { field: "cursor" },
			});
		}
		const other = btoa(JSON.stringify({ p: RESEARCH_UID, k: [4, 0, "1", uid(1)] })).replace(
			/=+$/,
			"",
		);
		expect(error(await t.list({ cursor: other }))).toMatchObject({
			code: "invalid_input",
			details: { field: "cursor" },
		});
		// An issue list cursor is not a ready cursor.
		const listed = await t.api.listIssues({ scope: { cwd: ROOT }, limit: 1 });
		const listCursor = value(listed).next_cursor ?? "";
		expect(error(await t.list({ cursor: listCursor })).code).toBe("invalid_input");
	});

	it("is workflow.invalid when the project's workflow is invalid", async () => {
		const t = atlas(null, ["workflow: missing.md"]);
		t.put(1);
		expect(error(await t.list())).toMatchObject({ code: "workflow.invalid" });
	});

	it("reads the live claims once, read-only, and writes nothing", async () => {
		const t = atlas();
		for (let n = 1; n <= 5; n += 1) t.put(n);
		value(await t.claim(A, "ATL-3"));
		t.ports.runtime.calls.splice(0);
		const writes = t.content.writes;
		value(await t.list());
		expect(t.ports.runtime.calls).toStrictEqual([`read claims ${ATLAS_UID}`]);
		expect(t.content.writes).toBe(writes);
		expect(t.content.issueWrites).toStrictEqual([]);
	});

	it("lists every issue as unclaimed with a warning when claims can't be read", async () => {
		const t = atlas();
		t.put(1).put(2);
		value(await t.claim(A, "ATL-1"));
		t.ports.runtime.unreadable = "runtime.sqlite is locked";
		const outcome = await t.list();
		expect(ids(value(outcome))).toStrictEqual(["ATL-1", "ATL-2"]);
		expect(outcome.ok && outcome.warnings).toStrictEqual([
			{
				code: "claims.unavailable",
				severity: "warning",
				message:
					"Claims can't be read, so an issue someone holds may be listed as ready: runtime.sqlite is locked",
			},
		]);
	});

	it("says nothing is ready with every count when no issue is", async () => {
		const t = atlas();
		t.put(1, { status: "done" });
		const list = value(await t.list());
		expect(list.issues).toStrictEqual([]);
		expect(list.ready).toBe(0);
		expect(list.excluded.state).toBe(1);
	});
});
