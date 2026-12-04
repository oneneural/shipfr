import type { IssueShow, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { parseExecutionRef, splitExecutionId } from "../src/executions.ts";
import { createShipfr } from "../src/index.ts";
import { idKeyOf } from "../src/index-files.ts";
import { compareIssueIds, fileNameId, isIssueId, normalizeIssueId } from "../src/issue-ids.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
	uid,
} from "./memory-ports.ts";

// SHIP-282.5, ADR 0017: dotted child IDs, `parent_uid` and `type`.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const decoder = new TextDecoder();

function atlas(files: Record<string, string> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const text = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { api, content, text };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** An issue `ATL-<id>` with the UID `uid(n)`, and its parent's UID when it has one. */
function issue(
	n: number,
	id: string,
	changes: Record<string, string | null> = {},
	parent?: number,
): string {
	return issueText(n, {
		id: `"ATL-${id}"`,
		title: `"Issue ${id}"`,
		...(parent === undefined ? {} : { parent_uid: `"${uid(parent)}"` }),
		...changes,
	});
}

/** ATL-42 with children ATL-42.1 (done), ATL-42.2 (todo), ATL-42.3 (canceled) and a grandchild ATL-42.2.1. */
function family(): Record<string, string> {
	return {
		"ATL-42-parent.md": issue(42, "42"),
		"ATL-42.1-one.md": issue(421, "42.1", { status: "done" }, 42),
		"ATL-42.2-two.md": issue(422, "42.2", {}, 42),
		"ATL-42.3-three.md": issue(423, "42.3", { status: "canceled" }, 42),
		"ATL-42.2.1-deep.md": issue(4221, "42.2.1", {}, 422),
		"ATL-43-other.md": issue(43, "43"),
	};
}

describe("readable IDs (ADR 0017)", () => {
	it("reads dotted IDs, in any case and with leading zeros as a reference", () => {
		expect(isIssueId("SHIP-282")).toBe(true);
		expect(isIssueId("SHIP-282.5")).toBe(true);
		expect(isIssueId("SHIP-282.5.1")).toBe(true);
		for (const bad of ["SHIP-282.", "SHIP-282.05", "SHIP-282.0", "ship-282.5", "SHIP-282..5"]) {
			expect(isIssueId(bad), bad).toBe(false);
		}
		expect(normalizeIssueId("ship-271.4")).toBe("SHIP-271.4");
		expect(normalizeIssueId("SHIP-0271.04")).toBe("SHIP-271.4");
		expect(normalizeIssueId("SHIP-271.")).toBeNull();
		expect(normalizeIssueId("SHIP-271.0")).toBeNull();
		expect(idKeyOf("ship-271.04")).toBe("SHIP-271.4");
	});

	it("sorts by the numbers left to right", () => {
		const ids = ["SHIP-283", "SHIP-282.10", "SHIP-282", "SHIP-282.2", "SHIP-282.1", "SHIP-9"];
		expect([...ids].sort(compareIssueIds)).toStrictEqual([
			"SHIP-9",
			"SHIP-282",
			"SHIP-282.1",
			"SHIP-282.2",
			"SHIP-282.10",
			"SHIP-283",
		]);
	});

	it("takes the longest ID a file name starts with, followed by - or .md", () => {
		expect(fileNameId("SHIP-282.2-decide-how.md")).toBe("SHIP-282.2");
		expect(fileNameId("SHIP-282.2.md")).toBe("SHIP-282.2");
		expect(fileNameId("SHIP-282-x.md")).toBe("SHIP-282");
		expect(fileNameId("SHIP-282.2x-y.md")).toBeNull();
	});

	it("reads execution IDs of children", () => {
		expect(splitExecutionId("SHIP-282.5-e2")).toStrictEqual({ issue: "SHIP-282.5", n: 2 });
		expect(parseExecutionRef("ship-282.05-E01")).toStrictEqual({ kind: "id", id: "SHIP-282.5-e1" });
		expect(parseExecutionRef("ATL-44-e1")).toStrictEqual({ kind: "id", id: "ATL-44-e1" });
	});
});

describe("creating a child", () => {
	it("gives the parent's ID and one more than the highest number held under it, and writes parent_uid and type", async () => {
		const { api, text } = atlas({
			"ATL-277-parent.md": issue(277, "277"),
			"ATL-277.3-three.md": issue(2773, "277.3", {}, 277),
			// Moved to another parent: it still holds its number.
			"ATL-277.7-seven.md": issue(2777, "277.7", {}, 1),
			"ATL-277.7.4-deep.md": issue(27774, "277.7.4", {}, 2777),
			"ATL-1-one.md": issue(1, "1"),
		});
		const created = value(
			await api.createIssue({ scope, title: "Child work", parent: "atl-277", type: "Feature" }),
		);
		expect(created.issue.id).toBe("ATL-277.8");
		expect(created.issue.parent_uid).toBe(uid(277));
		expect(created.issue.type).toBe("feature");
		expect(created.issue.file).toBe(".shipfr/issues/ATL-277.8-child-work.md");
		expect(text("ATL-277.8-child-work.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'id: "ATL-277.8"',
				`project_uid: "${ATLAS_UID}"`,
				'title: "Child work"',
				"status: todo",
				'created_at: "2026-11-29T12:34:56Z"',
				"type: feature",
				`parent_uid: "${uid(277)}"`,
				"---",
				"",
			].join("\n"),
		);
	});

	it("starts a parent's children at .1, counting a file name too", async () => {
		const first = atlas({ "ATL-5-parent.md": issue(5, "5") });
		expect(
			value(await first.api.createIssue({ scope, title: "A", parent: "ATL-5" })).issue.id,
		).toBe("ATL-5.1");
		// A file named for a child whose frontmatter can't be read still holds its number.
		const named = atlas({
			"ATL-5-parent.md": issue(5, "5"),
			"ATL-5.4-broken.md": "no frontmatter\n",
		});
		expect(
			value(await named.api.createIssue({ scope, title: "A", parent: "ATL-5" })).issue.id,
		).toBe("ATL-5.5");
	});

	it("gives a top-level issue the next first number, whatever the suffixes", async () => {
		const { api } = atlas({
			"ATL-277-parent.md": issue(277, "277"),
			"ATL-277.8-child.md": issue(2778, "277.8", {}, 277),
			// Dotted with no top-level issue of its number: the first number still counts.
			"ATL-300.1-orphan.md": issue(3001, "300.1"),
		});
		expect(value(await api.createIssue({ scope, title: "Top" })).issue.id).toBe("ATL-301");
	});

	it("refuses a parent in another project, or one that matches no issue", async () => {
		const { api } = atlas({ "ATL-1-one.md": issue(1, "1") });
		const other = error(await api.createIssue({ scope, title: "A", parent: "RES-1" }));
		expect(other.code).toBe("invalid_input");
		expect(other.details).toMatchObject({ field: "parent", reason: "cross_project" });
		expect(error(await api.createIssue({ scope, title: "A", parent: "ATL-9" })).code).toBe(
			"not_found.issue",
		);
		expect(error(await api.createIssue({ scope, title: "A", parent: "nine" })).code).toBe(
			"invalid_input",
		);
		expect(error(await api.createIssue({ scope, title: "A", type: "Not a slug" })).code).toBe(
			"invalid_input",
		);
	});
});

describe("showing and listing parents and children", () => {
	it("shows the parent and the children with their status, and how many are done", async () => {
		const { api } = atlas(family());
		const parent: IssueShow = value(await api.showIssue({ scope, ref: "atl-42" }));
		expect(parent.parent).toBeNull();
		expect(parent.children?.map((c) => [c.id, c.status])).toStrictEqual([
			["ATL-42.1", "done"],
			["ATL-42.2", "todo"],
			["ATL-42.3", "canceled"],
		]);
		// Done out of those not canceled.
		expect(parent.children_progress).toStrictEqual({ done: 1, total: 2 });
		const child = value(await api.showIssue({ scope, ref: "atl-042.02" }));
		expect(child.issue.id).toBe("ATL-42.2");
		expect(child.parent).toStrictEqual({
			uid: uid(42),
			resolved: true,
			id: "ATL-42",
			title: "Issue 42",
			status: "todo",
		});
		expect(child.children?.map((c) => c.id)).toStrictEqual(["ATL-42.2.1"]);
	});

	it("lists issues by their numbers left to right, and only a parent's children when asked", async () => {
		const { api } = atlas({
			...family(),
			"ATL-42.10-ten.md": issue(4210, "42.10", {}, 42),
		});
		const all = value(await api.listIssues({ scope }));
		expect(all.issues.map((i) => i.id)).toStrictEqual([
			"ATL-42",
			"ATL-42.1",
			"ATL-42.2",
			"ATL-42.2.1",
			"ATL-42.3",
			"ATL-42.10",
			"ATL-43",
		]);
		expect(all.parent_filter).toBeUndefined();
		const children = value(await api.listIssues({ scope, parent: "ATL-42", status: ["todo"] }));
		expect(children.parent_filter).toStrictEqual({ uid: uid(42), id: "ATL-42" });
		expect(children.issues.map((i) => i.id)).toStrictEqual(["ATL-42.2", "ATL-42.10"]);
		expect(error(await api.listIssues({ scope, parent: "ATL-99" })).code).toBe("not_found.issue");
	});

	it("reports a malformed dotted ID as bad_value, never reading it as another ID", async () => {
		const { api } = atlas({
			"ATL-4-four.md": issue(4, "4"),
			"ATL-4.07-bad.md": issue(407, "4.07"),
			"ATL-4.x.md": issue(408, "4."),
		});
		const listed = value(await api.listIssues({ scope }));
		const bad = listed.issues.filter((i) => i.state === "invalid");
		expect(bad.map((i) => [i.id, i.diagnostics.map((d) => [d.code, d.key])])).toStrictEqual([
			[null, [["validation.bad_value", "id"]]],
			[null, [["validation.bad_value", "id"]]],
		]);
		expect(value(await api.showIssue({ scope, ref: "ATL-4" })).issue.uid).toBe(uid(4));
		expect(error(await api.showIssue({ scope, ref: "ATL-4.7" })).code).toBe("not_found.issue");
	});

	it("warns of a parent that matches no issue, and of a cycle of parents", async () => {
		const { api } = atlas({
			"ATL-1-one.md": issue(1, "1", {}, 99),
			"ATL-2-two.md": issue(2, "2", {}, 3),
			"ATL-3-three.md": issue(3, "3", {}, 2),
			"ATL-4-four.md": issue(4, "4", {}, 4),
			"ATL-5-five.md": issue(5, "5", { type: "Bad Type" }),
		});
		const listed = value(await api.listIssues({ scope }));
		expect(
			Object.fromEntries(
				listed.issues.map((i) => [i.id ?? i.file, i.diagnostics.map((d) => d.code)]),
			),
		).toStrictEqual({
			"ATL-1": ["link.parent_unresolved"],
			"ATL-2": ["link.parent_cycle"],
			"ATL-3": ["link.parent_cycle"],
			"ATL-4": ["link.parent_cycle"],
			"ATL-5": ["validation.bad_value"],
		});
		expect(listed.issues.filter((i) => i.state === "ok").length).toBe(4);
	});
});

describe("editing the parent and the type", () => {
	it("moves an issue under another, keeping its ID and file, and makes it top-level again", async () => {
		const { api, text } = atlas(family());
		const moved = value(
			await api.editIssue({ scope, ref: "ATL-42.2", parent: "ATL-43", type: "BUG" }),
		);
		expect(moved.issue.id).toBe("ATL-42.2");
		expect(moved.changes).toStrictEqual([
			{ field: "type", previous: null, value: "bug" },
			{ field: "parent_uid", previous: uid(42), value: uid(43) },
		]);
		expect(text("ATL-42.2-two.md")).toContain(`parent_uid: "${uid(43)}"\ntype: bug\n`);
		expect(
			value(await api.showIssue({ scope, ref: "ATL-43" })).children?.map((c) => c.id),
		).toStrictEqual(["ATL-42.2"]);
		const top = value(await api.editIssue({ scope, ref: "ATL-42.2", parent: null, type: null }));
		expect(top.changes.map((c) => [c.field, c.value])).toStrictEqual([
			["type", null],
			["parent_uid", null],
		]);
		const shown = value(await api.showIssue({ scope, ref: "ATL-42.2" }));
		expect(shown.parent).toBeNull();
		expect(shown.issue.type).toBeNull();
		expect(shown.issue.file).toBe(".shipfr/issues/ATL-42.2-two.md");
		// The same parent again changes nothing.
		const same = value(await api.editIssue({ scope, ref: "ATL-42.1", parent: "ATL-42" }));
		expect(same.change).toBe("unchanged");
	});

	it("refuses a parent that is the issue itself or below it, writing nothing", async () => {
		const { api, text } = atlas(family());
		const before = text("ATL-42-parent.md");
		const self = error(await api.editIssue({ scope, ref: "ATL-42", parent: "ATL-42" }));
		expect(self.code).toBe("invalid_input");
		expect(self.details).toMatchObject({ reason: "cycle", path: [{ uid: uid(42), id: "ATL-42" }] });
		const below = error(await api.editIssue({ scope, ref: "ATL-42", parent: "ATL-42.2.1" }));
		expect(below.code).toBe("invalid_input");
		expect(below.message).toContain("ATL-42 > ATL-42.2 > ATL-42.2.1");
		expect(below.details).toMatchObject({
			field: "parent",
			reason: "cycle",
			path: [
				{ uid: uid(42), id: "ATL-42" },
				{ uid: uid(422), id: "ATL-42.2" },
				{ uid: uid(4221), id: "ATL-42.2.1" },
			],
		});
		expect(text("ATL-42-parent.md")).toBe(before);
		expect(error(await api.editIssue({ scope, ref: "ATL-42", parent: "RES-4" })).code).toBe(
			"invalid_input",
		);
		expect(error(await api.editIssue({ scope, ref: "ATL-42", type: "-x" })).code).toBe(
			"invalid_input",
		);
	});
});

describe("ready work with dotted IDs", () => {
	it("orders by the numbers left to right, and pages across them", async () => {
		const { api } = atlas({
			"ATL-2-two.md": issue(2, "2"),
			"ATL-2.10-ten.md": issue(210, "2.10", {}, 2),
			"ATL-2.2-b.md": issue(22, "2.2", {}, 2),
			"ATL-2.1-a.md": issue(21, "2.1", {}, 2),
			"ATL-3-three.md": issue(3, "3"),
		});
		const all = value(await api.readyIssues({ scope }));
		// ATL-2 waits for its open sub-issues (SHIP-286).
		expect(all.issues.map((i) => i.id)).toStrictEqual(["ATL-2.1", "ATL-2.2", "ATL-2.10", "ATL-3"]);
		expect(all.excluded.sub_issues).toBe(1);
		const first = value(await api.readyIssues({ scope, limit: 2 }));
		expect(first.next_cursor).not.toBeNull();
		const rest = value(await api.readyIssues({ scope, cursor: first.next_cursor ?? "" }));
		expect(rest.issues.map((i) => i.id)).toStrictEqual(["ATL-2.10", "ATL-3"]);
	});
});
