import { describe, expect, it } from "vitest";
import {
	ISSUE_VIEW_COOKIE,
	isListPath,
	issueViewCookie,
	issueViewFromCookie,
	keepsListMounted,
	opensAnIssue,
	opensFromList,
} from "../src/issue-view.ts";

describe("the issue view switch", () => {
	it("opens issues as a full page unless the cookie says pane", () => {
		expect(issueViewFromCookie("")).toBe("page");
		expect(issueViewFromCookie(`${ISSUE_VIEW_COOKIE}=page`)).toBe("page");
		expect(issueViewFromCookie(`${ISSUE_VIEW_COOKIE}=pane`)).toBe("pane");
		expect(issueViewFromCookie(`a=1; ${ISSUE_VIEW_COOKIE}=pane; shipfr_theme=dark`)).toBe("pane");
		expect(issueViewFromCookie(`${ISSUE_VIEW_COOKIE}=Pane`)).toBe("page");
		expect(issueViewFromCookie(`${ISSUE_VIEW_COOKIE}=panel`)).toBe("page");
		expect(issueViewFromCookie(`x${ISSUE_VIEW_COOKIE}=pane`)).toBe("page");
	});

	it("keeps the pane in the cookie, and the full page, the default, by clearing it (SHIP-289.8)", () => {
		expect(issueViewCookie("pane")).toBe(
			"shipfr_issue_view=pane; Path=/; Max-Age=34560000; SameSite=Strict",
		);
		expect(issueViewCookie("page")).toBe("shipfr_issue_view=; Path=/; Max-Age=0; SameSite=Strict");
		// What the setting writes reads back as the same choice.
		for (const view of ["page", "pane"] as const) {
			expect(issueViewFromCookie(issueViewCookie(view).split(";")[0] ?? "")).toBe(view);
		}
	});
});

describe("an open issue in the URL", () => {
	it("is a project's issue path, and nothing else", () => {
		expect(opensAnIssue("/projects/ATL/issues/ATL-9")).toBe(true);
		expect(opensAnIssue("/projects/ATL/issues/file:ATL-50-broken.md")).toBe(true);
		expect(opensAnIssue("/projects/ATL/issues/ATL-9/")).toBe(true);
		expect(opensAnIssue("/projects/ATL/backlog/issues/ATL-9")).toBe(true);
		expect(opensAnIssue("/projects/ATL/blocked/issues/ATL-9")).toBe(true);
		expect(opensAnIssue("/projects/ATL/backlog")).toBe(false);
		expect(opensAnIssue("/projects/ATL/docs/issues/x.md")).toBe(false);
		expect(opensAnIssue("/projects/ATL")).toBe(false);
		expect(opensAnIssue("/projects/ATL/issues")).toBe(false);
		expect(opensAnIssue("/projects/ATL/issues/")).toBe(false);
		expect(opensAnIssue("/")).toBe(false);
	});
});

describe("returning to the list", () => {
	it("goes back in history only when this project's list opened the page", () => {
		expect(opensFromList({ fromList: "ATL" }, "ATL")).toBe(true);
		expect(opensFromList({ fromList: "STU" }, "ATL")).toBe(false);
		expect(opensFromList({ fromList: "ATL/backlog" }, "ATL/backlog")).toBe(true);
		expect(opensFromList({ fromList: "ATL" }, "ATL/backlog")).toBe(false);
		expect(opensFromList({}, "ATL")).toBe(false);
		expect(opensFromList(undefined, "ATL")).toBe(false);
	});
});

describe("the list's own scroll", () => {
	it("holds between one project's list and its issues, and nowhere else", () => {
		expect(keepsListMounted("/projects/ATL", "/projects/ATL/issues/ATL-9")).toBe(true);
		expect(keepsListMounted("/projects/ATL/issues/ATL-9", "/projects/ATL")).toBe(true);
		expect(keepsListMounted("/projects/ATL/issues/ATL-9", "/projects/ATL/issues/ATL-43")).toBe(
			true,
		);
		expect(keepsListMounted("/projects/ATL/", "/projects/ATL/issues/file:ATL-50-broken.md")).toBe(
			true,
		);
		expect(keepsListMounted("/projects/ATL", "/projects/STU/issues/STU-1")).toBe(false);
		expect(keepsListMounted("/projects/ATL", "/projects/ATL/docs")).toBe(false);
		expect(keepsListMounted("/projects/ATL/docs/guide.md", "/projects/ATL")).toBe(false);
		expect(keepsListMounted("/search", "/projects/ATL")).toBe(false);
		expect(keepsListMounted("/projects/ATL", "/projects/ATL/issues")).toBe(false);
	});

	it("holds between a Backlog or Blocked view and the issues opened over it, not between views (SHIP-289.6)", () => {
		expect(keepsListMounted("/projects/ATL/backlog", "/projects/ATL/backlog/issues/ATL-9")).toBe(
			true,
		);
		expect(
			keepsListMounted("/projects/ATL/blocked/issues/ATL-9", "/projects/ATL/blocked/issues/ATL-3"),
		).toBe(true);
		expect(keepsListMounted("/projects/ATL/blocked/issues/ATL-9", "/projects/ATL/blocked")).toBe(
			true,
		);
		expect(keepsListMounted("/projects/ATL/backlog", "/projects/ATL/issues/ATL-9")).toBe(false);
		expect(keepsListMounted("/projects/ATL", "/projects/ATL/backlog")).toBe(false);
		expect(keepsListMounted("/projects/ATL/backlog", "/projects/ATL/blocked")).toBe(false);
	});
});

describe("which list a path is (SHIP-337.12)", () => {
	it("is the list or an issue over it, the project's ref in any case or encoding", () => {
		expect(isListPath("/projects/ATL", "ATL")).toBe(true);
		expect(isListPath("/projects/atl/issues/ATL-4", "ATL")).toBe(true);
		expect(isListPath("/projects/ATL/backlog/issues/ATL-4", "ATL/backlog")).toBe(true);
		expect(isListPath("/projects/ATL/views/view-2", "ATL/views/VIEW-2")).toBe(true);
		expect(isListPath("/projects/A%20B", "A B")).toBe(true);
		expect(isListPath("/projects/ATL/backlog", "ATL")).toBe(false);
		expect(isListPath("/projects/WEB", "ATL")).toBe(false);
		expect(isListPath("/projects/ATL/docs", "ATL")).toBe(false);
		expect(isListPath("/projects/%E0", "ATL")).toBe(false);
	});
});
