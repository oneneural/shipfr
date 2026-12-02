import { cookieValue } from "./lib/cookies.ts";

/**
 * How an opened issue shows: as a full page in place of the list (the default, decision-23), or in a pane beside it
 * (SHIP-11.5). The switch is a cookie like the theme (`lib/cookies.ts`); nothing in the app writes it yet. The setting
 * that will (SHIP-258) writes `pane` or clears it with `cookieText`.
 */
export type IssueView = "page" | "pane";

export const ISSUE_VIEW_COOKIE = "shipfr_issue_view";

/** The pane when the cookie says exactly `pane`, otherwise the full page. */
export function issueViewFromCookie(cookies: string): IssueView {
	return cookieValue(cookies, ISSUE_VIEW_COOKIE) === "pane" ? "pane" : "page";
}

/** Whether a path opens an issue (`/projects/<ref>/issues/<issue>`), whatever view shows it. */
export function opensAnIssue(pathname: string): boolean {
	return /^\/projects\/[^/]+\/issues\/[^/]+\/?$/.test(pathname);
}

/** What the router keeps with a history entry that this project's list opened (a row's link, or Enter). */
export interface FromList {
	readonly fromList?: string;
}

/**
 * Whether the entry before this one is the project's list, so going back returns to it rather than adding an entry.
 * `project` is the project's ref in URLs. The browser keeps the state across a reload, so this holds after one too.
 */
export function opensFromList(state: FromList | undefined, project: string): boolean {
	return state?.fromList === project;
}
