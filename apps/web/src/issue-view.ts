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

/**
 * Whether a path opens an issue (`/projects/<ref>/issues/<issue>`, or under the Backlog or Blocked view,
 * `/projects/<ref>/backlog/issues/<issue>`), whatever view shows it.
 */
export function opensAnIssue(pathname: string): boolean {
	return /^\/projects\/[^/]+\/(?:(?:backlog|blocked)\/)?issues\/[^/]+\/?$/.test(pathname);
}

/**
 * Which list a path is, or opens an issue over: the project's ref, with the view when it is Backlog or Blocked
 * (`ATL`, `ATL/backlog`, as `listKey` names them); null for any other path.
 */
function issuesOf(pathname: string): string | null {
	const match = /^\/projects\/([^/]+)(\/(?:backlog|blocked))?(?:\/issues\/[^/]+)?\/?$/.exec(
		pathname,
	);
	return match === null ? null : `${match[1]}${match[2] ?? ""}`;
}

/**
 * Whether a navigation goes between one list (a project's Issues, Backlog or Blocked) and the issues opened over it.
 * The list stays mounted then, under the full page or beside the pane, and keeps its own scroll, so the router's
 * scroll restoration must leave it alone: the router saves a position only after a scroll event, which comes with the
 * next frame, and would put back a stale one when a row opens sooner (SHIP-13.13).
 */
export function keepsListMounted(from: string, to: string): boolean {
	const project = issuesOf(from);
	return project !== null && project === issuesOf(to);
}

/** What the router keeps with a history entry that a list opened (a row's link, or Enter): the list's key. */
export interface FromList {
	readonly fromList?: string;
}

/**
 * Whether the entry before this one is the list, so going back returns to it rather than adding an entry. `list` is
 * the list's key (`listKey` in `view.ts`: the project's ref in URLs, with `/backlog` or `/blocked` for those views).
 * The browser keeps the state across a reload, so this holds after one too.
 */
export function opensFromList(state: FromList | undefined, list: string): boolean {
	return state?.fromList === list;
}
