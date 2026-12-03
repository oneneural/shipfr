import type { IssueList, IssueListItem } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { issueTargets, projectsByKey } from "../src/issue-refs.ts";
import { PRESET_STATES } from "../src/statuses.ts";

function list(key: string | null, uid: string, issues: Partial<IssueListItem>[]): IssueList {
	return {
		project: { uid, key, name: null, path: "/p", state: "ok" },
		status_filter: null,
		blocked_filter: null,
		issues: issues as IssueListItem[],
		total: issues.length,
		next_cursor: null,
		states: PRESET_STATES,
	};
}

describe("issue IDs' targets", () => {
	it("knows each project by its key, and skips one without", () => {
		const byKey = projectsByKey([
			{ key: "ATL", uid: "u1" },
			{ key: null, uid: "u2" },
		]);
		expect([...byKey.keys()]).toStrictEqual(["ATL"]);
	});

	it("names each issue with an ID by its page, status and project's states; skips files without one", () => {
		const targets = issueTargets([
			list("ATL", "u1", [
				{ id: "ATL-12", title: "Share", status: "in_progress" },
				{ id: null, title: "No ID", status: "todo" },
			]),
			undefined,
			list(null, "u 2", [{ id: "X-1", title: null, status: null }]),
		]);
		expect([...targets.keys()]).toStrictEqual(["ATL-12", "X-1"]);
		expect(targets.get("ATL-12")).toStrictEqual({
			id: "ATL-12",
			title: "Share",
			status: "in_progress",
			states: PRESET_STATES,
			href: "/projects/ATL/issues/ATL-12",
		});
		// A project without a key is named by its UID.
		expect(targets.get("X-1")?.href).toBe("/projects/u%202/issues/X-1");
	});
});
