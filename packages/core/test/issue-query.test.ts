import type { ClaimHolder, IssueList, ListIssuesInput, Outcome } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// ADR 0031, "One issue query": `issue list` gains priority and claimed filters, reference filters with several values
// and `none`, and the web's sort, each matching the web's filter.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "cli" };
const M1 = uid(901);
const M2 = uid(902);
const E1 = uid(911);

const record = (id: string, recordUid: string, extra: string[]): string =>
	[
		"---",
		"schema_version: 1",
		`uid: "${recordUid}"`,
		`id: "${id}"`,
		`project_uid: "${ATLAS_UID}"`,
		`title: "Record ${id}"`,
		"status: open",
		...extra,
		"---",
		"",
	].join("\n");

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.milestone(ROOT, "m-1-first.md", record("m-1", M1, []))
		.milestone(ROOT, "m-2-second.md", record("m-2", M2, []))
		.epic(ROOT, "epic-1-big.md", record("epic-1", E1, []));
	const issues: [number, Record<string, string>][] = [
		[
			1,
			{
				priority: "high",
				title: '"beta"',
				created_at: '"2026-11-20T10:00:00Z"',
				milestone_uid: `"${M1}"`,
			},
		],
		[
			2,
			{
				priority: "urgent",
				title: '"Alpha"',
				created_at: '"2026-11-22T10:00:00Z"',
				epic_uid: `"${E1}"`,
			},
		],
		[3, { title: '"gamma"', created_at: '"2026-11-21T10:00:00Z"', milestone_uid: `"${M2}"` }],
		[4, { priority: "low", title: '"Delta"', created_at: '"2026-11-25T10:00:00Z"' }],
		[
			10,
			{
				priority: "high",
				title: '"alpha 2"',
				created_at: '"2026-11-24T10:00:00Z"',
				parent_uid: `"${uid(1)}"`,
				id: '"ATL-1.1"',
			},
		],
	];
	for (const [n, changes] of issues) {
		content.issue(ROOT, `${n === 10 ? "ATL-1.1" : `ATL-${n}`}-issue.md`, issueText(n, changes));
	}
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const list = async (ask: Omit<ListIssuesInput, "scope"> = {}): Promise<IssueList> =>
		value(await api.listIssues({ scope, ...ask }));
	const ids = async (ask: Omit<ListIssuesInput, "scope"> = {}): Promise<(string | null)[]> =>
		(await list(ask)).issues.map((issue) => issue.id);
	return { api, list, ids };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

describe("the issue query", () => {
	it("filters by priority, none for no priority, any case", async () => {
		const { list, ids } = atlas();
		expect(await ids({ priority: ["HIGH,urgent"] })).toEqual(["ATL-1", "ATL-1.1", "ATL-2"]);
		expect(await ids({ priority: ["none"] })).toEqual(["ATL-3"]);
		expect((await list({ priority: ["low", "none"] })).priority_filter).toEqual(["low", "none"]);
		const refused = await atlas().api.listIssues({ scope, priority: ["soon"] });
		expect(refused.ok ? null : refused.error.code).toBe("invalid_input");
	});

	it("filters by a live claim", async () => {
		const { api, list, ids } = atlas();
		value(await api.claimIssue({ scope, ref: "ATL-3", holder: A }));
		expect(await ids({ claimed: true })).toEqual(["ATL-3"]);
		expect(await ids({ claimed: false })).toEqual(["ATL-1", "ATL-1.1", "ATL-2", "ATL-4"]);
		expect((await list({ claimed: true })).claimed_filter).toBe(true);
	});

	it("takes several references and none, naming one as before and several as a list", async () => {
		const { list, ids } = atlas();
		expect(await ids({ milestone: "m-1" })).toEqual(["ATL-1"]);
		expect((await list({ milestone: "m-1" })).milestone_filter).toEqual({ uid: M1, id: "m-1" });
		expect((await list({ milestone: "m-1" })).milestone_filters).toEqual([{ uid: M1, id: "m-1" }]);
		expect(await ids({ milestone: ["m-1", "m-2"] })).toEqual(["ATL-1", "ATL-3"]);
		expect(await ids({ milestone: "m-2,none" })).toEqual(["ATL-1.1", "ATL-2", "ATL-3", "ATL-4"]);
		const several = await list({ milestone: "m-2,none" });
		expect(several.milestone_filter).toBeUndefined();
		expect(several.milestone_filters).toEqual([{ uid: M2, id: "m-2" }, "none"]);
		expect((await list({ epic: "none" })).epic_filter).toBe("none");
		expect((await list({ parent: "none" })).parent_filter).toBeUndefined();
		expect((await list({ parent: "none" })).parent_filters).toEqual(["none"]);
		expect(await ids({ epic: ["epic-1", "none"] })).toEqual([
			"ATL-1",
			"ATL-1.1",
			"ATL-2",
			"ATL-3",
			"ATL-4",
		]);
		expect(await ids({ epic: "epic-1" })).toEqual(["ATL-2"]);
		// `none` for a parent keeps the top-level issues.
		expect(await ids({ parent: "none" })).toEqual(["ATL-1", "ATL-2", "ATL-3", "ATL-4"]);
		expect(await ids({ parent: ["ATL-1"] })).toEqual(["ATL-1.1"]);
		const refused = await atlas().api.listIssues({ scope, milestone: "m-1,," });
		expect(refused.ok ? null : refused.error.code).toBe("invalid_input");
	});

	it("sorts as the web does: missing values last, ties in the manual order", async () => {
		const { list, ids } = atlas();
		expect(await ids({ sort: "priority" })).toEqual([
			"ATL-2",
			"ATL-1",
			"ATL-1.1",
			"ATL-4",
			"ATL-3",
		]);
		expect(await ids({ sort: "priority", direction: "asc" })).toEqual([
			"ATL-4",
			"ATL-1",
			"ATL-1.1",
			"ATL-2",
			"ATL-3",
		]);
		expect(await ids({ sort: "title" })).toEqual(["ATL-2", "ATL-1.1", "ATL-1", "ATL-4", "ATL-3"]);
		expect(await ids({ sort: "created" })).toEqual(["ATL-4", "ATL-1.1", "ATL-2", "ATL-3", "ATL-1"]);
		expect(await ids({ sort: "id", direction: "desc" })).toEqual([
			"ATL-4",
			"ATL-3",
			"ATL-2",
			"ATL-1.1",
			"ATL-1",
		]);
		expect((await list({ sort: "created" })).sort).toEqual({ key: "created", direction: "desc" });
		expect((await list({ sort: "manual" })).sort).toBeUndefined();
		const refused = await atlas().api.listIssues({
			scope,
			sort: "size" as NonNullable<ListIssuesInput["sort"]>,
		});
		expect(refused.ok ? null : refused.error.details?.field).toBe("sort");
	});

	it("pages a sorted list, binding the cursor to the order", async () => {
		const { api, list } = atlas();
		const first = await list({ sort: "priority", limit: 2 });
		expect(first.issues.map((issue) => issue.id)).toEqual(["ATL-2", "ATL-1"]);
		const next = await list({ sort: "priority", limit: 2, cursor: first.next_cursor ?? "" });
		expect(next.issues.map((issue) => issue.id)).toEqual(["ATL-1.1", "ATL-4"]);
		const other = await api.listIssues({ scope, limit: 2, cursor: first.next_cursor ?? "" });
		expect(other.ok).toBe(false);
	});
});
