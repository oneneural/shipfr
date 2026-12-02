import { describe, expect, it } from "vitest";
import { ISSUE_VIEW_COOKIE, issueViewFromCookie, opensFromList } from "../src/issue-view.ts";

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
});

describe("returning to the list", () => {
	it("goes back in history only when this project's list opened the page", () => {
		expect(opensFromList({ fromList: "ATL" }, "ATL")).toBe(true);
		expect(opensFromList({ fromList: "STU" }, "ATL")).toBe(false);
		expect(opensFromList({}, "ATL")).toBe(false);
		expect(opensFromList(undefined, "ATL")).toBe(false);
	});
});
